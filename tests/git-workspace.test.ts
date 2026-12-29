import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import {
  captureWorkspaceSnapshot,
  commitGitWorkspace,
  createWorkspaceSnapshotContentStore,
  diffWorkspaceSnapshot,
  discardGitWorkspaceChanges,
  encodeGitPathspecStdin,
  fetchCommitDiff,
  fetchGitLog,
  initGitWorkspace,
  isWindowsReservedPath,
  inspectGitWorkspace,
  pullGitWorkspace,
  pushGitWorkspace,
  setGitWorkspaceStage,
} from '../server/git-workspace.ts'
import { gitStatusSchema } from '../shared/schema.ts'

const tempRoots: string[] = []

const runGit = async (cwd: string, args: string[]) => {
  const { spawn } = await import('node:child_process')

  return await new Promise<string>((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })

    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout)
        return
      }

      reject(new Error(stderr.trim() || `git ${args.join(' ')} failed with code ${code}`))
    })
  })
}

const listHeadFiles = async (repoPath: string) =>
  (await runGit(repoPath, ['ls-tree', '-r', 'HEAD', '--name-only']))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

const createTempRepo = async () => {
  const repoPath = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-tool-'))
  tempRoots.push(repoPath)

  await runGit(repoPath, ['init', '--initial-branch=main'])
  await runGit(repoPath, ['config', 'user.name', 'Chill Vibe Tests'])
  await runGit(repoPath, ['config', 'user.email', 'tests@example.com'])

  await writeFile(path.join(repoPath, 'tracked.txt'), 'base\n')
  await runGit(repoPath, ['add', 'tracked.txt'])
  await runGit(repoPath, ['commit', '-m', 'Initial commit'])

  return repoPath
}

/**
 * Reproduces the `C  base.txt -> copy.txt` porcelain entry a user gets when
 * their gitconfig sets `status.renames=copies`. Copy detection only fires when
 * the source blob is part of the same staged diff, so `base.txt` keeps its own
 * staged edit — which is exactly the state that must survive operations on the
 * copy target.
 */
const createStagedCopyRepo = async () => {
  const repoPath = await createTempRepo()
  await runGit(repoPath, ['config', 'status.renames', 'copies'])

  const body = Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\n')
  await writeFile(path.join(repoPath, 'base.txt'), `${body}\n`)
  await runGit(repoPath, ['add', 'base.txt'])
  await runGit(repoPath, ['commit', '-m', 'Add the copy source'])

  await writeFile(path.join(repoPath, 'base.txt'), `${body}\nbase edit\n`)
  await writeFile(path.join(repoPath, 'copy.txt'), `${body}\ncopy edit\n`)
  await runGit(repoPath, ['add', 'base.txt', 'copy.txt'])

  const status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
  const copyChange = status.changes.find((change) => change.path === 'copy.txt')
  assert.equal(
    copyChange?.stagedStatus,
    'C',
    `expected git to report a copy, saw ${JSON.stringify(
      status.changes.map((change) => [`${change.stagedStatus}${change.workingTreeStatus}`, change.path, change.originalPath]),
    )}`,
  )
  assert.equal(copyChange?.originalPath, 'base.txt')

  return repoPath
}

const describeStatus = (status: { changes: { stagedStatus: string; workingTreeStatus: string; path: string }[] }) =>
  JSON.stringify(
    status.changes.map((change) => [`${change.stagedStatus}${change.workingTreeStatus}`, change.path]),
  )

/**
 * `GIT_TRACE` makes every spawned git append `trace: built-in: git <args>` to
 * the given file, which is the only way to count the real subprocesses
 * `server/git-workspace.ts` launches (its `spawn` import is bound at module
 * evaluation and cannot be intercepted from a test).
 */
const recordGitCommands = async <T>(run: () => Promise<T>) => {
  const traceRoot = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-trace-'))
  tempRoots.push(traceRoot)
  const tracePath = path.join(traceRoot, 'git-trace.log')
  const previousTrace = process.env.GIT_TRACE
  process.env.GIT_TRACE = tracePath

  try {
    const result = await run()
    const log = await readFile(tracePath, 'utf8').catch(() => '')
    const commands = log
      .split(/\r?\n/)
      .map((line) => /trace: built-in: git (.+)$/.exec(line)?.[1]?.trim())
      .filter((entry): entry is string => Boolean(entry))

    return { result, commands }
  } finally {
    if (previousTrace === undefined) {
      delete process.env.GIT_TRACE
    } else {
      process.env.GIT_TRACE = previousTrace
    }
  }
}

after(async () => {
  await Promise.all(
    tempRoots.map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe('git workspace helpers', () => {
  it('shares identical snapshot content through a bounded content-addressed store', () => {
    const store = createWorkspaceSnapshotContentStore(10)

    assert.equal(store.intern('123456'), '123456')
    assert.equal(store.intern('123456'), '123456')
    assert.deepEqual(store.getStats(), {
      entries: 1,
      bytes: 6,
      hits: 1,
      misses: 1,
      evictions: 0,
    })

    assert.equal(store.intern('abcdef'), 'abcdef')
    assert.deepEqual(store.getStats(), {
      entries: 1,
      bytes: 6,
      hits: 1,
      misses: 2,
      evictions: 1,
    })
  })

  it('initializes a Git repository when the workspace is not one yet', async () => {
    const workspacePath = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-init-'))
    tempRoots.push(workspacePath)
    await writeFile(path.join(workspacePath, 'README.md'), '# Hello\n')

    const beforeInit = await inspectGitWorkspace(workspacePath)
    assert.equal(beforeInit.isRepository, false)

    const initResult = await initGitWorkspace(workspacePath)

    assert.equal(initResult.status.isRepository, true)
    assert.equal(initResult.status.repoRoot, workspacePath)
    assert.ok(initResult.status.branch.length > 0)
    assert.equal(initResult.status.clean, false)
    assert.equal(initResult.status.summary.untracked, 1)
  })

  it('reports changed files and commits a selected subset', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')
    await writeFile(path.join(repoPath, 'notes.md'), 'draft note\n')

    const initial = await inspectGitWorkspace(repoPath)

    assert.equal(initial.repoRoot, repoPath)
    assert.equal(initial.branch, 'main')
    assert.equal(initial.summary.unstaged, 1)
    assert.equal(initial.summary.untracked, 1)
    assert.equal(initial.summary.conflicted, 0)
    assert.deepEqual(
      initial.changes.map((change) => [change.path, change.kind]),
      [
        ['notes.md', 'untracked'],
        ['tracked.txt', 'modified'],
      ],
    )

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      summary: 'Update tracked file',
      description: 'Keep notes out of this commit.',
    })

    assert.equal(commitResult.commit.summary, 'Update tracked file')
    assert.equal(commitResult.commit.description, 'Keep notes out of this commit.')
    assert.match(commitResult.commit.hash, /^[0-9a-f]{7,40}$/)

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.equal(afterCommit.summary.unstaged, 0)
    assert.equal(afterCommit.summary.untracked, 1)
    assert.deepEqual(
      afterCommit.changes.map((change) => [change.path, change.kind]),
      [['notes.md', 'untracked']],
    )
    assert.equal(afterCommit.lastCommit?.summary, 'Update tracked file')
  })

  it('commits only the requested paths while leaving unrelated staged files checked', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'second.txt'), 'base\n')
    await runGit(repoPath, ['add', 'second.txt'])
    await runGit(repoPath, ['commit', '-m', 'Add second tracked file'])

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nfresh tracked change\n')
    await writeFile(path.join(repoPath, 'second.txt'), 'base\nolder staged change\n')
    await runGit(repoPath, ['add', 'tracked.txt', 'second.txt'])

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      summary: 'Commit only the new file',
      description: '',
    })

    assert.equal(commitResult.commit.summary, 'Commit only the new file')

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.deepEqual(
      afterCommit.changes.map((change) => [change.path, change.staged]),
      [['second.txt', true]],
    )
    assert.equal(afterCommit.summary.staged, 1)
    assert.equal(afterCommit.summary.unstaged, 0)
    assert.equal(afterCommit.lastCommit?.summary, 'Commit only the new file')
  })

  it('drops staged additions that were deleted from the workspace before committing the remaining selected files', async () => {
    const repoPath = await createTempRepo()
    const removedFolderPath = path.join(repoPath, 'draft-skill')
    await mkdir(removedFolderPath, { recursive: true })
    await writeFile(path.join(removedFolderPath, 'INDEX.md'), '# Draft\n')
    await writeFile(path.join(repoPath, 'keep.txt'), 'keep me\n')
    await runGit(repoPath, ['add', 'draft-skill/INDEX.md', 'keep.txt'])
    await rm(removedFolderPath, { recursive: true, force: true })

    const beforeCommit = await inspectGitWorkspace(repoPath)
    assert.deepEqual(
      beforeCommit.changes.map((change) => [change.path, change.stagedStatus, change.workingTreeStatus]),
      [
        ['draft-skill/INDEX.md', 'A', 'D'],
        ['keep.txt', 'A', ' '],
      ],
    )

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: ['draft-skill/INDEX.md', 'keep.txt'],
      summary: 'Keep the surviving file only',
      description: '',
    })

    assert.equal(commitResult.commit.summary, 'Keep the surviving file only')

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.equal(afterCommit.clean, true)
    assert.equal(afterCommit.changes.length, 0)
    assert.equal(afterCommit.lastCommit?.summary, 'Keep the surviving file only')
  })

  it('reads status without writing the index cache during concurrent commits', async () => {
    const repo = await createTempRepo()
    const index = path.join(repo, '.git', 'index')
    const original = await readFile(index)
    const { utimes } = await import('node:fs/promises')
    await utimes(path.join(repo, 'tracked.txt'), 100000, 100000)
    for (const includeChangePreviews of [false, true]) {
      const status = await inspectGitWorkspace(repo, { includeChangePreviews })
      assert.equal(status.clean, true)
      assert.deepEqual(await readFile(index), original)
    }
  })

  it('includes preview patches for changed files in git status', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')

    const status = await inspectGitWorkspace(repoPath)
    const modifiedChange = status.changes.find((change) => change.path === 'tracked.txt') as
      | (typeof status.changes)[number] & {
          patch?: string
          addedLines?: number
          removedLines?: number
        }
      | undefined

    assert.ok(modifiedChange)
    assert.match(modifiedChange.patch ?? '', /\+with change/)
    assert.equal(modifiedChange.addedLines, 1)
    assert.equal(modifiedChange.removedLines, 0)
  })

  it('hydrates several tracked previews with a bounded number of Git processes', async () => {
    const repoPath = await createTempRepo()
    const paths = Array.from({ length: 6 }, (_, index) => `tracked-${index}.txt`)

    await Promise.all(
      paths.map((relativePath, index) =>
        writeFile(path.join(repoPath, relativePath), `base ${index}\n`),
      ),
    )
    await runGit(repoPath, ['add', ...paths])
    await runGit(repoPath, ['commit', '-m', 'Add preview fixtures'])
    await Promise.all(
      paths.map((relativePath, index) =>
        writeFile(path.join(repoPath, relativePath), `base ${index}\nupdated ${index}\n`),
      ),
    )

    const tracePath = path.join(repoPath, '.git', 'chill-vibe-preview-trace.json')
    const previousTracePath = process.env.GIT_TRACE2_EVENT
    process.env.GIT_TRACE2_EVENT = tracePath

    let status
    try {
      status = await inspectGitWorkspace(repoPath)
    } finally {
      if (previousTracePath === undefined) {
        delete process.env.GIT_TRACE2_EVENT
      } else {
        process.env.GIT_TRACE2_EVENT = previousTracePath
      }
    }

    const commandStarts = (await readFile(tracePath, 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { event?: string; argv?: string[] })
      .filter((event) => event.event === 'start' && Array.isArray(event.argv))

    assert.equal(status.changes.length, paths.length)
    assert.ok(status.changes.every((change) => change.patch?.includes('+updated ')))
    assert.ok(
      commandStarts.length <= 6,
      `expected batched preview hydration, saw ${commandStarts.length} Git processes`,
    )
  })

  it('preserves added, deleted, renamed, and untracked previews when hydration is batched', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'delete me.txt'), 'remove this line\n')
    await writeFile(path.join(repoPath, 'rename source.txt'), 'rename base\n')
    await runGit(repoPath, ['add', 'delete me.txt', 'rename source.txt'])
    await runGit(repoPath, ['commit', '-m', 'Add preview semantics fixtures'])

    await rm(path.join(repoPath, 'delete me.txt'))
    await runGit(repoPath, ['mv', 'rename source.txt', 'rename target.txt'])
    await writeFile(path.join(repoPath, 'rename target.txt'), 'rename base\nrenamed update\n')
    await writeFile(path.join(repoPath, 'staged addition.txt'), 'staged line\n')
    await runGit(repoPath, ['add', 'staged addition.txt'])
    await writeFile(path.join(repoPath, 'untracked draft.txt'), 'draft line\n')

    const status = await inspectGitWorkspace(repoPath)
    const changes = new Map(status.changes.map((change) => [change.path, change]))

    assert.equal(changes.get('delete me.txt')?.kind, 'deleted')
    assert.match(changes.get('delete me.txt')?.patch ?? '', /-remove this line/)
    assert.equal(changes.get('delete me.txt')?.removedLines, 1)

    assert.equal(changes.get('rename target.txt')?.kind, 'renamed')
    assert.equal(changes.get('rename target.txt')?.originalPath, 'rename source.txt')
    assert.match(changes.get('rename target.txt')?.patch ?? '', /\+renamed update/)

    assert.equal(changes.get('staged addition.txt')?.kind, 'added')
    assert.match(changes.get('staged addition.txt')?.patch ?? '', /\+staged line/)

    assert.equal(changes.get('untracked draft.txt')?.kind, 'untracked')
    assert.match(changes.get('untracked draft.txt')?.patch ?? '', /\+draft line/)
    assert.equal(changes.get('untracked draft.txt')?.addedLines, 1)
  })

  it('can skip preview patches when only change metadata is needed', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')

    const status = await inspectGitWorkspace(
      repoPath,
      { includeChangePreviews: false },
    )
    const modifiedChange = status.changes.find((change) => change.path === 'tracked.txt') as
      | (typeof status.changes)[number] & {
          patch?: string
          addedLines?: number
          removedLines?: number
        }
      | undefined

    assert.ok(modifiedChange)
    assert.equal(modifiedChange.patch, undefined)
    assert.equal(modifiedChange.addedLines, undefined)
    assert.equal(modifiedChange.removedLines, undefined)
  })

  it('can skip repository details as well as preview patches for faster first paint', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')

    const status = await inspectGitWorkspace(
      repoPath,
      { includeChangePreviews: false, includeRepositoryDetails: false },
    )
    const modifiedChange = status.changes.find((change) => change.path === 'tracked.txt') as
      | (typeof status.changes)[number] & {
          patch?: string
          addedLines?: number
          removedLines?: number
        }
      | undefined

    assert.ok(modifiedChange)
    assert.equal(modifiedChange.patch, undefined)
    assert.equal(modifiedChange.addedLines, undefined)
    assert.equal(modifiedChange.removedLines, undefined)
    assert.equal(status.lastCommit, undefined)
    assert.equal(status.description, '')
  })

  it('omits preview patches for oversized changed files to keep git status safe to render', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), `${'large line\n'.repeat(70000)}tail\n`)

    const status = await inspectGitWorkspace(repoPath)
    const modifiedChange = status.changes.find((change) => change.path === 'tracked.txt') as
      | (typeof status.changes)[number] & {
          patch?: string
          addedLines?: number
          removedLines?: number
        }
      | undefined

    assert.ok(modifiedChange)
    assert.equal(modifiedChange.patch, '')
    assert.equal(modifiedChange.addedLines, undefined)
    assert.equal(modifiedChange.removedLines, undefined)
  })

  it('keeps a content signature on oversized changes so incremental commit still sees later edits', async () => {
    const repoPath = await createTempRepo()
    const largeBody = 'large line\n'.repeat(70000)
    await writeFile(path.join(repoPath, 'tracked.txt'), `${largeBody}tail\n`)

    const first = await inspectGitWorkspace(repoPath)
    const firstChange = first.changes.find((change) => change.path === 'tracked.txt')
    assert.ok(firstChange)
    assert.equal(firstChange.patch, '')
    assert.ok(firstChange.contentSignature, 'oversized change must carry a content signature')

    await new Promise((resolve) => setTimeout(resolve, 20))
    await writeFile(path.join(repoPath, 'tracked.txt'), `${largeBody}tail\nmore\n`)

    const second = await inspectGitWorkspace(repoPath)
    const secondChange = second.changes.find((change) => change.path === 'tracked.txt')
    assert.ok(secondChange)
    assert.ok(secondChange.contentSignature)
    assert.notEqual(secondChange.contentSignature, firstChange.contentSignature)
  })

  // 「提交新增」记快照用的是 setGitStage / commit 的返回值，那条路径走
  // includeChangePreviews:false。签名若只在 hydrate 里拼，这些 status 就不带它，
  // 快照存下常量后与带签名的完整 status 一比必然恒为"变了"——大文件会被反复自动提交。
  it('keeps the content signature on preview-less statuses so commit-new snapshots stay comparable', async () => {
    const repoPath = await createTempRepo()
    const largeBody = 'large line\n'.repeat(70000)
    await writeFile(path.join(repoPath, 'tracked.txt'), `${largeBody}tail\n`)

    const full = await inspectGitWorkspace(repoPath)
    const fullChange = full.changes.find((change) => change.path === 'tracked.txt')
    assert.ok(fullChange)
    assert.ok(fullChange.contentSignature)

    const previewLess = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
    const previewLessChange = previewLess.changes.find((change) => change.path === 'tracked.txt')
    assert.ok(previewLessChange)
    assert.ok(
      previewLessChange.contentSignature,
      'preview-less status must still carry a content signature',
    )
    assert.equal(previewLessChange.contentSignature, fullChange.contentSignature)

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      staged: true,
    })
    const stagedChange = staged.changes.find((change) => change.path === 'tracked.txt')
    assert.ok(stagedChange)
    assert.equal(stagedChange.contentSignature, fullChange.contentSignature)
  })

  it('captures only the edits introduced after a workspace snapshot', async () => {
    const repoPath = await createTempRepo()

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nexisting dirty line\n')

    const snapshot = await captureWorkspaceSnapshot(repoPath)

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nexisting dirty line\nagent line\n')
    await writeFile(path.join(repoPath, 'new-file.ts'), 'export const value = 1\n')

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath)

    assert.equal(diff.files.length, 2)
    assert.deepEqual(
      diff.files.map((file) => [file.path, file.addedLines, file.removedLines]),
      [
        ['new-file.ts', 1, 0],
        ['tracked.txt', 1, 0],
      ],
    )
    assert.match(diff.files[0]?.patch ?? '', /export const value = 1/)
    assert.match(diff.files[1]?.patch ?? '', /\+agent line/)
    assert.doesNotMatch(diff.files[1]?.patch ?? '', /existing dirty line\n\+existing dirty line/)
  })

  it('bounds workspace snapshot content when noisy untracked output fills the repository', async () => {
    const repoPath = await createTempRepo()
    const noisyOutputDir = path.join(repoPath, 'test-results', 'browser-profile')
    await mkdir(noisyOutputDir, { recursive: true })

    await Promise.all(
      Array.from({ length: 48 }, (_, index) =>
        writeFile(
          path.join(noisyOutputDir, `cache-${index}.bin`),
          Buffer.alloc(128 * 1024, index),
        ),
      ),
    )

    const snapshot = await captureWorkspaceSnapshot(repoPath)
    assert.ok(snapshot)

    const capturedBytes = Object.values(snapshot.files).reduce(
      (total, file) => total + (file.content === null ? 0 : Buffer.byteLength(file.content)),
      0,
    )

    assert.ok(
      capturedBytes <= 4 * 1024 * 1024,
      `snapshot retained ${capturedBytes} bytes of pre-existing workspace output`,
    )
    assert.ok(
      Object.keys(snapshot.files).length < 48,
      'a bounded snapshot must not retain every noisy untracked file',
    )
  })

  it('keeps the filename when a stream creates a file too large for a fallback patch', async () => {
    const repoPath = await createTempRepo()
    const snapshot = await captureWorkspaceSnapshot(repoPath)

    await writeFile(path.join(repoPath, 'large-agent-output.bin'), Buffer.alloc(512 * 1024, 7))

    const diff = await diffWorkspaceSnapshot(
      snapshot,
      repoPath,
      new Set(['large-agent-output.bin']),
    )

    assert.equal(diff.files.length, 1)
    assert.deepEqual(diff.files[0], {
      path: 'large-agent-output.bin',
      kind: 'untracked',
      addedLines: 0,
      removedLines: 0,
      patch: '',
      patchOmittedReason: 'file-too-large',
    })
  })

  it('keeps the filename when a pre-existing dirty baseline did not fit the snapshot budget', async () => {
    const repoPath = await createTempRepo()

    await Promise.all(
      Array.from({ length: 36 }, (_, index) =>
        writeFile(
          path.join(repoPath, `cache-${String(index).padStart(2, '0')}.bin`),
          Buffer.alloc(128 * 1024, index),
        ),
      ),
    )
    await writeFile(path.join(repoPath, 'zz-existing.txt'), 'before\n')

    const snapshot = await captureWorkspaceSnapshot(repoPath)
    assert.ok(snapshot)
    assert.equal(snapshot.files['zz-existing.txt'], undefined)

    const unchangedDiff = await diffWorkspaceSnapshot(snapshot, repoPath)
    assert.equal(unchangedDiff.files.length, 0, 'an omitted pre-existing baseline is not itself a turn edit')

    await writeFile(path.join(repoPath, 'zz-existing.txt'), 'after\n')
    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, new Set(['zz-existing.txt']))

    assert.equal(diff.files.length, 1)
    assert.deepEqual(diff.files[0], {
      path: 'zz-existing.txt',
      kind: 'untracked',
      addedLines: 0,
      removedLines: 0,
      patch: '',
      patchOmittedReason: 'baseline-unavailable',
    })
  })

  it('keeps a touched filename when an omitted pre-existing untracked file is deleted', async () => {
    const repoPath = await createTempRepo()
    const relativePath = 'temporary-output.txt'
    const absolutePath = path.join(repoPath, relativePath)
    await writeFile(absolutePath, 'before\n')

    const snapshot = await captureWorkspaceSnapshot(repoPath)
    assert.ok(snapshot)
    assert.ok(snapshot.files[relativePath])

    // Model a baseline entry that was known to Git status but whose content
    // was omitted by the snapshot safety budget.
    delete snapshot.files[relativePath]
    await rm(absolutePath)

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, new Set([relativePath]))

    assert.deepEqual(diff.files, [{
      path: relativePath,
      kind: 'deleted',
      addedLines: 0,
      removedLines: 0,
      patch: '',
      patchOmittedReason: 'baseline-unavailable',
    }])
  })

  it('keeps every touched filename after the detailed diff file limit is reached', async () => {
    const repoPath = await createTempRepo()
    const snapshot = await captureWorkspaceSnapshot(repoPath)
    const touchedPaths = new Set<string>()

    await Promise.all(
      Array.from({ length: 3 }, async (_, index) => {
        const relativePath = `generated/file-${String(index).padStart(3, '0')}.txt`
        const absolutePath = path.join(repoPath, relativePath)
        await mkdir(path.dirname(absolutePath), { recursive: true })
        await writeFile(absolutePath, `value ${index}\n`)
        touchedPaths.add(relativePath)
      }),
    )

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, touchedPaths, { maxFiles: 2 })

    assert.equal(diff.files.length, 3)
    assert.equal(diff.files.filter((file) => file.patchOmittedReason === 'detail-file-limit').length, 1)
    assert.equal(diff.files.at(-1)?.path, 'generated/file-002.txt')
  })

  it('keeps filenames after the total fallback patch budget is exhausted', async () => {
    const repoPath = await createTempRepo()
    const snapshot = await captureWorkspaceSnapshot(repoPath)
    const touchedPaths = new Set<string>()

    await Promise.all(
      Array.from({ length: 3 }, async (_, index) => {
        const relativePath = `generated/large-${String(index).padStart(2, '0')}.txt`
        const absolutePath = path.join(repoPath, relativePath)
        await mkdir(path.dirname(absolutePath), { recursive: true })
        await writeFile(absolutePath, `${String.fromCharCode(65 + index).repeat(1024)}\n`)
        touchedPaths.add(relativePath)
      }),
    )

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, touchedPaths, {
      maxTotalBytes: 2_200,
    })

    assert.equal(diff.files.length, 3)
    assert.ok(diff.files.some((file) => file.patchOmittedReason === 'patch-budget'))
    assert.ok(diff.files.every((file) => file.path.startsWith('generated/large-')))
  })

  it('excludes external file changes when touchedPaths is provided', async () => {
    const repoPath = await createTempRepo()

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nexisting dirty line\n')

    const snapshot = await captureWorkspaceSnapshot(repoPath)

    // AI edits tracked.txt
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nexisting dirty line\nagent line\n')
    // External process creates an unrelated file
    await writeFile(path.join(repoPath, 'external-file.ts'), 'unrelated change\n')

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, new Set(['tracked.txt']))

    assert.equal(diff.files.length, 1, 'should only include AI-touched file, not external file')
    assert.equal(diff.files[0]?.path, 'tracked.txt')
    assert.match(diff.files[0]?.patch ?? '', /\+agent line/)
  })

  it('does not attribute workspace changes to an agent when no touched paths are known', async () => {
    const repoPath = await createTempRepo()

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\n')

    const snapshot = await captureWorkspaceSnapshot(repoPath)

    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nagent line\n')

    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, new Set())

    assert.equal(diff.files.length, 0)
  })

  // Claude reports Edit/Write tool inputs as absolute OS paths while git status
  // yields repo-relative posix paths. The fallback edits card silently matched
  // nothing for months because of that mismatch (真实事故: 7 次 Edit 全部丢失后
  // 兜底 diff 也返回空). These tests pin the cross-format matching.
  it('matches absolute touched paths against repo-relative git changes', async () => {
    const repoPath = await createTempRepo()

    await mkdir(path.join(repoPath, 'src', 'renderer'), { recursive: true })
    await writeFile(path.join(repoPath, 'src', 'renderer', 'app.js'), 'before\n')
    await runGit(repoPath, ['add', '.'])
    await runGit(repoPath, ['commit', '-m', 'add nested file'])

    const snapshot = await captureWorkspaceSnapshot(repoPath)

    await writeFile(path.join(repoPath, 'src', 'renderer', 'app.js'), 'before\nagent line\n')
    await writeFile(path.join(repoPath, 'external-file.ts'), 'unrelated change\n')

    const diff = await diffWorkspaceSnapshot(
      snapshot,
      repoPath,
      new Set([path.join(repoPath, 'src', 'renderer', 'app.js')]),
    )

    assert.equal(diff.files.length, 1, 'absolute touched path should match the relative git change')
    assert.equal(diff.files[0]?.path, 'src/renderer/app.js')
    assert.match(diff.files[0]?.patch ?? '', /\+agent line/)
  })

  it('matches touched paths regardless of separator style', async () => {
    const repoPath = await createTempRepo()

    await mkdir(path.join(repoPath, 'src'), { recursive: true })
    await writeFile(path.join(repoPath, 'src', 'index.ts'), 'export const a = 1\n')
    await runGit(repoPath, ['add', '.'])
    await runGit(repoPath, ['commit', '-m', 'add src file'])

    const snapshot = await captureWorkspaceSnapshot(repoPath)

    await writeFile(path.join(repoPath, 'src', 'index.ts'), 'export const a = 2\n')

    // Backslash-joined absolute form, as a Windows CLI would report it. On
    // posix this degenerates into the plain relative form exercised elsewhere,
    // so keep the assertion on the windows-shaped input win32-only.
    const touched =
      process.platform === 'win32'
        ? new Set([`${repoPath}\\src\\index.ts`.replaceAll('/', '\\')])
        : new Set([`${repoPath}/src/index.ts`])
    const diff = await diffWorkspaceSnapshot(snapshot, repoPath, touched)

    assert.equal(diff.files.length, 1)
    assert.equal(diff.files[0]?.path, 'src/index.ts')
  })

  it('returns last commit timestamps accepted by the shared Git status schema', async () => {
    const repoPath = await createTempRepo()

    const status = await inspectGitWorkspace(repoPath)

    assert.ok(status.lastCommit)
    assert.doesNotThrow(() => {
      gitStatusSchema.parse(status)
    })
  })

  it('stages a tracked file with a bounded number of Git processes', async () => {
    const repoPath = await createTempRepo()
    await writeFile(
      path.join(repoPath, 'package.json'),
      '{\n  "name": "stage-process-fixture",\n  "description": "Stage process fixture"\n}\n',
    )
    await runGit(repoPath, ['add', 'package.json'])
    await runGit(repoPath, ['commit', '-m', 'Add package description'])
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')

    const tracePath = path.join(repoPath, '.git', 'chill-vibe-stage-trace.json')
    const previousTracePath = process.env.GIT_TRACE2_EVENT
    process.env.GIT_TRACE2_EVENT = tracePath

    let staged
    try {
      staged = await setGitWorkspaceStage({
        workspacePath: repoPath,
        paths: ['tracked.txt'],
        staged: true,
      })
    } finally {
      if (previousTracePath === undefined) {
        delete process.env.GIT_TRACE2_EVENT
      } else {
        process.env.GIT_TRACE2_EVENT = previousTracePath
      }
    }

    const commandStarts = (await readFile(tracePath, 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { event?: string; argv?: string[] })
      .filter((event) => event.event === 'start' && Array.isArray(event.argv))

    assert.equal(staged.changes.find((change) => change.path === 'tracked.txt')?.staged, true)
    assert.equal(staged.lastCommit?.summary, 'Add package description')
    assert.equal(staged.description, 'Stage process fixture')
    assert.equal(
      commandStarts.length,
      4,
      `expected one repository lookup, one stage command, one status command, and one log command; saw ${commandStarts.length} Git processes`,
    )
  })

  it('stages and unstages an addition before the repository has its first commit', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-no-head-'))
    tempRoots.push(repoPath)
    await runGit(repoPath, ['init', '--initial-branch=main'])
    await writeFile(path.join(repoPath, 'first-draft.txt'), 'first draft\n')

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['first-draft.txt'],
      staged: true,
    })
    assert.equal(staged.lastCommit, null)
    assert.equal(staged.changes[0]?.path, 'first-draft.txt')
    assert.equal(staged.changes[0]?.staged, true)

    const unstaged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['first-draft.txt'],
      staged: false,
    })
    assert.equal(unstaged.lastCommit, null)
    assert.equal(unstaged.changes[0]?.path, 'first-draft.txt')
    assert.equal(unstaged.changes[0]?.kind, 'untracked')
    assert.equal(unstaged.changes[0]?.staged, false)
  })

  it('keeps staged checkboxes in sync with git index state until explicitly toggled again', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nwith change\n')

    const initial = await inspectGitWorkspace(repoPath)
    assert.equal(initial.changes[0]?.path, 'tracked.txt')
    assert.equal(initial.changes[0]?.staged, false)
    assert.equal(initial.summary.staged, 0)
    assert.equal(initial.summary.unstaged, 1)

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      staged: true,
    })
    assert.equal(staged.changes[0]?.staged, true)
    assert.equal(staged.summary.staged, 1)
    assert.equal(staged.summary.unstaged, 0)
    assert.equal(staged.changes[0]?.patch, undefined)
    assert.equal(staged.changes[0]?.addedLines, undefined)
    assert.equal(staged.changes[0]?.removedLines, undefined)

    const reloadedStaged = await inspectGitWorkspace(repoPath)
    assert.equal(reloadedStaged.changes[0]?.staged, true)
    assert.equal(reloadedStaged.summary.staged, 1)
    assert.match(reloadedStaged.changes[0]?.patch ?? '', /\+with change/)

    const unstaged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      staged: false,
    })
    assert.equal(unstaged.changes[0]?.staged, false)
    assert.equal(unstaged.summary.staged, 0)
    assert.equal(unstaged.summary.unstaged, 1)
    assert.equal(unstaged.changes[0]?.patch, undefined)
    assert.equal(unstaged.changes[0]?.addedLines, undefined)
    assert.equal(unstaged.changes[0]?.removedLines, undefined)

    const reloadedUnstaged = await inspectGitWorkspace(repoPath)
    assert.equal(reloadedUnstaged.changes[0]?.staged, false)
    assert.equal(reloadedUnstaged.summary.staged, 0)
    assert.equal(reloadedUnstaged.summary.unstaged, 1)

    const restaged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
      staged: true,
    })
    assert.equal(restaged.changes[0]?.staged, true)
    assert.equal(restaged.summary.staged, 1)
    assert.equal(restaged.summary.unstaged, 0)
  })

  it('round-trips untracked files whose paths contain spaces through stage and commit', async () => {
    const repoPath = await createTempRepo()
    const nestedDir = path.join(repoPath, 'itch-gd')
    await mkdir(nestedDir, { recursive: true })
    const spacedPath = 'itch-gd/itch-gd MOC.md'
    await writeFile(path.join(repoPath, spacedPath), '# MOC\n')

    const initial = await inspectGitWorkspace(repoPath)
    const change = initial.changes.find((entry) => entry.path === spacedPath)
    assert.ok(change, `expected unquoted change path ${spacedPath}, got ${JSON.stringify(initial.changes)}`)
    assert.equal(change.kind, 'untracked')

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: [spacedPath],
      staged: true,
    })
    assert.equal(staged.changes.find((entry) => entry.path === spacedPath)?.staged, true)

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: [spacedPath],
      summary: 'Add spaced MOC file',
      description: '',
    })
    assert.equal(commitResult.commit.summary, 'Add spaced MOC file')

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.equal(afterCommit.clean, true)
  })

  it('encodes a Windows-command-line-sized selected file set through NUL-delimited stdin', () => {
    const bulkPaths = Array.from(
      { length: 700 },
      (_, index) => `bulk-${String(index).padStart(4, '0')}-${'x'.repeat(48)}.txt`,
    )
    const encoded = encodeGitPathspecStdin(bulkPaths)

    assert.ok(encoded.byteLength > 32_767)
    assert.equal(encoded.at(-1), 0)
    assert.equal(encoded.toString('utf8').split('\0').filter(Boolean).length, bulkPaths.length)
  })

  it('stages and commits a representative selected file set through stdin pathspecs', async () => {
    const repoPath = await createTempRepo()
    const bulkPaths = Array.from(
      { length: 12 },
      (_, index) => `bulk-${String(index).padStart(4, '0')}-${'x'.repeat(48)}.txt`,
    )

    for (const relativePath of bulkPaths) {
      await writeFile(path.join(repoPath, relativePath), `bulk ${relativePath}\n`, 'utf8')
    }

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: bulkPaths,
      staged: true,
    })

    assert.equal(staged.summary.staged, bulkPaths.length)
    assert.equal(staged.summary.untracked, 0)
    assert.equal(staged.changes.length, bulkPaths.length)
    assert.ok(staged.changes.every((change) => change.staged))

    const unstaged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: bulkPaths,
      staged: false,
    })

    assert.equal(unstaged.summary.staged, 0)
    assert.equal(unstaged.summary.untracked, bulkPaths.length)

    const restaged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: bulkPaths,
      staged: true,
    })

    assert.equal(restaged.summary.staged, bulkPaths.length)
    assert.equal(restaged.summary.untracked, 0)

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: bulkPaths,
      summary: 'Add bulk files',
      description: '',
    })

    assert.equal(commitResult.commit.summary, 'Add bulk files')

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.equal(afterCommit.clean, true)
  })

  it('stages and commits files whose names contain non-ASCII (Chinese) characters', async () => {
    const repoPath = await createTempRepo()
    const chineseName = '大学笔记.md'
    await writeFile(path.join(repoPath, chineseName), '中文内容\n')

    const initial = await inspectGitWorkspace(repoPath)
    const change = initial.changes.find((entry) => entry.path === chineseName)
    assert.ok(change, `expected a change entry for ${chineseName}, got ${JSON.stringify(initial.changes)}`)

    const staged = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: [chineseName],
      staged: true,
    })
    const stagedChange = staged.changes.find((entry) => entry.path === chineseName)
    assert.equal(stagedChange?.staged, true)

    const commitResult = await commitGitWorkspace({
      workspacePath: repoPath,
      paths: [chineseName],
      summary: '新增中文文件',
      description: '',
    })
    assert.equal(commitResult.commit.summary, '新增中文文件')

    const afterCommit = await inspectGitWorkspace(repoPath)
    assert.equal(afterCommit.clean, true)
    assert.equal(afterCommit.changes.length, 0)
  })

  it('discards unstaged tracked modifications back to HEAD', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nlocal edit\n')

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
    })

    assert.equal(status.clean, true)
    const { readFile } = await import('node:fs/promises')
    assert.equal((await readFile(path.join(repoPath, 'tracked.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'base\n')
  })

  it('discards staged tracked modifications in both the index and the working tree', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\nstaged edit\n')
    await runGit(repoPath, ['add', 'tracked.txt'])

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
    })

    assert.equal(status.clean, true)
    const { readFile } = await import('node:fs/promises')
    assert.equal((await readFile(path.join(repoPath, 'tracked.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'base\n')
  })

  it('discards untracked files by deleting them from the working tree', async () => {
    const repoPath = await createTempRepo()
    await mkdir(path.join(repoPath, 'notes'), { recursive: true })
    await writeFile(path.join(repoPath, 'notes/new-file.md'), 'scratch\n')

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['notes/new-file.md'],
    })

    assert.equal(status.clean, true)
    const { stat } = await import('node:fs/promises')
    await assert.rejects(stat(path.join(repoPath, 'notes/new-file.md')))
  })

  it('discards staged additions by removing them from the index and deleting the file', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'brand-new.txt'), 'added\n')
    await runGit(repoPath, ['add', 'brand-new.txt'])

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['brand-new.txt'],
    })

    assert.equal(status.clean, true)
    const { stat } = await import('node:fs/promises')
    await assert.rejects(stat(path.join(repoPath, 'brand-new.txt')))
  })

  it('restores files that were deleted from the working tree', async () => {
    const repoPath = await createTempRepo()
    await rm(path.join(repoPath, 'tracked.txt'))

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
    })

    assert.equal(status.clean, true)
    const { readFile } = await import('node:fs/promises')
    assert.equal((await readFile(path.join(repoPath, 'tracked.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'base\n')
  })

  it('discards a staged rename by restoring the original path and deleting the new one', async () => {
    const repoPath = await createTempRepo()
    await runGit(repoPath, ['mv', 'tracked.txt', 'renamed.txt'])

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['renamed.txt'],
    })

    assert.equal(status.clean, true)
    const { readFile, stat } = await import('node:fs/promises')
    assert.equal((await readFile(path.join(repoPath, 'tracked.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'base\n')
    await assert.rejects(stat(path.join(repoPath, 'renamed.txt')))
  })

  it('commits a staged rename as one rename instead of leaving the old path staged', async () => {
    const repoPath = await createTempRepo()
    await runGit(repoPath, ['mv', 'tracked.txt', 'renamed.txt'])

    const beforeCommit = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
    const renameChange = beforeCommit.changes.find((change) => change.path === 'renamed.txt')
    assert.equal(renameChange?.stagedStatus, 'R')
    assert.equal(renameChange?.originalPath, 'tracked.txt')

    const result = await commitGitWorkspace({
      workspacePath: repoPath,
      summary: 'Rename tracked file',
      paths: ['renamed.txt'],
    })

    assert.deepEqual(await listHeadFiles(repoPath), ['renamed.txt'])
    assert.equal(
      result.status.clean,
      true,
      `expected a clean tree after committing the rename, saw ${JSON.stringify(
        result.status.changes.map((change) => [`${change.stagedStatus}${change.workingTreeStatus}`, change.path]),
      )}`,
    )
  })

  it('unstages both sides of a staged rename instead of only the new path', async () => {
    const repoPath = await createTempRepo()
    await runGit(repoPath, ['mv', 'tracked.txt', 'renamed.txt'])

    const status = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['renamed.txt'],
      staged: false,
    })

    const original = status.changes.find((change) => change.path === 'tracked.txt')
    assert.equal(original?.stagedStatus, ' ')
    assert.equal(original?.staged, false)
    assert.equal(original?.kind, 'deleted')

    const renamed = status.changes.find((change) => change.path === 'renamed.txt')
    assert.equal(renamed?.kind, 'untracked')
    assert.equal(
      status.summary.staged,
      0,
      `unstaging a rename must leave nothing in the index, saw ${JSON.stringify(
        status.changes.map((change) => [`${change.stagedStatus}${change.workingTreeStatus}`, change.path]),
      )}`,
    )
  })

  it('stages a modified rename target without feeding git add the vanished original path', async () => {
    const repoPath = await createTempRepo()
    // Keep the two sides similar enough for Git's 50% rename detection, so the
    // status entry really carries `stagedStatus: 'R'` plus `originalPath`.
    const body = Array.from({ length: 12 }, (_, index) => `line ${index}`).join('\n')
    await writeFile(path.join(repoPath, 'tracked.txt'), `${body}\n`)
    await runGit(repoPath, ['add', 'tracked.txt'])
    await runGit(repoPath, ['commit', '-m', 'Grow the tracked file'])
    await runGit(repoPath, ['mv', 'tracked.txt', 'renamed.txt'])
    await writeFile(path.join(repoPath, 'renamed.txt'), `${body}\nrenamed edit\n`)

    const status = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['renamed.txt'],
      staged: true,
    })

    const renamed = status.changes.find((change) => change.path === 'renamed.txt')
    assert.equal(renamed?.stagedStatus, 'R')
    assert.equal(renamed?.originalPath, 'tracked.txt')
    assert.equal(renamed?.workingTreeStatus, ' ')
    assert.equal(status.summary.unstaged, 0)
    assert.equal(status.changes.length, 1)
  })

  it('stages the rest of the batch when a Windows reserved-name file like nul is present', { skip: process.platform !== 'win32' }, async () => {
    const repoPath = await createTempRepo()
    await writeFile(`\\\\?\\${path.join(repoPath, 'nul')}`, 'stray redirect output\n')
    await writeFile(path.join(repoPath, 'real.txt'), 'real change\n')

    const status = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['nul', 'real.txt'],
      staged: true,
    })

    const real = status.changes.find((change) => change.path === 'real.txt')
    assert.equal(real?.stagedStatus, 'A')
  })

  it('stages the rest of the batch when a selected path is gitignored', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, '.gitignore'), 'gen/\n')
    await runGit(repoPath, ['add', '.gitignore'])
    await runGit(repoPath, ['commit', '-m', 'Ignore gen'])
    await mkdir(path.join(repoPath, 'gen'), { recursive: true })
    await writeFile(path.join(repoPath, 'gen', 'out.cs'), 'generated\n')
    await writeFile(path.join(repoPath, 'real.txt'), 'real change\n')

    const status = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['gen', 'real.txt'],
      staged: true,
    })

    const real = status.changes.find((change) => change.path === 'real.txt')
    assert.equal(real?.stagedStatus, 'A')
  })

  it('unstages a staged copy without touching the copy source', async () => {
    const repoPath = await createStagedCopyRepo()

    const status = await setGitWorkspaceStage({
      workspacePath: repoPath,
      paths: ['copy.txt'],
      staged: false,
    })

    const base = status.changes.find((change) => change.path === 'base.txt')
    assert.equal(
      base?.stagedStatus,
      'M',
      `unstaging a copy must leave the source staged, saw ${describeStatus(status)}`,
    )
    assert.equal(base?.staged, true)
    assert.equal(base?.workingTreeStatus, ' ')

    const copy = status.changes.find((change) => change.path === 'copy.txt')
    assert.equal(copy?.kind, 'untracked', `saw ${describeStatus(status)}`)
  })

  it('commits a staged copy without dragging the copy source into the commit', async () => {
    const repoPath = await createStagedCopyRepo()

    const result = await commitGitWorkspace({
      workspacePath: repoPath,
      summary: 'Add the copy only',
      paths: ['copy.txt'],
    })

    const committedFiles = (
      await runGit(repoPath, ['show', '--name-only', '--format=', result.commit.hash])
    )
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    assert.deepEqual(committedFiles, ['copy.txt'])

    const base = result.status.changes.find((change) => change.path === 'base.txt')
    assert.equal(
      base?.stagedStatus,
      'M',
      `the unchecked copy source must stay staged, saw ${describeStatus(result.status)}`,
    )
  })

  it('discards a staged copy by dropping only the copy target', async () => {
    const repoPath = await createStagedCopyRepo()

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['copy.txt'],
    })

    const { stat } = await import('node:fs/promises')
    await assert.rejects(stat(path.join(repoPath, 'copy.txt')))

    const base = status.changes.find((change) => change.path === 'base.txt')
    assert.equal(
      base?.stagedStatus,
      'M',
      `discarding a copy must not roll back the copy source, saw ${describeStatus(status)}`,
    )
    assert.match(
      (await readFile(path.join(repoPath, 'base.txt'), 'utf8')).replace(/\r\n/g, '\n'),
      /\nbase edit\n$/,
    )
  })

  it('unstages without running a second full working-tree status scan', async () => {
    const repoPath = await createTempRepo()
    await runGit(repoPath, ['mv', 'tracked.txt', 'renamed.txt'])

    const { result: status, commands } = await recordGitCommands(async () =>
      await setGitWorkspaceStage({
        workspacePath: repoPath,
        paths: ['renamed.txt'],
        staged: false,
      }),
    )

    // The rename must still be unstaged on both sides — the cheaper index-only
    // lookup may not regress the pairing this call depends on.
    assert.equal(status.summary.staged, 0, `saw ${describeStatus(status)}`)
    assert.equal(status.changes.find((change) => change.path === 'renamed.txt')?.kind, 'untracked')

    const statusScans = commands.filter((command) => /(^|\s)status(\s|$)/.test(command))
    assert.equal(
      statusScans.length,
      1,
      `unstaging should scan the working tree only once (for the returned status), saw ${JSON.stringify(commands)}`,
    )
  })

  it('returns a full commit diff but truncates and labels one that exceeds the byte budget', async () => {
    const repoPath = await createTempRepo()
    const body = Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n')
    await writeFile(path.join(repoPath, 'long.txt'), `${body}\n`)
    await runGit(repoPath, ['add', 'long.txt'])
    await runGit(repoPath, ['commit', '-m', 'Add a long file'])

    const log = await fetchGitLog({ workspacePath: repoPath, limit: 1 })
    const hash = log.commits[0]?.hash ?? ''
    assert.ok(hash.length > 0)

    const full = await fetchCommitDiff(repoPath, hash)
    assert.match(full, /diff --git/)
    assert.match(full, /\+line 79/)
    assert.doesNotMatch(full, /truncated/i)

    const truncated = await fetchCommitDiff(repoPath, hash, { maxPatchBytes: 256 })
    assert.match(truncated, /diff --git/)
    assert.match(truncated, /\+line 0/)
    assert.doesNotMatch(truncated, /\+line 79/)
    assert.match(truncated, /truncated/i)
    assert.ok(
      Buffer.byteLength(truncated) < Buffer.byteLength(full),
      `truncated diff (${Buffer.byteLength(truncated)} bytes) must be smaller than the full diff (${Buffer.byteLength(full)} bytes)`,
    )
  })

  it('discards only the requested paths and leaves other changes untouched', async () => {
    const repoPath = await createTempRepo()
    await writeFile(path.join(repoPath, 'tracked.txt'), 'base\ndiscard me\n')
    await writeFile(path.join(repoPath, 'keep.md'), 'keep this draft\n')

    const status = await discardGitWorkspaceChanges({
      workspacePath: repoPath,
      paths: ['tracked.txt'],
    })

    assert.deepEqual(
      status.changes.map((change) => [change.path, change.kind]),
      [['keep.md', 'untracked']],
    )
    const { readFile } = await import('node:fs/promises')
    assert.equal(await readFile(path.join(repoPath, 'keep.md'), 'utf8'), 'keep this draft\n')
  })
})

// 症状（2026-09-11 用户报「Git 卡不能同步本地提交到远端」）：远端是刚建好的空 Gitea 仓库，
// 本地已配好 tracking（`## main...origin/main [gone]`），点「同步」永远停在 pull 报错
// "no such ref was fetched"，push 一步永远到不了；卡片也不显示任何 ↑ 待推送计数。
// 这里用真实的空 bare 远端复现，而不是 mock：`[gone]` 的解析、fetch 后 ref 是否存在、
// push 能否建出远端分支，三者都是 git 本身的行为，mock 只会证明我们相信的东西。
describe('git sync with a tracking branch that is missing on the remote', () => {
  const createRepoWithMissingUpstream = async () => {
    const repoPath = await createTempRepo()
    const remotePath = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-bare-'))
    tempRoots.push(remotePath)
    await runGit(remotePath, ['init', '--bare', '--initial-branch=main'])

    await runGit(repoPath, ['remote', 'add', 'origin', remotePath])
    // 与用户现场一致：tracking 已配置，但远端从未收到过任何分支。
    await runGit(repoPath, ['config', 'branch.main.remote', 'origin'])
    await runGit(repoPath, ['config', 'branch.main.merge', 'refs/heads/main'])

    await writeFile(path.join(repoPath, 'second.txt'), 'second\n')
    await runGit(repoPath, ['add', 'second.txt'])
    await runGit(repoPath, ['commit', '-m', 'Second commit'])

    return { repoPath, remotePath }
  }

  it('reports the tracking branch as gone and counts every local commit as unpushed', async () => {
    const { repoPath } = await createRepoWithMissingUpstream()

    const status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })

    assert.equal(status.upstream, 'origin/main')
    assert.equal(status.upstreamGone, true)
    // 远端没有这条分支时 git 不会给 ahead 计数，但对用户来说本地的每一个提交都还没推上去。
    assert.equal(status.ahead, 2)
    assert.equal(status.behind, 0)
  })

  it('pull skips the merge instead of failing when the remote has no such branch yet', async () => {
    const { repoPath } = await createRepoWithMissingUpstream()
    const headBefore = (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim()

    const result = await pullGitWorkspace(repoPath)

    assert.equal(result.blockedFiles, undefined)
    assert.equal(result.status.upstreamGone, true)
    assert.match(result.message ?? '', /origin\/main/)
    assert.equal((await runGit(repoPath, ['rev-parse', 'HEAD'])).trim(), headBefore)
  })

  it('pull then push publishes the branch and clears the gone state', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()

    await pullGitWorkspace(repoPath)
    const pushed = await pushGitWorkspace(repoPath)

    const localHead = (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim()
    const remoteHead = (await runGit(remotePath, ['rev-parse', 'main'])).trim()
    assert.equal(remoteHead, localHead)
    assert.equal(pushed.status.upstream, 'origin/main')
    assert.ok(!pushed.status.upstreamGone)
    assert.equal(pushed.status.ahead, 0)
  })

  it('a tracking branch that still exists on the remote is not reported as gone', async () => {
    const { repoPath } = await createRepoWithMissingUpstream()
    await runGit(repoPath, ['push', '-u', 'origin', 'main'])
    await writeFile(path.join(repoPath, 'third.txt'), 'third\n')
    await runGit(repoPath, ['add', 'third.txt'])
    await runGit(repoPath, ['commit', '-m', 'Third commit'])

    const status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })

    assert.equal(status.upstream, 'origin/main')
    assert.ok(!status.upstreamGone)
    assert.equal(status.ahead, 1)
  })

  it('pull recovers when the remote branch was deleted out-of-band and the local tracking ref is stale', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()
    await runGit(repoPath, ['push', '-u', 'origin', 'main'])
    // 别人在服务器上删掉了这条分支；本地 refs/remotes/origin/main 还留着，status 看不到 [gone]，
    // 直接 `git pull` 同样死在 "no such ref was fetched"（2026-09-11 实测 git 2.51）。
    await runGit(remotePath, ['update-ref', '-d', 'refs/heads/main'])
    const before = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
    assert.ok(!before.upstreamGone)

    const result = await pullGitWorkspace(repoPath)

    assert.equal(result.blockedFiles, undefined)
    assert.equal(result.status.upstreamGone, true)
    const pushed = await pushGitWorkspace(repoPath)
    assert.ok(!pushed.status.upstreamGone)
    assert.equal(
      (await runGit(remotePath, ['rev-parse', 'main'])).trim(),
      (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim(),
    )
  })

  it('push publishes the gone branch with an explicit refspec regardless of push.default', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()
    // push.default=nothing / matching 下裸 `git push` 建不出远端分支（2026-09-11 实测 git 2.51）。
    await runGit(repoPath, ['config', 'push.default', 'nothing'])

    await pullGitWorkspace(repoPath)
    const pushed = await pushGitWorkspace(repoPath)

    assert.equal(
      (await runGit(remotePath, ['rev-parse', 'main'])).trim(),
      (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim(),
    )
    assert.ok(!pushed.status.upstreamGone)
  })

  it('counts only commits missing from the remote as ahead when the tracking branch is gone', async () => {
    const { repoPath } = await createRepoWithMissingUpstream()
    // 提交都已经在远端的另一条分支上，只是 main 本身还没建：ahead 不该把整段历史都算成待推送。
    await runGit(repoPath, ['push', 'origin', 'main:keep'])

    let status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
    assert.equal(status.upstreamGone, true)
    assert.equal(status.ahead, 0)

    await writeFile(path.join(repoPath, 'fourth.txt'), 'fourth\n')
    await runGit(repoPath, ['add', 'fourth.txt'])
    await runGit(repoPath, ['commit', '-m', 'Fourth commit'])
    status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })
    assert.equal(status.ahead, 1)
  })

  it('does not treat a failed fetch as a missing remote branch', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()
    await runGit(repoPath, ['remote', 'set-url', 'origin', path.join(remotePath, 'unavailable')])

    await assert.rejects(pullGitWorkspace(repoPath), /repository|remote/i)
  })

  it('publishes to the configured remote and differently named branch with matching push mode', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()
    await runGit(repoPath, ['remote', 'rename', 'origin', 'team/server'])
    await runGit(repoPath, ['config', 'branch.main.merge', 'refs/heads/published'])
    await runGit(repoPath, ['config', 'push.default', 'matching'])

    await pullGitWorkspace(repoPath)
    const pushed = await pushGitWorkspace(repoPath)

    assert.equal(pushed.status.upstream, 'team/server/published')
    assert.ok(!pushed.status.upstreamGone)
    assert.equal(
      (await runGit(remotePath, ['rev-parse', 'published'])).trim(),
      (await runGit(repoPath, ['rev-parse', 'HEAD'])).trim(),
    )
    assert.equal((await runGit(remotePath, ['branch', '--list', 'main'])).trim(), '')
  })

  it('does not subtract commits that only exist on another remote', async () => {
    const { repoPath } = await createRepoWithMissingUpstream()
    const otherRemotePath = await mkdtemp(path.join(tmpdir(), 'chill-vibe-git-other-'))
    tempRoots.push(otherRemotePath)
    await runGit(otherRemotePath, ['init', '--bare', '--initial-branch=main'])
    await runGit(repoPath, ['remote', 'add', 'backup', otherRemotePath])
    await runGit(repoPath, ['push', 'backup', 'main'])

    const status = await inspectGitWorkspace(repoPath, { includeChangePreviews: false })

    assert.equal(status.upstreamGone, true)
    assert.equal(status.ahead, 2)
  })

  it('keeps an existing remote branch protected from a non-fast-forward push', async () => {
    const { repoPath, remotePath } = await createRepoWithMissingUpstream()
    await runGit(repoPath, ['push', '-u', 'origin', 'main'])
    const remoteHead = (await runGit(remotePath, ['rev-parse', 'main'])).trim()
    await runGit(repoPath, ['reset', '--hard', 'HEAD~1'])
    await writeFile(path.join(repoPath, 'diverged.txt'), 'diverged\n')
    await runGit(repoPath, ['add', 'diverged.txt'])
    await runGit(repoPath, ['commit', '-m', 'Diverged commit'])

    await assert.rejects(pushGitWorkspace(repoPath), /rejected|fast-forward/i)
    assert.equal((await runGit(remotePath, ['rev-parse', 'main'])).trim(), remoteHead)
  })
})

describe('windows reserved device names', () => {
  it('flags nul/con style paths so they never reach git add', () => {
    const expected = process.platform === 'win32'
    assert.equal(isWindowsReservedPath('nul'), expected)
    assert.equal(isWindowsReservedPath('sub/NUL.txt'), expected)
    assert.equal(isWindowsReservedPath('null.ts'), false)
    assert.equal(isWindowsReservedPath('src/console.ts'), false)
  })
})
