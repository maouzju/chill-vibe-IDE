import type { SetupStatus } from '../shared/schema'

export function setupAdvice(status: SetupStatus, language: string) {
  const zh = language === 'zh-CN'
  const lines = status.logs.map(log => log.message)
  const stepPattern = /(?:Installing|Updating|Retrying|winget is required to install) (Git|Node\.js|Claude CLI|Codex CLI|Gemini CLI)\b/i
  // Full setup can continue with Codex after a Git/Claude error. Exclude even
  // transient Codex failures from the earlier tool's diagnosis.
  const blockedPattern = /^\[\d\d:\d\d:\d\d\] Setup blocked: (Git|Claude CLI)$/
  const blocked = lines.findLast(line => blockedPattern.test(line))?.match(blockedPattern)?.[1]
  const nextTool = blocked ? lines.findIndex(line => stepPattern.exec(line)?.[1] === 'Codex CLI') : -1
  const scope = nextTool < 0 ? lines : lines.slice(0, nextTool)
  const start = scope.findLastIndex(line => stepPattern.test(line))
  const current = scope.slice(Math.max(0, start)).filter(line => !/npm warn\b/i.test(line))
  const text = [...current, status.message].join(' ')
  const tool = /npm is not available/i.test(text) ? 'Node.js' : blocked ?? lines[start]?.match(stepPattern)?.[1]
  const code = text.match(/\bnpm (?:error|ERR!) code (EACCES|ENOSPC|ETARGET|E404|EEXIST|EPERM|EBUSY|ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b/i)?.[1]
  const prefix = tool ? tool + (zh ? ' ' : ': ') : ''
  const result = (title: string, step: string, url?: string, download?: string) =>
    ({ title: prefix + title, step, url, download, code })
  const node = 'https://nodejs.org/en/download'
  const git = 'https://git-scm.com/downloads/win'

  if (status.state === 'unsupported') {
    return result(zh ? '当前系统不支持一键安装' : 'Automatic setup requires Windows',
      zh ? '先安装 Git 和 Node.js LTS，再按需手动安装对话工具。装好后重新打开软件。' :
        'Install Git and Node.js LTS, then install your CLI manually and reopen the app.', node, 'Node.js')
  }
  if (/Setup script not found/i.test(text)) {
    return result(zh ? '找不到安装程序' : 'Setup script missing',
      zh ? '请把软件压缩包完整解压到新文件夹，再从里面打开 Chill Vibe。' : 'Extract the entire app archive to a new folder and open Chill Vibe there.')
  }
  if (/ENOSPC|0x80070070|not enough space|磁盘空间不足/i.test(text)) {
    return result(zh ? '磁盘空间不足' : 'Disk full', zh ? '请在系统盘和安装盘腾出空间，再试一次。' : 'Free space on the system and installation drives, then retry.')
  }
  if (/still not on PATH/i.test(text)) {
    return result(zh ? '安装后还找不到工具' : 'Tool not detected after installation',
      zh ? '请退出并重新打开 Chill Vibe，让新的安装路径生效。' : 'Quit and reopen Chill Vibe to reload the new installation path.')
  }
  if (/ETARGET|E404|No matching version/i.test(text)) {
    return result(zh ? '找不到这个版本' : 'Version unavailable',
      zh ? '在「设置 → 环境」里选择「更新到兼容版本」，或检查填写的版本号。' : 'Check the version or choose the compatible version in Settings → Environment.')
  }
  if (/certificate|CERT_|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(text)) {
    return result(zh ? '无法验证下载证书' : 'Certificate check failed',
      zh ? '检查电脑日期和时间，再换用可信的网络重试。' : 'Check your system clock and retry on a trusted network.')
  }
  if (/ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ESOCKETTIMEDOUT|ECONNREFUSED|0x80072ee[27]|network request failed/i.test(text)) {
    return result(zh ? '下载中断' : 'Download interrupted',
      zh ? '请检查网络或代理设置，能正常上网后再试一次。' : 'Check your connection or proxy, then try again.')
  }
  if (/EBUSY|is locked|EPERM|EEXIST|being used by another process/i.test(text)) {
    return result(zh ? '文件可能被占用或无法覆盖' : 'File may be in use or protected',
      zh ? '保存工作，关闭正在使用这个工具的终端再试。仍不行请确认安装目录允许写入。' : 'Save your work and close terminals using this tool. Retry, then check folder permissions if needed.')
  }
  if (/EACCES|access is denied|0x80070005|拒绝访问/i.test(text)) {
    return result(zh ? '没有安装权限' : 'Permission denied',
      zh ? '请让电脑管理员允许写入安装目录，再试一次。' : 'Ask the computer administrator for write access to the installation folder, then retry.')
  }
  if (/winget is required|npm is not available|(?:Git|Node\.js).*?installation failed with exit code|with winget/i.test(text)) {
    const isGit = tool?.toLowerCase() === 'git'
    const name = isGit ? 'Git' : 'Node.js LTS'
    return result(zh ? '需要手动安装' : 'Manual installation needed',
      zh ? `从官网下载 ${name}，打开安装包，按默认选项装好后回到这里重试。已装好的工具会自动跳过。` :
        `Download ${name}, run the installer with its defaults, then retry here. Setup skips installed tools.`,
      isGit ? git : node, name)
  }
  return result(zh ? '安装没有完成' : 'Setup did not finish',
    zh ? '请先重试一次。如果还是不行，可以复制问题摘要发给帮你安装的人。' :
      'Retry once. If it still fails, copy the summary for someone helping you.')
}
