import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  detectAttackPatterns,
  formatAttackPatternReason,
} from './attack-pattern-rules.js'
import {
  evaluateMemoryBudget,
  isHeavyShellCommand,
  probeSystemMemory,
  readMemoryBudgetFromEnv,
} from './memory-budget-guard.js'

// Gemini CLI 的工具名：run_shell_command / write_file / replace（2026-11-20 补，否则 Gemini 卡整个绕过防护）。
// Claude Code 在 Windows 上另有原生 PowerShell 工具（CLI 2.1.322 默认启用），2026-11-27 前钩子 matcher
// 与这里都不认它，Claude 卡改用 PowerShell 工具就整个绕过防护（与上面 Gemini 同根因）。
const shellToolPattern = /^(?:Bash|PowerShell|shell|shell_command|exec_command|write_stdin|run_shell_command)$/i
const directWriteToolPattern = /^(?:apply_patch|Edit|Write|NotebookEdit|write_file|replace)$/i
// 症状：PowerShell 的 `[IO.Directory]::Delete(<目录>, $true)` 被判为非破坏性放行（2026-11-20 审查）。
// 根因：旧正则只认 C# 的 `Directory.Delete(x, true)`，PowerShell 静态调用用 `]::` 且布尔是 `$true`。
//   DirectoryInfo 的 `.Delete($true)` 目标是运行时对象，执行前无法确认，一律按无法确认目标拦截。
// PowerShell 方法名不分大小写但布尔必须写 `$true`；C# 写 `.Delete(true)` 区分大小写——
// 不放宽成 /i 的 `true`，否则 JS 的 `set.delete(true)` 也会被误拦。
const dotnetDirectoryInfoRecursiveDeletePattern = {
  test: (command) =>
    /\.delete\s*\(\s*\$true\s*\)/i.test(command) || /\.Delete\s*\(\s*true\s*\)/.test(command),
}
const powershellHomeAssignmentPattern = /\$home\s*=/i
const automaticTemporaryCleanupPattern = /\b(?:tempfile\.)?TemporaryDirectory\s*\(/i
const bindMountPattern = /\b(?:mount_bind\s*\(|mount\s+(?:--bind\b|-o\s+bind\b)|bind[-_ ]mount)\b/i
const unresolvedVariablePattern = /(?:\$\(|\$\{[^}\r\n]+\}|\$(?:env:)?[A-Za-z_][\w:]*|%[^%\r\n]+%|@\s*\()/i
const runtimeExpansionPattern = /[`]|^~[^\\/]/
const wildcardPattern = /[*?\[\]]/
const shellWriteCommandNamePattern = /(?:^|[;&|]\s*)(?:Set-Content|Add-Content|Out-File|New-Item|Copy-Item|Move-Item|Rename-Item|Remove-Item|touch|mkdir|md|cp|mv|copy|move|install|tee|del|rmdir)\b/i

const hasUnquotedRedirection = (segment) => {
  let quote = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '>') {
      return true
    }
  }
  return false
}

const isShellWriteCommand = (segment) =>
  shellWriteCommandNamePattern.test(segment) || hasUnquotedRedirection(segment)

const normalizeCommand = (value) => {
  if (typeof value === 'string') {
    return value.trim()
  }

  if (Array.isArray(value)) {
    return value.filter((entry) => typeof entry === 'string').join(' ').trim()
  }

  return ''
}

const stripOuterQuotes = (value) => {
  const trimmed = value.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('"') && trimmed.endsWith('"')))
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

const tokenize = (value) => {
  const tokens = []
  const pattern = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s]+/g
  for (const match of value.matchAll(pattern)) {
    tokens.push(stripOuterQuotes(match[0]))
  }
  return tokens
}

// 症状：`Remove-Item -LiteralPath <工作区>\tmp,<项目外目录> -Recurse` 被判为工作区内删除放行，
//   PowerShell 实际把逗号列表当 string[]，两个路径都删（2026-11-20 审查）。
// 根因：旧 tokenize 只按空白切词，逗号列表被当成一个路径，pathContains 算出的相对路径
//   逗号后那一截不是绝对路径于是判为工作区内。这里把引号外的逗号当数组分隔符，
//   一个参数的每个值都要单独过检查；不要改回「一出现逗号就整体当一个字符串」。
const parseArgumentTokens = (value) => {
  const tokens = []
  let i = 0
  const len = value.length
  while (i < len) {
    while (i < len && /\s/.test(value[i])) {
      i += 1
    }
    if (i >= len) {
      break
    }
    if (value[i] === ',') {
      tokens.push({ comma: true, start: i })
      i += 1
      continue
    }
    const start = i
    let text = ''
    let hadQuote = false
    while (i < len && !/\s/.test(value[i]) && value[i] !== ',') {
      const ch = value[i]
      if (ch === "'") {
        hadQuote = true
        i += 1
        while (i < len) {
          if (value[i] === "'") {
            if (value[i + 1] === "'") {
              text += "'"
              i += 2
              continue
            }
            i += 1
            break
          }
          text += value[i]
          i += 1
        }
        continue
      }
      if (ch === '"') {
        hadQuote = true
        i += 1
        while (i < len) {
          if (value[i] === '`' && i + 1 < len && (value[i + 1] === '"' || value[i + 1] === '`')) {
            text += value[i + 1]
            i += 2
            continue
          }
          if (value[i] === '\\' && i + 1 < len && (value[i + 1] === '"' || value[i + 1] === '\\')) {
            text += value[i + 1]
            i += 2
            continue
          }
          if (value[i] === '$' && value[i + 1] === '(') {
            let depth = 1
            let j = i + 2
            let subQuote = null
            while (j < len && depth > 0) {
              const c = value[j]
              if (subQuote) {
                if (c === '\\' && subQuote === '"') {
                  j += 2
                  continue
                }
                if (c === subQuote) subQuote = null
              } else if (c === '"' || c === "'") {
                subQuote = c
              } else if (c === '(') {
                depth += 1
              } else if (c === ')') {
                depth -= 1
              }
              j += 1
            }
            text += value.slice(i, j)
            i = j
            continue
          }
          if (value[i] === '"') {
            i += 1
            break
          }
          text += value[i]
          i += 1
        }
        continue
      }
      if (((ch === '$' || ch === '@') && value[i + 1] === '(') || (ch === '(' && text === '')) {
        let depth = 1
        let j = ch === '(' ? i + 1 : i + 2
        let subQuote = null
        while (j < len && depth > 0) {
          const c = value[j]
          if (subQuote) {
            if (c === '\\' && subQuote === '"') {
              j += 2
              continue
            }
            if (c === subQuote) subQuote = null
          } else if (c === '"' || c === "'") {
            subQuote = c
          } else if (c === '(') {
            depth += 1
          } else if (c === ')') {
            depth -= 1
          }
          j += 1
        }
        text += value.slice(i, j)
        i = j
        continue
      }
      text += ch
      i += 1
    }
    tokens.push({ comma: false, quoted: hadQuote, text, start })
  }
  return tokens
}

// 把 token 合成 PowerShell 风格的参数组：逗号相连的值属于同一组；`-Name:value` 把 value 挂在参数自身上，
// 避免 `-Confirm:$false` 把 `$false` 当成位置删除目标。
const parseArgumentGroups = (value) => {
  const groups = []
  let joinNext = false
  let endOfOptions = false
  for (const token of parseArgumentTokens(value)) {
    if (token.comma) {
      joinNext = groups.length > 0 && !groups.at(-1).parameter
      continue
    }
    if (!token.text && !token.quoted) {
      continue
    }
    if (!token.quoted && !endOfOptions && token.text === '--') {
      endOfOptions = true
      joinNext = false
      continue
    }
    if (!token.quoted && !endOfOptions && /^-/.test(token.text) && !joinNext) {
      const colon = token.text.match(/^(-[^:]+):(.*)$/)
      if (colon) {
        groups.push({
          parameter: true,
          name: colon[1],
          values: [colon[1]],
          inlineValue: colon[2],
          start: token.start,
        })
      } else {
        groups.push({
          parameter: true,
          name: token.text,
          values: [token.text],
          inlineValue: null,
          start: token.start,
        })
      }
      joinNext = false
      continue
    }
    if (joinNext) {
      groups.at(-1).values.push(token.text)
    } else {
      groups.push({ parameter: false, values: [token.text], start: token.start })
    }
    joinNext = false
  }
  return groups
}

const findNamedArgumentValues = (groups, names) => {
  const normalizedNames = new Set(names.map((name) => name.toLowerCase()))
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]
    if (!group.parameter) {
      continue
    }
    const paramName = (group.name ?? group.values[0]).toLowerCase()
    if (!normalizedNames.has(paramName)) {
      continue
    }
    if (group.inlineValue !== null && group.inlineValue !== undefined && group.inlineValue !== '') {
      return [stripOuterQuotes(group.inlineValue)]
    }
    if (index + 1 < groups.length && !groups[index + 1].parameter) {
      return groups[index + 1].values
    }
  }
  return null
}

const powershellPathParameterNames = ['-LiteralPath', '-Path', '-PSPath', '-LP']
const powershellRemoveItemValueParameters = new Set([
  '-literalpath', '-path', '-pspath', '-lp',
  '-filter', '-include', '-exclude', '-stream', '-credential',
  '-erroraction', '-ea', '-warningaction', '-wa', '-informationaction', '-ia',
  '-progressaction', '-errorvariable', '-ev', '-warningvariable', '-wv',
  '-informationvariable', '-iv', '-outvariable', '-ov', '-outbuffer', '-ob',
  '-pipelinevariable', '-pv',
])

const collectPositionalGroups = (groups, valueTakingParameters = new Set()) => {
  const positional = []
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]
    if (group.parameter) {
      const paramName = (group.name ?? group.values[0]).toLowerCase()
      if (
        (group.inlineValue === null || group.inlineValue === undefined) &&
        valueTakingParameters.has(paramName) &&
        index + 1 < groups.length &&
        !groups[index + 1].parameter
      ) {
        index += 1
      }
      continue
    }
    positional.push(group)
  }
  return positional
}

const extractRmTargets = (command) => {
  const targets = []
  const pattern = /(?:^|[;&|]\s*)rm\s+([^\r\n;&|]+)/gi
  for (const match of command.matchAll(pattern)) {
    const groups = parseArgumentGroups(match[1])
    const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
    if (explicit) {
      targets.push(...explicit)
      continue
    }
    for (const group of collectPositionalGroups(groups, powershellRemoveItemValueParameters)) {
      targets.push(...group.values)
    }
  }
  return targets
}

const extractPowerShellTargets = (command) => {
  const targets = []
  const pattern = /(?:^|[;&|{}]\s*)(?:Remove-Item|ri)\s+([^;\r\n}]+)/gi
  for (const match of command.matchAll(pattern)) {
    const groups = parseArgumentGroups(match[1])
    const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
    if (explicit) {
      targets.push(...explicit)
      continue
    }

    const positional = collectPositionalGroups(groups, powershellRemoveItemValueParameters)[0]
    if (positional) {
      targets.push(...positional.values)
    }
  }
  return targets
}

const extractCmdTargets = (command) => {
  const targets = []
  const pattern = /(?:^|[;&|]\s*)(?:rmdir|rd|del|erase)\s+([^\r\n;&|]+)/gi
  for (const match of command.matchAll(pattern)) {
    for (const group of parseArgumentGroups(match[1])) {
      if (!group.parameter) {
        targets.push(...group.values.filter((value) => !/^\/[a-z]+$/i.test(value)))
      }
    }
  }
  return targets
}

// 把源码字符串里的字符串字面量与单行注释遮罩成等长空格（仅在查找函数调用名位置时使用），
// 避免 `sed -i 's#fs.rmSync(OUT, ...)##'`, `python - <<'EOF' s.replace("fs.rmSync(...)")`
// 或 JS/Python 注释里的示例文本被误当成真正执行的递归删除调用（2026-12-06 全量历史审计）。
const maskScriptStringsAndComments = (source) => {
  const chars = source.split('')
  let i = 0
  const len = source.length
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (chars[k] !== '\n' && chars[k] !== '\r') {
        chars[k] = ' '
      }
    }
  }
  while (i < len) {
    const ch = source[i]
    // Python triple-quoted strings
    if ((ch === '"' || ch === "'") && source[i + 1] === ch && source[i + 2] === ch) {
      const delim = ch + ch + ch
      let j = i + 3
      while (j < len) {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source.slice(j, j + 3) === delim) {
          j += 3
          break
        }
        j += 1
      }
      blank(i + 3, Math.max(i + 3, j - 3))
      i = j
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1
      while (j < len) {
        if (source[j] === '\\' && ch !== "'") {
          j += 2
          continue
        }
        if (source[j] === '`' && ch === '"' && j + 1 < len) {
          j += 2
          continue
        }
        if (source[j] === ch) {
          j += 1
          break
        }
        if (source[j] === '\n' && ch !== '`') {
          break
        }
        j += 1
      }
      blank(i + 1, Math.max(i + 1, j - 1))
      i = j
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i)
      const end = nl === -1 ? len : nl
      blank(i, end)
      i = end
      continue
    }
    if (ch === '#') {
      const nl = source.indexOf('\n', i)
      const end = nl === -1 ? len : nl
      blank(i, end)
      i = end
      continue
    }
    i += 1
  }
  return chars.join('')
}

const extractBalancedCallBodies = (source, headPattern, searchSource = source) => {
  const bodies = []
  const regex = new RegExp(headPattern.source, headPattern.flags.includes('g') ? headPattern.flags : `${headPattern.flags}g`)
  for (const match of searchSource.matchAll(regex)) {
    const openIndex = match.index + match[0].length - 1
    let depth = 1
    let quote = null
    let i = openIndex + 1
    while (i < source.length && depth > 0) {
      const ch = source[i]
      if (quote) {
        if (ch === '\\' && quote !== "'") {
          i += 2
          continue
        }
        if (ch === quote) {
          quote = null
        }
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch
      } else if (ch === '(') {
        depth += 1
      } else if (ch === ')') {
        depth -= 1
      }
      i += 1
    }
    if (depth === 0) {
      bodies.push(source.slice(openIndex + 1, i - 1))
    } else {
      bodies.push(source.slice(openIndex + 1))
    }
  }
  return bodies
}

const splitTopLevelCommaArgs = (body) => {
  const args = []
  let start = 0
  let parenDepth = 0
  let braceDepth = 0
  let bracketDepth = 0
  let quote = null
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (quote) {
      if (ch === '\\' && quote !== "'") {
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
    } else if (ch === '(') {
      parenDepth += 1
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
    } else if (ch === '[') {
      bracketDepth += 1
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    } else if (ch === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      args.push(body.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = body.slice(start).trim()
  if (tail) {
    args.push(tail)
  }
  return args
}

const extractLiteralStringArg = (arg) => {
  const trimmed = arg.trim()
  const match = trimmed.match(/^(?:[rRuUbBfF]?|@)(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)')$/)
  if (!match) {
    return null
  }
  if (match[1] !== undefined) {
    return match[1]
  }
  return match[2].replace(/''/g, "'")
}

const collectScriptVariableBindings = (source) => {
  const literalVars = new Map()
  const safeMkdtempVars = new Set()

  // Node: const/let/var root = fs.mkdtempSync(path.join(os.tmpdir(), '...'))
  const mkdtempPattern =
    /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:(?:fs|fsPromises|promises)\.)?mkdtemp(?:Sync)?\s*\(\s*(?:path\.join\s*\(\s*os\.tmpdir\s*\(\s*\)|os\.tmpdir\s*\(\s*\))/g
  for (const match of source.matchAll(mkdtempPattern)) {
    safeMkdtempVars.add(match[1])
  }

  // Python: p = Path(r'...') / p = '...'
  const pyPathPattern =
    /(?:^|[\r\n;])\s*([A-Za-z_]\w*)\s*=\s*(?:(?:pathlib\.)?Path\s*\(\s*)?(?:[rRuUbB]?)(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)')\s*\)?/g
  for (const match of source.matchAll(pyPathPattern)) {
    const val = match[2] !== undefined ? match[2] : match[3]?.replace(/''/g, "'")
    if (val !== undefined) {
      literalVars.set(match[1], val)
    }
  }

  // JS: const/let/var dir = '...'
  const jsLitPattern =
    /\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g
  for (const match of source.matchAll(jsLitPattern)) {
    const val = match[2] !== undefined ? match[2] : match[3]
    if (val !== undefined) {
      literalVars.set(match[1], val)
    }
  }

  return { literalVars, safeMkdtempVars }
}

// 从整条 shell 命令里抽出真正会被解释器/PowerShell 执行的脚本片段用于函数级递归删除检测：
// 1) `python/node/dotnet/powershell -c/-e` 的内联代码（先解外层 shell 引号）；
// 2) `python/node - <<'EOF'` 的脚本 heredoc 正文；
// 3) PowerShell 原生语句中的 `.NET Directory.Delete`；
// 不扫描 `sed -i '...'` / `grep '...'` / `cat > file` 等文本处理命令里的字符串字面量。
const collectExecutableScriptBodies = (command, shellSegments, unwrappedScripts = []) => {
  const bodies = []
  const sourcesForHeredocAndDotnet = [command, ...unwrappedScripts]
  for (const src of sourcesForHeredocAndDotnet) {
    const lines = src.split(/\r?\n/)
    let activeDelim = null
    let stripTabs = false
    let activeLines = []
    for (const line of lines) {
      if (activeDelim !== null) {
        const candidate = stripTabs ? line.replace(/^\t+/, '') : line
        if (candidate === activeDelim) {
          bodies.push(activeLines.join('\n'))
          activeDelim = null
          stripTabs = false
          activeLines = []
        } else {
          activeLines.push(line)
        }
        continue
      }
      const hm = line.match(/<<(-?)\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([A-Za-z_][A-Za-z0-9_-]*))/)
      if (!hm) continue
      const before = line.slice(0, hm.index)
      const lastClause = before.split(/[;&|]+/).at(-1)?.trim() ?? ''
      const headToken = lastClause.match(/^(?:[A-Za-z_]\w*=\S*\s+)*([^\s]+)/)?.[1] ?? ''
      const head = commandNameOf(stripOuterQuotes(headToken))
      if (/^(?:python|python3|py|node|deno|bun|pwsh|powershell|dotnet)$/.test(head)) {
        activeDelim = hm[2] ?? hm[3] ?? hm[4]
        stripTabs = hm[1] === '-'
        activeLines = []
      }
    }
    if (activeDelim !== null && activeLines.length > 0) {
      bodies.push(activeLines.join('\n'))
    }

    // PowerShell 原生 .NET 调用（如 `[IO.Directory]::Delete(...)` / `(Get-Item ...).Delete($true)`）
    // 会在 shell 切段时被括号拆开，因此直接从命令（含解包后的 powershell -Command）里补充扫描。
    const nonTextLines = src
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:sed|grep|rg|echo|printf|cat|git)\b/i.test(line))
      .join('\n')
    if (/\bDirectory\]?(?:\.|::)Delete\s*\(/i.test(nonTextLines) || dotnetDirectoryInfoRecursiveDeletePattern.test(nonTextLines)) {
      bodies.push(nonTextLines)
    }
  }

  for (const seg of shellSegments) {
    const tokens = parseArgumentTokens(seg).filter((t) => !t.comma)
    if (tokens.length === 0) continue
    let idx = 0
    while (idx < tokens.length && !tokens[idx].quoted && /^[A-Za-z_]\w*=/.test(tokens[idx].text)) {
      idx += 1
    }
    if (idx >= tokens.length) continue
    const head = commandNameOf(tokens[idx].text)
    if (/^(?:python|python3|py)$/.test(head)) {
      const cIdx = tokens.findIndex((t, p) => p > idx && !t.quoted && t.text === '-c')
      if (cIdx >= 0 && cIdx + 1 < tokens.length) {
        bodies.push(tokens[cIdx + 1].text)
      }
      continue
    }
    if (/^(?:node|deno|bun)$/.test(head)) {
      const eIdx = tokens.findIndex((t, p) => p > idx && !t.quoted && (t.text === '-e' || t.text === '--eval' || t.text === '-p' || t.text === '--print'))
      if (eIdx >= 0 && eIdx + 1 < tokens.length) {
        bodies.push(tokens[eIdx + 1].text)
      }
      continue
    }
    if (head === 'dotnet') {
      const eIdx = tokens.findIndex((t, p) => p > idx && !t.quoted && t.text === '-e')
      if (eIdx >= 0 && eIdx + 1 < tokens.length) {
        bodies.push(tokens[eIdx + 1].text)
      }
      continue
    }
  }

  return bodies
}

// 症状：旧写法 `/(?:fs\.)?(?:rm|rmSync)\s*\(\s*(?!["'])/i` 既缺词边界又未校验 `recursive: true`，
//   导致源码里的 `warm(...)`、`window.confirm(...)` 以及单文件 `fs.rmSync(logFile, { force: true })`
//   全部被误判为“运行时表达式计算递归删除”（2026-12-06 历史会话实测 20 例）。
// 改为只扫描真正会执行的脚本正文并遮罩其中的字符串字面量与注释，按词边界抓取完整括号参数列表，
// 仅对确实带递归语义的调用提取目标或判动态表达式。
const analyzeRecursiveFunctionCalls = (
  source,
  shellVars = null,
  shellSegments = null,
  unwrappedScripts = [],
  shellState = null,
) => {
  const targets = []
  let hasRecursiveCall = false
  let hasDynamicTarget = false
  const bodiesToScan = shellSegments
    ? collectExecutableScriptBodies(source, shellSegments, unwrappedScripts)
    : [source]

  for (const bodySource of bodiesToScan) {
    const masked = maskScriptStringsAndComments(bodySource)
    const { literalVars, safeMkdtempVars } = collectScriptVariableBindings(bodySource)

    const handleCall = (firstArg) => {
      hasRecursiveCall = true
      if (!firstArg) {
        hasDynamicTarget = true
        return
      }
      const trimmed = firstArg.trim()
      const literal = extractLiteralStringArg(trimmed)
      if (literal !== null) {
        targets.push(literal)
        return
      }
      const psVar = trimmed.match(/^\$([A-Za-z_]\w*)$/)
      if (psVar && shellVars) {
        const key = psVar[1].toLowerCase()
        if (!protectedVariableNames.has(key) && shellVars.has(key)) {
          targets.push(shellVars.get(key))
          return
        }
      }
      if (
        shellState &&
        /^(?:\(\s*)?(?:Resolve-Path|Join-Path|\[(?:System\.)?IO\.Path\]::GetTempPath)\b/i.test(trimmed)
      ) {
        const exprResolved = resolveLiteralExpression(trimmed, shellState)
        if (exprResolved !== null) {
          targets.push(exprResolved)
          return
        }
      }
      if (/^[A-Za-z_]\w*$/.test(trimmed)) {
        if (safeMkdtempVars.has(trimmed)) {
          return
        }
        if (literalVars.has(trimmed)) {
          targets.push(literalVars.get(trimmed))
          return
        }
      }
      hasDynamicTarget = true
    }

    for (const body of extractBalancedCallBodies(bodySource, /\bshutil\.rmtree\s*\(/i, masked)) {
      const args = splitTopLevelCommaArgs(body)
      handleCall(args[0])
    }

    for (const body of extractBalancedCallBodies(bodySource, /\b(?:(?:fs|fsPromises|promises)\.)?(?:rm|rmSync)\s*\(/i, masked)) {
      const args = splitTopLevelCommaArgs(body)
      const optionsArg = args.slice(1).join(',')
      if (!/\brecursive\s*:\s*true\b/i.test(optionsArg)) {
        continue
      }
      handleCall(args[0])
    }

    for (const body of extractBalancedCallBodies(bodySource, /\bDirectory\]?(?:\.|::)Delete\s*\(/i, masked)) {
      const args = splitTopLevelCommaArgs(body)
      if (args.length < 2 || !/^\$?true$/i.test(args[1].trim())) {
        continue
      }
      handleCall(args[0])
    }

    if (dotnetDirectoryInfoRecursiveDeletePattern.test(masked)) {
      hasRecursiveCall = true
      hasDynamicTarget = true
    }
  }

  return { hasRecursiveCall, hasDynamicTarget, targets }
}

const extractFunctionTargets = (command) => analyzeRecursiveFunctionCalls(command).targets

const extractRedirectionTargets = (command) => {
  const targets = []
  let quote = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '>') {
      const rest = command.slice(i)
      const match = rest.match(/^>{1,2}\s*("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s;&|]+)/)
      if (match && match[1]) {
        targets.push(stripOuterQuotes(match[1]))
        i += match[0].length - 1
      }
    }
  }
  return targets
}

const extractPowerShellWriteTargets = (command) => {
  const targets = []
  const pattern = /(?:^|[;&|]\s*)(Set-Content|Add-Content|Out-File|New-Item|Copy-Item|Move-Item|Rename-Item)\s+([^\r\n;&|]+)/gi

  for (const match of command.matchAll(pattern)) {
    const operation = match[1].toLowerCase()
    const groups = parseArgumentGroups(match[2])
    const pathValues = findNamedArgumentValues(groups, [...powershellPathParameterNames, '-FilePath'])
    const destination = findNamedArgumentValues(groups, ['-Destination', '-NewName'])
    const positional = groups.filter((group) => !group.parameter).map((group) => group.values)

    if (operation === 'copy-item') {
      const target = destination ?? positional.at(-1)
      if (target) targets.push(...target)
      continue
    }

    if (operation === 'move-item' || operation === 'rename-item') {
      const source = pathValues ?? positional[0]
      const target = destination ?? positional.at(-1)
      if (source) targets.push(...source)
      if (target && target !== source) targets.push(...target)
      continue
    }

    const target = pathValues ?? positional[0]
    if (target) targets.push(...target)
  }

  return targets
}

const extractPosixAndCmdWriteTargets = (command) => {
  const targets = []
  const pattern = /(?:^|[;&|]\s*)(touch|mkdir|md|cp|mv|copy|move|install|tee)\s+([^\r\n;&|]+)/gi

  for (const match of command.matchAll(pattern)) {
    const operation = match[1].toLowerCase()
    const positional = tokenize(match[2]).filter((token) => !token.startsWith('-'))
    if (positional.length === 0) continue

    if (operation === 'cp' || operation === 'copy' || operation === 'install') {
      targets.push(positional.at(-1))
      continue
    }

    targets.push(...positional)
  }

  return targets
}

const extractDirectWriteTargets = (toolName, toolInput) => {
  const targets = []
  for (const key of [
    'file_path',
    'filePath',
    'path',
    'notebook_path',
    'notebookPath',
    'target_path',
    'targetPath',
  ]) {
    const value = toolInput?.[key]
    if (typeof value === 'string' && value.trim()) {
      targets.push(value.trim())
    }
  }

  if (/^apply_patch$/i.test(toolName)) {
    const patchText = typeof toolInput?.patch === 'string'
      ? toolInput.patch
      : typeof toolInput?.input === 'string'
        ? toolInput.input
        : ''
    // `*** Move to:` 是 Update 段的改名目标，内容会写到新路径，必须和 Add/Update 一样过边界检查（2026-11-20 审查）。
    const patchPathPattern = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):\s*(.+)$/gm
    for (const match of patchText.matchAll(patchPathPattern)) {
      if (match[1]?.trim()) {
        targets.push(match[1].trim())
      }
    }
  }

  return targets
}

// 按子命令段提取写入目标；python/node/.NET 函数调用形式会被括号切段打散，由调用方对整条命令单独提取。
const extractSegmentWriteTargets = (segment) => [
  ...extractRedirectionTargets(segment),
  ...extractPowerShellWriteTargets(segment),
  ...extractPosixAndCmdWriteTargets(segment),
  ...extractRmTargets(segment),
  ...extractPowerShellTargets(segment),
  ...extractCmdTargets(segment),
]

// 症状：`cd <工作区>` 换行 `rm -rf ~`、`bash -lc "rm -rf ~"`、`sudo rm -rf ~`、`rm ~ -rf`、
//   `find ~ -exec rm -rf {} +` 全被判为非破坏性直接放行（2026-11-20 审查）。
// 根因：删除/写入/git 正则都锚在「整串开头或 ; & | 之后」且无 m 标志，换行、包壳、前缀命令、
//   参数后置都不认。这里先把命令切成子命令段（换行、; & | ( ) { } 都算分隔，不管引号——
//   多切只会多查），再剥掉 sudo/env/xargs 等前缀、展开 bash -c / cmd /c / powershell -Command /
//   -EncodedCommand / iex，逐段判定。不要改回「在整串上加 m 标志」：包壳和前缀仍会漏。
const lineContinuationPattern = /[\\`][ \t]*\r?\n/g
const maxCommandUnwrapDepth = 6

const prefixRunnerNames = new Set([
  'sudo', 'doas', 'env', 'nohup', 'time', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs',
  'exec', 'command', 'builtin', 'busybox', 'setsid', 'unbuffer', 'wsl',
  '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until',
])
const shellWrapperNames = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish'])
const powershellHostNames = new Set(['powershell', 'pwsh', 'powershell_ise'])
const evalCommandNames = new Set(['eval', 'iex', 'invoke-expression'])
const powershellDeleteNames = new Set(['remove-item', 'ri'])
const cmdDeleteNames = new Set(['rmdir', 'rd', 'del', 'erase'])
// 前缀命令（sudo 等）后面跳过选项和取值，找到第一个「我们关心的」命令名再从那里判定。
const interestingCommandNames = new Set([
  'sudo', 'doas', 'env', 'nohup', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs',
  'exec', 'builtin', 'busybox', 'setsid', 'unbuffer', 'wsl',
  ...shellWrapperNames,
  ...powershellHostNames,
  ...evalCommandNames,
  ...powershellDeleteNames,
  ...cmdDeleteNames,
  'rm', 'find', 'git', 'cmd',
  'set-content', 'add-content', 'out-file', 'new-item', 'copy-item', 'move-item', 'rename-item',
  'touch', 'mkdir', 'md', 'cp', 'mv', 'copy', 'move', 'install', 'tee',
])

const commandNameOf = (value) =>
  value.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '')

const dataHeredocCommandNames = new Set([
  'cat', 'tee', 'apply_patch', 'patch', 'git', 'head', 'tail',
  'grep', 'rg', 'sed', 'diff', 'echo', 'printf', 'sort', 'uniq',
  'wc', 'tr', 'cut', 'awk', 'cp', 'mv', 'set-content', 'add-content', 'out-file',
])

const directoryChangeCommandNames = new Set([
  'cd', 'chdir', 'set-location', 'sl', 'push-location', 'pushd',
])

// 症状：`cat > tmp/measure.cjs <<'EOF' ... fs.rmSync(TMP, { recursive: true }) ... EOF` 与
//   `apply_patch <<'PATCH' ... PATCH` 只是把源码/补丁写到磁盘，却被当成待执行脚本拦截
//   （2026-12-06 历史会话实测）；此外 `python - <<'EOF'` / `node - <<'EOF'` 内的注释或字符串
//   里的 `git checkout -- .`、以及 PowerShell `@'...'@` here-string 也曾被 shell 切段误当命令执行。
// 拆成两层：
// 1) `stripDataAndHereStringBodies` 剥离纯数据 heredoc 与 PowerShell here-string（结果交给脚本函数检测）；
// 2) `stripNonShellHeredocBodies` 额外剥离 `python/node/deno/bun` 等非 shell 解释器的 heredoc 正文
//    （仅用于 shell 切段，防止 JS/Python 正文被按 shell 语法切成 `git`/`rm` 命令；脚本本身仍由
//    `analyzeRecursiveFunctionCalls` 通过 `collectExecutableScriptBodies` 完整检查）。
const nonShellInterpreterHeredocNames = new Set([
  'python', 'python3', 'py', 'node', 'deno', 'bun', 'perl', 'ruby', 'php', 'dotnet',
])

const stripPowerShellHereStrings = (command) => {
  if (!command.includes("@'") && !command.includes('@"')) {
    return command
  }
  const lines = command.split(/\r?\n/)
  const kept = []
  let activeClose = null
  for (const line of lines) {
    if (activeClose !== null) {
      if (line.startsWith(activeClose)) {
        activeClose = null
        const tail = line.slice(activeClose === "'@" ? 2 : 2)
        if (tail.trim()) {
          kept.push(tail)
        }
      }
      continue
    }
    const openSingle = line.match(/@'\s*$/)
    const openDouble = !openSingle ? line.match(/@"\s*$/) : null
    if (openSingle) {
      kept.push(line.slice(0, openSingle.index) + "''")
      activeClose = "'@"
      continue
    }
    if (openDouble) {
      kept.push(line.slice(0, openDouble.index) + '""')
      activeClose = '"@'
      continue
    }
    kept.push(line)
  }
  return kept.join('\n')
}

const stripHeredocBodiesForHeads = (command, headSet) => {
  if (!command.includes('<<')) {
    return command
  }
  const lines = command.split(/\r?\n/)
  const kept = []
  let activeDelimiter = null
  let stripLeadingTabs = false

  for (const line of lines) {
    if (activeDelimiter !== null) {
      const candidate = stripLeadingTabs ? line.replace(/^\t+/, '') : line
      if (candidate === activeDelimiter) {
        activeDelimiter = null
        stripLeadingTabs = false
      }
      continue
    }

    kept.push(line)

    const heredocMatch = line.match(/<<(-?)\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([A-Za-z_][A-Za-z0-9_-]*))/)
    if (!heredocMatch) {
      continue
    }
    const beforeHeredoc = line.slice(0, heredocMatch.index)
    const lastClause = beforeHeredoc.split(/[;&|]+/).at(-1)?.trim() ?? ''
    const headToken = lastClause.match(/^(?:[A-Za-z_]\w*=\S*\s+)*([^\s]+)/)?.[1] ?? ''
    const head = commandNameOf(stripOuterQuotes(headToken))
    if (headSet.has(head)) {
      activeDelimiter = heredocMatch[2] ?? heredocMatch[3] ?? heredocMatch[4]
      stripLeadingTabs = heredocMatch[1] === '-'
    }
  }

  return kept.join('\n')
}

const stripDataHeredocBodies = (command) =>
  stripHeredocBodiesForHeads(stripPowerShellHereStrings(command), dataHeredocCommandNames)

const stripNonShellHeredocBodies = (command) =>
  stripHeredocBodiesForHeads(command, nonShellInterpreterHeredocNames)

// 症状：旧 `recursiveFlagPattern = /^-[^\s]*r/i` 把 PowerShell 的 `-Force`、`-ErrorAction`、
//   `-LiteralPath`、`-Filter` 等含字母 r 的非递归参数都判成递归删除（2026-12-06 历史会话实测）。
// 改为只认真正的递归标志：GNU `--recursive`、PowerShell `-Recurse` 及其合法前缀（排除 `:$false`），
// 以及 POSIX `rm` 合法短标志组合（仅 `[dfiIrRvP]`）。
const isRecursiveDeleteFlag = (group) => {
  const flag = typeof group === 'string' ? group : (group.name ?? group.values[0] ?? '')
  const inlineValue = typeof group === 'string' ? null : group.inlineValue
  if (inlineValue !== null && inlineValue !== undefined && /^(?:\$?false|0)$/i.test(stripOuterQuotes(inlineValue))) {
    return false
  }
  if (/^--recursive$/i.test(flag)) {
    return true
  }
  if (/^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?$/i.test(flag)) {
    return true
  }
  return /^-[dfiIvP]*[rR][dfiIrRvP]*$/.test(flag)
}

const unwrapQuotedScript = (value) => {
  const trimmed = value.trim()
  const quoted = trimmed.match(/^(?:"(?:`.|\\.|[^"`\\])*"|'(?:''|[^'])*')/)
  if (quoted) {
    const raw = quoted[0]
    if (raw.startsWith("'")) {
      return raw.slice(1, -1).replace(/''/g, "'")
    }
    return raw.slice(1, -1).replace(/`"/g, '"').replace(/``/g, '`')
  }
  return trimmed.replace(/^['"]/, '')
}

const decodePowerShellEncodedCommand = (value) => {
  if (!/^[A-Za-z0-9+/=]+$/.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64').toString('utf16le')
  return decoded.trim() ? decoded : null
}

// 症状：关掉项目外写入后，`git rev-parse HEAD 2>/dev/null`、`Get-Command node 2>$null`、
//   `npm test 2>&1` 全被当成项目外写入拦下（2026-11-20 审查）。
// 根因：所有 `>` 后面的词都被当写入目标；`2>&1` 还会被按 & 切段，剩个没目标的 `>` 被判「无法确定」。
//   这里只剥掉「不落盘」的重定向（空设备 / 合并流），必须带边界，`> /dev/nullx`、`2>$nullTarget`
//   仍按普通写入判定；不要改成「整条命令里出现 /dev/null 就放行」，那会连同真正的写入一起放走。
const discardRedirectionPattern =
  /(?:[0-9*&]?>{1,2}\s*(?:\/dev\/null|\$null|nul)(?=$|[\s;&|)}'"])|[0-9*]?>&[0-9])/gi

const powershellBacktickEscapeChars = new Set(['0', 'a', 'b', 'e', 'f', 'n', 'r', 't', 'u', 'v', '"', "'", '$', '`'])

const extractQuoteAwareSegmentEntries = (input, out = []) => {
  let current = ''
  let quote = null
  let braceDepth = 0
  let pendingStatementBreak = false
  const flush = (nextBreak = false) => {
    const trimmed = current.trim()
    if (trimmed) {
      out.push({ text: trimmed, afterStatementBreak: pendingStatementBreak })
      pendingStatementBreak = false
    }
    if (nextBreak) {
      pendingStatementBreak = true
    }
    current = ''
  }

  const consumeBalancedParens = (startIdx) => {
    let depth = 1
    let j = startIdx + 1
    let subQuote = null
    while (j < input.length && depth > 0) {
      const c = input[j]
      if (subQuote) {
        if (c === '\\' && subQuote === '"') {
          j += 2
          continue
        }
        if (c === subQuote) subQuote = null
      } else if (c === '"' || c === "'") {
        subQuote = c
      } else if (c === '(') {
        depth += 1
      } else if (c === ')') {
        depth -= 1
      }
      j += 1
    }
    return { end: j, balanced: depth === 0 }
  }

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quote === "'") {
      current += ch
      if (ch === "'") {
        if (input[i + 1] === "'") {
          current += input[i + 1]
          i += 1
        } else {
          quote = null
        }
      }
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < input.length) {
        current += ch + input[i + 1]
        i += 1
        continue
      }
      if (ch === '`' && i + 1 < input.length && powershellBacktickEscapeChars.has(input[i + 1])) {
        current += ch + input[i + 1]
        i += 1
        continue
      }
      if (ch === '$' && input[i + 1] === '(') {
        const { end, balanced } = consumeBalancedParens(i + 1)
        const inner = balanced ? input.slice(i + 2, end - 1) : input.slice(i + 2)
        current += input.slice(i, end)
        extractQuoteAwareSegmentEntries(inner, out)
        i = end - 1
        continue
      }
      if (ch === '`') {
        const closeIndex = input.indexOf('`', i + 1)
        const newlineIndex = input.indexOf('\n', i + 1)
        if (closeIndex > i + 1 && (newlineIndex === -1 || closeIndex < newlineIndex)) {
          const inner = input.slice(i + 1, closeIndex)
          current += input.slice(i, closeIndex + 1)
          extractQuoteAwareSegmentEntries(inner, out)
          i = closeIndex
          continue
        }
      }
      current += ch
      if (ch === '"') {
        quote = null
      }
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }

    if ((ch === '$' || ch === '@') && input[i + 1] === '(') {
      const { end, balanced } = consumeBalancedParens(i + 1)
      const inner = balanced ? input.slice(i + 2, end - 1) : input.slice(i + 2)
      current += input.slice(i, end)
      extractQuoteAwareSegmentEntries(inner, out)
      i = end - 1
      continue
    }

    if (ch === '`') {
      const closeIndex = input.indexOf('`', i + 1)
      const newlineIndex = input.indexOf('\n', i + 1)
      if (closeIndex > i + 1 && (newlineIndex === -1 || closeIndex < newlineIndex)) {
        const inner = input.slice(i + 1, closeIndex)
        current += input.slice(i, closeIndex + 1)
        extractQuoteAwareSegmentEntries(inner, out)
        i = closeIndex
        continue
      }
      if (i + 1 < input.length && powershellBacktickEscapeChars.has(input[i + 1])) {
        current += ch + input[i + 1]
        i += 1
        continue
      }
    }

    if (ch === '(' && /^\s*\$[A-Za-z_]\w*\s*=\s*$/.test(current)) {
      const { end, balanced } = consumeBalancedParens(i)
      const inner = balanced ? input.slice(i + 1, end - 1) : input.slice(i + 1)
      let tailEnd = end
      // 保留紧跟在括号赋值后的属性与方法链（如 `.Path.TrimEnd('\')`），避免被括号拆断。
      while (tailEnd < input.length && input[tailEnd] === '.') {
        const propMatch = input.slice(tailEnd).match(/^\.[A-Za-z_]\w*/)
        if (!propMatch) {
          break
        }
        tailEnd += propMatch[0].length
        if (input[tailEnd] === '(') {
          tailEnd = consumeBalancedParens(tailEnd).end
        }
      }
      current += input.slice(i, tailEnd)
      extractQuoteAwareSegmentEntries(inner, out)
      i = tailEnd - 1
      continue
    }

    // PowerShell 内联路径表达式（如 `Remove-Item -Recurse -Force (Join-Path $env:TEMP 'foo')`）
    // 留在当前段内，避免括号把目标切走导致“无法确定目标”。
    if (ch === '(' && current.trim() && /^\(\s*(?:Join-Path|Resolve-Path|Split-Path)\b/i.test(input.slice(i))) {
      const { end } = consumeBalancedParens(i)
      let tailEnd = end
      while (tailEnd < input.length && input[tailEnd] === '.') {
        const propMatch = input.slice(tailEnd).match(/^\.[A-Za-z_]\w*/)
        if (!propMatch) {
          break
        }
        tailEnd += propMatch[0].length
        if (input[tailEnd] === '(') {
          tailEnd = consumeBalancedParens(tailEnd).end
        }
      }
      current += input.slice(i, tailEnd)
      i = tailEnd - 1
      continue
    }

    if (ch === '{') {
      flush(false)
      braceDepth += 1
      continue
    }
    if (ch === '}') {
      flush(false)
      braceDepth = Math.max(0, braceDepth - 1)
      continue
    }

    if (ch === '\r' || ch === '\n' || ch === ';') {
      flush(braceDepth === 0)
      continue
    }

    if (ch === '&' || ch === '|' || ch === '(' || ch === ')') {
      flush(false)
      continue
    }

    current += ch
  }

  flush(false)
  return out
}

const stripDiscardRedirectionsOutsideQuotes = (text) => {
  let out = ''
  let quote = null
  let chunkStart = 0
  const flushUnquoted = (end) => {
    if (end > chunkStart) {
      out += text.slice(chunkStart, end).replace(discardRedirectionPattern, ' ')
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) {
        out += text.slice(chunkStart, i + 1)
        quote = null
        chunkStart = i + 1
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      flushUnquoted(i)
      quote = ch
      chunkStart = i
    }
  }
  if (quote) {
    out += text.slice(chunkStart)
  } else {
    flushUnquoted(text.length)
  }
  return out
}

const splitCommandSegmentEntries = (command) => {
  const normalized = stripDiscardRedirectionsOutsideQuotes(command)
  const joined = normalized.replace(lineContinuationPattern, ' ')
  const entries = extractQuoteAwareSegmentEntries(joined)

  // Windows 路径末尾反斜杠后紧跟换行（如 `cd <工作区>\\\nrm -rf ~`）在 POSIX 里看着像行续接，
  // 实际是独立两行；同时切一份按换行拆开的变体，避免漏掉第二行命令。
  if (lineContinuationPattern.test(normalized)) {
    const seen = new Set(entries.map((entry) => entry.text))
    for (const entry of extractQuoteAwareSegmentEntries(normalized.replace(lineContinuationPattern, '\n'))) {
      if (!seen.has(entry.text)) {
        seen.add(entry.text)
        entries.push(entry)
      }
    }
  }
  return entries
}

const splitCommandSegments = (command) =>
  splitCommandSegmentEntries(command).map((entry) => entry.text)

const createCommandAnalysis = () => ({
  segments: [],
  gitSegments: [],
  deletions: [],
  blockReasons: [],
  unwrappedScripts: [],
  effectiveCommand: '',
})

const createShellState = (context) => ({
  cwd: context?.initialCwd ?? context?.workspaceRoot ?? null,
  vars: new Map(),
  // 静态字面量列表循环（`for v in a b` / `foreach ($d in 'a','b')`）：记录变量对应的所有字面量取值。
  loopListVars: new Map(),
  // 已知严格位于安全子目录（工作区子目录或系统临时目录）下的枚举子项变量（如 `Get-ChildItem $env:TEMP` 的 `$_` / `$d`）。
  safeChildVars: new Set(),
  // 上一个 Get-ChildItem 管道产生的安全目录源（供后续 `Where-Object` / `ForEach-Object` / `Remove-Item` 继承）。
  lastPipeSafeChildSource: false,
  context: context ?? null,
})

const cloneShellStateSnapshot = (state) => ({
  baseCwd: state.cwd,
  varsSnapshot: new Map(state.vars),
  loopListVarsSnapshot: new Map(state.loopListVars),
  safeChildVarsSnapshot: new Set(state.safeChildVars),
})

const protectedVariableNames = new Set(['home', 'userprofile'])

// 识别仅返回系统临时目录或其下新建临时子目录的静态表达式（如 `mktemp -d`、
// `python -c "import tempfile; print(tempfile.gettempdir()...)"`），映射为安全占位路径。
const resolveSafeTempCreatorExpression = (rawExpr, state) => {
  const context = state.context
  if (!context?.primaryTempDir) {
    return null
  }
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const trimmed = stripOuterQuotes(rawExpr.trim())

  // `$(mktemp -d)` / `$(mktemp -d /tmp/foo.XXXXXX)` / `` `mktemp -d` ``
  const mktempMatch = trimmed.match(/^(?:\$\(\s*mktemp\b([^)]*)\)|`\s*mktemp\b([^`]*)`)$/i)
  if (mktempMatch) {
    const argsStr = (mktempMatch[1] ?? mktempMatch[2] ?? '').trim()
    // 若指定了 `-p <dir>`，只允许 <dir> 本身安全
    const pMatch = argsStr.match(/(?:^|\s)-p\s+([^\s]+)/)
    if (pMatch) {
      const parent = normalizePlatformPath(expandTargetVariables(pMatch[1], context, state.vars), context)
      if (!parent || !isSafeTempOrWorkspaceContainer(parent, state)) {
        return null
      }
      return pathApi.join(parent, '__mktemp__')
    }
    return pathApi.join(context.primaryTempDir, '__mktemp__')
  }

  // `$(python -c "...tempfile.gettempdir()...")` 或带 `/sub` 后缀
  const pyTempMatch = trimmed.match(/^\$\(\s*(?:python3?|py)\s+-c\s+(?:"[^"]*tempfile\.gettempdir\s*\(\s*\)[^"]*"|'[^']*tempfile\.gettempdir\s*\(\s*\)[^']*')\s*\)(.*)$/i)
  if (pyTempMatch) {
    const suffix = (pyTempMatch[1] ?? '').trim()
    if (!suffix) {
      return context.primaryTempDir
    }
    if (/^[\\/]/.test(suffix) && !suffix.includes('..') && !unresolvedVariablePattern.test(suffix)) {
      return pathApi.join(context.primaryTempDir, suffix.replace(/^[\\/]+/, ''))
    }
  }

  return null
}

// 检查一个容器目录是否允许对其直接子项做枚举清理（如 `Get-ChildItem <container> | Remove-Item -Recurse`）：
// 仅允许系统临时目录根或其子目录，或工作区的严格子目录（绝不允许工作区根、主目录根或外部路径）。
const isSafeTempOrWorkspaceContainer = (rawDir, state) => {
  const context = state.context
  if (!context || !rawDir) {
    return false
  }
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const expanded = normalizePlatformPath(
    expandTargetVariables(stripOuterQuotes(rawDir), context, state.vars),
    context,
  )
  if (!expanded || unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded) || wildcardPattern.test(expanded)) {
    return false
  }
  const resolved = pathApi.isAbsolute(expanded)
    ? resolveExistingPath(pathApi.normalize(expanded), pathApi)
    : state.cwd
      ? resolveExistingPath(pathApi.resolve(state.cwd, expanded), pathApi)
      : null
  if (!resolved) {
    return false
  }
  // 1) 系统临时目录根或其子目录（且不能包含任何受保护锚点）
  if (
    context.resolvedTempDirs.some((tempDir) => pathContains(tempDir, resolved, pathApi)) &&
    !context.protectedAnchors.some((anchor) => pathContains(resolved, anchor, pathApi))
  ) {
    return true
  }
  // 2) 工作区严格子目录（不含工作区根自身，也不含 .git）
  if (
    context.resolvedWorkspace &&
    pathContains(context.resolvedWorkspace, resolved, pathApi) &&
    !isSamePath(context.resolvedWorkspace, resolved, pathApi) &&
    !pathContains(pathApi.join(context.resolvedWorkspace, '.git'), resolved, pathApi)
  ) {
    return true
  }
  return false
}

const stripBalancedOuterParens = (value) => {
  let s = value.trim()
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0
    let quote = null
    let wrapsAll = true
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i]
      if (quote) {
        if (ch === '\\' && quote === '"') {
          i += 1
          continue
        }
        if (ch === quote) quote = null
        continue
      }
      if (ch === "'" || ch === '"') {
        quote = ch
      } else if (ch === '(') {
        depth += 1
      } else if (ch === ')') {
        depth -= 1
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false
          break
        }
      }
    }
    if (!wrapsAll || depth !== 0) {
      break
    }
    s = s.slice(1, -1).trim()
  }
  return s
}

const resolveLiteralExpression = (rawExpr, state, depth = 0) => {
  if (depth > 6) {
    return null
  }
  let trimmed = rawExpr.trim()
  if (!trimmed) {
    return null
  }
  // 剥除安全的路径后缀裁剪（如 `.TrimEnd('\')`）
  trimmed = trimmed.replace(/\.(?:TrimEnd|Trim)\s*\([^)]*\)\s*$/i, '').trim()
  const context = state.context
  const pathApi = context?.platform === 'win32' ? path.win32 : path.posix

  const unwrapped = stripBalancedOuterParens(trimmed)
  if (/^\[(?:System\.)?IO\.Path\]::GetTempPath\s*\(\s*\)$/i.test(unwrapped)) {
    return context?.primaryTempDir || null
  }

  const tempCreated = resolveSafeTempCreatorExpression(unwrapped, state)
  if (tempCreated !== null) {
    return tempCreated
  }

  // 支持 `(Resolve-Path ...).Path` 以及嵌套参数（如 `(Resolve-Path -LiteralPath (Join-Path $tempRoot $auditName)).Path`）
  const resolvePathBase = trimmed.replace(/\.Path$/i, '').trim()
  const resolvePathInner = stripBalancedOuterParens(resolvePathBase)
  const resolvePathMatch = resolvePathInner.match(/^Resolve-Path\s+(.+)$/i)
  if (resolvePathMatch) {
    const argText = resolvePathMatch[1].trim()
    // 先尝试从 `-LiteralPath` / `-Path` 后面取嵌套括号表达式
    const namedParenMatch = argText.match(/^(?:-(?:LiteralPath|Path|PSPath|LP)\s+)?(\(.+\))$/i)
    let resolvedArg = null
    if (namedParenMatch) {
      resolvedArg = resolveLiteralExpression(namedParenMatch[1], state, depth + 1)
    }
    if (resolvedArg === null) {
      const groups = parseArgumentGroups(argText)
      const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
      const positional = collectPositionalGroups(groups, powershellRemoveItemValueParameters)
        .flatMap((g) => g.values)
      const rawTarget = explicit?.[0] ?? positional[0]
      if (!rawTarget) {
        return null
      }
      const nested = rawTarget.startsWith('(')
        ? resolveLiteralExpression(rawTarget, state, depth + 1)
        : null
      if (nested !== null) {
        resolvedArg = nested
      } else {
        const expanded = normalizePlatformPath(
          expandTargetVariables(rawTarget, context, state.vars),
          context,
        )
        if (!expanded || unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded) || wildcardPattern.test(expanded)) {
          return null
        }
        resolvedArg = expanded
      }
    }
    if (pathApi.isAbsolute(resolvedArg)) {
      return pathApi.normalize(resolvedArg)
    }
    return state.cwd ? pathApi.resolve(state.cwd, resolvedArg) : null
  }

  const joinPathMatch = unwrapped.match(/^Join-Path\s+(.+)$/i)
  if (joinPathMatch) {
    const parts = parseArgumentTokens(joinPathMatch[1])
      .filter((t) => !t.comma && (t.quoted || !t.text.startsWith('-')))
      .map((t) => {
        const nested = t.text.startsWith('(')
          ? resolveLiteralExpression(t.text, state, depth + 1)
          : null
        return nested ?? expandTargetVariables(t.text, context, state.vars)
      })
    if (parts.length === 0 || parts.some((p) => !p || unresolvedVariablePattern.test(p) || runtimeExpansionPattern.test(p))) {
      return null
    }
    const normalizedParts = parts.map((p) => normalizePlatformPath(p, context))
    return pathApi.join(...normalizedParts)
  }

  const tokens = parseArgumentTokens(unwrapped).filter((t) => !t.comma)
  if (tokens.length !== 1) {
    return null
  }
  const expanded = expandTargetVariables(tokens[0].text, context, state.vars)
  if (!expanded || unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded)) {
    return null
  }
  return normalizePlatformPath(expanded, context)
}

const parseStaticPowerShellArrayLiteral = (rhs, state) => {
  const arrayMatch = rhs.trim().match(/^@\s*\(([\s\S]*)\)$/)
  if (!arrayMatch) {
    return null
  }
  const tokens = parseArgumentTokens(arrayMatch[1]).filter((t) => !t.comma)
  if (tokens.length === 0 || tokens.length > 64) {
    return null
  }
  const items = []
  for (const token of tokens) {
    const resolved = resolveLiteralExpression(token.text, state)
    if (resolved === null || wildcardPattern.test(resolved)) {
      return null
    }
    items.push(resolved)
  }
  return items
}

// 将含静态循环变量的表达式展开成所有取值（如 `Temp/xs-var$v` 配合 `v in A B` → `['Temp/xs-varA', 'Temp/xs-varB']`）。
const expandTargetListWithLoops = (rawTarget, loopListVars) => {
  if (!loopListVars || loopListVars.size === 0 || !rawTarget.includes('$')) {
    return [rawTarget]
  }
  let candidates = [rawTarget]
  for (const [varName, values] of loopListVars.entries()) {
    const braceRe = new RegExp(`\\$\\{${varName}\\}`, 'gi')
    const plainRe = new RegExp(`\\$${varName}\\b`, 'gi')
    if (!candidates.some((c) => braceRe.test(c) || plainRe.test(c))) {
      continue
    }
    const next = []
    for (const c of candidates) {
      braceRe.lastIndex = 0
      plainRe.lastIndex = 0
      if (!braceRe.test(c) && !plainRe.test(c)) {
        next.push(c)
        continue
      }
      for (const val of values) {
        next.push(c.replace(braceRe, val).replace(plainRe, val))
      }
      if (next.length > 64) {
        return [rawTarget]
      }
    }
    candidates = next
  }
  return candidates
}

const tryApplyVariableAssignment = (segment, state) => {
  const psMatch = segment.match(/^\$([A-Za-z_]\w*)\s*=\s*(.+)$/)
  if (psMatch) {
    const key = psMatch[1].toLowerCase()
    if (protectedVariableNames.has(key)) {
      return true
    }
    const rhs = psMatch[2].trim()
    const staticArray = parseStaticPowerShellArrayLiteral(rhs, state)
    if (staticArray !== null) {
      state.loopListVars.set(key, staticArray)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
      return true
    }
    const expandedFromLoop = expandTargetListWithLoops(stripOuterQuotes(rhs), state.loopListVars)
    if (expandedFromLoop.length > 1 || (expandedFromLoop.length === 1 && expandedFromLoop[0] !== stripOuterQuotes(rhs))) {
      const resolvedList = expandedFromLoop
        .map((item) => resolveLiteralExpression(item, state))
        .filter((item) => item !== null)
      if (resolvedList.length === expandedFromLoop.length) {
        state.loopListVars.set(key, resolvedList)
        state.vars.delete(key)
        state.safeChildVars.delete(key)
        return true
      }
    }
    const resolved = resolveLiteralExpression(rhs, state)
    if (resolved !== null) {
      state.vars.set(key, resolved)
      state.loopListVars.delete(key)
      state.safeChildVars.delete(key)
    } else {
      state.vars.delete(key)
      state.loopListVars.delete(key)
      state.safeChildVars.delete(key)
    }
    return true
  }

  const posixMatch = segment.match(/^([A-Za-z_]\w*)=(.+)$/)
  if (posixMatch) {
    const tokens = parseArgumentTokens(segment).filter((t) => !t.comma)
    if (tokens.length === 1) {
      const key = posixMatch[1].toLowerCase()
      if (protectedVariableNames.has(key)) {
        return true
      }
      const rhs = posixMatch[2].trim()
      const expandedFromLoop = expandTargetListWithLoops(stripOuterQuotes(rhs), state.loopListVars)
      if (expandedFromLoop.length > 1 || (expandedFromLoop.length === 1 && expandedFromLoop[0] !== stripOuterQuotes(rhs))) {
        const resolvedList = expandedFromLoop
          .map((item) => resolveLiteralExpression(item, state))
          .filter((item) => item !== null)
        if (resolvedList.length === expandedFromLoop.length) {
          state.loopListVars.set(key, resolvedList)
          state.vars.delete(key)
          state.safeChildVars.delete(key)
          return true
        }
      }
      const resolved = resolveLiteralExpression(rhs, state)
      if (resolved !== null) {
        state.vars.set(key, resolved)
        state.loopListVars.delete(key)
        state.safeChildVars.delete(key)
      } else {
        state.vars.delete(key)
        state.loopListVars.delete(key)
        state.safeChildVars.delete(key)
      }
      return true
    }
  }
  return false
}

const powershellGetChildItemValueParameters = new Set([
  ...powershellRemoveItemValueParameters,
  '-depth',
  '-attributes',
])

// 识别 `Get-ChildItem <safeDir> ...` / `gci` / `ls` 作为安全管道源
const isSafeGetChildItemSource = (segment, state) => {
  const m = segment.match(/^(?:Get-ChildItem|gci|dir)\s+(.+)$/i)
  if (!m) {
    return false
  }
  const groups = parseArgumentGroups(m[1])
  const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
  const positional = collectPositionalGroups(groups, powershellGetChildItemValueParameters)
    .flatMap((g) => g.values)
  const sources = explicit ?? (positional.length > 0 ? [positional[0]] : [])
  if (sources.length === 0) {
    return false
  }
  return sources.every((src) => isSafeTempOrWorkspaceContainer(src, state))
}

const tryApplyLoopHeader = (segment, state) => {
  // POSIX `for <var> in <lit1> <lit2> ...`
  const posixFor = segment.match(/^for\s+([A-Za-z_]\w*)\s+in\s+(.+)$/)
  if (posixFor) {
    const key = posixFor[1].toLowerCase()
    if (protectedVariableNames.has(key)) {
      return true
    }
    const items = parseArgumentTokens(posixFor[2]).filter((t) => !t.comma).map((t) => t.text)
    if (
      items.length > 0 &&
      items.every((item) => item && !unresolvedVariablePattern.test(item) && !runtimeExpansionPattern.test(item) && !wildcardPattern.test(item))
    ) {
      state.loopListVars.set(key, items)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
    } else {
      state.loopListVars.delete(key)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
    }
    return true
  }

  // PowerShell `foreach ($d in 'a','b')`、`foreach ($d in @('a','b'))`、`foreach ($d in $targets)`
  // 或 `foreach ($d in Get-ChildItem <safeDir> ...)`
  const psForeach = segment.match(/^\$([A-Za-z_]\w*)\s+in\s+(.+)$/i)
  if (psForeach) {
    const key = psForeach[1].toLowerCase()
    if (protectedVariableNames.has(key)) {
      return true
    }
    const rhs = psForeach[2].trim()
    if (isSafeGetChildItemSource(rhs, state)) {
      state.safeChildVars.add(key)
      state.vars.delete(key)
      state.loopListVars.delete(key)
      return true
    }
    const varRef = rhs.match(/^\$([A-Za-z_]\w*)$/)
    if (varRef) {
      const refKey = varRef[1].toLowerCase()
      if (state.loopListVars.has(refKey)) {
        state.loopListVars.set(key, [...state.loopListVars.get(refKey)])
        state.vars.delete(key)
        state.safeChildVars.delete(key)
        return true
      }
      if (state.safeChildVars.has(refKey)) {
        state.safeChildVars.add(key)
        state.vars.delete(key)
        state.loopListVars.delete(key)
        return true
      }
    }
    const arrayLit = parseStaticPowerShellArrayLiteral(rhs, state)
    if (arrayLit !== null) {
      state.loopListVars.set(key, arrayLit)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
      return true
    }
    const items = parseArgumentTokens(rhs).filter((t) => !t.comma).map((t) => t.text)
    if (
      items.length > 0 &&
      items.every((item) => item && !unresolvedVariablePattern.test(item) && !runtimeExpansionPattern.test(item) && !wildcardPattern.test(item))
    ) {
      state.loopListVars.set(key, items)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
    } else {
      state.loopListVars.delete(key)
      state.vars.delete(key)
      state.safeChildVars.delete(key)
    }
    return true
  }

  return false
}

const applyDirectoryChange = (rest, state) => {
  const context = state.context
  if (!context) {
    return
  }
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const groups = parseArgumentGroups(rest)
  const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
  const positional = collectPositionalGroups(groups, powershellRemoveItemValueParameters)
    .flatMap((g) => g.values)
    .filter((v) => !/^\/d$/i.test(v))
  const rawTarget = explicit?.[0] ?? positional[0]

  if (!rawTarget) {
    state.cwd = context.protectedHome || null
    return
  }
  const stripped = stripOuterQuotes(rawTarget)
  if (stripped === '-') {
    state.cwd = null
    return
  }
  const expanded = normalizePlatformPath(
    expandTargetVariables(stripped, context, state.vars),
    context,
  )
  if (!expanded || unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded)) {
    state.cwd = null
    return
  }
  if (pathApi.isAbsolute(expanded)) {
    state.cwd = pathApi.normalize(expanded)
  } else if (state.cwd) {
    state.cwd = pathApi.resolve(state.cwd, expanded)
  } else {
    state.cwd = null
  }
}

const mergeCommandAnalysis = (target, source) => {
  target.segments.push(...source.segments)
  target.gitSegments.push(...source.gitSegments)
  target.deletions.push(...source.deletions)
  target.blockReasons.push(...source.blockReasons)
  target.unwrappedScripts.push(...source.unwrappedScripts)
}

const analyzeShellText = (text, depth = 0, analysis = createCommandAnalysis(), state = createShellState(null)) => {
  if (depth > maxCommandUnwrapDepth) {
    analysis.blockReasons.push('命令嵌套包装层数过多，无法安全确认实际执行内容。')
    return analysis
  }
  const effectiveText = depth === 0 ? stripDataHeredocBodies(text) : text
  if (depth === 0) {
    analysis.effectiveCommand = effectiveText
  } else if (effectiveText.trim()) {
    analysis.unwrappedScripts.push(effectiveText)
  }
  const shellText = stripNonShellHeredocBodies(effectiveText)
  for (const entry of splitCommandSegmentEntries(shellText)) {
    if (entry.afterStatementBreak) {
      state.lastPipeSafeChildSource = false
      state.safeChildVars.delete('_')
      state.safeChildVars.delete('psitem')
    }
    analysis.segments.push(entry.text)
    analyzeCommandSegment(entry.text, depth, analysis, state)
  }
  return analysis
}

const leadingControlKeywordPattern = /^(?:(?:do|then|else|try|catch|finally)\b\s*)+/i

const analyzeCommandSegment = (rawSegment, depth, analysis, state = createShellState(null)) => {
  if (depth > maxCommandUnwrapDepth) {
    analysis.blockReasons.push('命令嵌套包装层数过多，无法安全确认实际执行内容。')
    return
  }

  const segment = rawSegment.replace(leadingControlKeywordPattern, '').trim()
  if (!segment) {
    return
  }

  if (tryApplyLoopHeader(segment, state)) {
    state.lastPipeSafeChildSource = false
    return
  }

  if (tryApplyVariableAssignment(segment, state)) {
    return
  }

  const tokens = parseArgumentTokens(segment).filter((token) => !token.comma)
  let index = 0
  while (index < tokens.length && !tokens[index].quoted && /^[A-Za-z_]\w*=/.test(tokens[index].text)) {
    index += 1
  }
  if (index >= tokens.length) {
    return
  }

  const restFrom = (position) => (position < tokens.length ? segment.slice(tokens[position].start) : '')
  const head = commandNameOf(tokens[index].text)
  const restSegment = restFrom(index)
  analysis.segments.push(restSegment)

  // PowerShell 安全目录管道追踪：`Get-ChildItem <safeDir> | Where-Object { ... } | ForEach-Object { Remove-Item $_.FullName -Recurse }`
  // 以及直接管道 `Get-ChildItem <safeDir> | Remove-Item -Recurse`
  if (head === 'get-childitem' || head === 'gci' || head === 'dir') {
    state.lastPipeSafeChildSource = isSafeGetChildItemSource(restSegment, state)
    if (state.lastPipeSafeChildSource) {
      state.safeChildVars.add('_')
      state.safeChildVars.add('psitem')
    } else {
      state.safeChildVars.delete('_')
      state.safeChildVars.delete('psitem')
    }
    return
  }
  if (
    head === 'where-object' ||
    head === 'where' ||
    head === '?' ||
    head === 'select-object' ||
    head === 'select' ||
    head === 'sort-object' ||
    head === 'sort' ||
    head === 'get-date' ||
    head === 'test-path' ||
    head === 'split-path' ||
    head === 'measure-object' ||
    /^(?:\$_(?:\.|$)|\$psitem(?:\.|$)|-not\b|!|\.[A-Za-z_]\w*|-?\d+$)/i.test(segment)
  ) {
    // 过滤器及其块内 `$_` / `(Get-Date).AddHours(-12)` 条件表达式保留上游安全目录管道状态
    return
  }
  if (head === 'foreach-object' || head === 'foreach' || head === '%') {
    if (state.lastPipeSafeChildSource) {
      state.safeChildVars.add('_')
      state.safeChildVars.add('psitem')
    } else {
      state.safeChildVars.delete('_')
      state.safeChildVars.delete('psitem')
    }
    return
  }

  const inheritedPipeSafeSource = state.lastPipeSafeChildSource
  state.lastPipeSafeChildSource = false

  if (head === 'git') {
    analysis.gitSegments.push({
      segment: restSegment,
      ...cloneShellStateSnapshot(state),
    })
    return
  }

  if (directoryChangeCommandNames.has(head)) {
    applyDirectoryChange(restFrom(index + 1), state)
    return
  }

  if (prefixRunnerNames.has(head)) {
    const next = tokens.findIndex(
      (token, position) => position > index && interestingCommandNames.has(commandNameOf(token.text)),
    )
    if (next < 0) {
      return
    }
    const inner = createCommandAnalysis()
    analyzeCommandSegment(restFrom(next), depth + 1, inner, state)
    if (head === 'xargs') {
      // xargs 的删除目标来自标准输入，执行前无法确认。
      inner.deletions = inner.deletions.map(() => ({
        targets: [],
        ...cloneShellStateSnapshot(state),
      }))
    }
    mergeCommandAnalysis(analysis, inner)
    return
  }

  if (shellWrapperNames.has(head)) {
    let position = index + 1
    let hasCommandFlag = false
    while (position < tokens.length && !tokens[position].quoted && /^[-+]/.test(tokens[position].text)) {
      const flag = tokens[position].text
      if (/^[-+]o$/i.test(flag) || /^--(?:rcfile|init-file)$/i.test(flag)) {
        position += 2
        continue
      }
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(flag)) {
        hasCommandFlag = true
      }
      position += 1
    }
    if (hasCommandFlag && position < tokens.length) {
      analyzeShellText(unwrapQuotedScript(restFrom(position)), depth + 1, analysis, state)
    }
    return
  }

  if (head === 'cmd') {
    const position = tokens.findIndex((token, offset) => offset > index && /^\/[ck]$/i.test(token.text))
    if (position >= 0 && position + 1 < tokens.length) {
      analyzeShellText(unwrapQuotedScript(restFrom(position + 1)), depth + 1, analysis, state)
    }
    return
  }

  if (powershellHostNames.has(head)) {
    const flags = tokens.map((token) => (token.quoted ? '' : token.text.toLowerCase()))
    const encodedIndex = flags.findIndex(
      (flag, offset) =>
        offset > index && (flag === '-ec' || (flag.length >= 2 && '-encodedcommand'.startsWith(flag))),
    )
    if (encodedIndex >= 0) {
      const decoded = decodePowerShellEncodedCommand(tokens[encodedIndex + 1]?.text ?? '')
      if (decoded === null) {
        analysis.blockReasons.push('无法解码 PowerShell -EncodedCommand，无法安全确认实际执行内容。')
      } else {
        analyzeShellText(decoded, depth + 1, analysis, state)
      }
      return
    }
    const commandIndex = flags.findIndex(
      (flag, offset) => offset > index && flag.length >= 2 && '-command'.startsWith(flag),
    )
    if (commandIndex >= 0) {
      analyzeShellText(unwrapQuotedScript(restFrom(commandIndex + 1)), depth + 1, analysis, state)
      return
    }
    const fileIndex = flags.findIndex(
      (flag, offset) => offset > index && flag.length >= 2 && '-file'.startsWith(flag),
    )
    if (fileIndex >= 0) {
      return
    }
    const scriptIndex = tokens.findIndex(
      (token, offset) => offset > index && (token.quoted || !token.text.startsWith('-')),
    )
    if (scriptIndex >= 0) {
      analyzeShellText(unwrapQuotedScript(restFrom(scriptIndex)), depth + 1, analysis, state)
    }
    return
  }

  if (evalCommandNames.has(head)) {
    const scriptIndex = tokens.findIndex(
      (token, offset) => offset > index && (token.quoted || !token.text.startsWith('-')),
    )
    if (scriptIndex >= 0) {
      analyzeShellText(unwrapQuotedScript(restFrom(scriptIndex)), depth + 1, analysis, state)
    }
    return
  }

  if (head === 'find') {
    const roots = []
    let position = index + 1
    while (position < tokens.length && (tokens[position].quoted || !/^[-!(]/.test(tokens[position].text))) {
      roots.push(tokens[position].text)
      position += 1
    }
    let destructive = false
    for (let offset = position; offset < tokens.length; offset += 1) {
      if (tokens[offset].quoted) continue
      const flag = tokens[offset].text.toLowerCase()
      if (flag === '-delete') {
        destructive = true
      }
      if (/^-(?:exec|execdir|ok|okdir)$/.test(flag) && offset + 1 < tokens.length) {
        const inner = createCommandAnalysis()
        analyzeCommandSegment(restFrom(offset + 1), depth + 1, inner, state)
        analysis.segments.push(...inner.segments)
        analysis.gitSegments.push(...inner.gitSegments)
        analysis.blockReasons.push(...inner.blockReasons)
        if (inner.deletions.length > 0) {
          destructive = true
        }
      }
    }
    if (destructive) {
      // find 删除的是起点目录下的内容，按起点目录判定；未写起点时默认是相对的 `.`。
      analysis.deletions.push({
        targets: roots.length > 0 ? roots : ['.'],
        ...cloneShellStateSnapshot(state),
      })
    }
    return
  }

  const groups = parseArgumentGroups(restFrom(index + 1))
  const parameterGroups = groups.filter((group) => group.parameter)

  if (head === 'rm') {
    if (parameterGroups.some((group) => isRecursiveDeleteFlag(group))) {
      const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
      const positional = collectPositionalGroups(groups, powershellRemoveItemValueParameters)
        .flatMap((group) => group.values)
      analysis.deletions.push({
        targets: explicit ?? positional,
        ...cloneShellStateSnapshot(state),
      })
    }
    return
  }

  if (powershellDeleteNames.has(head)) {
    // 症状：不带 `-Recurse` 的单文件 `Remove-Item` / `ri` 曾一律按递归删除拦截，占历史误报的 58.9%
    // （2026-12-06 扫描 45,225 条真实历史命令实测：308 / 523）。与 `rm` / `rmdir` / `del` 对齐，仅递归时触发高危拦截。
    if (!parameterGroups.some((group) => isRecursiveDeleteFlag(group))) {
      return
    }
    const explicit = findNamedArgumentValues(groups, powershellPathParameterNames)
    const positional = collectPositionalGroups(groups, powershellRemoveItemValueParameters)[0]
    const targets = explicit ?? positional?.values ?? []
    // `Get-ChildItem <safeDir> | Remove-Item -Recurse -Force` 直接由安全管道提供目标
    if (targets.length === 0 && inheritedPipeSafeSource) {
      return
    }
    analysis.deletions.push({
      targets,
      ...cloneShellStateSnapshot(state),
    })
    return
  }

  if (cmdDeleteNames.has(head)) {
    const values = groups.filter((group) => !group.parameter).flatMap((group) => group.values)
    const recursive =
      values.some((value) => /^\/s$/i.test(value)) ||
      parameterGroups.some((group) => isRecursiveDeleteFlag(group))
    if (recursive) {
      analysis.deletions.push({
        targets:
          findNamedArgumentValues(groups, powershellPathParameterNames) ??
          values.filter((value) => !/^\/[a-z]+$/i.test(value)),
        ...cloneShellStateSnapshot(state),
      })
    }
  }
}

const normalizeComparablePath = (value, pathApi) => {
  const normalized = pathApi.normalize(value)
  const withoutTrailing = normalized.length > pathApi.parse(normalized).root.length
    ? normalized.replace(/[\\/]+$/g, '')
    : normalized
  return process.platform === 'win32' || pathApi === path.win32
    ? withoutTrailing.toLowerCase()
    : withoutTrailing
}

const isSamePath = (left, right, pathApi) =>
  normalizeComparablePath(left, pathApi) === normalizeComparablePath(right, pathApi)

const pathContains = (parent, child, pathApi) => {
  const normalizedParent = normalizeComparablePath(parent, pathApi)
  const normalizedChild = normalizeComparablePath(child, pathApi)
  if (normalizedParent === normalizedChild) {
    return true
  }
  const relative = pathApi.relative(normalizedParent, normalizedChild)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(relative)
}

const expandKnownHomeVariables = (value, protectedHome) => {
  let expanded = value.trim()
  if (!protectedHome) {
    return expanded
  }

  expanded = expanded
    .replace(/\$env:(?:HOME|USERPROFILE)\b/gi, protectedHome)
    .replace(/\$\{(?:HOME|USERPROFILE)\}/gi, protectedHome)
    .replace(/\$(?:HOME|USERPROFILE)\b/gi, protectedHome)
    .replace(/%(?:HOME|USERPROFILE)%/gi, protectedHome)

  if (expanded === '~') {
    return protectedHome
  }
  if (/^~[\\/]/.test(expanded)) {
    return path.join(protectedHome, expanded.slice(2))
  }
  return expanded
}

const expandKnownTempVariables = (value, primaryTempDir) => {
  if (!primaryTempDir) {
    return value
  }
  return value
    .replace(/\$\(\s*cygpath\b[^)]*(?:\$TEMP|\$TMP|\$TMPDIR|\$\{TEMP\}|\$\{TMP\}|\$\{TMPDIR\})[^)]*\)/gi, primaryTempDir)
    .replace(/\$env:(?:TEMP|TMP|TMPDIR)\b/gi, primaryTempDir)
    .replace(/\$\{(?:TEMP|TMP|TMPDIR)\}/gi, primaryTempDir)
    .replace(/\$(?:TEMP|TMP|TMPDIR)\b/gi, primaryTempDir)
    .replace(/%(?:TEMP|TMP|TMPDIR)%/gi, primaryTempDir)
    .replace(/(?:\$env:LOCALAPPDATA|\$\{LOCALAPPDATA\}|\$LOCALAPPDATA|%LOCALAPPDATA%)[\\/]Temp(?=$|[\\/])/gi, primaryTempDir)
}

const expandLocalVariables = (value, localVars) => {
  if (!localVars || localVars.size === 0 || !value.includes('$')) {
    return value
  }
  return value
    .replace(/\$\{([A-Za-z_]\w*)\}/g, (match, name) => {
      const key = name.toLowerCase()
      return !protectedVariableNames.has(key) && localVars.has(key) ? localVars.get(key) : match
    })
    .replace(/\$([A-Za-z_]\w*)\b/g, (match, name) => {
      const key = name.toLowerCase()
      return !protectedVariableNames.has(key) && localVars.has(key) ? localVars.get(key) : match
    })
}

const expandTargetVariables = (value, context, localVars = null) => {
  let expanded = stripOuterQuotes(value)
  expanded = expandLocalVariables(expanded, localVars)
  expanded = expandKnownHomeVariables(expanded, context?.protectedHome ?? '')
  expanded = expandKnownTempVariables(expanded, context?.primaryTempDir ?? '')
  return expanded
}

// 症状：Windows Git Bash / MSYS2 把盘符路径写成 `/d/<项目>/tmp`，
//   `path.win32.normalize` 会丢掉盘符变成 `\d\<项目>\tmp`，导致工作区内合法删除被判越界
//   （同时 `/c/Users/...` 也逃过主目录检查）。这里统一折回 `<盘符>:\...`，并把 `/tmp/...` 映射到系统临时目录。
const normalizePlatformPath = (value, context) => {
  const trimmed = value.trim()
  if (!trimmed || context?.platform !== 'win32') {
    return trimmed
  }
  const msysDrive = trimmed.match(/^\/([a-zA-Z])(?:\/(.*)|$)$/)
  if (msysDrive) {
    const drive = msysDrive[1].toUpperCase()
    const rest = (msysDrive[2] ?? '').replace(/\//g, '\\')
    return rest ? `${drive}:\\${rest}` : `${drive}:\\`
  }
  const wslDrive = trimmed.match(/^\/mnt\/([a-zA-Z])(?:\/(.*)|$)$/i)
  if (wslDrive) {
    const drive = wslDrive[1].toUpperCase()
    const rest = (wslDrive[2] ?? '').replace(/\//g, '\\')
    return rest ? `${drive}:\\${rest}` : `${drive}:\\`
  }
  const posixTmp = trimmed.match(/^\/tmp(?:\/(.*)|$)$/i)
  if (posixTmp && context?.primaryTempDir) {
    const rest = (posixTmp[1] ?? '').replace(/\//g, '\\')
    return rest ? path.win32.join(context.primaryTempDir, rest) : context.primaryTempDir
  }
  return trimmed
}

const resolveExistingPath = (candidate, pathApi) => {
  try {
    return fs.realpathSync.native(candidate)
  } catch {
    let current = candidate
    const suffix = []
    while (current && current !== pathApi.dirname(current)) {
      if (fs.existsSync(current)) {
        try {
          return pathApi.join(fs.realpathSync.native(current), ...suffix.reverse())
        } catch {
          break
        }
      }
      suffix.push(pathApi.basename(current))
      current = pathApi.dirname(current)
    }
    return candidate
  }
}

const resolveBooleanSetting = (explicitValue, environmentValue, fallback) => {
  if (typeof explicitValue === 'boolean') {
    return explicitValue
  }
  if (environmentValue === '1') {
    return true
  }
  if (environmentValue === '0') {
    return false
  }
  return fallback
}

const createAssessmentContext = (input, options) => {
  const platform = options.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const workspaceRoot =
    options.workspaceRoot ??
    process.env.CHILL_VIBE_PROTECTED_WORKSPACE ??
    (typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd : process.cwd())
  const protectedHome = options.protectedHome ?? process.env.CHILL_VIBE_PROTECTED_HOME ?? ''
  const codexHome = options.codexHome ?? process.env.CHILL_VIBE_PROTECTED_CODEX_HOME ?? ''
  const appDataDir = options.appDataDir ?? process.env.CHILL_VIBE_PROTECTED_APP_DATA ?? ''
  const protectedAnchors = [workspaceRoot, protectedHome, codexHome, appDataDir]
    .filter(Boolean)
    .map((entry) => resolveExistingPath(pathApi.normalize(entry), pathApi))

  const rawTempDirs = options.tempDirs ?? [
    os.tmpdir(),
    ...(platform !== 'win32' ? ['/tmp'] : []),
  ]
  const resolvedTempDirs = []
  for (const dir of rawTempDirs) {
    if (!dir || typeof dir !== 'string' || !pathApi.isAbsolute(dir)) {
      continue
    }
    const resolved = resolveExistingPath(pathApi.normalize(dir), pathApi)
    // 如果某个临时目录本身包住了受保护锚点（例如单测把假工作区和假主目录直接建在 os.tmpdir() 下），
    // 就绝不把它当成可自由清理的临时根，避免放行同级无关目录。
    if (protectedAnchors.some((anchor) => pathContains(resolved, anchor, pathApi))) {
      continue
    }
    resolvedTempDirs.push(resolved)
  }

  const toolWorkdir =
    typeof input?.tool_input?.workdir === 'string' && input.tool_input.workdir.trim()
      ? input.tool_input.workdir.trim()
      : typeof input?.tool_input?.dir_path === 'string' && input.tool_input.dir_path.trim()
        ? input.tool_input.dir_path.trim()
        : null
  const inputCwd =
    typeof input?.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : null
  const rawInitialCwd = toolWorkdir
    ? pathApi.isAbsolute(toolWorkdir)
      ? toolWorkdir
      : pathApi.resolve(inputCwd ?? workspaceRoot, toolWorkdir)
    : (inputCwd ?? workspaceRoot)

  const resolvedWorkspace = workspaceRoot
    ? resolveExistingPath(pathApi.normalize(workspaceRoot), pathApi)
    : ''

  return {
    platform,
    workspaceRoot,
    resolvedWorkspace,
    initialCwd: rawInitialCwd,
    protectedHome,
    codexHome,
    appDataDir,
    protectedAnchors,
    primaryTempDir: resolvedTempDirs[0] ?? '',
    safeTempDirs: resolvedTempDirs,
    resolvedTempDirs,
    mountPoints: options.mountPoints ?? readLinuxMountPoints(platform),
  }
}

const isDirectSafeTempRoot = (candidate, context, pathApi) => {
  if (context.safeTempDirs.some((tempDir) => isSamePath(candidate, tempDir, pathApi))) {
    return true
  }
  if (context.platform === 'win32' && /^[a-zA-Z]:\\(?:temp|tmp)$/i.test(normalizeComparablePath(candidate, pathApi))) {
    if (!context.protectedAnchors.some((anchor) => pathContains(candidate, anchor, pathApi))) {
      return true
    }
  }
  return false
}

const isInsideSafeTempDirectory = (candidate, context, pathApi) => {
  for (const tempDir of context.safeTempDirs) {
    if (!isSamePath(candidate, tempDir, pathApi) && pathContains(tempDir, candidate, pathApi)) {
      return true
    }
  }
  if (context.platform === 'win32') {
    const driveTempMatch = candidate.match(/^([a-zA-Z]:\\(?:temp|tmp))\\.+$/i)
    if (driveTempMatch) {
      const driveTempRoot = driveTempMatch[1]
      if (!context.protectedAnchors.some((anchor) => pathContains(driveTempRoot, anchor, pathApi))) {
        return true
      }
    }
  }
  return false
}

const assessWorkspaceWriteTarget = (rawTarget, context) => {
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const stripped = stripOuterQuotes(rawTarget)
  const expanded = normalizePlatformPath(
    expandKnownHomeVariables(stripped, context.protectedHome),
    context,
  )

  if (!expanded) {
    return '项目写入目标为空，无法安全确认范围。'
  }
  if (unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded)) {
    return `项目写入目标包含未解析或运行时展开表达式：${stripped}`
  }
  if (wildcardPattern.test(expanded)) {
    return `项目写入目标包含通配符，无法安全确认最终范围：${stripped}`
  }

  const workspaceRoot = resolveExistingPath(
    pathApi.resolve(context.workspaceRoot),
    pathApi,
  )
  const lexicalTarget = pathApi.isAbsolute(expanded)
    ? pathApi.normalize(expanded)
    : pathApi.resolve(context.workspaceRoot, expanded)
  const candidate = resolveExistingPath(lexicalTarget, pathApi)

  if (!pathContains(workspaceRoot, candidate, pathApi)) {
    return `不允许修改当前项目文件夹之外的路径：${candidate}`
  }

  return null
}

const assessWorkspaceWriteTargets = (targets, context) => {
  for (const target of targets) {
    const reason = assessWorkspaceWriteTarget(target, context)
    if (reason) {
      return reason
    }
  }
  return null
}

const readLinuxMountPoints = (platform) => {
  if (platform !== 'linux') {
    return []
  }

  try {
    return fs
      .readFileSync('/proc/self/mountinfo', 'utf8')
      .split(/\r?\n/)
      .flatMap((line) => {
        const encodedMountPoint = line.split(' ')[4]
        if (!encodedMountPoint) {
          return []
        }
        return [encodedMountPoint.replace(/\\([0-7]{3})/g, (_match, octal) =>
          String.fromCharCode(Number.parseInt(octal, 8)))]
      })
  } catch {
    return []
  }
}

const assessResolvedCandidate = (candidate, context, pathApi) => {
  const root = pathApi.parse(candidate).root
  if (isSamePath(candidate, root, pathApi)) {
    return `不能删除文件系统根目录：${candidate}`
  }

  const insideSafeTemp = isInsideSafeTempDirectory(candidate, context, pathApi)

  const segments = normalizeComparablePath(candidate, pathApi).split(/[\\/]+/)
  if (segments.includes('.git') && !insideSafeTemp) {
    return `不能递归删除 Git 元数据：${candidate}`
  }

  for (const mountPoint of context.mountPoints) {
    if (!mountPoint || !pathApi.isAbsolute(mountPoint)) {
      continue
    }
    const resolvedMountPoint = resolveExistingPath(pathApi.normalize(mountPoint), pathApi)
    if (pathContains(candidate, resolvedMountPoint, pathApi)) {
      return `递归删除会穿过挂载点，已阻止：${resolvedMountPoint}`
    }
  }

  const workspaceRoot = context.workspaceRoot
  const insideWorkspace = Boolean(
    workspaceRoot &&
    !isSamePath(candidate, workspaceRoot, pathApi) &&
    pathContains(workspaceRoot, candidate, pathApi),
  )
  if (workspaceRoot && pathContains(candidate, workspaceRoot, pathApi)) {
    return `删除目标会覆盖工作区根目录：${candidate}`
  }

  for (const protectedTree of [context.codexHome, context.appDataDir].filter(Boolean)) {
    if (
      pathContains(candidate, protectedTree, pathApi) ||
      pathContains(protectedTree, candidate, pathApi)
    ) {
      return `删除目标位于受保护的数据目录：${candidate}`
    }
  }

  if (context.protectedHome) {
    if (pathContains(candidate, context.protectedHome, pathApi)) {
      return `删除目标会覆盖用户主目录：${candidate}`
    }
    if (pathContains(context.protectedHome, candidate, pathApi) && !insideWorkspace && !insideSafeTemp) {
      return `不能递归删除工作区之外的用户主目录数据：${candidate}`
    }
  }

  if (!insideWorkspace && !insideSafeTemp) {
    return `不能递归删除工作区之外的路径：${candidate}`
  }

  return null
}

const isSafeChildVarReference = (raw, safeChildVars) => {
  if (!safeChildVars || safeChildVars.size === 0) {
    return false
  }
  const m = raw.trim().match(/^\$([A-Za-z_]\w*)(?:\.(?:FullName|PSPath|Name))?$/i)
  if (!m) {
    return false
  }
  return safeChildVars.has(m[1].toLowerCase())
}

const assessSingleTarget = (rawTarget, context, targetMeta = {}) => {
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const stripped = stripOuterQuotes(rawTarget)

  // 安全枚举子项变量（如 `Get-ChildItem $env:TEMP | ForEach-Object { Remove-Item $_.FullName -Recurse }`
  // 或 `foreach ($d in Get-ChildItem tmp -Directory) { Remove-Item $d.FullName -Recurse }`）
  if (isSafeChildVarReference(stripped, targetMeta.safeChildVarsSnapshot)) {
    return null
  }

  // 解析内联 PowerShell 路径表达式（如 `(Join-Path $env:TEMP 'qpt_test')`、`(Resolve-Path 'tmp/a').Path`）
  const baseCwd = targetMeta.baseCwd !== undefined ? targetMeta.baseCwd : context.initialCwd
  let effectiveRaw = stripped
  if (/^\(\s*(?:Join-Path|Resolve-Path)\b/i.test(stripped)) {
    const inlineResolved = resolveLiteralExpression(stripped, {
      cwd: baseCwd,
      vars: targetMeta.varsSnapshot ?? new Map(),
      context,
    })
    if (inlineResolved !== null) {
      effectiveRaw = inlineResolved
    }
  }

  const expanded = normalizePlatformPath(
    expandTargetVariables(effectiveRaw, context, targetMeta.varsSnapshot ?? null),
    context,
  )

  if (!expanded || expanded === '.' || expanded === '..') {
    return '删除目标是工作区根或其上级，已阻止。'
  }
  if (unresolvedVariablePattern.test(expanded)) {
    return `删除目标仍包含未解析变量：${stripped}`
  }
  if (runtimeExpansionPattern.test(expanded)) {
    return `删除目标包含运行时展开表达式，范围无法安全确认：${stripped}`
  }
  if (wildcardPattern.test(expanded)) {
    // 仅允许静态父目录已严格落入工作区子目录或系统临时目录子目录内、且不含 `..` 的局部通配符
    // （例如 `tmp/shots/list*.json`、`dist/release-*`，或先 `cd /tmp/fx` / `cd shots` 后的 `rm -rf *` / `rm -rf _w_*.js`）；
    // 工作区根、临时目录根或主目录下的无前缀通配符（`cd <ws> && rm -rf *`、`rm -rf $TEMP/*`、`~/*`）一律拦截。
    const rawParts = expanded.split(/[\\/]+/)
    if (rawParts.includes('..')) {
      return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
    }
    const firstWildcardIdx = rawParts.findIndex((part) => wildcardPattern.test(part))
    let resolvedParent = null
    if (firstWildcardIdx === 0) {
      // 无目录前缀的相对通配符（如 `rm -rf *`、`rm -rf _w_*.js`）：仅当当前 baseCwd 本身已是安全子目录
      // （工作区严格子目录或临时目录严格子目录）时才允许；绝不允许在工作区根或临时目录根直接 `rm -rf *`。
      if (!baseCwd) {
        return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
      }
      resolvedParent = resolveExistingPath(pathApi.normalize(baseCwd), pathApi)
    } else if (firstWildcardIdx > 0) {
      const prefixParts = rawParts.slice(0, firstWildcardIdx)
      const staticParentRaw = expanded.startsWith('/') || expanded.startsWith('\\')
        ? `/${prefixParts.filter(Boolean).join('/')}`
        : prefixParts.join(pathApi.sep)
      if (!staticParentRaw || staticParentRaw === '..') {
        return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
      }
      if (staticParentRaw === '.') {
        if (!baseCwd) {
          return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
        }
        resolvedParent = resolveExistingPath(pathApi.normalize(baseCwd), pathApi)
      } else {
        if (!pathApi.isAbsolute(staticParentRaw) && !baseCwd) {
          return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
        }
        const lexicalParent = pathApi.isAbsolute(staticParentRaw)
          ? pathApi.normalize(staticParentRaw)
          : pathApi.resolve(baseCwd, staticParentRaw)
        resolvedParent = resolveExistingPath(lexicalParent, pathApi)
      }
    } else {
      return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
    }

    const parentReason = assessResolvedCandidate(resolvedParent, context, pathApi)
    if (parentReason) {
      // 允许系统临时目录根（含 `<盘符>:\Temp`）下带明确字面量前缀的局部通配符（如 `$TEMP/job-profile-*`、`/d/Temp/probe-*`），
      // 仍严格阻止 `$TEMP/*`、`/d/Temp/*`、工作区根或主目录通配符。
      const directTempRoot = isDirectSafeTempRoot(resolvedParent, context, pathApi)
      const wildcardPart = rawParts[firstWildcardIdx] ?? ''
      const literalPrefixLen = wildcardPart.search(wildcardPattern)
      const hasSafePrefix =
        directTempRoot &&
        literalPrefixLen >= 2 &&
        !/^\.+$/.test(wildcardPart.slice(0, literalPrefixLen))
      if (!hasSafePrefix) {
        return `递归删除目标包含通配符，范围无法安全确认：${stripped}`
      }
    }
    return null
  }

  if (!pathApi.isAbsolute(expanded) && !baseCwd) {
    return `递归删除必须使用明确的工作区内绝对路径，避免工具 workdir 或中途切换目录扩大范围：${stripped}`
  }

  const lexicalTarget = pathApi.isAbsolute(expanded)
    ? pathApi.normalize(expanded)
    : pathApi.resolve(baseCwd, expanded)
  const candidate = resolveExistingPath(lexicalTarget, pathApi)

  return assessResolvedCandidate(candidate, context, pathApi)
}

const assessTarget = (rawTarget, context, targetMeta = {}) => {
  const expandedList = expandTargetListWithLoops(stripOuterQuotes(rawTarget), targetMeta.loopListVarsSnapshot)
  for (const item of expandedList) {
    const reason = assessSingleTarget(item, context, targetMeta)
    if (reason) {
      return reason
    }
  }
  return null
}

// 检查 git 破坏性操作是否作用在一个独立 scratch worktree / 临时克隆目录内
// （目录必须严格位于系统临时目录子目录内，或位于工作区严格子目录内，绝不放行工作区根目录本身）。
const isGitTargetIsolatedScratchDir = (gitDirArg, context, meta) => {
  if (!context) {
    return false
  }
  const pathApi = context.platform === 'win32' ? path.win32 : path.posix
  const baseCwd = meta.baseCwd !== undefined ? meta.baseCwd : context.initialCwd
  let effectiveDir = null
  if (gitDirArg) {
    const expanded = normalizePlatformPath(
      expandTargetVariables(stripOuterQuotes(gitDirArg), context, meta.varsSnapshot ?? null),
      context,
    )
    if (!expanded || unresolvedVariablePattern.test(expanded) || runtimeExpansionPattern.test(expanded) || wildcardPattern.test(expanded)) {
      return false
    }
    if (pathApi.isAbsolute(expanded)) {
      effectiveDir = pathApi.normalize(expanded)
    } else if (baseCwd) {
      effectiveDir = pathApi.resolve(baseCwd, expanded)
    }
  } else if (baseCwd) {
    effectiveDir = pathApi.normalize(baseCwd)
  }

  if (!effectiveDir) {
    return false
  }
  const resolved = resolveExistingPath(effectiveDir, pathApi)
  // 必须是系统临时目录的严格子目录，或者工作区的严格子目录（绝不能是工作区根目录或其祖先）。
  if (isInsideSafeTempDirectory(resolved, context, pathApi)) {
    return true
  }
  if (
    context.resolvedWorkspace &&
    !isSamePath(resolved, context.resolvedWorkspace, pathApi) &&
    pathContains(context.resolvedWorkspace, resolved, pathApi)
  ) {
    // 若在工作区子目录里执行，需确保它看起来像独立 worktree / 临时副本目录
    // （避免在工作区普通源码目录 `cd src && git reset --hard` 被放行影响整仓！）。
    // 只有显式传 `-C <subdir>` 或目录名/路径包含 tmp/temp/wt/worktree/scratch/head/clean/stage 等隔离副本标记，
    // 或磁盘上存在 `.git` 独立文件/目录时，才视为独立 worktree。
    const rel = pathApi.relative(context.resolvedWorkspace, resolved).replace(/\\/g, '/')
    const hasIsolatedMarker = /(?:^|\/)(?:tmp|temp|_tmp|\.tmp|worktrees?|\.claude\/worktrees|[^/]*(?:wt|worktree|scratch|head|verify|check|clean|staging)[^/]*)(?:\/|$)/i.test(rel)
    if (gitDirArg && hasIsolatedMarker) {
      return true
    }
    if (hasIsolatedMarker) {
      return true
    }
    try {
      if (fs.existsSync(pathApi.join(resolved, '.git'))) {
        return true
      }
    } catch {
      // ignore fs error
    }
  }
  return false
}

const assessGitCommand = (command, context, meta = {}) => {
  const tokens = parseArgumentTokens(command).filter((t) => !t.comma)
  if (tokens.length < 2 || commandNameOf(tokens[0].text) !== 'git') {
    return null
  }

  // 跳过 git 顶层选项（如 `-C <dir>`、`-c key=val`、`--no-pager`）找到真实子命令，并记录 `-C <dir>`。
  let subIndex = 1
  let gitDirArg = null
  while (subIndex < tokens.length && !tokens[subIndex].quoted && tokens[subIndex].text.startsWith('-')) {
    const opt = tokens[subIndex].text
    if (opt === '-C' && subIndex + 1 < tokens.length) {
      gitDirArg = tokens[subIndex + 1].text
      subIndex += 2
      continue
    }
    if (/^-(?:c|git-dir|work-tree|namespace|super-prefix)$/.test(opt) || /^--(?:git-dir|work-tree|namespace)$/.test(opt)) {
      subIndex += 2
    } else {
      subIndex += 1
    }
  }
  if (subIndex >= tokens.length) {
    return null
  }

  // 针对临时目录或工作区独立 scratch worktree 的 git checkout/clean/reset/restore 不影响主工作区。
  const inIsolatedScratch = isGitTargetIsolatedScratchDir(gitDirArg, context, meta)

  const subcommand = tokens[subIndex].text.toLowerCase()
  const restTokens = tokens.slice(subIndex + 1)

  if (subcommand === 'clean') {
    const dashDashIndex = restTokens.findIndex((t) => !t.quoted && t.text === '--')
    const optionTokens = dashDashIndex >= 0 ? restTokens.slice(0, dashDashIndex) : restTokens
    const explicitPaths = dashDashIndex >= 0 ? restTokens.slice(dashDashIndex + 1).map((t) => t.text) : []

    const hasForce = optionTokens.some(
      (t) => !t.quoted && (/^--force$/i.test(t.text) || /^-[A-Za-z]*f[A-Za-z]*$/i.test(t.text)),
    )
    const hasDryRun = optionTokens.some(
      (t) => !t.quoted && (/^--dry-run$/i.test(t.text) || /^-[A-Za-z]*n[A-Za-z]*$/i.test(t.text)),
    )
    if (!hasForce || hasDryRun || inIsolatedScratch) {
      return null
    }
    if (explicitPaths.length > 0 && context) {
      const allExplicitSafe = explicitPaths.every(
        (p) => !wildcardPattern.test(p) && assessTarget(p, context, meta) === null,
      )
      if (allExplicitSafe) {
        return null
      }
    }
    return '已阻止 git clean -f；它可能永久删除未跟踪文件。'
  }

  if (subcommand === 'reset') {
    if (inIsolatedScratch) {
      return null
    }
    if (restTokens.some((t) => !t.quoted && /^--hard$/i.test(t.text))) {
      return '已阻止 git reset --hard；它可能永久丢失未提交修改。'
    }
    return null
  }

  if (subcommand === 'restore') {
    if (inIsolatedScratch) {
      return null
    }
    const dashDashIndex = restTokens.findIndex((t) => !t.quoted && t.text === '--')
    const optionTokens = dashDashIndex >= 0 ? restTokens.slice(0, dashDashIndex) : restTokens
    const hasStaged = optionTokens.some(
      (t) => !t.quoted && (t.text === '--staged' || /^-[A-Za-z]*S[A-Za-z]*$/.test(t.text)),
    )
    const hasWorktree = optionTokens.some(
      (t) => !t.quoted && (t.text === '--worktree' || /^-[A-Za-z]*W[A-Za-z]*$/.test(t.text)),
    )
    // `git restore --staged .`（不带 `--worktree`）仅取消暂存，绝不改动工作区文件。
    if (hasStaged && !hasWorktree) {
      return null
    }
    const targetTokens = dashDashIndex >= 0
      ? restTokens.slice(dashDashIndex + 1)
      : restTokens.filter((t) => t.quoted || !t.text.startsWith('-'))
    if (targetTokens.some((t) => t.text === '.' || t.text === './' || t.text === '.\\')) {
      return '已阻止工作区级 git restore；请指定明确文件范围。'
    }
    return null
  }

  if (subcommand === 'checkout') {
    if (inIsolatedScratch) {
      return null
    }
    const dashDashIndex = restTokens.findIndex((t) => !t.quoted && t.text === '--')
    if (dashDashIndex >= 0) {
      const targetTokens = restTokens.slice(dashDashIndex + 1)
      if (targetTokens.some((t) => t.text === '.' || t.text === './' || t.text === '.\\')) {
        return '已阻止工作区级 git checkout -- .；它可能丢失未提交修改。'
      }
    }
    return null
  }

  return null
}

export const assessCodexToolUse = (input, options = {}) => {
  const toolName = typeof input?.tool_name === 'string' ? input.tool_name : ''
  const destructiveCommandProtectionEnabled = resolveBooleanSetting(
    options.destructiveCommandProtectionEnabled,
    process.env.CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED,
    true,
  )
  const outsideWorkspaceWriteEnabled = resolveBooleanSetting(
    options.outsideWorkspaceWriteEnabled,
    process.env.CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED,
    true,
  )
  const context = createAssessmentContext(input, options)

  if (directWriteToolPattern.test(toolName)) {
    if (outsideWorkspaceWriteEnabled) {
      return { allowed: true }
    }

    const targets = extractDirectWriteTargets(toolName, input?.tool_input)
    if (targets.length === 0) {
      return {
        allowed: false,
        reason: `无法安全确定 ${toolName || '文件工具'} 的最终写入路径。`,
      }
    }

    const reason = assessWorkspaceWriteTargets(targets, context)
    return reason ? { allowed: false, reason } : { allowed: true }
  }

  if (!shellToolPattern.test(toolName)) {
    return { allowed: true }
  }

  const command = normalizeCommand(input?.tool_input?.command)
  if (!command) {
    return { allowed: true }
  }

  const shellState = createShellState(context)
  const analysis = analyzeShellText(command, 0, createCommandAnalysis(), shellState)
  const effectiveCommand = analysis.effectiveCommand || command
  const segments = [...new Set(analysis.segments)]

  if (!outsideWorkspaceWriteEnabled) {
    for (const segment of segments) {
      const writeTargets = extractSegmentWriteTargets(segment)
      if (writeTargets.length === 0 && isShellWriteCommand(segment)) {
        return {
          allowed: false,
          reason: '检测到文件写入命令，但无法安全确定最终目标是否位于当前项目内。',
        }
      }
      const writeReason = assessWorkspaceWriteTargets(writeTargets, context)
      if (writeReason) {
        return { allowed: false, reason: writeReason }
      }
    }
    const functionWriteReason = assessWorkspaceWriteTargets(extractFunctionTargets(effectiveCommand), context)
    if (functionWriteReason) {
      return { allowed: false, reason: functionWriteReason }
    }
  }

  if (!destructiveCommandProtectionEnabled) {
    return { allowed: true }
  }

  for (const gitEntry of analysis.gitSegments) {
    const gitReason = assessGitCommand(gitEntry.segment, context, gitEntry)
    if (gitReason) {
      return { allowed: false, reason: gitReason }
    }
  }

  if (analysis.blockReasons.length > 0) {
    return { allowed: false, reason: analysis.blockReasons[0] }
  }

  if (automaticTemporaryCleanupPattern.test(effectiveCommand) && bindMountPattern.test(effectiveCommand)) {
    return {
      allowed: false,
      reason: '已阻止把绑定挂载放入会自动递归清理的 TemporaryDirectory；异常退出可能删除真实挂载内容。',
    }
  }

  const fnAnalysis = analyzeRecursiveFunctionCalls(
    effectiveCommand,
    shellState.vars,
    segments,
    analysis.unwrappedScripts,
    shellState,
  )
  const destructive = analysis.deletions.length > 0 || fnAnalysis.hasRecursiveCall

  if (!destructive) {
    return { allowed: true }
  }

  if (powershellHomeAssignmentPattern.test(effectiveCommand)) {
    return {
      allowed: false,
      reason: '已阻止给 PowerShell 自动变量 $HOME（变量名不区分大小写）赋值后继续递归删除。',
    }
  }

  if (fnAnalysis.hasDynamicTarget) {
    return {
      allowed: false,
      reason: '递归删除目标由运行时表达式计算，Chill Vibe 无法在执行前确认最终路径。',
    }
  }

  if (
    analysis.deletions.some((deletion) => deletion.targets.length === 0) ||
    (analysis.deletions.length === 0 && !fnAnalysis.hasRecursiveCall && fnAnalysis.targets.length === 0)
  ) {
    return {
      allowed: false,
      reason: '检测到递归删除，但无法安全确定最终目标。请改用明确的工作区子目录。',
    }
  }

  for (const deletion of analysis.deletions) {
    for (const target of deletion.targets) {
      const reason = assessTarget(target, context, deletion)
      if (reason) {
        return { allowed: false, reason }
      }
    }
  }

  for (const target of fnAnalysis.targets) {
    const reason = assessTarget(target, context)
    if (reason) {
      return { allowed: false, reason }
    }
  }

  return { allowed: true }
}

const readStdin = async () => {
  let content = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    content += chunk
  }
  return content
}

// 症状：攻形检测开着，`curl ... | bash` 仍然真的执行了，事后才停流。
// 根因：曾用退出码 3 来和常规高风险操作区分。但 Claude CLI 2.1.263 与 Codex CLI
//   0.153.4 的 PreToolUse 契约里只有 2 被当作阻断，二进制内原文：
//     Exit code 2 - show stderr to model and block tool call
//     Other exit codes - show stderr to user only but continue with tool call
//   于是 3 走 hook_non_blocking_error 分支，命令照跑 —— 安全开关制造了「已防护」
//   的错觉，比没有这个开关更危险。
// 为什么不能换写法：两类拦截都必须真阻断，所以退出码只能同为 2；渲染层需要的
//   「是攻形还是常规」改由 stderr 里的 ASCII 哨兵承担（见 attackPatternStderrMarker）。
//   CLI 不会把 hook 退出码结构化透传给渲染层，本来就只能读正文。
export const attackPatternExitCode = 2
export const destructiveCommandExitCode = 2

// 纯 ASCII 哨兵：中文说明经 cmd 包装层可能被 GBK 解码损坏，届时中文匹配会静默
// 失配、拦截功能无声消失。哨兵不含非 ASCII 字符，任何单字节编码下都原样存活。
export const attackPatternStderrMarker = 'CHILL_VIBE_ATTACK_PATTERN_BLOCK'

/** 子命令段（已展开 bash -c / powershell -Command / cmd /c 等包装层）里是否有会启动重任务的命令。 */
export const isHeavyShellToolCommand = (command) => {
  const normalized = normalizeCommand(command)
  if (!normalized) {
    return false
  }
  return isHeavyShellCommand([...new Set(analyzeShellText(normalized).segments)])
}

// AI 内存预算（docs/specs/agent-memory-budget）：只在攻形 / 危险命令 / 越界写都放行后才检查。
// 与上面的防护相反，这里一律 fail-open —— 探测超时、出错都放行，绝不能因为测内存把 agent 卡死。
const assessMemoryBudgetForToolUse = async (input, env, probeMemory) => {
  const budget = readMemoryBudgetFromEnv(env)
  if (!budget) {
    return null
  }
  const toolName = typeof input?.tool_name === 'string' ? input.tool_name : ''
  if (!shellToolPattern.test(toolName) || /^write_stdin$/i.test(toolName)) {
    return null
  }
  try {
    if (!isHeavyShellToolCommand(input?.tool_input?.command)) {
      return null
    }
    const snapshot = await probeMemory({ budget })
    if (!snapshot) {
      return null
    }
    const verdict = evaluateMemoryBudget(snapshot, budget)
    return verdict.allowed ? null : { exitCode: memoryBudgetExitCode, reason: verdict.reason, raw: true }
  } catch {
    return null
  }
}

export const memoryBudgetExitCode = 2

export const evaluateToolUse = async (input, options = {}) => {
  const env = options.env ?? process.env
  const attackPatternsEnabled = resolveBooleanSetting(
    undefined,
    env.CHILL_VIBE_ATTACK_PATTERN_PROTECTION_ENABLED,
    false,
  )
  if (attackPatternsEnabled) {
    const matches = detectAttackPatterns(input)
    if (matches.length > 0) {
      return {
        exitCode: attackPatternExitCode,
        reason: [
          attackPatternStderrMarker,
          formatAttackPatternReason(matches),
          '',
          `命中内容：${matches[0].sample}`,
          '',
          '该形状在工作流中没有合法用途，已按疑似攻击处理。命令未执行，是否继续由你决定。',
        ].join(String.fromCharCode(10)),
      }
    }
  }

  const result = assessCodexToolUse(
    input,
    options.env
      ? {
          workspaceRoot: env.CHILL_VIBE_PROTECTED_WORKSPACE,
          protectedHome: env.CHILL_VIBE_PROTECTED_HOME,
          codexHome: env.CHILL_VIBE_PROTECTED_CODEX_HOME,
          appDataDir: env.CHILL_VIBE_PROTECTED_APP_DATA,
          destructiveCommandProtectionEnabled: resolveBooleanSetting(
            undefined,
            env.CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED,
            true,
          ),
          outsideWorkspaceWriteEnabled: resolveBooleanSetting(
            undefined,
            env.CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED,
            true,
          ),
        }
      : {},
  )
  if (!result.allowed) {
    return {
      exitCode: destructiveCommandExitCode,
      reason: result.reason ?? '已阻止高风险操作。',
    }
  }

  return assessMemoryBudgetForToolUse(input, env, options.probeMemory ?? probeSystemMemory)
}

const runCli = async () => {
  let input
  try {
    input = JSON.parse(await readStdin())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`Chill Vibe 安全防护无法解析命令，已失败关闭：${message}
`)
    process.exitCode = destructiveCommandExitCode
    return
  }
  try {
    const verdict = await evaluateToolUse(input)
    if (!verdict) {
      return
    }
    process.stderr.write(verdict.raw ? `${verdict.reason}
` : `Chill Vibe 安全防护：${verdict.reason}
`)
    process.exitCode = verdict.exitCode
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`Chill Vibe 安全防护无法解析命令，已失败关闭：${message}
`)
    process.exitCode = destructiveCommandExitCode
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runCli()
}
