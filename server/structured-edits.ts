import type { StreamEditedFile } from '../shared/schema.js'

type StreamEditedFileDraft = {
  path?: string
  originalPath?: string
  kind?: string
  patch?: string
  addedLines?: number
  removedLines?: number
}

const editedFileKinds = new Set<StreamEditedFile['kind']>([
  'modified',
  'added',
  'deleted',
  'renamed',
  'copied',
  'typechange',
  'untracked',
  'conflicted',
])

const normalizeDiffText = (value: string | null) => value?.replace(/\r\n/g, '\n') ?? null

const splitContentLines = (value: string | null) => {
  const normalized = normalizeDiffText(value)

  if (!normalized) {
    return []
  }

  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return trimmed ? trimmed.split('\n') : []
}

const patchLooksLikeUnifiedDiff = (patch: string) => {
  let hasOldHeader = false
  let hasNewHeader = false

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('@@')) {
      return true
    }

    if (line.startsWith('diff --git ')) {
      return true
    }

    if (line.startsWith('--- ')) {
      hasOldHeader = true
    } else if (line.startsWith('+++ ')) {
      hasNewHeader = true
    }
  }

  return hasOldHeader && hasNewHeader
}

// 文件头 `--- a/x` / `+++ b/x` 只出现在第一个 hunk 之前；进入 hunk 后，
// `---foo` / `+++foo` 是内容本身以 `--` / `++` 开头的改动行，必须照常计数。
export const countStructuredPatchLines = (patch: string) => {
  let seenHunk = false

  return patch.split(/\r?\n/).reduce(
    (summary, line) => {
      if (!seenHunk && (line.startsWith('--- ') || line.startsWith('+++ '))) {
        return summary
      }

      if (line.startsWith('@@')) {
        seenHunk = true
        return summary
      }

      if (line.startsWith('+')) {
        summary.addedLines += 1
      } else if (line.startsWith('-')) {
        summary.removedLines += 1
      }

      return summary
    },
    { addedLines: 0, removedLines: 0 },
  )
}

// 症状（2026-12-11 用户截图）：Gemini 只改一行材料数字，改动卡片把整段上百行都标成删除 + 新增。
// 根因：旧实现不做行级比对，old_string 原样全标 '-'、new_string 原样全标 '+'。Claude 的 Edit 通常只传
//   几行，看着正常；Gemini 的 replace 习惯把整个条目（上百行）当 old_string 传（2026-12-11 实测
//   ~/.gemini/tmp/kubi/chats 里 old_string 就是整段建筑定义），于是整段都变成「改了」。
// 做法：真正的行级 LCS + 只保留改动行前后 3 行上下文。被否决：直接透传模型给的 old/new 整段——
//   那正是要修的显示问题。
const SYNTHETIC_PATCH_CONTEXT_LINES = 3
// 大块比对的内存上限：超过就退回整段替换，避免一次编辑把主进程内存打满。
const SYNTHETIC_PATCH_MAX_LCS_CELLS = 4_000_000

type DiffOp = { type: 'context' | 'remove' | 'add'; line: string }

const computeLineDiff = (oldLines: string[], newLines: string[]): DiffOp[] => {
  // 先剥掉两端相同的行，剩下的中间段再做 LCS，常见情况（改一行）基本只剩几行。
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const ops: DiffOp[] = oldLines.slice(0, prefix).map((line) => ({ type: 'context' as const, line }))
  const middleOld = oldLines.slice(prefix, oldLines.length - suffix)
  const middleNew = newLines.slice(prefix, newLines.length - suffix)

  if (middleOld.length * middleNew.length > SYNTHETIC_PATCH_MAX_LCS_CELLS) {
    ops.push(...middleOld.map((line) => ({ type: 'remove' as const, line })))
    ops.push(...middleNew.map((line) => ({ type: 'add' as const, line })))
  } else if (middleOld.length > 0 || middleNew.length > 0) {
    const width = middleNew.length + 1
    const lcs = new Int32Array((middleOld.length + 1) * width)

    for (let i = middleOld.length - 1; i >= 0; i -= 1) {
      for (let j = middleNew.length - 1; j >= 0; j -= 1) {
        lcs[i * width + j] =
          middleOld[i] === middleNew[j]
            ? lcs[(i + 1) * width + j + 1] + 1
            : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
      }
    }

    let i = 0
    let j = 0
    while (i < middleOld.length && j < middleNew.length) {
      if (middleOld[i] === middleNew[j]) {
        ops.push({ type: 'context', line: middleOld[i] })
        i += 1
        j += 1
      } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
        ops.push({ type: 'remove', line: middleOld[i] })
        i += 1
      } else {
        ops.push({ type: 'add', line: middleNew[j] })
        j += 1
      }
    }

    while (i < middleOld.length) {
      ops.push({ type: 'remove', line: middleOld[i] })
      i += 1
    }

    while (j < middleNew.length) {
      ops.push({ type: 'add', line: middleNew[j] })
      j += 1
    }
  }

  ops.push(
    ...oldLines.slice(oldLines.length - suffix).map((line) => ({ type: 'context' as const, line })),
  )

  return ops
}

const buildHunkLines = (ops: DiffOp[]) => {
  const oldBefore: number[] = []
  const newBefore: number[] = []
  let oldConsumed = 0
  let newConsumed = 0

  for (const op of ops) {
    oldBefore.push(oldConsumed)
    newBefore.push(newConsumed)
    if (op.type !== 'add') oldConsumed += 1
    if (op.type !== 'remove') newConsumed += 1
  }

  const included = ops.map((op) => op.type !== 'context')
  ops.forEach((op, index) => {
    if (op.type === 'context') return
    const from = Math.max(0, index - SYNTHETIC_PATCH_CONTEXT_LINES)
    const to = Math.min(ops.length - 1, index + SYNTHETIC_PATCH_CONTEXT_LINES)
    for (let pointer = from; pointer <= to; pointer += 1) included[pointer] = true
  })

  const lines: string[] = []
  let index = 0

  while (index < ops.length) {
    if (!included[index]) {
      index += 1
      continue
    }

    const start = index
    let oldCount = 0
    let newCount = 0
    const body: string[] = []

    while (index < ops.length && included[index]) {
      const op = ops[index]
      if (op.type !== 'add') oldCount += 1
      if (op.type !== 'remove') newCount += 1
      body.push(`${op.type === 'context' ? ' ' : op.type === 'add' ? '+' : '-'}${op.line}`)
      index += 1
    }

    const oldStart = oldCount > 0 ? oldBefore[start] + 1 : oldBefore[start]
    const newStart = newCount > 0 ? newBefore[start] + 1 : newBefore[start]
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body)
  }

  return lines
}

export const buildSyntheticPatch = (oldContent: string | null, newContent: string | null) => {
  const normalizedOld = normalizeDiffText(oldContent)
  const normalizedNew = normalizeDiffText(newContent)

  if ((normalizedOld ?? null) === (normalizedNew ?? null)) {
    return ''
  }

  const oldLines = splitContentLines(normalizedOld)
  const newLines = splitContentLines(normalizedNew)
  const lines = buildHunkLines(computeLineDiff(oldLines, newLines))

  if (!lines.length) {
    return ''
  }

  return lines.join('\n')
}

const normalizeEditedFileKind = (
  value: string | undefined,
  path: string,
  originalPath: string | undefined,
  addedLines: number,
  removedLines: number,
): StreamEditedFile['kind'] => {
  const normalized = value?.trim().toLowerCase()

  switch (normalized) {
    case 'modified':
    case 'edit':
    case 'edited':
    case 'changed':
    case 'change':
    case 'diff':
      return 'modified'
    case 'added':
    case 'add':
    case 'created':
    case 'create':
    case 'new':
    case 'write':
      return 'added'
    case 'deleted':
    case 'delete':
    case 'removed':
    case 'remove':
      return 'deleted'
    case 'renamed':
    case 'rename':
      return 'renamed'
    case 'copied':
    case 'copy':
      return 'copied'
    case 'typechange':
      return 'typechange'
    case 'untracked':
      return 'untracked'
    case 'conflicted':
    case 'conflict':
      return 'conflicted'
    default:
      break
  }

  if (originalPath && originalPath !== path) {
    return 'renamed'
  }

  if (removedLines === 0 && addedLines > 0) {
    return 'added'
  }

  if (addedLines === 0 && removedLines > 0) {
    return 'deleted'
  }

  return 'modified'
}

export const finalizeStructuredEditedFile = (
  draft: StreamEditedFileDraft,
): StreamEditedFile | null => {
  const path = draft.path?.trim() || draft.originalPath?.trim()

  if (!path) {
    return null
  }

  const rawPatch = draft.patch?.trim() ?? ''
  const rawPatchSummary = rawPatch ? countStructuredPatchLines(rawPatch) : { addedLines: 0, removedLines: 0 }
  const provisionalAddedLines = draft.addedLines ?? rawPatchSummary.addedLines
  const provisionalRemovedLines = draft.removedLines ?? rawPatchSummary.removedLines
  const provisionalKind = normalizeEditedFileKind(
    draft.kind,
    path,
    draft.originalPath,
    provisionalAddedLines,
    provisionalRemovedLines,
  )
  const patch =
    rawPatch && !patchLooksLikeUnifiedDiff(rawPatch)
      ? provisionalKind === 'added' || provisionalKind === 'untracked' || provisionalKind === 'copied'
        ? buildSyntheticPatch(null, rawPatch)
        : provisionalKind === 'deleted'
          ? buildSyntheticPatch(rawPatch, null)
          : rawPatch
      : rawPatch
  const patchSummary = patch ? countStructuredPatchLines(patch) : { addedLines: 0, removedLines: 0 }
  const addedLines = draft.addedLines ?? patchSummary.addedLines
  const removedLines = draft.removedLines ?? patchSummary.removedLines
  const kind = normalizeEditedFileKind(draft.kind, path, draft.originalPath, addedLines, removedLines)

  if (!editedFileKinds.has(kind)) {
    return null
  }

  const originalPath = draft.originalPath?.trim() || undefined

  return {
    path,
    ...(originalPath ? { originalPath } : {}),
    kind,
    addedLines,
    removedLines,
    patch,
  }
}
