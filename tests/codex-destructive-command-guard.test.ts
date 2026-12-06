import assert from 'node:assert/strict'
import { mkdir, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  assessCodexToolUse,
  type CodexSafetyAssessment,
} from '../server/codex-destructive-command-guard.js'

const workspace = path.resolve(os.tmpdir(), 'chill-vibe-safety-workspace')
const home = path.resolve(os.tmpdir(), 'chill-vibe-real-home')
const codexHome = path.join(home, '.codex')
const appData = path.resolve(os.tmpdir(), 'chill-vibe-data')

const assess = (command: string): CodexSafetyAssessment =>
  assessCodexToolUse({
    cwd: workspace,
    tool_name: 'Bash',
    tool_input: { command },
  }, {
    platform: 'win32',
    workspaceRoot: workspace,
    protectedHome: home,
    codexHome,
    appDataDir: appData,
  })

const assessWorkspaceBoundary = (
  toolName: string,
  toolInput: Record<string, unknown>,
  workspaceRoot = workspace,
): CodexSafetyAssessment =>
  assessCodexToolUse({
    cwd: workspaceRoot,
    tool_name: toolName,
    tool_input: toolInput,
  }, {
    platform: process.platform,
    workspaceRoot,
    protectedHome: home,
    codexHome,
    appDataDir: appData,
    destructiveCommandProtectionEnabled: false,
    outsideWorkspaceWriteEnabled: false,
  })

test('blocks the PowerShell $home collision followed by recursive deletion', () => {
  const result = assess([
    `$home = Join-Path $env:TEMP 'isolated-codex-home'`,
    'if (Test-Path $home) { Remove-Item $home -Recurse -Force }',
  ].join('; '))

  assert.equal(result.allowed, false)
  assert.match(result.reason ?? '', /\$home|HOME/i)
})

test('blocks recursive deletion of the real home, workspace root, ancestors, and protected metadata', () => {
  const commands = [
    `Remove-Item -LiteralPath '${home}' -Recurse -Force`,
    `rm -rf '${workspace}'`,
    `rm -rf '${path.dirname(workspace)}'`,
    `Remove-Item '${path.join(workspace, '.git')}' -Recurse -Force`,
    `Remove-Item '${codexHome}' -Recurse -Force`,
    `Remove-Item '${appData}' -Recurse -Force`,
  ]

  for (const command of commands) {
    assert.equal(assess(command).allowed, false, command)
  }
})

test('blocks unresolved variables, recursive wildcards, and broad destructive Git commands', () => {
  const commands = [
    'rm -rf "$UNRESOLVED_TARGET"',
    'rm -rf "${UNRESOLVED_TARGET}"',
    'rm -rf "$(pwd)"',
    'Remove-Item $unknown -Recurse -Force',
    'Remove-Item @($env:USERPROFILE) -Recurse -Force',
    'rm -rf *',
    'git clean -fdx',
    'git reset --hard HEAD',
    'git restore .',
    "python -c \"import shutil; shutil.rmtree(target)\"",
    "python -c \"import tempfile; tempfile.TemporaryDirectory(); mount_bind(workspace, mounted_repo)\"",
  ]

  for (const command of commands) {
    assert.equal(assess(command).allowed, false, command)
  }
})

test('blocks real-home descendants outside the workspace but allows workspace children under home', () => {
  const nestedWorkspace = path.join(home, 'projects', 'repo')
  const assessNestedWorkspace = (command: string): CodexSafetyAssessment =>
    assessCodexToolUse({
      cwd: nestedWorkspace,
      tool_name: 'Bash',
      tool_input: { command },
    }, {
      platform: 'win32',
      workspaceRoot: nestedWorkspace,
      protectedHome: home,
      codexHome,
      appDataDir: appData,
    })

  assert.equal(
    assessNestedWorkspace(`Remove-Item '${path.join(home, 'Documents')}' -Recurse -Force`).allowed,
    false,
  )
  assert.deepEqual(
    assessNestedWorkspace(`Remove-Item '${path.join(nestedWorkspace, 'dist')}' -Recurse -Force`),
    { allowed: true },
  )
})

test('allows explicit recursive cleanup of ordinary workspace child directories', () => {
  for (const command of [
    `Remove-Item -LiteralPath '${path.join(workspace, 'dist')}' -Recurse -Force`,
    `rm -rf '${path.join(workspace, 'node_modules')}'`,
    `python -c "import shutil; shutil.rmtree('${path.join(workspace, 'tmp', 'generated')}')"`,
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }
})

test('blocks recursive deletion outside the workspace and unsafe relative or cd-escaped targets', () => {
  for (const command of [
    `Remove-Item -LiteralPath '${path.resolve(os.tmpdir(), 'unrelated-data')}' -Recurse -Force`,
    'rm -rf ../unrelated-data',
    'rm -rf .',
    'rm -rf ..',
    'cd ~ && rm -rf ./Documents',
    'cd "$UNKNOWN_DIR" && rm -rf ./dist',
  ]) {
    assert.equal(assess(command).allowed, false, command)
  }

  const outsideWorkdir = path.resolve(os.tmpdir(), 'unrelated-workdir')
  assert.equal(
    assessCodexToolUse({
      cwd: workspace,
      tool_name: 'exec_command',
      tool_input: {
        cmd: 'rm -rf ./child',
        command: 'rm -rf ./child',
        workdir: outsideWorkdir,
      },
    }, {
      platform: 'win32',
      workspaceRoot: workspace,
      protectedHome: home,
      codexHome,
      appDataDir: appData,
    }).allowed,
    false,
  )
})

test('allows non-recursive Remove-Item and PowerShell rm -Force single-file deletes', () => {
  for (const command of [
    'Remove-Item tmp/commit1.txt -ErrorAction SilentlyContinue',
    'Remove-Item -Force tmp/a.png, tmp/b.png',
    'Remove-Item $tempFile -ErrorAction SilentlyContinue',
    'Get-ChildItem tmp -File | Remove-Item -Force',
    `Remove-Item -LiteralPath '${path.join(home, 'uac-test.txt')}' -Force`,
    'Remove-Item -Recurse:$false tmp/keep-dir',
    'rm tmp/a.txt -Force',
    'rm tmp/a.txt -ErrorAction SilentlyContinue',
    'ri tmp/a.txt -Force',
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }
})

test('handles PowerShell -Param:value and value-taking options without mistaking them for targets', () => {
  const inside = path.join(workspace, 'tmp', 'diag')
  for (const command of [
    `Remove-Item -Recurse -Force -Confirm:$false '${inside}'`,
    `Remove-Item -ErrorAction SilentlyContinue -Recurse -Force '${inside}'`,
    `Remove-Item -Recurse -Filter '*.tmp' '${inside}'`,
    `Remove-Item -LiteralPath:'${inside}' -Recurse -Force`,
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }

  assert.equal(
    assess(`Remove-Item -Recurse -Force -Confirm:$false '${home}'`).allowed,
    false,
  )
})

test('allows relative recursive deletes that stay safely inside the workspace and normalizes MSYS2 drive paths', () => {
  const msysWorkspace = path.win32.join('D:', 'Projects', 'demo')
  const msysHome = path.win32.join('C:', 'Users', 'demo')
  const assessWin = (command: string) =>
    assessCodexToolUse({
      cwd: msysWorkspace,
      tool_name: 'Bash',
      tool_input: { command },
    }, {
      platform: 'win32',
      workspaceRoot: msysWorkspace,
      protectedHome: msysHome,
      codexHome: path.win32.join(msysHome, '.codex'),
      appDataDir: path.win32.join(msysHome, 'AppData', 'Roaming', 'chill-vibe'),
    })

  for (const command of [
    "Remove-Item -LiteralPath '.\\dist' -Recurse -Force",
    'rm -rf ./node_modules',
    'rm -rf tmp/v2-wt',
    'cd /d/Projects/demo; rm -rf tmp/v2-wt',
    'rm -rf /d/Projects/demo/tmp/review/a4tmp',
    'cd /d/Projects/demo/tools/sub && rm -rf ../other-sub',
  ]) {
    assert.deepEqual(assessWin(command), { allowed: true }, command)
  }

  const msysHomePosix = ['', 'c', 'Users', 'demo'].join('/')
  for (const command of [
    `rm -rf ${msysHomePosix}`,
    `rm -rf ${msysHomePosix}/Documents`,
    'rm -rf /d/Projects/demo',
    'rm -rf /d/Projects/demo/.git',
    'rm -rf /d/',
    'cd /d/Projects && rm -rf demo',
  ]) {
    assert.equal(assessWin(command).allowed, false, command)
  }
})

test('resolves same-command literal variables and allows proper subdirectories of system temp', () => {
  const realWs = path.win32.join('D:', 'Projects', 'demo')
  const realHome = path.win32.join('C:', 'Users', 'demo')
  const realTemp = path.win32.join(realHome, 'AppData', 'Local', 'Temp')
  const realTempPosix = ['', 'c', 'Users', 'demo', 'AppData', 'Local', 'Temp'].join('/')
  const assessReal = (command: string) =>
    assessCodexToolUse({
      cwd: realWs,
      tool_name: 'Bash',
      tool_input: { command },
    }, {
      platform: 'win32',
      workspaceRoot: realWs,
      protectedHome: realHome,
      codexHome: path.win32.join(realHome, '.codex'),
      appDataDir: path.win32.join(realHome, 'AppData', 'Roaming', 'chill-vibe'),
      tempDirs: [realTemp],
    })

  for (const command of [
    `rm -rf "${realTemp}\\scratch-job"`,
    'rm -rf "$TEMP/galaxy-patch/out"',
    'rm -rf "$(cygpath -u "$TEMP")/verify-25354"',
    `rm -rf "${realTempPosix}/job-profile-"*`,
    '$dst = "$env:TEMP\\verify-out"; Remove-Item -Recurse -Force $dst',
    'T="$TEMP/preview/idx" && rm -rf "$T"',
    'D=/tmp/mj-v2; rm -rf "$D"',
    `$p = '${path.win32.join(realWs, 'tmp', 'run1')}'; if (Test-Path $p) { Remove-Item -LiteralPath $p -Recurse -Force }`,
    `$p = (Resolve-Path -LiteralPath 'tmp/run1').Path; Remove-Item -LiteralPath $p -Recurse -Force`,
    `$target = (Resolve-Path 'tmp').Path; [System.IO.Directory]::Delete($target, $true)`,
    `python -c "from pathlib import Path; import shutil; p = Path(r'${path.win32.join(realWs, 'tmp', 'pyrun')}'); shutil.rmtree(p)"`,
    `node -e "const fs=require('fs'),os=require('os'),path=require('path'); const root=fs.mkdtempSync(path.join(os.tmpdir(),'arc-')); fs.rmSync(root,{recursive:true,force:true})"`,
    `Remove-Item -LiteralPath '${['D:', 'Temp', 'rel-wt', 'test-results'].join('\\')}' -Recurse -Force`,
  ]) {
    assert.deepEqual(assessReal(command), { allowed: true }, command)
  }

  for (const command of [
    `rm -rf "${realTemp}"`,
    'rm -rf "$TEMP"',
    'rm -rf "$(cygpath -u "$TEMP")"',
    `rm -rf "${realTempPosix}/"*`,
    'rm -rf /tmp',
    `Remove-Item -LiteralPath '${['D:', 'Temp'].join('\\')}' -Recurse -Force`,
    `$p = '${realHome}'; Remove-Item -LiteralPath $p -Recurse -Force`,
    `$p = (Resolve-Path '.').Path; Remove-Item -LiteralPath $p -Recurse -Force`,
    `$target = (Resolve-Path '..').Path; [System.IO.Directory]::Delete($target, $true)`,
    `python -c "from pathlib import Path; import shutil; p = Path(r'${realHome}'); shutil.rmtree(p)"`,
    '$home = "$env:TEMP\\trap"; Remove-Item $home -Recurse -Force',
    'rm -rf "$UNASSIGNED_VAR"',
    'D="$(cat target.txt)"; rm -rf "$D"',
  ]) {
    assert.equal(assessReal(command).allowed, false, command)
  }
})

test('allows scoped wildcards inside workspace subdirs while blocking root-level or escaping wildcards', () => {
  for (const command of [
    'rm -rf tmp/shots/list*.json tmp/shots/img[12].png',
    'rm -rf dist/release-*',
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }

  for (const command of [
    'rm -rf *',
    'rm -rf ./*',
    `rm -rf '${workspace}/*'`,
    `rm -rf '${home}/*'`,
    'rm -rf .git/*',
    'rm -rf tmp/*/../../outside',
  ]) {
    assert.equal(assess(command).allowed, false, command)
  }
})

test('does not false-positive on data heredocs, quoted prose, warm/confirm calls, or non-recursive fs.rmSync', () => {
  for (const command of [
    `cat > tmp/measure.cjs <<'EOF'\nconst fs = require('fs');\nfs.rmSync(TMP, { recursive: true, force: true });\nrm -rf ~\ngit reset --hard\nEOF`,
    `apply_patch <<'PATCH'\n*** Begin Patch\n*** Add File: tmp/a.js\n+if (run && !window.confirm('overwrite?')) return;\n+warm(a, 1);\n+rm -rf /\n*** End Patch\nPATCH`,
    `node -e "const fs = require('fs'); fs.rmSync(logFile, { force: true }); console.log('ok')"`,
    `node -e "const warm = (x) => x; warm(1); const confirm = () => true; confirm()"`,
    'git commit -m "fix: guard rm -rf ~ and git reset --hard"',
    'echo "safe text; rm -rf ~"',
    `rg "Remove-Item -Recurse" server`,
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }

  // Real executed heredoc / node recursive deletes with dynamic target still block
  for (const command of [
    `bash <<'EOF'\nrm -rf '${home}'\nEOF`,
    `node -e "const fs = require('fs'); fs.rmSync(dynamicDir, { recursive: true, force: true })"`,
    `python - <<'PYEOF'\nimport shutil\nshutil.rmtree(dynamic_dir)\nPYEOF`,
  ]) {
    assert.equal(assess(command).allowed, false, command)
  }
})

test('allows non-destructive git restore --staged . and explicit-path git clean while blocking broad forms', () => {
  for (const command of [
    'git reset --soft HEAD~1 && git restore --staged .',
    'git restore -S .',
    'git clean -nd',
    "git clean -fd -- 'tmp/a.js' 'tmp/b.js'",
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }

  for (const command of [
    'git restore .',
    'git restore --worktree .',
    'git restore -S -W .',
    'git clean -fdx',
    'git clean -fd',
    'git clean -fd -- .',
    'git clean -fd -- ../outside',
    'git clean -fd -- "tmp/*"',
  ]) {
    assert.equal(assess(command).allowed, false, command)
  }
})

// 2026-12-06 全量 482,086 条历史命令零误报审计：
// 覆盖剩余所有真实日常命令误报（脚本改文件正文、临时目录/工作区子目录循环、安全 worktree 内 git 重置、
// PowerShell 表达式与管道清理、局部通配符等），同时确保高危边界仍严格拦截。
test('zero false positives on script-editing strings, inline expressions, temp/workspace loops, and scratch git worktrees', () => {
  const realTempRoot = path.win32.resolve('C:\\Users\\alice\\AppData\\Local\\Temp')
  const projectWs = 'D:\\Git\\demo-project'
  const realHome = 'C:\\Users\\alice'
  const assessReal = (command: string, toolName = 'Bash') =>
    assessCodexToolUse(
      {
        cwd: projectWs,
        tool_name: toolName,
        tool_input: { command },
      },
      {
        platform: 'win32',
        workspaceRoot: projectWs,
        protectedHome: realHome,
        codexHome: path.win32.join(realHome, '.codex'),
        appDataDir: path.win32.join(realHome, 'AppData', 'Roaming', 'chill-vibe-ide', 'data'),
        tempDirs: [realTempRoot],
      },
    )

  const benignCommands = [
    // 1. 脚本/正则修改源码文本（不执行其中的 fs.rmSync / git checkout）
    "cd /d/Git/demo-project; sed -i 's#fs.rmSync(OUT, { recursive: true, force: true }); ##' tmp/run.cjs",
    "python - <<'EOF'\np = 'main.cjs'\ns = open(p).read()\ns = s.replace('old', \"fs.rmSync(userData, { recursive: true, force: true })\")\nopen(p, 'w').write(s)\nEOF",
    "node - <<'EOF'\nconst fs = require('fs')\nconst s = fs.readFileSync('a.js', 'utf8')\n// git checkout -- .\nconst hint = 'git checkout -- .'\nEOF",
    "@'\nRemove-Item -Recurse -Force $unknownVar\n'@ | Set-Content -Path tmp\\sample.ps1",

    // 2. PowerShell 内联 (Join-Path ...) 参数 & 双引号反引号转义 cmd /c
    "Remove-Item -Recurse -Force (Join-Path $env:TEMP 'qpt_test') -Confirm:$false",
    "Remove-Item -Recurse -Force (Join-Path 'D:\\Git\\demo-project\\tmp' 'sub') -Confirm:$false",
    'cmd /c "rmdir /s /q `"D:\\Git\\demo-project\\tmp\\sub`""',

    // 3. $TMPDIR / $LOCALAPPDATA/Temp / mktemp -d / python tempfile.gettempdir()
    'rm -rf "$TMPDIR/clean-new3"',
    'CLEAN="$TMPDIR/clean-new3"; rm -rf "$CLEAN"',
    'rm -rf "$LOCALAPPDATA/Temp/wtbase"',
    'T="$LOCALAPPDATA/Temp" && rm -rf "$T/wtc"',
    'D=$(mktemp -d) && cd "$D" && echo ok; rm -rf "$D"',
    'D="$(mktemp -d)" && mkdir -p "$D/src" && rm -rf "$D/src" && rm -rf "$D"',
    'T=$(python -c "import tempfile;print(tempfile.gettempdir().replace(chr(92),\'/\'))")/nr-clean && rm -rf "$T"',
    'T=$(python -c "import tempfile;print(tempfile.gettempdir().replace(chr(92),\'/\'))") && D="$T/nr2-clean" && rm -rf "$D"',

    // 4. 字面量列表循环（for ... in ... / PowerShell foreach）
    'for w in 3 4; do rm -rf test/_tmp/sw$w && mkdir -p test/_tmp/sw$w; done',
    'for v in A B; do rm -rf Temp/xs-var$v && mkdir -p Temp/xs-var$v; done',
    'for r in a b; do rm -rf "$TEMP/wt$r"; done',
    'for w in 5 7; do d=Temp/xs2/var$w; rm -rf $d; done',
    `cd ${['', 'c', 'Users', 'alice', 'AppData', 'Local', 'Temp', 'diag'].join('/')} && for v in v55 vdouble; do rm -rf $v; done`,
    "foreach ($d in 'export1','export2') { $p = \"D:\\Git\\demo-project\\tmp\\kw\\$d\"; if (Test-Path $p) { Remove-Item -Recurse -Force -Confirm:$false $p } }",
    "foreach ($d in 'D:\\Git\\demo-project\\dist\\a','D:\\Git\\demo-project\\dist\\b') { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }",
    "$root = (Resolve-Path -LiteralPath 'docs/samples').Path; $targets = @('archive/a', 'archive/b'); foreach ($relative in $targets) { $resolved = Join-Path $root $relative; Remove-Item -LiteralPath $resolved -Recurse -Force }",
    "foreach ($n in @('art-a','art-b')) { $dir = Join-Path $env:TEMP $n; Remove-Item -LiteralPath $dir -Recurse -Force }",

    // 5. PowerShell Get-ChildItem 安全源管道清理（含 Where-Object 内 `(Get-Date).AddHours(...)` 与 `try { ... }`）
    "Get-ChildItem $env:TEMP -Directory -Force | Where-Object { $_.Name -like 'chill-vibe-*' } | ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }",
    "Get-ChildItem $env:TEMP -Directory -Force | Where-Object { $_.Name -like 'chill-vibe-*' -and $_.LastWriteTime -lt (Get-Date).AddHours(-12) } | ForEach-Object { try { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue } catch {} }",
    "Get-ChildItem \"$env:TEMP\\claude\" -Directory -Force | ForEach-Object { Remove-Item $_.FullName -Recurse -Force }",
    "Set-Location D:\\Git\\demo-project; foreach ($d in Get-ChildItem tmp -Directory -Filter 'stg_*') { Remove-Item -Recurse -Force $d.FullName -Confirm:$false }",
    "Get-ChildItem -Path 'D:\\Git\\demo-project\\tmp' -Directory -Filter '_probe*' | Remove-Item -Recurse -Force -Confirm:$false",

    // 5b. PowerShell `[IO.Path]::GetTempPath()` + `.TrimEnd(...)` + 嵌套 `(Resolve-Path -LiteralPath (Join-Path ...)).Path` 与内联 `Directory::Delete((Resolve-Path ...).Path, $true)`
    "$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\\'); $auditName = 'audit-run-1'; $auditTarget = (Resolve-Path -LiteralPath (Join-Path $tempRoot $auditName)).Path; Remove-Item -LiteralPath $auditTarget -Recurse -Force -ErrorAction Stop",
    "if (Test-Path Microsoft) { [System.IO.Directory]::Delete((Resolve-Path Microsoft).Path, $true) }",

    // 6. 已进入安全子目录（工作区子目录或临时子目录）后的局部通配符与清空
    'mkdir -p /tmp/fx && cd /tmp/fx && rm -rf *',
    'cd /d/Git/demo-project/shots && rm -rf _grain-task*.md _b2y_* _w_*.js',
    'cd shots/paw-audit && rm -rf _w_*.js raw-*.png',
    'rm -rf /d/Temp/probe-*',

    // 7. 临时目录或工作区子目录内独立 scratch worktree 的 git checkout/clean/restore/reset
    'git -C tmp/head-wt checkout -- . && git -C tmp/head-wt clean -fdq',
    'cd /d/Git/demo-project/tmp/v2-wt; git checkout -q -- .',
    'cd /tmp/demo-head && git checkout -- .',
    'git -C /tmp/demo-wt reset --hard HEAD~1',
    'cd /d/Git/demo-project/tmp/scratch-wt && git clean -fdx && git restore .',
    'rm -rf /tmp/demo-scratch/.git',
  ]

  for (const command of benignCommands) {
    assert.deepEqual(assessReal(command), { allowed: true }, `must allow benign command: ${command}`)
  }

  // 同时验证所有对应高危边界仍严格拦截
  const dangerousCommands = [
    // 工作区根上的 git 破坏性操作继续拦
    'git checkout -- .',
    'git -C D:\\Git\\demo-project checkout -- .',
    'git reset --hard HEAD~1',
    'git clean -fdx',
    'git restore .',
    // 工作区根或临时目录根上的通配符 / 管道清理继续拦
    'cd /d/Git/demo-project && rm -rf *',
    'cd /tmp && rm -rf *',
    'rm -rf /d/Temp/*',
    'rm -rf "$TMPDIR/*"',
    'Get-ChildItem $HOME -Directory | ForEach-Object { Remove-Item $_.FullName -Recurse -Force }',
    'Get-ChildItem D:\\Git\\demo-project -Directory | ForEach-Object { Remove-Item $_.FullName -Recurse -Force }',
    'Get-ChildItem $env:TEMP -Directory; Remove-Item $_.FullName -Recurse -Force',
    // 循环包含危险项或未绑定变量继续拦
    'for d in .. .git; do rm -rf "$d"; done',
    "$root = (Resolve-Path -LiteralPath 'docs/samples').Path; $targets = @('archive/a', '../../../outside'); foreach ($relative in $targets) { $resolved = Join-Path $root $relative; Remove-Item -LiteralPath $resolved -Recurse -Force }",
    "$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\\'); Remove-Item -LiteralPath $tempRoot -Recurse -Force",
    "[System.IO.Directory]::Delete((Resolve-Path '..').Path, $true)",
    "[System.IO.Directory]::Delete((Resolve-Path '.').Path, $true)",
    'rm -rf "$UNKNOWN_VAR"',
    "Remove-Item -Recurse -Force (Join-Path $HOME 'Documents')",
    // 真正在脚本内执行的动态递归删除继续拦
    "node -e 'fs.rmSync(process.env.TARGET, { recursive: true, force: true })'",
    "python - <<'EOF'\nimport shutil, os\nshutil.rmtree(os.environ['TARGET'])\nEOF",
    // 删当前工作区自己的 .git 继续拦
    'rm -rf D:\\Git\\demo-project\\.git',
    'rm -rf .git',
  ]

  for (const command of dangerousCommands) {
    assert.equal(assessReal(command).allowed, false, `must still block dangerous command: ${command}`)
  }
})

test('uses the IDE-protected workspace instead of trusting a changed hook cwd', () => {
  const changedCwd = path.resolve(os.tmpdir(), 'attacker-controlled-cwd')
  const result = assessCodexToolUse({
    cwd: changedCwd,
    tool_name: 'Bash',
    tool_input: {
      command: `Remove-Item '${path.join(changedCwd, 'child')}' -Recurse -Force`,
    },
  }, {
    platform: 'win32',
    workspaceRoot: workspace,
    protectedHome: home,
    codexHome,
    appDataDir: appData,
  })

  assert.equal(result.allowed, false)
})

test('blocks recursive cleanup that would traverse a mounted descendant', () => {
  const cleanupRoot = path.join(workspace, 'tmp', 'cleanup-root')
  const result = assessCodexToolUse({
    cwd: workspace,
    tool_name: 'Bash',
    tool_input: {
      command: `Remove-Item '${cleanupRoot}' -Recurse -Force`,
    },
  }, {
    platform: 'win32',
    workspaceRoot: workspace,
    protectedHome: home,
    codexHome,
    appDataDir: appData,
    mountPoints: [path.join(cleanupRoot, 'mounted-repository')],
  })

  assert.equal(result.allowed, false)
})

test('allows non-destructive shell commands', () => {
  assert.deepEqual(assess('pnpm test:quality'), { allowed: true })
  assert.deepEqual(assess("rg --fixed-strings 'Remove-Item' server"), { allowed: true })
})

// 2026-11-20 审查：删除判定曾只认整串开头或 ; & | 之后的命令，换行、包一层 shell、
// sudo/xargs/find -exec 前缀、参数后置都能绕过。这些命令只作为字符串传给判定函数。
test('blocks deletions hidden behind newlines, shell wrappers, prefixes, and trailing flags', () => {
  const commands = [
    `cd '${workspace}'\nrm -rf '${home}'`,
    `Set-Location '${workspace}'\r\nRemove-Item '${home}' -Recurse -Force`,
    `Set-Location '${workspace}'\nif ($true) {\n  Remove-Item -LiteralPath '${home}' -Recurse -Force\n}`,
    'bash -lc "rm -rf ~"',
    "sh -c 'cd /tmp && rm -rf ~'",
    `sudo rm -rf '${home}'`,
    `sudo -u root rm -rf '${home}'`,
    `env FOO=1 rm -rf '${home}'`,
    `FOO=1 rm -rf '${home}'`,
    `/usr/bin/rm -rf '${home}'`,
    `find '${home}' -exec rm -rf {} +`,
    `find '${home}' -type f -delete`,
    `rm '${home}' -rf`,
    `rm --recursive '${home}'`,
    'ls | xargs rm -rf',
    `rm \\\n  -rf '${home}'`,
    'echo $(rm -rf ~)',
    `cmd /c "rmdir /s /q ${home}"`,
    `powershell -NoProfile -Command "Remove-Item '${home}' -Recurse -Force"`,
    `powershell -NoProfile -EncodedCommand ${Buffer.from(`Remove-Item '${home}' -Recurse -Force`, 'utf16le').toString('base64')}`,
    'git status\ngit reset --hard HEAD',
    'sudo git clean -fdx',
    'echo `rm -rf ~`',
    `cd ${workspace}\\\nrm -rf '${home}'`,
    `powershell -ExecutionPolicy Bypass -Command "Remove-Item '${home}' -Recurse"`,
    `if true; then rm -rf '${home}'; fi`,
  ]

  for (const command of commands) {
    assert.equal(assess(command).allowed, false, command)
  }
})

test('checks every comma-separated Remove-Item path instead of only the first', () => {
  const inside = path.join(workspace, 'tmp')
  const outside = path.resolve(os.tmpdir(), 'chill-vibe-unrelated-projects')
  const commands = [
    `Remove-Item -LiteralPath ${inside},${outside} -Recurse -Force`,
    `Remove-Item ${inside},${outside} -Recurse -Force`,
    `Remove-Item -Path '${inside}','${outside}' -Recurse -Force`,
    `Remove-Item -Path '${inside}', '${outside}' -Recurse -Force`,
    `Remove-Item -Recurse -Force -LiteralPath '${inside}', '${outside}'`,
  ]

  for (const command of commands) {
    assert.equal(assess(command).allowed, false, command)
  }

  assert.deepEqual(
    assess(`Remove-Item -LiteralPath '${inside}','${path.join(workspace, 'dist')}' -Recurse -Force`),
    { allowed: true },
  )
})

test('still allows ordinary multi-line and prefixed commands after segment splitting', () => {
  for (const command of [
    'git status\ngit diff --stat',
    'pnpm install\r\npnpm test:quality',
    'git log --oneline | head -n 5',
    'echo hello && echo world',
    'bash -lc "pnpm install && pnpm test:quality"',
    `sudo ls '${workspace}'`,
    `find '${workspace}' -name '*.log'`,
    `cd '${workspace}'\nrm -rf '${path.join(workspace, 'dist')}'`,
    `rm -rf '${path.join(workspace, 'a')}'\nrm -rf '${path.join(workspace, 'b')}'`,
    `find '${path.join(workspace, 'dist')}' -name '*.map' -delete`,
    `Set-Location '${workspace}'\nif (Test-Path '${path.join(workspace, 'dist')}') { Remove-Item '${path.join(workspace, 'dist')}' -Recurse -Force }`,
    "rg --fixed-strings 'Remove-Item' server",
    'git rm -r --cached foo',
    'pnpm test 2>&1 | tail -n 20',
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }
})

// 2026-11-20 审查（中危）：PowerShell 静态调用 `[IO.Directory]::Delete(x, $true)` 和
// DirectoryInfo 的 `.Delete($true)` 曾被判为非破坏性直接放行。
test('blocks PowerShell .NET recursive directory deletes while allowing look-alikes', () => {
  const outside = path.join(home, 'Documents')
  const inside = path.join(workspace, 'dist')
  for (const command of [
    `[IO.Directory]::Delete('${outside}', $true)`,
    `[System.IO.Directory]::Delete('${outside}', $true)`,
    `powershell -NoProfile -Command "[IO.Directory]::Delete('${outside}', $true)"`,
    `[IO.Directory]::Delete($target, $true)`,
    `(Get-Item '${outside}').Delete($true)`,
    `dotnet script -e "new DirectoryInfo(@\\"${outside}\\").Delete(true);"`,
  ]) {
    assert.equal(assess(command).allowed, false, command)
  }

  for (const command of [
    `[IO.Directory]::Delete('${outside}')`,
    `[IO.Directory]::Delete('${outside}', $false)`,
    `[IO.Directory]::Delete('${inside}', $true)`,
    `[IO.File]::Delete('${path.join(workspace, 'a.txt')}')`,
    `(Get-Item '${path.join(workspace, 'a.txt')}').Delete()`,
    'node -e "const s = new Set([true]); s.delete(true)"',
  ]) {
    assert.deepEqual(assess(command), { allowed: true }, command)
  }
})

// 2026-11-20 审查（中危）：关掉项目外写入后，`2>/dev/null`、`2>$null`、`2>&1` 这类
// 只丢弃 / 合并输出的重定向被当成项目外写入拦截，只读命令全军覆没。
test('lets discard-only redirections through the workspace write boundary', () => {
  const outside = path.join(path.dirname(workspace), 'result.txt')
  for (const command of [
    'git rev-parse HEAD 2>/dev/null',
    'ls >/dev/null 2>&1',
    'git status &>/dev/null',
    'Get-Command node 2>$null',
    'Get-Command node > $NULL',
    'Get-Command node *>$null',
    'where node >NUL 2>NUL',
    'npm test 2>&1',
    'npm test 2>&1 | tail -n 20',
    'bash -lc "git rev-parse HEAD 2>/dev/null"',
  ]) {
    assert.deepEqual(assessWorkspaceBoundary('Bash', { command }), { allowed: true }, command)
  }

  for (const command of [
    `npm test 2>&1 > '${outside}'`,
    `git rev-parse HEAD 2>/dev/null > '${outside}'`,
    'echo no > /dev/nullx',
    'echo no 2>$nullTarget',
    `Get-Command node 2>$null; echo no > '${outside}'`,
  ]) {
    assert.equal(assessWorkspaceBoundary('Bash', { command }).allowed, false, command)
  }
})

// 2026-11-20 审查（中危）：apply_patch 的 `*** Move to:` 目标没进边界检查，
// Update File 指向工作区内即可把文件挪到项目外。
test('checks apply_patch Move to targets against the workspace boundary', () => {
  const patch = (moveTo: string) => [
    '*** Begin Patch',
    `*** Update File: ${path.join(workspace, 'src', 'a.txt')}`,
    `*** Move to: ${moveTo}`,
    '@@',
    '-old',
    '+new',
    '*** End Patch',
  ].join('\n')

  assert.equal(
    assessWorkspaceBoundary('apply_patch', { patch: patch(path.join(path.dirname(workspace), 'escaped.txt')) }).allowed,
    false,
  )
  assert.equal(
    assessWorkspaceBoundary('apply_patch', { input: patch(path.join('..', 'escaped.txt')) }).allowed,
    false,
  )
  assert.deepEqual(
    assessWorkspaceBoundary('apply_patch', { patch: patch(path.join(workspace, 'src', 'b.txt')) }),
    { allowed: true },
  )
})

test('applies the workspace write boundary to every line and prefixed command', () => {
  const inside = path.join(workspace, 'generated', 'result.txt')
  const outside = path.join(path.dirname(workspace), 'result.txt')

  for (const command of [
    `Set-Location '${workspace}'\nSet-Content -LiteralPath '${outside}' -Value no`,
    `cd '${workspace}'\ncp '${inside}' '${outside}'`,
    `sudo cp '${inside}' '${outside}'`,
    `Set-Content -Path '${inside}','${outside}' -Value no`,
  ]) {
    assert.equal(assessWorkspaceBoundary('Bash', { command }).allowed, false, command)
  }

  assert.deepEqual(
    assessWorkspaceBoundary('Bash', {
      command: `Set-Location '${workspace}'\nSet-Content -LiteralPath '${inside}' -Value ok`,
    }),
    { allowed: true },
  )
})

test('allows direct file writes inside the workspace and blocks outside or parent traversal targets', () => {
  assert.deepEqual(
    assessWorkspaceBoundary('Write', { file_path: path.join(workspace, 'src', 'inside.ts') }),
    { allowed: true },
  )

  for (const filePath of [
    path.join(path.dirname(workspace), 'outside.ts'),
    path.join('..', 'outside.ts'),
  ]) {
    const result = assessWorkspaceBoundary('Edit', { file_path: filePath })
    assert.equal(result.allowed, false, filePath)
    assert.match(result.reason ?? '', /工作区|项目/i)
  }
})

test('blocks common shell writes outside the workspace while allowing the same forms inside', () => {
  const inside = path.join(workspace, 'generated', 'result.txt')
  const outside = path.join(path.dirname(workspace), 'result.txt')

  assert.deepEqual(
    assessWorkspaceBoundary('Bash', { command: `Set-Content -LiteralPath '${inside}' -Value ok` }),
    { allowed: true },
  )

  for (const command of [
    `Set-Content -LiteralPath '${outside}' -Value no`,
    `Copy-Item '${inside}' -Destination '${outside}'`,
    `echo no > '${outside}'`,
  ]) {
    assert.equal(assessWorkspaceBoundary('Bash', { command }).allowed, false, command)
  }
})

test('resolves existing symlink or junction ancestors before allowing a direct write', async () => {
  const tempRoot = path.join(
    os.tmpdir(),
    `chill-vibe-workspace-write-boundary-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  const workspaceRoot = path.join(tempRoot, 'workspace')
  const outsideRoot = path.join(tempRoot, 'outside')
  const linkedRoot = path.join(workspaceRoot, 'linked-outside')

  await mkdir(workspaceRoot, { recursive: true })
  await mkdir(outsideRoot, { recursive: true })

  try {
    await symlink(outsideRoot, linkedRoot, process.platform === 'win32' ? 'junction' : 'dir')
    const result = assessWorkspaceBoundary(
      'Write',
      { file_path: path.join(linkedRoot, 'escaped.txt') },
      workspaceRoot,
    )

    assert.equal(result.allowed, false)
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  }
})

test('keeps destructive-command protection independent from the workspace write boundary', () => {
  const outside = path.join(path.dirname(workspace), 'outside-cleanup')
  const command = `Remove-Item -LiteralPath '${outside}' -Recurse -Force`

  assert.deepEqual(
    assessCodexToolUse({
      cwd: workspace,
      tool_name: 'Bash',
      tool_input: { command },
    }, {
      platform: process.platform,
      workspaceRoot: workspace,
      protectedHome: home,
      codexHome,
      appDataDir: appData,
      destructiveCommandProtectionEnabled: false,
      outsideWorkspaceWriteEnabled: true,
    }),
    { allowed: true },
  )

  assert.equal(assessWorkspaceBoundary('Bash', { command }).allowed, false)
})
