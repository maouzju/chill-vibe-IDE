# AI 内存预算 — Design

## 数据流

```
AppSettings.memoryBudgetEnabled / memoryBudgetMinFreeGb / memoryBudgetMinCommitGb
  → buildCodexChatRequestOverrides（三个 provider 分支都带）
  → ChatRequest.memoryBudget?: { minFreeGb, minCommitGb }（只在开启时带；省略 = 关闭）
  → prepareDestructiveCommandGuardRuntime：memoryBudget 存在即注入钩子，写 env
      CHILL_VIBE_MEMORY_BUDGET_ENABLED=1
      CHILL_VIBE_MEMORY_BUDGET_MIN_FREE_GB / _MIN_COMMIT_GB
      （旧的 _MAX_HEAVY_PROCESSES 仍在清理名单里，只为抹掉父进程残留，不再下发也不再读取）
  → 同一个 launcher（pre-tool-use-guard.cmd/.sh）→ codex-destructive-command-guard.js
      先攻形 → 危险命令 / 越界写 → 都放行后再做内存预算
```

- 阈值走环境变量而不是钩子命令行：Codex session-flags 钩子按命令文本算信任哈希，命令必须所有卡一致（pitfall #206）。
- Claude 常驻进程池签名加入 `memoryBudget`，改阈值 / 开关后下一回合换进程（env 只在 spawn 时生效）。Codex / Gemini 每回合新起进程，天然生效。
- Claude PreToolUse matcher 从 `Bash|Edit|Write|NotebookEdit` 扩成 `Bash|PowerShell|Edit|Write|NotebookEdit`；守卫的 shell 工具名也认 `PowerShell`。Windows 上 Claude Code 有原生 PowerShell 工具，之前它完全绕过危险命令防护（与 #444 Gemini 工具名同根因）。

## 模块

`server/memory-budget-guard.js`（纯 JS，钩子进程直接加载，配 `.d.ts`）：

- `readMemoryBudgetFromEnv(env)` → budget | null。
- `isHeavyShellCommand(segments)`：输入守卫已有的 `analyzeShellText` 切好的子命令段（已展开 `bash -c` / `powershell -Command` / `cmd /c` / `-EncodedCommand`）。每段跳过 `VAR=x`、`&` 调用符、前缀（sudo/env/nohup/time/timeout/nice/start/Start-Process/call…及其选项和数字参数），取真正的命令名；命中重命令表且参数不全是 `--version/-v/--help/-h/version` → 重。直接执行 `*.js|mjs|cjs|ts|mts|py` 也算重。
- `probeSystemMemory({ platform, timeoutMs, budget })`：
  - Windows：一次 `powershell -NoProfile -NonInteractive -Command`，`Get-WmiObject Win32_OperatingSystem`（比 CIM 少约 100ms 模块加载）拿 FreePhysicalMemory / FreeVirtualMemory（= 提交上限 − 已提交，即剩余可提交）；`Get-Process -Name <大进程名单>` 按工作集过滤（只用于拒绝信息里列出占用最大的几个，个数不参与判定）；只有超标时才用 `Get-WmiObject Win32_Process -Filter "ProcessId=… OR …"` 取前 5 个的命令行。2026-11-27 本机实测：放行路径约 450ms，超标路径约 950ms；`Get-CimInstance` 全量命令行约 1s，PerformanceCounter 6.4s。
  - Linux：`os.freemem()`，`/proc/meminfo` 的 `CommitLimit − Committed_AS`，`ps -axww -o pid=,rss=,args=`。
  - macOS：`os.freemem()`，可提交项不检查（null），进程同 Linux。
  - 任何失败 / 超时（3s，kill 子进程）→ 返回 null。
- `evaluateMemoryBudget(snapshot, budget)` → `{ allowed, reason }`，纯函数；snapshot 某项为 null 时该项不判。
- `assessMemoryBudget(input, { env, probe })`：工具名不是 shell、预算关、命令不重 → 放行；探测 null → 放行；否则按 evaluate。

拒绝信息（stderr，退出码 2，开头 ASCII 哨兵 `CHILL_VIBE_MEMORY_BUDGET_BLOCK` 便于日志检索）：

```
Chill Vibe 内存预算：整机资源紧张，已暂缓这条会启动重任务的命令（命令未执行）。
当前：空闲物理内存 5.2 GB（下限 8 GB）/ 剩余可提交 6.1 GB（下限 8 GB）。
占用最大的进程：
- node 2.7 GB  pid 42976  node tools/sim.mjs 16 --avail ...
请：1) 等一会儿再试（其它会话的任务结束后会自动释放）；2) 降低并发（如 16 路改 2~4 路、--max-old-space-size ≤ 3000）；3) 如果上面有你自己这个会话之前启动、已不再需要的进程，先停掉它。不要结束其它会话启动的进程。
查看 / 结束进程、git、读文件等轻命令不受限制。
```

## 设置面板

放在「Agent 安全防护」块末尾：开关 + 悬停说明；开启时下面一行两个数字输入（`.memory-budget-fields`，auto-fit 网格，窄屏自动换行）。数值范围：内存 0–256 GB（步进 1）；非法值回落默认。

## 风险

- 误拦：`node -e` 小脚本在资源紧张时也会被拦（无法确定它会不会起重任务）；信息里写明可以等。
- 探测进程本身的开销：只在重命令时探测，单次 ≤ 1s。

## CPU 上限（2026-12-04）

- env `CHILL_VIBE_MEMORY_BUDGET_MAX_CPU_PERCENT`（缺省 90，越界夹到 0–100，0 = 关）；请求字段 `memoryBudget.maxCpuPercent` optional，旧渲染进程不带即按 90。
- 整机占用率：钩子进程内 `os.cpus()` 在探测开始和 800ms 后各读一次，`1 − Δidle/Δtotal`（`computeCpuPercent`）。不用 PowerShell / 性能计数器：CPU 吃满时它们本身就要好几秒。
- Windows 点名：原内存探测脚本开头记一次所有进程累计 CPU 秒，内存查询之后（至少隔 300ms）再记一次，按逻辑核数折成整机百分比取前 5；命令行与内存前 5 合并成一次 `Win32_Process` 查询。Linux / macOS 只在超标时跑一次 `ps -o pid=,pcpu=,args=`。
- `probeSystemMemory` 的内存探测单独限时（timeoutMs − 50）；超时时快照仍带 CPU 结果，`freeBytes` 退回 `os.freemem()`，`commitAvailableBytes` 为 null。内存与 CPU 都测不到才返回 null。
- 拒绝信息标题改为「Chill Vibe 资源预算」；CPU 超标列「CPU 占用最高的进程」，内存超标列「内存占用最大的进程」，各自只在对应项超标时出现。哨兵仍为 `CHILL_VIBE_MEMORY_BUDGET_BLOCK`。

## 持续高负载（Windows）

后端复用启动 CLI 时的预算，按进程存活期注册 PID。所有卡片共享整机采样，持续接近上限或已触线时动手，低于恢复线一段时间再逐步解除，避免单次峰值反复切换。按需启动一个隐藏的 Windows 助手，管道只传数字，不传用户命令。按进程树、创建时间和实际消耗筛选计算进程，使用 Windows Job 的 CPU 速率限制；不限制上游聊天进程，不开 kill-on-close。退出、管道断开时解除，权限不足或不支持时保留启动前守卫。已启动的其它软件负载不能由此保证封顶。

注册时即启动共享助手。给每个已注册 CLI 建不带任何限制的归属 Job，核对创建时间并补登记助手启动期间已经生成的子进程。补登记和后续扫描都拒绝沿旧快照追溯在取快照之后才创建的进程，避免 PID 复用时误认归属。新后代自动继承归属，中间 shell 退出后仍可核实；归属 Job 不设 CPU 上限，无法加入时保留活进程树校验。命中计算进程后用独立的限速 Job，不给 CLI 本身限速。

每秒保留上一轮计算进程采样。达到上限，或连续两次距上限不超过 8 个百分点（最多上限的 20%）时，对至少使用 0.45 核的任务降至观测用量的 70%，持续过载逐次再降两成，最低约 0.3 核。连续 5 次低于提前干预线再减 10 个百分点（最多上限的 25%）后才恢复。所有可恢复任务每轮共享 2 个整机百分点的提额，最多解除一个任务的上限，等待下一次反馈。只在开始或结束时记日志；管道 EOF 清除上限。不保证覆盖注册前已脱离的任务、短命进程或系统不允许加入 Job 的进程。
