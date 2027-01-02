export const getBacktickRunEnd = (line: string, start: number) => {
  let end = start
  while (line[end] === '`') {
    end += 1
  }
  return end
}

const transformMarkdownLineOutsideInlineCode = (
  line: string,
  transformSegment: (segment: string) => string,
) => {
  let nextLine = ''
  let cursor = 0

  while (cursor < line.length) {
    const openerStart = line.indexOf('`', cursor)
    if (openerStart < 0) {
      nextLine += transformSegment(line.slice(cursor))
      break
    }

    const openerEnd = getBacktickRunEnd(line, openerStart)
    const openerLength = openerEnd - openerStart
    let searchFrom = openerEnd
    let closerEnd = -1

    while (searchFrom < line.length) {
      const candidateStart = line.indexOf('`', searchFrom)
      if (candidateStart < 0) {
        break
      }

      const candidateEnd = getBacktickRunEnd(line, candidateStart)
      if (candidateEnd - candidateStart === openerLength) {
        closerEnd = candidateEnd
        break
      }
      searchFrom = candidateEnd
    }

    nextLine += transformSegment(line.slice(cursor, openerStart))
    if (closerEnd < 0) {
      nextLine += line.slice(openerStart)
      break
    }

    nextLine += line.slice(openerStart, closerEnd)
    cursor = closerEnd
  }

  return nextLine
}

export const transformMarkdownOutsideCode = (
  content: string,
  transformSegment: (segment: string) => string,
) => {
  const lines = content.split('\n')
  let fenceOpen = false
  let fenceMarker = '```'

  return lines
    .map((line) => {
      const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/)
      if (fenceMatch) {
        const marker = fenceMatch[1]!
        if (!fenceOpen) {
          fenceOpen = true
          fenceMarker = marker
        } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
          fenceOpen = false
        }
        return line
      }

      if (fenceOpen) {
        return line
      }

      return line.includes('`')
        ? transformMarkdownLineOutsideInlineCode(line, transformSegment)
        : transformSegment(line)
    })
    .join('\n')
}

// CommonMark treats backslashes in link destinations as escapes and silently
// drops them from Windows file links and image references. Rewrite Windows-style
// destinations to forward slashes before parsing; path.win32 resolution in the
// main process accepts both separators.
const MARKDOWN_REFERENCE_LINK_PREFIX_PATTERN = /^(\s{0,3}\[[^\]\n]+\]:\s*)/
const windowsDrive = /^\/?[a-z]:[\\/]/i

const encodeWindowsPath = (path: string) => {
  const encoded = path.replaceAll(' ', '%20')
  const hash = encoded.search(/[?#]/)
  if (hash < 0 || encoded[hash] !== '#') return encoded

  // A raw Windows filename may contain '#'. Preserve anchors after an existing
  // extension (including non-pages) and never look for a page in the query.
  const before = encoded.slice(0, hash)
  if (before.slice(before.lastIndexOf('/') + 1).includes('.')) return encoded
  const page = /\.html?(?=[?#]|$)/i.exec(encoded.split('?', 1)[0]!)
  if (!page) return encoded
  return encoded.slice(0, page.index).replaceAll('#', '%23') + encoded.slice(page.index)
}

const normalizeWindowsLinkDestination = (destination: string) => {
  const isAngleWrapped = destination.startsWith('<') && destination.endsWith('>')
  const pathValue = isAngleWrapped ? destination.slice(1, -1) : destination

  const isDrive = windowsDrive.test(pathValue)
  if (!isDrive && (!pathValue.includes('\\') || /^(?:[#?]|[a-z][a-z\d+.-]*:)/i.test(pathValue))) {
    return destination
  }

  const path = pathValue.replaceAll('\\', '/')
  const normalizedPath = isDrive ? encodeWindowsPath(path) : path
  return isAngleWrapped ? `<${normalizedPath}>` : normalizedPath
}

type MarkdownDestination = {
  destinationEnd: number
  closingParenIndex: number
}

const findLineClosingParen = (segment: string, searchFrom: number) => {
  const closingParenIndex = segment.indexOf(')', searchFrom)
  const newlineIndex = segment.indexOf('\n', searchFrom)
  return closingParenIndex >= 0 && (newlineIndex < 0 || closingParenIndex < newlineIndex)
    ? closingParenIndex
    : -1
}

const findMarkdownDestination = (
  segment: string,
  destinationStart: number,
  kind: 'inline' | 'reference',
): MarkdownDestination | null => {
  const reference = kind === 'reference'
  if (segment[destinationStart] === '<') {
    const angleEnd = segment.indexOf('>', destinationStart + 1)
    if (angleEnd < 0 || segment.slice(destinationStart, angleEnd).includes('\n')) {
      return null
    }
    if (reference) return { destinationEnd: angleEnd + 1, closingParenIndex: -1 }
    const closingParenIndex = findLineClosingParen(segment, angleEnd + 1)
    return closingParenIndex < 0
      ? null
      : { destinationEnd: angleEnd + 1, closingParenIndex }
  }

  const isDrive = windowsDrive.test(segment.slice(destinationStart, destinationStart + 4))
  let nestedParenDepth = 0
  // "(2)" in "report (2).html" belongs to the path. Only a trailing group
  // separated by whitespace can be a Markdown title, as in "report.html (2)".
  let possibleTitle = -1
  const endAt = (index: number) => {
    if (possibleTitle >= 0) index = possibleTitle
    while (index > destinationStart && segment[index - 1] === ' ') index--
    return index
  }
  for (let index = destinationStart; index < segment.length; index += 1) {
    const char = segment[index]!
    if (char === '\n') {
      return null
    }
    if (isDrive && nestedParenDepth === 0 && char !== ' ' && char !== ')') {
      possibleTitle = char === '(' && segment[index - 1] === ' ' ? index - 1 : -1
    }
    if (char === '(') {
      nestedParenDepth += 1
      continue
    }
    if (char === ')') {
      if (nestedParenDepth === 0) {
        return { destinationEnd: endAt(index), closingParenIndex: index }
      }
      nestedParenDepth -= 1
      continue
    }
    if (/\s/u.test(char) && nestedParenDepth === 0) {
      if (isDrive && char === ' ' && segment[index + 1] !== '"' && segment[index + 1] !== "'") continue
      if (reference) return { destinationEnd: endAt(index), closingParenIndex: -1 }
      const closingParenIndex = findLineClosingParen(segment, index)
      return closingParenIndex < 0
        ? null
        : { destinationEnd: endAt(index), closingParenIndex }
    }
  }

  return reference ? { destinationEnd: endAt(segment.length), closingParenIndex: -1 } : null
}

const normalizeWindowsLinkPathsInSegment = (segment: string) => {
  let normalized = ''
  let copiedThrough = 0
  let searchFrom = 0

  // 症状：流式输出一个尚未闭合的长 Windows Markdown 路径时，renderer 会整窗卡死。
  // 根因（2026-08-01 两份 native dump）：旧嵌套量词正则进入 V8 RegExp 指数回溯。
  // 不再微调正则；按字符线性找边界，见 Known Pitfall #234。
  while (searchFrom < segment.length) {
    const labelEnd = segment.indexOf('](', searchFrom)
    if (labelEnd < 0) {
      break
    }
    const labelStart = segment.lastIndexOf('[', labelEnd)
    if (labelStart < 0 || segment.indexOf(']', labelStart) !== labelEnd) {
      searchFrom = labelEnd + 2
      continue
    }

    let destinationStart = labelEnd + 2
    while (destinationStart < segment.length && /\s/u.test(segment[destinationStart]!)) {
      destinationStart += 1
    }
    const parsed = findMarkdownDestination(segment, destinationStart, 'inline')
    if (!parsed) {
      searchFrom = labelEnd + 2
      continue
    }

    const destination = segment.slice(destinationStart, parsed.destinationEnd)
    const nextDestination = normalizeWindowsLinkDestination(destination)
    if (nextDestination !== destination) {
      normalized += segment.slice(copiedThrough, destinationStart)
      normalized += nextDestination
      copiedThrough = parsed.destinationEnd
    }
    searchFrom = parsed.closingParenIndex + 1
  }

  normalized += segment.slice(copiedThrough)

  const referenceMatch = normalized.match(MARKDOWN_REFERENCE_LINK_PREFIX_PATTERN)
  if (!referenceMatch) {
    return normalized
  }
  const destinationStart = referenceMatch[0].length
  const parsed = findMarkdownDestination(normalized, destinationStart, 'reference')
  if (!parsed) {
    return normalized
  }
  const { destinationEnd } = parsed
  const destination = normalized.slice(destinationStart, destinationEnd)
  const nextDestination = normalizeWindowsLinkDestination(destination)
  return nextDestination === destination
    ? normalized
    : `${normalized.slice(0, destinationStart)}${nextDestination}${normalized.slice(destinationEnd)}`
}

export const normalizeWindowsLinkPaths = (content: string) =>
  content.includes('\\') || /\][(:][ \t]*<?\/?[a-z]:\//i.test(content)
    ? transformMarkdownOutsideCode(content, normalizeWindowsLinkPathsInSegment)
    : content

export const needsLiteralMarkdownLine = (line: string) => {
  if (line.length < 64) return false
  if (/^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]))){64}/.test(line)) return true
  if (/(?:\*{128}|_{128})/.test(line) && !/^\s*(?:\*+|_+)\s*$/.test(line)) return true
  if (!line.includes('](')) return false
  let depth = 0
  for (const token of line.matchAll(/\]\(|\)/g)) {
    if (token[0] === ')') depth = Math.max(0, depth - 1)
    else if (++depth > 64) return true
  }
  return false
}
