# AI 内存预算 — Tasks

## Slice 1 — 守卫（Tier 1，红→绿）

- [x] 红：`tests/memory-budget-guard.test.ts`：重/轻分类、包装层、kill 放行、版本查询放行、evaluate 信息、探测失败放行、PowerShell 工具名、env 解析。
- [x] 绿：`server/memory-budget-guard.js` + `.d.ts`；守卫 `evaluateToolUse` 改 async 接入；`shellToolPattern` 认 `PowerShell`。

## Slice 2 — 设置链路（Tier 1，红→绿）

- [x] 红：`tests/agent-memory-budget.test.ts`：默认值/规范化、请求透传（三个 provider）、预算单开时注入钩子 + env、Claude matcher 含 PowerShell、池签名随预算变化。
- [x] 绿：schema / default-state / codex-chat-settings / state.ts / codex-safety.ts / providers.ts / App.tsx useMemo。

## Slice 3 — 设置面板（Tier 2）

- [x] i18n 中英；App.tsx 控件；index.css 网格。
- [x] `tests/theme-check.spec.ts` 计数 +1，`codex-safety-settings-{dark,light}` 快照有意刷新。

## Slice 4 — 收尾

- [x] 真钩子实测退出码（超标 pnpm → 2；git / taskkill → 0）。
- [x] 窄测试 + `pnpm test:quality`；AGENTS.md pitfall。

## 验证记录（2026-11-27）

- 红：`tests/memory-budget-guard.test.ts`（模块不存在）、`tests/agent-memory-budget.test.ts` 5/5 失败；实现后全绿。
- 窄测试 10 个文件 219/219 通过；`tests/provider-system-prompt.test.ts` 136 条中 matcher 两条断言随改动更新后通过；`pnpm check` 通过；改动文件 eslint 干净（未跑全仓 eslint）。
- 真钩子（`powershell -Command "& 'pre-tool-use-guard.cmd'; exit $LASTEXITCODE"`）：不可能满足的预算下 Bash `pnpm test` / PowerShell `npx vitest run` / Gemini `node tools/sim.mjs 16` 退出码 2（约 0.8~0.9s），`git status`、`Stop-Process`、`taskkill` 退出码 0（约 0.2s，不探测）；默认 8/8/8 与宽松预算下 `pnpm test` 退出码 0（约 0.6s）。
- Playwright：`codex-safety-settings-{dark,light}` 有意刷新，连跑两轮稳定；`default-admin-{dark,light}-off` 为既有红（干净 HEAD 工作树同样 917→948 宽度不符），未动。
- 设置面板末尾的悬停说明向下弹会被分组卡片裁掉，改为向上弹（`.settings-hover-detail.is-note-above`）。
- 未做：没在真 Claude / Codex / Gemini 回合里看拦截提示（钩子链路与危险命令防护共用，已有真机先例）。

## Slice 5 — 去掉「大进程上限」+ 默认关闭（2026-11-29）

- [x] 红：`tests/memory-budget-guard.test.ts`（大进程再多、内存充足要放行；env 不再读个数）、`tests/agent-memory-budget.test.ts`（默认关闭；请求 / env 不再带个数；老存档残留字段丢弃）先红。
- [x] 绿：守卫只判两条内存线；schema / default-state / codex-chat-settings / state.ts / codex-safety.ts / App.tsx / i18n 去掉该字段；默认值改为关闭。
- [x] `tests/theme-check.spec.ts` 断言改为默认未勾选、打开后只有两个输入；`codex-safety-settings-{dark,light}` 快照有意刷新。

原因：用户确认进程个数不影响性能、只会误拦（多会话并行时 node / electron 常驻就超过 8 个），并要求新用户默认不开这项功能。

## Slice 6 — 加整机 CPU 上限（2026-12-04）

- [x] 红：`tests/memory-budget-guard.test.ts`（内存充足但 CPU 97% 要拦并点名吃 CPU 的进程；上限 0 / 测不到放行；env 读 `_MAX_CPU_PERCENT`，缺省 90，越界夹到 100）、`tests/agent-memory-budget.test.ts`（设置默认 90、请求 / env / 常驻进程签名带上限）先红 7 条。
- [x] 绿：同一开关下加第三个阈值「整机 CPU 占用上限（%）」，默认 90，0 = 不查 CPU。整机占用率用钩子进程内 `os.cpus()` 两次采样（800ms 窗口）；Windows 的「吃 CPU 最多的 5 个进程」并进原内存探测脚本（同一个 PowerShell 里给进程累计 CPU 秒采两次），命令行与内存前 5 合并一次 WMI 查询。
- [x] 内存探测超时不再整体放行：整机吃满时 powershell.exe 启动实测 1.4–4s，旧逻辑 3s 超时直接 fail-open，恰好在最该拦时失效；现在 CPU 结果单独保留、空闲内存退回 `os.freemem()`、可提交内存记 null 不判。
- [x] 设置文案改成「AI 资源预算：内存或 CPU 紧张时暂缓 Agent 的重任务」，字段 key 沿用 `memoryBudget*`（老存档兼容，不改名）。`codex-safety-settings-{dark,light}` 快照因标题文字变化有意刷新。
- [x] 真钩子：CPU 上限 1% 时 PowerShell 工具的 `node tools/sim.mjs 16` 退出码 2，`git status` 退出码 0。

原因：用户问「有内存护栏却没有 CPU 护栏」——内存充足时多路模拟照样能把 CPU 吃满、所有会话一起卡。

## Slice 7 — 已启动的计算任务

- [x] 先测：持续超线、短峰、恢复、开关、同机非目标进程隔离。
- [x] 注册 CLI、共享采样、控制已运行的 CPU 密集型子进程，退出解除。
- [x] Windows 实测一个计算进程占单个逻辑核约 98%，持续施压后降到 22%–45%，解除后回到约 98%。复测启动前守卫。

## Slice 8 — 中间进程退出与 Electron 测试（2026-12-17）

- [x] 先复现：注册后由中间进程拉起后台计算并退出；同机运行 Agent 内外两份 Electron。旧版两项都返回空限速列表。
- [x] 过载前登记归属，核实后台任务与 Electron 可限速，退压、注销、同名进程隔离有效。Windows 单核负载实测：测试进程单独设置 1% 触发线，脱离中间进程的 Electron 降至单核约 29%–34%，CLI 退出后恢复至 95%–100%。

## Slice 9 — 避免多会话恢复时反复超线（2026-12-28）

- [x] 先测真实反弹序列、预采样和多路恢复，再改运行中控制器。
- [x] 复测 Windows 进程隔离、退出、开关与启动前守卫。
