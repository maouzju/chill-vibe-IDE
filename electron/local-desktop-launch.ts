import path from 'node:path'

const localBuild = /^release-\d{8}-\d{6}(?:-[\w.-]+)?$/

// 2026-12-30: opening successive win-unpacked builds registered a new firewall
// rule per path. The desktop shortcut already has a managed, stable copy.
// Reuse its layout, but honor the clicked build even when a newer one exists.
export function prepareLocalDesktopLaunch(execPath: string, fs: typeof import('node:fs')) {
  const source = path.dirname(execPath)
  const release = path.dirname(source)
  const build = path.basename(release)
  const dist = path.dirname(release)
  const exe = 'Chill Vibe.exe'
  if (path.basename(execPath) !== exe || path.basename(source) !== 'win-unpacked' ||
      !localBuild.test(build) || path.basename(dist) !== 'dist') return null

  const optIn = path.join(dist, '.fixed-launch')
  const live = path.join(dist, 'desktop-app')
  const previous = live + '.previous'
  const marker = (dir: string) => path.join(dir, '.local-build')
  const file = (name: string) => fs.lstatSync(name, { throwIfNoEntry: false })?.isFile()
  const payload = [exe, 'resources/app.asar']
  const ready = (dir: string) => payload.every((item) => {
    const candidate = path.join(dir, item)
    return file(candidate) && fs.statSync(candidate).size > 0
  })
  const matchesSource = (dir: string) => ready(dir) && payload.every((item) =>
    fs.statSync(path.join(dir, item)).size === fs.statSync(path.join(source, item)).size)
  if (!file(optIn) || fs.readFileSync(optIn, 'utf8').trim() !== 'desktop-app' || !ready(source)) return null

  // Never replace an unmanaged folder or follow a junction during a swap.
  for (const dir of [live, previous]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || !file(marker(dir)) ||
        !localBuild.test(fs.readFileSync(marker(dir), 'utf8')))) return null
  }
  const target = path.join(live, exe)
  if (matchesSource(live) && fs.readFileSync(marker(live), 'utf8') === build) return target

  const stage = fs.mkdtempSync(path.join(dist, 'desktop-stage-'))
  try {
    fs.cpSync(source, stage, {
      recursive: true,
      filter: (entry) => {
        if (fs.lstatSync(entry).isSymbolicLink()) throw new Error('Unexpected link in local build')
        return true
      },
    })
    if (!matchesSource(stage)) return null
    fs.writeFileSync(marker(stage), build)
    if (fs.existsSync(live)) {
      fs.rmSync(previous, { recursive: true, force: true })
      fs.renameSync(live, previous)
    }
    try {
      fs.renameSync(stage, live)
    } catch (error) {
      if (!fs.existsSync(live) && ready(previous)) fs.renameSync(previous, live)
      throw error
    }
    return target
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
