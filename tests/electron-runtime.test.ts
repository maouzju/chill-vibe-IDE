import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  resolveDesktopDataDir,
  resolveHardwareAccelerationEnabled,
  resolveDesktopRuntimeProfilePaths,
  resolveDesktopWorkingDirectory,
} from '../electron/runtime-environment.ts'
import { getRendererLoadTarget, isAppRendererUrl } from '../electron/runtime-target.ts'
import {
  powerShellCommand,
  prependPathEntry,
  writeArgCaptureShim,
} from './test-shell-helpers.ts'

test('production Electron loads the bundled renderer from disk', () => {
  const target = getRendererLoadTarget({
    isDev: false,
    clientDistDir: path.join(process.cwd(), 'dist', 'client'),
    devServerUrl: 'http://localhost:5173',
  })

  assert.equal(target.kind, 'file')
  assert.match(target.value, /dist[\\/]client[\\/]index\.html$/)
})

test('development Electron keeps the Vite renderer target', () => {
  const target = getRendererLoadTarget({
    isDev: true,
    clientDistDir: path.join(process.cwd(), 'dist', 'client'),
    devServerUrl: 'http://localhost:5173',
  })

  assert.deepEqual(target, {
    kind: 'url',
    value: 'http://localhost:5173',
  })
})

test('dev renderer navigation stays on the Vite dev server origin only', () => {
  const target = { kind: 'url', value: 'http://localhost:5173' } as const

  assert.equal(isAppRendererUrl('http://localhost:5173/', target), true)
  assert.equal(isAppRendererUrl('http://localhost:5173/?reload=1#/board', target), true)
  assert.equal(isAppRendererUrl('http://localhost:5174/', target), false)
  assert.equal(isAppRendererUrl('http://127.0.0.1:5173/', target), false)
  assert.equal(isAppRendererUrl('https://evil.example/', target), false)
  assert.equal(isAppRendererUrl('file:///srv/evil.html', target), false)
  assert.equal(isAppRendererUrl('javascript:alert(1)', target), false)
  assert.equal(isAppRendererUrl('not a url', target), false)
})

test('packaged renderer navigation stays on the bundled index.html only', () => {
  const indexPath = path.join(process.cwd(), 'dist', 'client', 'index.html')
  const target = { kind: 'file', value: indexPath } as const
  const indexUrl = pathToFileURL(indexPath).toString()

  assert.equal(isAppRendererUrl(indexUrl, target), true)
  assert.equal(isAppRendererUrl(`${indexUrl}#/settings`, target), true)
  assert.equal(isAppRendererUrl(`${indexUrl}?x=1`, target), true)
  // A dropped local file or another bundled page must not inherit the preload.
  assert.equal(
    isAppRendererUrl(pathToFileURL(path.join(process.cwd(), 'dist', 'client', 'evil.html')).toString(), target),
    false,
  )
  assert.equal(isAppRendererUrl(pathToFileURL(path.join(tmpdir(), 'dropped.html')).toString(), target), false)
  assert.equal(isAppRendererUrl('https://evil.example/index.html', target), false)
  assert.equal(isAppRendererUrl('data:text/html,<p>x</p>', target), false)
})

test('packaged Electron does not chdir into the bundled app.asar path', () => {
  const packagedModuleDir = path.join(
    'C:',
    'Users',
    'tester',
    'AppData',
    'Local',
    'Chill Vibe',
    'resources',
    'app.asar',
    'dist',
    'electron',
  )

  assert.equal(
    resolveDesktopWorkingDirectory({
      isDev: false,
      moduleDir: packagedModuleDir,
    }),
    null,
  )
})

test('development Electron uses a repo-local runtime profile so it does not share Chromium state with packaged builds', () => {
  const projectRoot = path.join('D:', 'Git', 'chill-vibe')

  assert.deepEqual(
    resolveDesktopRuntimeProfilePaths({
      isDev: true,
      projectRoot,
    }),
    {
      userData: path.join(projectRoot, '.chill-vibe', 'electron-dev', 'user-data'),
      sessionData: path.join(projectRoot, '.chill-vibe', 'electron-dev', 'session-data'),
    },
  )
})

test('headless Electron validation can opt into an isolated runtime profile root', () => {
  const projectRoot = path.join('D:', 'Git', 'chill-vibe')
  const configuredProfileRoot = path.join('D:', 'Temp', 'chill-vibe-electron-test-profile')

  assert.deepEqual(
    resolveDesktopRuntimeProfilePaths({
      isDev: true,
      projectRoot,
      configuredProfileRoot,
    }),
    {
      userData: path.join(configuredProfileRoot, 'user-data'),
      sessionData: path.join(configuredProfileRoot, 'session-data'),
    },
  )
})

test('packaged Electron keeps the default OS-managed runtime profile paths', () => {
  assert.equal(
    resolveDesktopRuntimeProfilePaths({
      isDev: false,
      projectRoot: path.join('D:', 'Git', 'chill-vibe'),
    }),
    null,
  )
})

test('development Electron ignores an inherited shared data dir by default', () => {
  const projectRoot = path.join('D:', 'Git', 'chill-vibe')

  assert.equal(
    resolveDesktopDataDir({
      isDev: true,
      projectRoot,
      userDataPath: path.join('C:', 'Users', 'tester', 'AppData', 'Roaming', 'chill-vibe-electron-dev'),
      configuredDataDir: path.join('D:', 'shared', 'chill-vibe-data'),
      allowConfiguredOverride: false,
    }),
    path.join(projectRoot, '.chill-vibe'),
  )
})

test('packaged Electron ignores an inherited shared data dir by default', () => {
  assert.equal(
    resolveDesktopDataDir({
      isDev: false,
      projectRoot: path.join('D:', 'Git', 'chill-vibe'),
      userDataPath: path.join('C:', 'Users', 'tester', 'AppData', 'Roaming', 'chill-vibe-ide'),
      configuredDataDir: path.join('D:', 'shared', 'chill-vibe-data'),
      allowConfiguredOverride: false,
    }),
    path.join('C:', 'Users', 'tester', 'AppData', 'Roaming', 'chill-vibe-ide', 'data'),
  )
})

test('Electron only honors an explicit shared data dir override when isolation is opt-in', () => {
  // path.win32.join keeps the expected value byte-identical to the production
  // normalizePortableAbsolutePath output on Linux CI runners too.
  const configuredDataDir = path.win32.join('D:', 'shared', 'chill-vibe-data')

  assert.equal(
    resolveDesktopDataDir({
      isDev: false,
      projectRoot: path.join('D:', 'Git', 'chill-vibe'),
      userDataPath: path.join('C:', 'Users', 'tester', 'AppData', 'Roaming', 'chill-vibe-ide'),
      configuredDataDir,
      allowConfiguredOverride: true,
    }),
    configuredDataDir,
  )
})

test('package scripts no longer expose browser runtime entrypoints', async () => {
  const packageJsonPath = path.join(process.cwd(), 'package.json')
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>
  }

  assert.equal(typeof packageJson.scripts?.dev, 'string')
  assert.equal(packageJson.scripts?.dev, 'pnpm electron:dev')
  assert.equal('dev:web' in (packageJson.scripts ?? {}), false)
  assert.equal('dev:server' in (packageJson.scripts ?? {}), false)
  assert.equal('build:server' in (packageJson.scripts ?? {}), false)
  assert.equal('start:web' in (packageJson.scripts ?? {}), false)
  assert.equal('preview' in (packageJson.scripts ?? {}), false)
})

test('package scripts expose risk and full regression entrypoints', async () => {
  const packageJsonPath = path.join(process.cwd(), 'package.json')
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>
  }

  assert.equal(
    packageJson.scripts?.['test:theme'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-playwright-specs.ps1 -Suite theme',
  )
  assert.equal('test:theme:headed' in (packageJson.scripts ?? {}), false)
  assert.equal(
    packageJson.scripts?.['test:playwright'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-playwright-specs.ps1',
  )
  assert.equal('test:playwright:headed' in (packageJson.scripts ?? {}), false)
  assert.equal(
    packageJson.scripts?.['test:playwright:full'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-playwright-specs.ps1 -Suite full',
  )
  assert.equal(
    packageJson.scripts?.['test:perf'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-performance-smoke.ps1',
  )
  assert.equal('test:perf:headed' in (packageJson.scripts ?? {}), false)
  assert.equal(
    packageJson.scripts?.['test:perf:electron'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-electron-runtime-tests.ps1 -Tests tests/electron-git-tool-runtime.test.ts,tests/electron-git-stage-performance.test.ts',
  )
  assert.equal(
    packageJson.scripts?.['test:electron'],
    'powershell -ExecutionPolicy Bypass -File scripts/run-electron-runtime-tests.ps1',
  )
  assert.equal(
    packageJson.scripts?.['test:risk'],
    'pnpm test:quality && pnpm test && pnpm test:playwright && pnpm test:electron',
  )
  assert.equal(packageJson.scripts?.test, 'node scripts/run-node-tests.mjs')
  assert.equal(packageJson.scripts?.['test:release'], 'node scripts/run-release-verification.mjs')
  assert.equal(packageJson.scripts?.['test:full'], 'pnpm test:release')
  assert.equal(packageJson.scripts?.verify, 'pnpm test:release')
})

test('Electron build emits an ESM main bundle and a CJS preload bundle', async () => {
  const projectRoot = process.cwd()
  const packageJsonPath = path.join(projectRoot, 'package.json')
  const [packageJsonBody, buildElectronScriptBody, electronPackageWriterBody] = await Promise.all([
    readFile(packageJsonPath, 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'build-electron.mjs'), 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'write-electron-package.mjs'), 'utf8'),
  ])
  const packageJson = JSON.parse(packageJsonBody) as {
    main?: string
    scripts?: Record<string, string>
  }

  assert.equal(packageJson.main, 'dist/electron/main.mjs')
  assert.equal(packageJson.scripts?.['electron:compile'], 'node scripts/build-electron.mjs')
  assert.match(buildElectronScriptBody, /compileElectronMain\(\)/)
  assert.match(buildElectronScriptBody, /compilePreload\(\)/)
  assert.match(buildElectronScriptBody, /ModuleKind\.CommonJS/)
  assert.match(buildElectronScriptBody, /await finalizeElectronMain\(\)/)
  assert.equal(
    buildElectronScriptBody.includes("!/^tsconfig(?:\\..+)?\\.json$/i.test(entry.name)"),
    true,
  )
  assert.match(electronPackageWriterBody, /type:\s*'module'/)
  assert.match(electronPackageWriterBody, /main\.js/)
  assert.match(electronPackageWriterBody, /main\.mjs/)
})

test('package start script clears ELECTRON_RUN_AS_NODE before launching Electron', async () => {
  const projectRoot = process.cwd()
  const [packageJsonBody, startScriptBody] = await Promise.all([
    readFile(path.join(projectRoot, 'package.json'), 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'start-electron-prod.mjs'), 'utf8'),
  ])
  const packageJson = JSON.parse(packageJsonBody) as {
    scripts?: Record<string, string>
  }

  assert.equal(packageJson.scripts?.start, 'node scripts/start-electron-prod.mjs')
  assert.match(startScriptBody, /delete sharedEnv\.ELECTRON_RUN_AS_NODE/)
  assert.match(startScriptBody, /spawn\(electronBinary, \['\.'\]/)
})

test('Electron quit flow flushes renderer persistence and waits for queued state writes before exit', async () => {
  const projectRoot = process.cwd()
  const [mainBody, preloadBody, persistenceBody] = await Promise.all([
    readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'electron', 'preload.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'hooks', 'usePersistence.ts'), 'utf8'),
  ])

  assert.match(mainBody, /scheduleQuitAfterFlush\(\) \{[\s\S]+?await collectRendererState\(\)\s+await desktopBackend\.flushStateWrites\(\)/)
  assert.match(mainBody, /requestRendererSnapshots\(chatStreamBatcher, /)
  assert.match(preloadBody, /ipcRenderer\.on\('app:flush-state-before-quit'/)
  assert.match(preloadBody, /window\.dispatchEvent\(new Event\('chill-vibe:flush-state-before-quit'\)\)/)
  assert.match(preloadBody, /dispatchEvent\(new Event\('chill-vibe:flush-state-before-quit'\)\)[\s\S]+?ipcRenderer\.send\('app:state-collected', requestId\)/)
  assert.match(persistenceBody, /window\.addEventListener\('chill-vibe:flush-state-before-quit', handlePageHide\)/)
})

// 2026-11-20 审查：Windows 关机 / 注销不发 before-quit / will-quit，sentinel 只在 will-quit
// 写成 clean，守护会在关机途中把应用拉起来。逻辑在 createSessionEndHandler，这里钉接线。
test('Electron marks a clean exit when Windows ends the session', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(
    mainBody,
    /const handleWindowsSessionEnd = createSessionEndHandler\(\{[\s\S]+?markCleanExit: \(\) => writeRunSentinel\(true\)/,
  )
  assert.match(mainBody, /win\.on\('session-end', handleWindowsSessionEnd\)/)
  assert.match(mainBody, /requestFlush: async \(\) => \{\s*await collectRendererState\(0\)\s*return desktopBackend\.flushStateWrites\(\)/)
  // query-session-end 可能被别的程序否决，关机取消后应用还在跑，那时标 clean 会把真被杀误判成正常退出。
  assert.doesNotMatch(mainBody, /'query-session-end'/)
})

// 2026-11-20 审查：whenReady 启动链没有 catch，抛错后进程没有窗口却占着单实例锁。
test('Electron startup chain exits through handleStartupFailure instead of lingering', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')
  const start = mainBody.indexOf('app.whenReady().then(async () => {')
  assert.ok(start >= 0, 'expected the whenReady startup chain in electron/main.ts')
  const chain = mainBody.slice(start, mainBody.indexOf("app.on('before-quit'", start))

  assert.match(chain, /\}\)\.catch\(\(error: unknown\) => \{\s*handleStartupFailure\(error, \{/)
  assert.match(chain, /releaseSingleInstanceLock: \(\) => app\.releaseSingleInstanceLock\(\)/)
  assert.match(chain, /exit: \(code\) => app\.exit\(code\)/)
  assert.match(chain, /markCleanExit: \(\) => writeRunSentinel\(true\)/)
})

// 2026-11-20 审查 + 本机 936 实测：路径写进 .cmd 后被 cmd 按 OEM 代码页读成乱码，
// 守护从未起来。路径必须走环境块（buildRelaunchGuardLauncher），不能再拼进批处理。
test('Electron relaunch guard passes paths through the environment, not the batch file', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')
  const start = mainBody.indexOf('async function spawnCrashRelaunchGuard(')
  assert.ok(start >= 0, 'expected spawnCrashRelaunchGuard in electron/main.ts')
  const body = mainBody.slice(start, mainBody.indexOf('\n}', start))

  assert.match(body, /const launcher = buildRelaunchGuardLauncher\(\{/)
  assert.match(body, /writeFile\(launcherPath, launcher\.script, 'utf8'\)/)
  assert.match(body, /env: \{ \.\.\.process\.env, \.\.\.launcher\.env \}/)
  assert.doesNotMatch(body, /quote\(process\.execPath\)/)
})

test('Electron update install flushes renderer and queued main-process state before updater exit', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(mainBody, /async function flushStateBeforeUpdate\(\)/)
  assert.match(
    mainBody,
    /async function flushStateBeforeUpdate\(\)[\s\S]+?await collectRendererState\(\)[\s\S]+?desktopBackend\.flushStateWrites\(\)/,
  )
  // 断言里带上 markCleanExit 不是为了跟实现签名，而是因为它本身就是一条独立的
  // 正确性要求：更新退出走 app.exit(0)，will-quit 不跑，sentinel 必须在这条路上
  // 自己写成 clean exit，否则崩溃守卫会在安装目录被替换前拉起旧版（AGENTS.md #352）。
  // 只放宽成 installUpdate\(assetPath 的话，把这个钩子整个删掉测试依然会绿。
  assert.match(
    mainBody,
    /ipcMain\.handle\('desktop:install-update',[\s\S]+await flushStateBeforeUpdate\(\)[\s\S]+await installUpdate\(assetPath, \{ markCleanExit: \(\) => writeRunSentinel\(true\) \}\)/,
  )
})

test('Electron window close keeps renderer alive until persistence flush is scheduled', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(
    mainBody,
    /win\.on\('close', \(event\) => \{[\s\S]+event\.preventDefault\(\)[\s\S]+scheduleQuitAfterFlush\(\)[\s\S]+const webContentsId = win\.webContents\.id/,
  )
  assert.match(
    mainBody,
    /const cleanupSubscriptionsForWindow = \(event\?: Electron\.Event\) => \{[\s\S]+if \(event\?\.defaultPrevented\) \{[\s\S]+return[\s\S]+cleanupSubscriptionsForContentsId\(webContentsId\)/,
  )
})

test('Electron window close minimizes instead of quitting when the runtime setting is enabled', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(
    mainBody,
    /desktop:sync-runtime-settings[\s\S]+closeBehavior = parsed\.closeBehavior/,
  )
  assert.match(
    mainBody,
    /resolveWindowCloseAction\([\s\S]+if \(closeAction === 'minimize'\) \{[\s\S]+win\.minimize\(\)[\s\S]+return/,
  )
})

// 症状：勾了“关闭后最小化”，点 X 只是缩小窗口，任务栏图标还在，用户判定功能没做。
// 根因：主进程只有 minimize 一条隐藏路径。托盘档必须真的 hide 并让出任务栏格位，
//   同时留一个能把窗口叫回来的入口，否则窗口就永久失联了。
test('Electron close-to-tray hides the window, frees the taskbar slot, and keeps a way back', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(
    mainBody,
    /if \(closeAction === 'hide-to-tray'\) \{[\s\S]+win\.hide\(\)[\s\S]+setSkipTaskbar\(true\)[\s\S]+return/,
  )
  // 托盘图标本身就是唯一的返回入口，隐藏前必须先确保它建起来了。
  assert.match(mainBody, /ensureTray\(win\)/)
  assert.match(mainBody, /new Tray\(/)
  // 托盘菜单里的退出必须走刷盘退出，不能 app.exit 把未保存状态丢掉。
  assert.match(
    mainBody,
    /Menu\.buildFromTemplate\(\[[\s\S]+?scheduleQuitAfterFlush\(\)[\s\S]+?\],?\s*\)/,
  )
  // 托盘图标是 GDI 资源，退出前不销毁会在通知区留下点不动的幽灵图标。
  assert.match(mainBody, /will-quit[\s\S]+?destroyTray\(\)/)
})

// 症状（要防的）：窗口已藏进托盘（任务栏无格位），点托盘图标还原时若 presentWindow 失败，
//   托盘图标却已经先被销毁 —— 窗口不可见、任务栏没有入口、托盘也没了，应用变成一个
//   用户再也叫不回来的后台进程。
// 根因：restoreFromTray 把 destroyTray() 写在了函数第一句，与 close 分支「先建托盘、
//   建不出来就不隐藏」的顺序刚好相反。销毁唯一的返回入口必须发生在还原成功之后。
test('Electron tray restore drops the tray icon only after the window is actually back', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  const start = mainBody.indexOf('function restoreFromTray(')
  assert.ok(start >= 0, 'expected a restoreFromTray helper in electron/main.ts')

  const body = mainBody.slice(start, mainBody.indexOf('\n}', start))
  const presentAt = body.indexOf('presentWindow(win)')
  const destroyAt = body.lastIndexOf('destroyTray()')

  assert.ok(presentAt >= 0, 'restoreFromTray should present the window')
  assert.ok(destroyAt >= 0, 'restoreFromTray should eventually drop the tray icon')
  assert.ok(
    destroyAt > presentAt,
    'the tray icon is the only way back while the window is hidden, so it must be destroyed after presentWindow succeeds, not before',
  )
})

test('Electron sends renderer-created external windows to the system browser instead of opening blank app windows', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(mainBody, /win\.webContents\.setWindowOpenHandler\(/)
  assert.match(
    mainBody,
    /setWindowOpenHandler[\s\S]+openExternalUrl[\s\S]+return \{ action: 'deny' \}/,
  )
})

test('Electron close diagnostics record the initiating input and IPC source', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(mainBody, /let lastWindowInputSnapshot:/)
  assert.match(mainBody, /inputType:\s*input\.type/)
  assert.match(mainBody, /inputKey:\s*input\.key/)
  assert.match(mainBody, /closeSource:\s*pendingWindowCloseSource/)
  assert.match(
    mainBody,
    /ipcMain\.handle\('window:close',[\s\S]+pendingWindowCloseSource = 'renderer-ipc'[\s\S]+win\?\.close\(\)/,
  )
})

test('Electron stream cleanup runs before WebContents destruction during window shutdown', async () => {
  const mainBody = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')

  assert.match(mainBody, /const sendChatStreamEventSafely = \(/)
  assert.match(mainBody, /sender\.isDestroyed\(\) \|\| sender\.isCrashed\(\)/)
  assert.match(mainBody, /try\s*{\s*sender\.send\('chat:stream-event'/)
  assert.match(mainBody, /function cleanupSubscriptionsForContentsId\(webContentsId: number\)/)
  assert.match(
    mainBody,
    /const webContentsId = win\.webContents\.id\s+let didCleanupSubscriptionsForWindow = false\s+const cleanupSubscriptionsForWindow = \(event\?: Electron\.Event\) => {[\s\S]+cleanupSubscriptionsForContentsId\(webContentsId\)[\s\S]+win\.on\('close', cleanupSubscriptionsForWindow\)/,
  )
  assert.match(mainBody, /win\.on\('closed', cleanupSubscriptionsForWindow\)/)
  assert.match(mainBody, /win\.webContents\.once\('destroyed', cleanupSubscriptionsForWindow\)/)
  assert.match(mainBody, /win\.webContents\.once\('render-process-gone', cleanupSubscriptionsForWindow\)/)
  assert.doesNotMatch(mainBody, /webContents\.on\('destroyed'/)
  assert.doesNotMatch(mainBody, /cleanupSubscriptionsForContents\(win\.webContents\)/)
})

test('Electron runtime validation keeps desktop windows hidden by default', async () => {
  const projectRoot = process.cwd()
  const [mainBody, runnerBody, helperBody] = await Promise.all([
    readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'run-electron-runtime-tests.ps1'), 'utf8'),
    readFile(path.join(projectRoot, 'tests', 'electron-test-env.ts'), 'utf8'),
  ])

  assert.match(runnerBody, /\$env:CHILL_VIBE_HEADLESS_RUNTIME_TESTS\s*=\s*'1'/)
  assert.match(runnerBody, /Remove-Item Env:PWDEBUG -ErrorAction SilentlyContinue/)
  assert.match(runnerBody, /--test-concurrency=1/)
  assert.match(runnerBody, /scripts\\run-vite\.mjs/)
  assert.match(mainBody, /CHILL_VIBE_HEADLESS_RUNTIME_TESTS\s*===\s*'1'/)
  assert.match(mainBody, /presentWindow\(win\)/)
  assert.match(mainBody, /backgroundThrottling:\s*false/)
  assert.match(helperBody, /CHILL_VIBE_HEADLESS_RUNTIME_TESTS:\s*'1'/)
})

test('Windows uses hardware acceleration by default with explicit compatibility overrides', () => {
  assert.equal(resolveHardwareAccelerationEnabled({ platform: 'win32' }), true)
  assert.equal(resolveHardwareAccelerationEnabled({
    platform: 'win32',
    disableOverride: '1',
  }), false)
  assert.equal(resolveHardwareAccelerationEnabled({ platform: 'linux' }), false)
  assert.equal(resolveHardwareAccelerationEnabled({
    platform: 'linux',
    enableOverride: '1',
  }), true)
})

test('chat performance validation enables offscreen painting instead of testing an unpainted hidden window', async () => {
  const projectRoot = process.cwd()
  const [mainBody, performanceBody] = await Promise.all([
    readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'tests', 'electron-chat-stream-performance.test.ts'), 'utf8'),
  ])

  assert.match(mainBody, /CHILL_VIBE_OFFSCREEN_RUNTIME_TESTS\s*===\s*'1'/)
  assert.match(mainBody, /offscreen:\s*shouldUseOffscreenValidationRendering/)
  assert.match(mainBody, /if \(shouldUseOffscreenValidationRendering\)\s*{[\s\S]+webContents\.setFrameRate\(15\)[\s\S]+webContents\.on\('paint'/)
  assert.match(performanceBody, /CHILL_VIBE_OFFSCREEN_RUNTIME_TESTS:\s*'1'/)
})

test('packaged Windows builds use CPU rasterization without a special ZIP marker', async () => {
  const main = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')
  assert.match(main, /else if \(\s*!isDev && process\.platform === 'win32' &&\s*!app\.commandLine\.hasSwitch\('enable-gpu-rasterization'\)\s*\)\s*{[^}]*app\.commandLine\.appendSwitch\('disable-gpu-rasterization'\)/)
})

test('Windows CPU raster reduces edge waste without overriding explicit tile dimensions', async () => {
  const main = await readFile(path.join(process.cwd(), 'electron', 'main.ts'), 'utf8')
  const start = main.indexOf("app.commandLine.appendSwitch('disable-gpu-rasterization')")
  const policy = main.slice(start, main.indexOf('const devClientUrl', start))
  const [width, height] = ['width', 'height'].map(axis => {
    const flag = 'default-tile-' + axis
    assert.ok(policy.includes("!app.commandLine.hasSwitch('" + flag + "')"), flag)
    const size = Number(policy.match(new RegExp("appendSwitch\\('" + flag + "', '(\\d+)'\\)"))?.[1])
    assert.ok(size > 2 && size % 4 === 0, flag)
    return size
  })
  // Adjacent tiles share one texel on each side. Account for partial rows
  // and columns rather than treating every allocated pixel as visible.
  const allocated = (w: number, h: number, x: number, y: number) =>
    Math.ceil((w - 2) / (x - 2)) * Math.ceil((h - 2) / (y - 2)) * x * y
  for (const [w, h] of [[1920, 1080], [2560, 1440], [3840, 2160]]) {
    assert.ok(allocated(w, h, width, height) < allocated(w, h, 128, 128), `tile waste at ${w}×${h}`)
  }
  // Maximize leaves space for the taskbar. A full extra tile row can
  // evict the adjacent transcript while a growing draft invalidates its pane.
  for (const h of [2064, 2080, 2100, 2122, 2150, 2160]) {
    assert.ok(allocated(3840, h, width, height) <= allocated(3840, h, 112, 184), `4K regression at ${h}`)
  }
  assert.ok(allocated(3840, 2064, width, height) < allocated(3840, 2064, 128, 128))
})

test('Electron can opt into hardware acceleration for raster performance validation', async () => {
  const projectRoot = process.cwd()
  const mainBody = await readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8')

  assert.match(mainBody, /resolveHardwareAccelerationEnabled\({/)
  assert.match(mainBody, /enableOverride:\s*process\.env\.CHILL_VIBE_ENABLE_HARDWARE_ACCELERATION/)
  assert.match(mainBody, /disableOverride:\s*process\.env\.CHILL_VIBE_DISABLE_HARDWARE_ACCELERATION/)
  assert.match(mainBody, /if \(!shouldEnableHardwareAcceleration\)\s*{\s*app\.disableHardwareAcceleration\(\)/)
})

test('Playwright browser validation is forced into headless mode by config and repo harness', async () => {
  const projectRoot = process.cwd()
  const [configBody, runnerBody] = await Promise.all([
    readFile(path.join(projectRoot, 'playwright.config.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'scripts', 'run-playwright-specs.ps1'), 'utf8'),
  ])

  assert.match(configBody, /testDir:\s*['"]\.\/tests['"]/)
  assert.match(configBody, /testMatch:\s*['"]\*\*\/\*\.spec\.ts['"]/)
  assert.match(configBody, /headless:\s*true/)
  assert.match(configBody, /webServer:\s*{/)
  assert.match(configBody, /command:\s*`node scripts\/run-vite\.mjs --host 127\.0\.0\.1 --port \$\{playwrightPort\} --strictPort`/)
  assert.match(configBody, /reuseExistingServer:\s*process\.env\.PW_REUSE_SERVER\s*===\s*['"]1['"]/)
  assert.match(runnerBody, /Remove-Item Env:PWDEBUG -ErrorAction SilentlyContinue/)
  assert.match(runnerBody, /\('exec', 'playwright', 'test', '--config', 'playwright\.config\.ts'\)/)
})

test('development Electron retries renderer bootstrap when the dev shell loads with an empty root', async () => {
  const projectRoot = process.cwd()
  const [mainBody, rendererEntryBody] = await Promise.all([
    readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'src', 'main.tsx'), 'utf8'),
  ])

  assert.match(mainBody, /Dev bootstrap import failed/)
  assert.match(mainBody, /cv-dev-boot=/)
  assert.match(mainBody, /root\.childElementCount > 0/)
  assert.match(rendererEntryBody, /__CHILL_VIBE_ROOT__/)
  assert.match(rendererEntryBody, /bootstrapWindow\.__CHILL_VIBE_ROOT__ = appRoot/)
})

test('README verification docs match the packaged regression scripts in both languages', async () => {
  const [readmeBody, packageJsonBody] = await Promise.all([
    readFile(path.join(process.cwd(), 'README.md'), 'utf8'),
    readFile(path.join(process.cwd(), 'package.json'), 'utf8'),
  ])
  const packageJson = JSON.parse(packageJsonBody) as {
    scripts?: Record<string, string>
  }

  assert.equal(packageJson.scripts?.['test:playwright'], 'powershell -ExecutionPolicy Bypass -File scripts/run-playwright-specs.ps1')
  assert.equal(packageJson.scripts?.['test:playwright:full'], 'powershell -ExecutionPolicy Bypass -File scripts/run-playwright-specs.ps1 -Suite full')
  assert.equal('test:playwright:headed' in (packageJson.scripts ?? {}), false)
  assert.equal('test:theme:headed' in (packageJson.scripts ?? {}), false)
  assert.equal(packageJson.scripts?.['test:perf'], 'powershell -ExecutionPolicy Bypass -File scripts/run-performance-smoke.ps1')
  assert.equal('test:perf:headed' in (packageJson.scripts ?? {}), false)
  assert.equal(packageJson.scripts?.['test:perf:electron'], 'powershell -ExecutionPolicy Bypass -File scripts/run-electron-runtime-tests.ps1 -Tests tests/electron-git-tool-runtime.test.ts,tests/electron-git-stage-performance.test.ts')
  assert.equal(packageJson.scripts?.['test:risk'], 'pnpm test:quality && pnpm test && pnpm test:playwright && pnpm test:electron')
  assert.equal(packageJson.scripts?.['test:release'], 'node scripts/run-release-verification.mjs')
  assert.equal(packageJson.scripts?.['test:full'], 'pnpm test:release')

  assert.match(readmeBody, /- `pnpm test:playwright` runs the default Playwright smoke suite in headless mode\./)
  assert.match(readmeBody, /- `pnpm test:playwright:full` runs the full Playwright browser-flow regression suite in headless mode\./)
  assert.match(readmeBody, /- `pnpm test:theme` runs the Playwright theme and board-layout regression checks through the repo harness in headless mode\./)
  assert.match(readmeBody, /- `pnpm test:perf` runs the browser-performance smoke slice in headless mode: long-chat compaction logic, layout memoization safeguards, and the add-card freeze regression\./)
  assert.match(readmeBody, /- `pnpm test:perf:electron` runs the hidden-window Electron responsiveness smoke for desktop-only performance issues\./)
  assert.match(readmeBody, /- `pnpm test:electron` runs the hidden-window Electron runtime and release responsiveness suite once\./)
  assert.match(readmeBody, /- `pnpm test:risk` runs lint, type checks, Node tests, the Playwright smoke suite, and Electron runtime checks\./)
  assert.match(readmeBody, /- `pnpm test:release` runs resumable exact-tree release verification with per-stage logs, including a bounded 30-second multi-stream Electron chat performance gate after the production build\./)
  assert.match(readmeBody, /- `pnpm test:full` remains a compatibility alias for `pnpm test:release`\./)

  assert.match(readmeBody, /- `pnpm test:playwright` 运行默认 Playwright smoke 回归测试。/)
  assert.match(readmeBody, /- `pnpm test:playwright:full` 运行完整的 Playwright 浏览器流程回归测试。/)
  assert.match(readmeBody, /- `pnpm test:risk` 运行 lint、类型检查、Node 测试、Playwright smoke 套件和 Electron 运行时检查。/)
  assert.match(readmeBody, /- `pnpm test:release` 按工作区精确指纹运行可恢复的发布校验，并为每个阶段保存日志；生产构建后还会运行有界的 30 秒 Electron 多流聊天性能门禁。/)
  assert.match(readmeBody, /- `pnpm test:full` 保留为 `pnpm test:release` 的兼容别名。/)
})

test('package scripts restart the active Electron runtime instead of only the renderer server', async () => {
  const packageJsonPath = path.join(process.cwd(), 'package.json')
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>
  }

  assert.equal(
    packageJson.scripts?.['dev:restart'],
    'powershell -ExecutionPolicy Bypass -File scripts/restart-runtime.ps1',
  )
})

test('packaged builds bundle the one-click environment setup script as an Electron resource', async () => {
  const packageJsonPath = path.join(process.cwd(), 'package.json')
  const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
    build?: {
      extraResources?: Array<{ from?: string; to?: string }>
    }
  }

  assert.deepEqual(
    packageJson.build?.extraResources?.find(
      (entry) => entry.from === 'scripts/setup-ai-cli.ps1',
    ),
    {
      from: 'scripts/setup-ai-cli.ps1',
      to: 'scripts/setup-ai-cli.ps1',
    },
  )
})

test('repo ships a local full-regression skill for future risky changes', async () => {
  const skillPath = path.join(
    process.cwd(),
    '.codex',
    'skills',
    'chill-vibe-full-regression',
    'SKILL.md',
  )
  const skillBody = await readFile(skillPath, 'utf8')

  assert.match(skillBody, /^---[\s\S]*name:\s*chill-vibe-full-regression/m)
  assert.match(skillBody, /For routine changes,\s+run the narrow proving tests/i)
  assert.match(skillBody, /A risk label alone does not trigger a full sweep/i)
  assert.match(skillBody, /`pnpm test:release` only when the user asks/i)
  assert.match(skillBody, /For Git-related UI work, include the switch flow/i)
})

test('playwright runner script accepts a single spec path', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'chill-vibe-playwright-script-'))
  const stubLogPath = path.join(tempDir, 'pnpm-args.txt')
  await writeArgCaptureShim({ dir: tempDir, name: 'pnpm', logEnvVar: 'STUB_LOG' })

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        powerShellCommand,
        [
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          'scripts/run-playwright-specs.ps1',
          'tests/git-tool-switch.spec.ts',
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PATH: prependPathEntry(tempDir, process.env.PATH ?? ''),
            STUB_LOG: stubLogPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )

      let stderr = ''

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })

      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) {
          resolve()
          return
        }

        reject(new Error(stderr.trim() || `script failed with code ${code}`))
      })
    })

    const capturedArgs = await readFile(stubLogPath, 'utf8')
    assert.match(capturedArgs, /exec playwright test --config playwright\.config\.ts tests\/git-tool-switch\.spec\.ts/i)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('playwright runner script expands named suites through the repo harness', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'chill-vibe-playwright-suite-script-'))
  const stubLogPath = path.join(tempDir, 'pnpm-suite-args.txt')
  await writeArgCaptureShim({ dir: tempDir, name: 'pnpm', logEnvVar: 'STUB_LOG' })

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        powerShellCommand,
        [
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          'scripts/run-playwright-specs.ps1',
          '-Suite',
          'theme',
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PATH: prependPathEntry(tempDir, process.env.PATH ?? ''),
            STUB_LOG: stubLogPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )

      let stderr = ''

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })

      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) {
          resolve()
          return
        }

        reject(new Error(stderr.trim() || `script failed with code ${code}`))
      })
    })

    const capturedArgs = await readFile(stubLogPath, 'utf8')
    assert.match(capturedArgs, /exec playwright test --config playwright\.config\.ts tests\/theme-check\.spec\.ts tests\/board-layout\.spec\.ts/i)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('playwright runner stays headless even when legacy headed mode is requested', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'chill-vibe-playwright-headed-script-'))
  const stubLogPath = path.join(tempDir, 'pnpm-headed-args.txt')
  await writeArgCaptureShim({ dir: tempDir, name: 'pnpm', logEnvVar: 'STUB_LOG' })

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        powerShellCommand,
        [
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          'scripts/run-playwright-specs.ps1',
          '-Specs',
          'tests/add-card-freeze.spec.ts',
          '-Mode',
          'headed',
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PATH: prependPathEntry(tempDir, process.env.PATH ?? ''),
            STUB_LOG: stubLogPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )

      let stderr = ''

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })

      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) {
          resolve()
          return
        }

        reject(new Error(stderr.trim() || `script failed with code ${code}`))
      })
    })

    const capturedArgs = await readFile(stubLogPath, 'utf8')
    assert.match(capturedArgs, /exec playwright test --config playwright\.config\.ts tests\/add-card-freeze\.spec\.ts/i)
    assert.doesNotMatch(capturedArgs, /--headed/i)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('performance smoke runner uses headless node checks and the add-card freeze Playwright regression by default', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'chill-vibe-performance-smoke-script-'))
  const nodeLogPath = path.join(tempDir, 'node-args.txt')
  const pnpmLogPath = path.join(tempDir, 'pnpm-args.txt')
  await writeArgCaptureShim({ dir: tempDir, name: 'node', logEnvVar: 'NODE_LOG' })
  await writeArgCaptureShim({ dir: tempDir, name: 'pnpm', logEnvVar: 'PNPM_LOG' })

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        powerShellCommand,
        [
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          'scripts/run-performance-smoke.ps1',
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            PATH: prependPathEntry(tempDir, process.env.PATH ?? ''),
            NODE_LOG: nodeLogPath,
            PNPM_LOG: pnpmLogPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )

      let stderr = ''

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })

      child.on('error', reject)
      child.on('close', (code) => {
        if (code === 0) {
          resolve()
          return
        }

        reject(new Error(stderr.trim() || `script failed with code ${code}`))
      })
    })

    const [capturedNodeArgs, capturedPnpmArgs] = await Promise.all([
      readFile(nodeLogPath, 'utf8'),
      readFile(pnpmLogPath, 'utf8'),
    ])

    assert.match(
      capturedNodeArgs,
      /--import tsx --test tests\/chat-card-compaction\.test\.ts tests\/layout-memoization\.test\.ts/i,
    )
    assert.match(capturedPnpmArgs, /exec playwright test --config playwright\.config\.ts tests\/add-card-freeze\.spec\.ts/i)
    assert.doesNotMatch(capturedPnpmArgs, /--headed/i)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('Electron topbar tab pointer drag is wired from preload to a main-process controller', async () => {
  const projectRoot = process.cwd()
  const [mainBody, preloadBody] = await Promise.all([
    readFile(path.join(projectRoot, 'electron', 'main.ts'), 'utf8'),
    readFile(path.join(projectRoot, 'electron', 'preload.ts'), 'utf8'),
  ])

  assert.match(mainBody, /import \{ createWindowPointerDragController \} from '\.\/window-pointer-drag\.js'/)
  assert.match(mainBody, /ipcMain\.handle\('window:pointer-drag-begin'/)
  // move/end are one-way: pointermove can run at hundreds of Hz and nobody reads a reply.
  assert.match(mainBody, /ipcMain\.on\('window:pointer-drag-move'/)
  assert.match(mainBody, /ipcMain\.on\('window:pointer-drag-end'/)
  assert.match(preloadBody, /beginWindowPointerDrag: \(\) =>\s*ipcRenderer\.invoke\('window:pointer-drag-begin'\)/)
  assert.match(preloadBody, /moveWindowPointerDrag: \(\) =>\s*\{?\s*ipcRenderer\.send\('window:pointer-drag-move'\)/)
  assert.match(preloadBody, /endWindowPointerDrag: \(\) =>\s*\{?\s*ipcRenderer\.send\('window:pointer-drag-end'\)/)
})

test('local Windows builds run the selected payload at one firewall path across upgrades and rollback', async (t) => {
  const fs = await import('node:fs')
  const root = await mkdtemp(path.join(tmpdir(), 'cv-local-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dist = path.join(root, 'dist')
  const live = path.join(dist, 'desktop-app')
  const exe = 'Chill Vibe.exe'
  const makeBuild = (id: string) => {
    const dir = path.join(dist, id, 'win-unpacked')
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true })
    fs.writeFileSync(path.join(dir, exe), id)
    fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), id)
    return path.join(dir, exe)
  }
  const one = makeBuild('release-20261229-220209')
  const two = makeBuild('release-20261230-143926')
  const { prepareLocalDesktopLaunch } = await import('../electron/local-desktop-launch.ts')
  const launch = (source: string) => prepareLocalDesktopLaunch(source, fs)
  assert.equal(launch(one), null)
  fs.writeFileSync(path.join(dist, '.fixed-launch'), 'desktop-app')
  for (const source of [one, one, two, one]) {
    assert.equal(launch(source), path.join(live, exe))
    const id = path.basename(path.dirname(path.dirname(source)))
    for (const file of [exe, 'resources/app.asar', '.local-build']) {
      assert.equal(fs.readFileSync(path.join(live, file), 'utf8'), id)
    }
    assert.equal(launch(path.join(live, exe)), null)
  }
  // A stale marker is not enough to trust an interrupted or partially cleaned copy.
  fs.truncateSync(path.join(live, 'resources/app.asar'))
  assert.equal(launch(one), path.join(live, exe))
  assert.equal(fs.readFileSync(path.join(live, 'resources/app.asar'), 'utf8'), 'release-20261229-220209')

  const interrupted = {
    ...fs,
    renameSync: (from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) => {
      if (path.basename(String(from)).startsWith('desktop-stage-')) throw new Error('swap failed')
      fs.renameSync(from, to)
    },
  }
  assert.throws(() => prepareLocalDesktopLaunch(two, interrupted), /swap failed/)
  assert.equal(fs.readFileSync(path.join(live, exe), 'utf8'), 'release-20261229-220209')
  assert.equal(fs.readdirSync(dist).some((name) => name.startsWith('desktop-stage-')), false)

  fs.unlinkSync(path.join(path.dirname(two), 'resources/app.asar'))
  assert.equal(launch(two), null)
  assert.equal(fs.readFileSync(path.join(live, exe), 'utf8'), 'release-20261229-220209')
})
