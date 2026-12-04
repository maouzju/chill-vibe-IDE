import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getAppDataDir } from './app-paths.js'

// 症状：Gemini 卡在中文 Windows 上跑 shell（Get-Content、git show、node -e 打印中文…），拿回来的中文
//   全是「瑙勫垯甯搁噺」这类乱码，模型看不懂就换写法再读一遍，看着像「反复读文件」。2026-12-04 统计
//   ~/.gemini/tmp 全部会话：含中文的 shell 结果约 77%（2236/2906）是乱码。
// 根因：gemini-cli 0.24.5 默认 tools.shell.enableInteractiveShell=true，命令跑在 node-pty(ConPTY) 里，
//   ConPTY 吐出的永远是 UTF-8；但 CLI 用 `chcp` 探到的系统代码页（936 → gbk）去解码，UTF-8 按 GBK
//   解就成了乱码。退回管道模式也不行：agent 一加 [Console]::OutputEncoding=UTF8 或跑 git 这类原生 UTF-8
//   程序照样乱。
// 为什么预加载里假装 `chcp` 返回 65001，而不是真跑 `chcp 65001`：CLI 的解码只认 execSync('chcp') 的结果、
//   没有配置项；Chill Vibe 以无控制台方式拉起 Gemini，每次 execSync 都会新建一个隐藏控制台，真改代码页
//   不会延续到下一次（实测仍读到 936）。所以在 Gemini 进程里替换 child_process.execSync，只拦截精确的
//   `chcp` 探测，其他命令原样放行；syncBuiltinESMExports 让 ESM 的 `import { execSync }` 也拿到替身。
//   pty（默认路径）输出恒为 UTF-8，这样解码就对了。不改用户 settings.json，也不包 cmd（引号转义风险大）。
const PRELOAD_FILE = 'gemini-utf8-console.cjs'

const PRELOAD_SOURCE = `// Chill Vibe：让 gemini-cli 按 UTF-8 解码 shell 输出（server/gemini-console-codepage.ts）。
if (process.platform === 'win32') {
  try {
    const cp = require('child_process')
    const originalExecSync = cp.execSync
    cp.execSync = function (command, options) {
      if (typeof command === 'string' && command.trim().toLowerCase() === 'chcp') {
        const text = 'Active code page: 65001\\r\\n'
        const encoding = options && typeof options.encoding === 'string' && options.encoding !== 'buffer' ? options.encoding : null
        return encoding ? text : Buffer.from(text)
      }
      return originalExecSync.apply(this, arguments)
    }
    require('module').syncBuiltinESMExports()
  } catch {}
}
`

export const applyGeminiUtf8ConsoleCodePage = async (
  env: NodeJS.ProcessEnv,
  options: { platform?: NodeJS.Platform; preloadDir?: string } = {},
) => {
  if ((options.platform ?? process.platform) !== 'win32') {
    return
  }
  const current = env.NODE_OPTIONS?.trim() ?? ''
  if (current.includes(PRELOAD_FILE)) {
    return
  }
  const dir = options.preloadDir ?? path.join(getAppDataDir(), 'gemini-preload')
  await mkdir(dir, { recursive: true })
  const preloadPath = path.join(dir, PRELOAD_FILE)
  const existing = await readFile(preloadPath, 'utf8').catch(() => null)
  if (existing !== PRELOAD_SOURCE) {
    await writeFile(preloadPath, PRELOAD_SOURCE, 'utf8')
  }
  const requireFlag = `--require "${preloadPath.replace(/\\/g, '/')}"`
  env.NODE_OPTIONS = current ? `${current} ${requireFlag}` : requireFlag
}
