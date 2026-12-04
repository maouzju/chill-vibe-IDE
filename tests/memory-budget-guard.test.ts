import assert from 'node:assert/strict'
import test from 'node:test'

import {
  evaluateToolUse,
  isHeavyShellToolCommand,
} from '../server/codex-destructive-command-guard.js'
import {
  evaluateMemoryBudget,
  memoryBudgetStderrMarker,
  probeSystemMemory,
  readMemoryBudgetFromEnv,
  type MemoryBudget,
  type MemorySnapshot,
} from '../server/memory-budget-guard.js'

const gb = 1024 ** 3

const budget: MemoryBudget = { minFreeGb: 8, minCommitGb: 8, maxCpuPercent: 90 }

const budgetEnv = {
  CHILL_VIBE_MEMORY_BUDGET_ENABLED: '1',
  CHILL_VIBE_MEMORY_BUDGET_MIN_FREE_GB: '8',
  CHILL_VIBE_MEMORY_BUDGET_MIN_COMMIT_GB: '8',
  CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: '90',
  // 本测试可能由 Chill Vibe 会话启动，显式关掉其它守卫，避免继承真实开关（pitfall #208 同类）。
  CHILL_VIBE_ATTACK_PATTERN_PROTECTION_ENABLED: '0',
  CHILL_VIBE_DESTRUCTIVE_COMMAND_PROTECTION_ENABLED: '0',
  CHILL_VIBE_OUTSIDE_WORKSPACE_WRITE_ENABLED: '1',
}

const tightSnapshot: MemorySnapshot = {
  freeBytes: 5.2 * gb,
  commitAvailableBytes: 6.1 * gb,
  topProcesses: [
    {
      pid: 42976,
      name: 'node',
      workingSetBytes: 2.7 * gb,
      commandLine: '"D:\\Program Files\\nodejs\\node.exe" tools/sim.mjs 16 --avail --honest',
    },
    { pid: 15892, name: 'node', workingSetBytes: 1.3 * gb, commandLine: 'node eslint.js .' },
  ],
}

const roomySnapshot: MemorySnapshot = {
  freeBytes: 30 * gb,
  commitAvailableBytes: 40 * gb,
  topProcesses: [],
  cpuPercent: 35,
  topCpuProcesses: [],
}

// 内存充足但 CPU 被 16 路模拟吃满：2026-12-04 用户问「有内存护栏却没有 CPU 护栏」。
const cpuBoundSnapshot: MemorySnapshot = {
  ...roomySnapshot,
  cpuPercent: 97.4,
  topCpuProcesses: [
    { pid: 51234, name: 'node', cpuPercent: 61.2, commandLine: 'node tools/sim.mjs 16 --avail' },
    { pid: 51300, name: 'python', cpuPercent: 22.5, commandLine: 'python train.py' },
  ],
}

test('heavy launch commands are recognised, including wrappers and prefixes', () => {
  for (const command of [
    'pnpm test',
    'npm run build',
    'npx vitest run',
    'node tools/sim.mjs 16',
    'node --max-old-space-size=3000 scripts/host1.mjs',
    'python -m pytest',
    'py script.py',
    'pnpm exec playwright test tests/theme-check.spec.ts',
    'eslint .',
    'tsc --noEmit',
    '.\\node_modules\\.bin\\vitest.cmd run',
    '& "C:\\Program Files\\nodejs\\node.exe" sim.mjs',
    'cd D:\\Git\\repo && pnpm test:quality',
    'git status; pnpm build',
    'bash -c "npm test"',
    'powershell -NoProfile -Command "pnpm lint"',
    'cmd /c "yarn build"',
    'Start-Process -FilePath node -ArgumentList sim.mjs',
    'start "" node sim.mjs',
    'timeout 600 node sim.mjs',
    'nohup python train.py &',
    'NODE_OPTIONS=--max-old-space-size=4096 node build.mjs',
    'env FOO=1 pnpm dev',
    './tools/sim.mjs 16',
    'electron .',
    'cargo build',
    'go test ./...',
  ]) {
    assert.equal(isHeavyShellToolCommand(command), true, command)
  }
})

test('light commands, version queries and process management stay allowed', () => {
  for (const command of [
    'git status',
    'git log --oneline -5',
    'ls -la',
    'Get-ChildItem',
    'cat package.json',
    'Get-Content AGENTS.md -TotalCount 20',
    'rg node src',
    'grep -rn "node" server',
    'Get-Process node',
    'Get-Process node | Where-Object WorkingSet64 -gt 200MB',
    'tasklist /fi "imagename eq node.exe"',
    'taskkill /pid 42976 /f',
    'taskkill /im node.exe /f',
    'Stop-Process -Id 42976 -Force',
    'Get-Process node | Stop-Process',
    'kill -9 42976',
    'pkill -f sim.mjs',
    'node --version',
    'pnpm -v',
    'python --version',
    'where node',
    'which pnpm',
    'Get-Command node',
    'echo done',
  ]) {
    assert.equal(isHeavyShellToolCommand(command), false, command)
  }
})

test('evaluateMemoryBudget explains every exceeded limit with numbers and top processes', () => {
  const verdict = evaluateMemoryBudget(tightSnapshot, budget)
  assert.equal(verdict.allowed, false)
  const reason = verdict.reason ?? ''
  assert.match(reason, /5\.2 GB/)
  assert.match(reason, /6\.1 GB/)
  // 进程个数不是判据（2026-11-29 去掉「大进程上限」），拒绝信息里也不再报个数。
  assert.doesNotMatch(reason, /重进程/)
  assert.match(reason, /sim\.mjs 16/)
  assert.match(reason, /42976/)
  // 要求等待 / 降并发 / 只停自己的进程，且明确不许杀别的会话的进程。
  assert.match(reason, /等/)
  assert.match(reason, /并发/)
  assert.match(reason, /不要结束其它会话/)

  assert.deepEqual(evaluateMemoryBudget(roomySnapshot, budget), { allowed: true })
})

test('evaluateMemoryBudget skips metrics the platform could not measure', () => {
  assert.deepEqual(
    evaluateMemoryBudget({ ...roomySnapshot, commitAvailableBytes: null }, budget),
    { allowed: true },
  )
})

test('many large processes alone never block while memory is roomy', () => {
  // 2026-11-29 去掉「大进程上限」：进程个数只是内存的间接指标，8 个 200MB 的空转进程才 1.6GB，
  // 多开几个会话就会误拦；真正卡机器的是内存耗尽，由上面两条内存线负责。
  const crowded = {
    ...roomySnapshot,
    heavyProcessCount: 99,
    topProcesses: Array.from({ length: 5 }, (_, index) => ({
      pid: 1000 + index,
      name: 'node',
      workingSetBytes: 0.3 * gb,
      commandLine: 'node idle.mjs',
    })),
  } as MemorySnapshot
  assert.deepEqual(
    evaluateMemoryBudget(crowded, { ...budget, maxHeavyProcesses: 8 } as MemoryBudget),
    { allowed: true },
  )
})

test('evaluateMemoryBudget blocks when the whole machine CPU is saturated even with roomy memory', () => {
  const verdict = evaluateMemoryBudget(cpuBoundSnapshot, budget)
  assert.equal(verdict.allowed, false)
  const reason = verdict.reason ?? ''
  assert.ok(reason.startsWith(memoryBudgetStderrMarker))
  assert.match(reason, /CPU/)
  assert.match(reason, /97%/)
  assert.match(reason, /上限 90%/)
  // 列出吃 CPU 最多的进程，而不是吃内存最多的。
  assert.match(reason, /sim\.mjs 16/)
  assert.match(reason, /51234/)
  assert.match(reason, /61%/)
  assert.match(reason, /并发/)
  assert.match(reason, /不要结束其它会话/)

  // 低于上限、上限为 0（关闭）、本平台测不到 CPU 时都放行。
  assert.deepEqual(evaluateMemoryBudget({ ...cpuBoundSnapshot, cpuPercent: 89.9 }, budget), { allowed: true })
  assert.deepEqual(evaluateMemoryBudget(cpuBoundSnapshot, { ...budget, maxCpuPercent: 0 }), { allowed: true })
  assert.deepEqual(evaluateMemoryBudget({ ...cpuBoundSnapshot, cpuPercent: null }, budget), { allowed: true })
})

test('readMemoryBudgetFromEnv only enables the budget when the IDE says so', () => {
  assert.equal(readMemoryBudgetFromEnv({}), null)
  assert.equal(readMemoryBudgetFromEnv({ ...budgetEnv, CHILL_VIBE_MEMORY_BUDGET_ENABLED: '0' }), null)
  assert.deepEqual(readMemoryBudgetFromEnv(budgetEnv), budget)
  assert.deepEqual(
    readMemoryBudgetFromEnv({
      CHILL_VIBE_MEMORY_BUDGET_ENABLED: '1',
      CHILL_VIBE_MEMORY_BUDGET_MIN_FREE_GB: 'abc',
      CHILL_VIBE_MEMORY_BUDGET_MIN_COMMIT_GB: '-3',
      CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: '250',
      // 旧包残留的环境变量不再被读取。
      CHILL_VIBE_MEMORY_BUDGET_MAX_HEAVY_PROCESSES: '1',
    }),
    { ...budget, maxCpuPercent: 100 },
  )
  // 旧渲染进程没下发 CPU 上限：按默认 90% 检查。
  assert.equal(
    readMemoryBudgetFromEnv({ ...budgetEnv, CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: undefined })?.maxCpuPercent,
    90,
  )
  assert.equal(
    readMemoryBudgetFromEnv({ ...budgetEnv, CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT: '0' })?.maxCpuPercent,
    0,
  )
})

const shellInput = (command: string, toolName = 'Bash') => ({
  tool_name: toolName,
  tool_input: { command },
  cwd: process.cwd(),
})

test('guard blocks heavy shell commands with exit code 2 when the machine is over budget', async () => {
  let probes = 0
  const probe = async () => {
    probes += 1
    return tightSnapshot
  }
  const verdict = await evaluateToolUse(shellInput('pnpm test'), { env: budgetEnv, probeMemory: probe })
  assert.equal(verdict?.exitCode, 2)
  assert.ok(verdict?.reason.startsWith(memoryBudgetStderrMarker))
  assert.match(verdict?.reason ?? '', /5\.2 GB/)

  const cpuVerdict = await evaluateToolUse(shellInput('node tools/sim.mjs 16'), {
    env: budgetEnv,
    probeMemory: async () => cpuBoundSnapshot,
  })
  assert.equal(cpuVerdict?.exitCode, 2)
  assert.match(cpuVerdict?.reason ?? '', /CPU/)

  // Claude Code 在 Windows 上有原生 PowerShell 工具，Gemini 是 run_shell_command。
  for (const toolName of ['PowerShell', 'run_shell_command', 'shell', 'exec_command']) {
    const other = await evaluateToolUse(shellInput('pnpm test', toolName), { env: budgetEnv, probeMemory: probe })
    assert.equal(other?.exitCode, 2, toolName)
  }

  // 轻命令和文件工具根本不探测。
  const before = probes
  assert.equal(await evaluateToolUse(shellInput('git status'), { env: budgetEnv, probeMemory: probe }), null)
  assert.equal(await evaluateToolUse(shellInput('taskkill /pid 1 /f'), { env: budgetEnv, probeMemory: probe }), null)
  assert.equal(
    await evaluateToolUse(
      { tool_name: 'Write', tool_input: { file_path: 'a.txt', content: 'x' }, cwd: process.cwd() },
      { env: budgetEnv, probeMemory: probe },
    ),
    null,
  )
  assert.equal(probes, before)
})

test('guard fails open when the budget is off, the machine is fine, or probing fails', async () => {
  const tight = async () => tightSnapshot
  assert.equal(
    await evaluateToolUse(shellInput('pnpm test'), {
      env: { ...budgetEnv, CHILL_VIBE_MEMORY_BUDGET_ENABLED: '0' },
      probeMemory: tight,
    }),
    null,
  )
  assert.equal(
    await evaluateToolUse(shellInput('pnpm test'), { env: budgetEnv, probeMemory: async () => roomySnapshot }),
    null,
  )
  assert.equal(
    await evaluateToolUse(shellInput('pnpm test'), { env: budgetEnv, probeMemory: async () => null }),
    null,
  )
  assert.equal(
    await evaluateToolUse(shellInput('pnpm test'), {
      env: budgetEnv,
      probeMemory: async () => {
        throw new Error('probe crashed')
      },
    }),
    null,
  )
})

test('probeSystemMemory returns a real snapshot on this machine within the time limit', async () => {
  const startedAt = Date.now()
  const snapshot = await probeSystemMemory({ budget, timeoutMs: 4000 })
  const elapsedMs = Date.now() - startedAt
  assert.ok(snapshot, 'probe should succeed on a normal dev machine')
  assert.ok((snapshot.freeBytes ?? 0) > 0)
  assert.ok(Array.isArray(snapshot.topProcesses))
  assert.ok(Array.isArray(snapshot.topCpuProcesses))
  assert.equal(typeof snapshot.cpuPercent, 'number')
  assert.ok((snapshot.cpuPercent ?? -1) >= 0 && (snapshot.cpuPercent ?? 101) <= 100, String(snapshot.cpuPercent))
  // 余量 1s：整机吃满时 os.cpus() 同步读取实测可达 850ms、计时器也会迟到（2026-12-04）；钩子本身限时 5s。
  assert.ok(elapsedMs < 5000, `probe took ${elapsedMs}ms`)
  if (process.platform === 'win32' || process.platform === 'linux') {
    // 整机 CPU 吃满时 powershell.exe 启动就要 4s+（2026-12-04 实测），内存探测会超时；
    // 这时可提交内存测不到（null），但 CPU 占用率必须照样拿到，护栏不能在最该拦的时候失效。
    if (snapshot.commitAvailableBytes === null) {
      assert.ok((snapshot.cpuPercent ?? 0) > 50, `commit probe timed out while CPU was ${snapshot.cpuPercent}%`)
    } else {
      assert.ok(snapshot.commitAvailableBytes > 0)
    }
  }
})

test('probeSystemMemory fails open (null) when it cannot finish in time', async () => {
  assert.equal(await probeSystemMemory({ budget, timeoutMs: 1 }), null)
})
