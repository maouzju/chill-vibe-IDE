---
name: stuck-pane-triage
description: 接手 Chill Vibe "用久了就卡死"这一族长期 bug 的诊断修复。当用户说"那个bug又出现了 已留证"、"又出现了 已留证"、"页面卡死了 已留证"、或报告输入框卡死/打不了中文/整个页面不能交互并说留了证据时唤起。承载固定取证分流流程，接续长期修复 goal。
---

# Stuck-Pane Triage（用久了就卡死 · 长期修复接手流程）

这是 Chill Vibe 一个跨越 v0.17.7~0.17.14、复发 7+ 次的长期 bug 的**接手流程**。
用户暗号「那个bug又出现了 已留证」= 直接按本流程走，**不要重新问"什么 bug"**。

完整病史、已修 7 类、已排除项、根因假设见记忆 `stuck-pane-longstanding-goal.md`
（及 `composer-focus-loss-root-cause.md` / `stuck-pane-forensics-tooling.md` /
`ghost-streaming-permanent-stuck-fixed.md`）。先读那几条记忆再动手。

## 一句话现状（2026-07-08 中午更新）
两大根因已修：① **过载积压**（残渣清洗链每 delta 全量重跑，已内容级缓存
468→30ms）；② **焦点无声打掉**（第九类：点 textarea 焦点落上后被无声偷走，
unmount/disable 不发 blur 致所有自愈失聪——已加 press-verify 守护期自动拉回
+ focusLedger/silentFocusLoss/focusGuardReclaimCount 取证，真凶待下次 dump
的 focusLedger 指认）。均在 2026-07-08 12点后的 build 内。
再报卡死分流优先级：main.log `became unresponsive`（E类，看有无
`unresponsive renderer JS call stack captured` 调用栈）→ dump
`silentFocusLoss`/`focusGuardReclaimCount`（第九类实锤+focusLedger 找真凶）
→ 旧 A~D 类判据。
判读注意：dump 的 raf 间隔 ~1000ms 是**正常采样周期**；main.log **从不记
stream 行**，静默≠流死。
复测基准：`node --import tsx scripts/bench-build-renderable.ts`（读真实 sidecar）。

### 2026-07-28 分流补充（D2 类）
若 **没有** `became unresponsive` / `frame stall`，但卡片长期 `streaming` 且无法发送，不能只看 UI 最后一条活动：定位该卡 `sessionId` 的 Codex rollout，检查最新 root `event_msg.payload.type`。最新为 `task_complete` = Provider 实际已完成、旧 stream 终态丢失（D2）；禁止注入 `Please continue.`，应本地收尾。最新为 `task_started` / `task_interrupted` 才按未完成恢复。2026-07-28 现场原生 04:41 已完成，UI 卡到 09:01，重启后幽灵续跑，已由 Pitfall #224 修复。

**口径与二次陷阱（Pitfall #225）：** D2 是“卡片发送状态机实质卡死”，不能因为 Electron 整窗仍响应就说“不是卡死”。若新消息自动变延后且“立即发送”也无效，检查两点：① packaged `electron/backend.ts` 是否真的把 Codex native completion 透传（不能只测 Web route）；② latest user 是否为 `/compact`，导致显式 `interrupt` 被 compact wait 再次 requeue。真实回归链必须覆盖“延后消息 → 立即发送 → 旧 stream 不发 done”，另覆盖 `streaming` 但无 streamId 的本地收尾。

## 固定流程（每次唤起都走一遍）

### 1. 定位证据
- 最新 dump：`ls -lat "$env:APPDATA/chill-vibe-ide/data/logs/" | grep stuck-pane-forensics | head`
  （POSIX：`/c/Users/<user>/AppData/Roaming/chill-vibe-ide/data/logs/`）
- 当前运行包路径：`Get-Process 'Chill Vibe' | Select -First 1 -ExpandProperty Path`
- 主进程日志：`.../data/logs/main.log`

### 2. 判断是否已换上取证包（决定这次能不能突破）
- 解运行包 asar，grep `collectJavaScriptCallStack`：在=新包，不在=旧包。
- **旧包** → grep main.log `unresponsive renderer JS call stack captured`（必然没有）→
  本次抓不到根因证据，**核心动作是催用户换包**（换包会中断会话，需用户确认；
  新包在 `dist/release-*/win-unpacked`，选含取证代码的那个）。
- **新包且 main.log 有 `unresponsive renderer JS call stack captured`** → **突破口到了**：
  读那行的 callStack，它直接指认卡死的 JS 热点，按栈精修根因（嫌疑：App.tsx 单一
  useReducer 全 pane 重渲染 / buildRenderableMessages 每 delta 全 card 重跑）。

### 3. dump 分流（无论新旧包都做，按 A~E 类判据，见 stuck-pane-forensics-tooling.md）
- main.log 有 `frame stall detected` → A 类帧停摆（已修，核对包版本）
- main.log 有 `became unresponsive` → **E 类主线程卡死**：⚠️ dump 的 raf/agree/计数器
  **全部失真**，别用它们下结论，只认 main.log
- `activeElementPath=body`/pane chrome 且**无** unresponsive → 焦点类（五条路径见
  composer-focus-loss-root-cause.md，按 dump 特征分流第几条）
- `pointerLedger.agree=false` → stale hit-test（命中错乱类）
- 无 unresponsive/frame stall + state 长期 streaming → **先查 native rollout**：`task_complete` 为 D2 终态丢失；未完成才进入旧 D 类 watchdog 分支。

### 4. 铁律（避免重蹈覆辙）
- **没抓到主线程调用栈就别再盲改代码**——前几轮盲改（幽灵流式/焦点盲区）都没中根因。
- 主线程卡死（E 类）时 dump 数据不可信，`became unresponsive` 才是锚点。
- `status=streaming` 卡是背景伴随现象，别自动等价于卡死原因。
- 改任何修复走 TDD（AGENTS.md Tier 1）；改完打包出新包并催用户换（旧包永远验证不了修复）。

### 5. 每次收尾
- 把本次 dump 的新信息（是否新包、有无调用栈、新特征）追加进
  `stuck-pane-longstanding-goal.md`，保持 goal 档案最新。
- 若真抓到调用栈定位了根因并修复，更新 goal 档案标记"根因已定位/已修"，并加 AGENTS.md pitfall。
