# 计划唤醒 — 设计

## 数据模型

在 `shared/schema.ts` 增加：

- `wakeTimerMode`: `workspace-agents | left-tab | duration`
- `AppSettings.wakeTimerEnabled: boolean`，默认 `true`；仅缺失字段时补默认值，显式 `false` 必须保留
- `ChatCard.wakeTimerActive: boolean`，默认 `false`
- `ChatCard.wakeTimerMode`，默认 `workspace-agents`
- `ChatCard.wakeTimerDurationMinutes: number`，默认 `30`，范围 `1..10080`
- `ChatCard.wakeTimerQueuedSends: QueuedSendRequest[]`
- `ChatCard.wakeTimerArmedAt?: ISO datetime`
- `ChatCard.wakeTimerWakeAt?: ISO datetime`
- `ChatCard.wakeTimerPendingTargetIds: string[]`
- `ChatCard.wakeTimerExplicitTargets?: true` —— 当前批次的等待名单是点名的（超管 MCP 或用户勾选），不是从拓扑推出来的；批次一结束就清
- `ChatCard.wakeTimerTargetCardIds?: string[]`（2026-09-20）—— 卡上**配置**的「指定会话」名单，批次结束后仍留着；非空时 `armWakeTimerBatch` 忽略 mode，按 `resolveSupervisorWakeTargets` 的口径 arm 成显式等待并把 `durationMinutes` 当兜底上限

复用 `QueuedSendRequest` 保存提示词与附件元数据，但与 `queuedSends` 分开持久化，避免把现有 FIFO “延后发送”误当成整批计时唤醒。`QueuedSendRequest.isContinuation?: true` 显式表示空输入“继续会话”：只有带该标记的空项才合法，普通空 prompt + 空附件仍由 schema/恢复预处理丢弃，保留 2026-07-26 存档崩溃防线。

`createDefaultSettings()`、`createCard()`、卡片复制/恢复与 `normalizeAppSettings()` / 卡片归一化都补齐默认值。非法模式、时长、时间戳和队列条目安全回退；目标 ID 去空、去重。

## 纯逻辑模块

新增 `src/components/wake-timer.ts`：

- 判断工具卡/Agent 卡；
- 找到卡所属 Pane 和直接左邻 Tab；
- 首次入队时生成冻结的 arm 数据；
- 合并同卡批次为一个 Provider 请求；
- 生成 UI 摘要；
- 判断时间条件和目标条件是否已满足；
- 从正常完成的目标卡中移除等待 ID。

合并规则：按入队顺序保留每条非空用户原文，使用空行组合为一个 prompt；不得向 Provider 注入“待唤醒消息 N”或“Scheduled message N”等 UI/内部标签。附件按原顺序平铺；只有附件的批次允许 prompt 为空。

## 发送与调度

`SendMessageOptions` 增加 `origin: user | auto-urge | wake-timer-release`。

`App.sendMessage()` 顺序：

1. 先解析斜杠命令；仅在命中命令且允许本地处理、无附件时等待本地处理。普通文本不在清空草稿和派发请求之间等待命令检查；
2. ask-user 回答沿用现有立即停止/回答路径，不进入计时器；
3. 若总开关开启、卡片计时器开启、来源为普通用户，则上传完成后的消息进入 `wakeTimerQueuedSends` 并立即持久化；已有历史/原生会话上的空输入继续操作写入 `isContinuation: true` 的显式队列项，同样进入等待态；
4. 首条计时消息冻结模式：
   - workspace：记录同列中当时 `status=streaming` 的其他 Agent 卡 ID；
   - left-tab：记录同 Pane 直接左邻且当时**正忙**的 Agent 卡 ID。「正忙」= `status=streaming` **或**该卡自己还压着未释放的计时批次（`wakeTimerQueuedSends` 非空）。左邻真正空闲（既没在跑也没在等）时目标数组为空，可立即释放；无有效左邻时拒绝武断排队并保留 composer 错误提示；
   - duration：写入 `wakeTimerWakeAt`；
5. 后续消息只追加队列，不改 arm 数据；
6. 来源为自动鞭策或计时器释放时绕过该分支。仅含继续项的批次释放后以空 prompt 走现有 `canSendEmptyContinuation()` 路径，不追加空白用户气泡；若同批后来加入真实文字/附件，则仍按整批合并为一个普通续聊回合。

释放过程先读取就绪批次。工作区模式除检查冻结的 `wakeTimerPendingTargetIds` 外，还要实时扫描同列所有非工具 Agent；只要存在其他 `status=streaming` 的 Agent 就继续等待，避免恢复旧数据、并发状态更新或漏记目标导致提前唤醒。确认就绪后，再通过一组 `updateCard` action 原子清空所有就绪卡的队列与 arm 数据，最后 `Promise.all` 调用 `sendMessage(..., { origin: 'wake-timer-release' })`。这样多卡同一轮检查可同时启动，并且重复 effect/timeout 不会二次发送。

## 右键发送 → 计划唤醒（空闲卡）

`SendMessageMode = 'defer'` 原本只有 `card.status === 'streaming'` 这一条分支有意义；空闲卡上右键与左键完全等价，等于把一个用户已经表达出的"先别发"意图丢掉了。

新增纯函数 `shouldArmWakeTimerForDeferSend({ featureEnabled, mode, origin, cardStatus, isToolCard })`：总开关开、`mode === 'defer'`、`origin === 'user'`、卡片非 `streaming`、非工具卡时返回 `true`。`sendMessage()` 把它并进 `shouldQueueWakeTimerSend` 的 `cardActive` 入参，因此右键空闲卡等价于"这张卡此刻开着计划唤醒"。

`enqueueWakeTimerSend()` 增加 `activateCard` 参数：arm 成功后把 `wakeTimerActive: true` 写进**同一个** `updateCard` patch。不能先 patch 开关再入队——`armWakeTimerBatch` 可能返回 `left-target-unavailable`，那时入队会失败并回落到立即发送，先写的开关就会留下一个"开着但没有批次"的假状态。

`streaming` 卡不受影响：`shouldArmWakeTimerForDeferSend` 直接返回 `false`，右键继续走既有 FIFO `queuedSends`。

### 替用户开的开关用完就关

同一个 patch 里再写一个 `wakeTimerAutoActivated: true`，记下"这个开关是右键替用户开的"。三条批次结束路径——`flushReadyWakeTimers()` 的释放、`clearWakeTimerBatch()`（含"立即唤醒"）、`cancelWakeTimerBatch()`——统一叠加 `buildWakeTimerBatchEndPatch({ autoActivated })` 的结果：自动开的关回去（`wakeTimerActive: false` + 清标记），用户手动开的返回 `null`、原样保留。

必须区分来源而不能"批次结束一律关"：用户自己在设置面板拨开的开关就该按需求 5/9 持续攒消息。反过来，`WakeTimerSettingsPanel` 的复选框在 patch 里同时写 `wakeTimerAutoActivated: false`——用户亲手拨过就是显式意图。

字段与 `wakeTimerActive` 一样是 `optional`：旧存档读成 `undefined`，判定按 `=== true` 走，也就是当作用户显式开启。这个方向是刻意选的——少关一次只是多攒一批消息，关错则会让用户手动设的计时器静默失效。

## 记住上次的唤醒方式

`AppSettings` 增加 `wakeTimerDefaultMode`（默认 `workspace-agents`）与 `wakeTimerDefaultDurationMinutes`（默认 30），并进入 `patchSettings` 白名单。

- **写**：`collectWakeTimerDefaultPreference(patch)` 从一次卡片 patch 中提取模式/时长，`App` 里 `WorkspaceColumn.onPatchCard` 这一个入口在派发 `updateCard` 的同时派发 `patchSettings`。选这个入口而不是 reducer 里的 `updateCard`，是因为看板超管 MCP 的 `admin-set-session-wake-timer` 走的是 `automationBoardActions.patchItemCard`：在 reducer 拦截会把 Agent 自己设的模式记成"用户偏好"。
- **读**：`addCard` reducer 用 `state.settings` 覆盖 `createCard()` 写死的两个字段。只影响新 Tab，已存在的卡不动——与 `applyRequestModelPatch` 的模型默认语义一致（Known Pitfall #40）。

## 链式待唤醒（left-tab 专属）

`CardStatus` 只有 `idle | streaming | error`，没有「待唤醒」态，所以单看 status 无法区分「已经跑完」和「排着队还没开始」。`left-tab` 模式因此额外读取目标卡的 `wakeTimerQueuedSends` 长度，把「压着批次的左邻」也算作未完成，形成 `A ← B ← C` 的接力：C 等 B，B 等 A，A 跑完 → B 释放并开跑 → B 跑完 → C 释放。

链只对 `left-tab` 开放，`workspace-agents` 保持「只等当时 streaming 的 peer」不变：同工作区的等待是全对全的，若把待唤醒 peer 也算作忙，同列两张卡同时排队就会互相等待、永久死锁；而 left-tab 只指向严格更小的 Tab 索引，天然无环。

链断点的解锁：目标卡的批次被用户取消后它永远不会自己开跑，`cancelWakeTimerBatch` 因此复用完成广播，把该卡从所有下游 `wakeTimerPendingTargetIds` 中移除，避免下游永久卡住。「立即唤醒」不走这条路径——那张卡马上就会 streaming，正常完成广播会接手。

## 完成判定与自动鞭策避让

只在 stream 的正常 `onDone` 路径安排“稳定完成检查”；手动停止和错误路径不安排。

稳定窗口取 `1200ms`，覆盖当前自动鞭策的 `800ms` 延迟：

1. 正常回答结束后安排检查；
2. 1200ms 后目标卡仍为 `idle`，才从所有等待它的 `wakeTimerPendingTargetIds` 中移除；
3. 若期间自动鞭策、普通队列或新用户消息启动了新 stream，卡片不再 idle，本次不计完成；
4. 后续 stream 正常结束后重新安排检查；最终没有再触发鞭策时才真正完成。

指定时长使用最近目标时间的单次 `setTimeout`。到时若拥有计时批次的卡仍在 streaming，则等待该卡稳定 idle 后再释放，避免中断自身正在进行的回答。

## UI 与数据流

设置页“实用功能”以“计划唤醒”展示总开关和简短说明，总开关默认打开。

`App → WorkspaceColumn → LayoutRenderer → PaneView → ChatCard` 传递 `wakeTimerEnabled`。`PaneView` 额外为每张活动卡计算：

- 左邻 Agent 是否有效（仅用于判定，不回显其标题）；
- 同工作区其他 Agent 数量。

composer 设置菜单顶部增加一个安静的 `.composer-wake-timer-module`，用户可见名称同样为“计划唤醒”：

- 计划唤醒 checkbox；
- 触发模式 select；
- duration 模式的分钟输入；
- 左邻不可用时的警告提示（左邻有效时不再显示任何说明行，避免超长会话标题在菜单里占一整行）；
- 批次存在时配置仍可改：改模式/时长会按新条件重新 arm 当前批次（见下）。

composer 输入框上方增加待唤醒状态行，与现有延后发送状态并列但视觉层级保持克制：数量、条件/剩余时间、批次摘要、立即唤醒、取消。

「指定会话完成」（`WakeTimerTargetPicker`，`src/components/WakeTimerTargetPicker.tsx`）在状态行与设置面板两处共用：下拉里的 `sessions` 是 UI 层的投影值（`WakeTimerUiMode`），名单非空或当前批次带 `wakeTimerExplicitTargets` 时选中；刚选中还没勾时靠组件本地态撑住，换回普通模式时 patch 一并带 `wakeTimerTargetCardIds: []`（名单非空会压过 mode，不清等于 mode 白改）。候选名单由 `PaneView`（同列非工具卡、剔自己）和看板卡（`AutomationBoardCard` 一次 `useMemo`，逐项剔自己）算好传下来；状态行文案用候选名单把 `wakeTimerPendingTargetIds` 翻成标题。超管 MCP 的 `set_session_wake_timer` 带 `cardIds` 时执行器只写 `wakeTimerTargetCardIds`（+ `durationMinutes` 作上限），不带时写空数组清名单；批次挂起中改名单同样走下面的 rearm。

状态行右侧的唤醒方式下拉直接改当前批次的条件。任何一次带 `wakeTimerMode` / `wakeTimerDurationMinutes` / `wakeTimerTargetCardIds` 的卡片 patch 都经过 `rearmWakeTimerBatchForPatch`（`src/components/wake-timer.ts`）：卡上没有挂起批次时返回 `null`（原样 patch，只影响下一批），有批次时用新条件跑一遍 `armWakeTimerBatch`，把新的 `wakeTimerArmedAt` / `wakeTimerWakeAt` / `wakeTimerPendingTargetIds` 合进同一次原子更新。切到 duration 时以「改的那一刻」为起点重新计时，而不是沿用首条消息入队时间——用户改期的意图就是「从现在起再等 N 分钟」。`left-tab` 无有效左邻时 arm 失败，此时保持原条件不变，UI 侧也把该选项禁用避免走到这个分支。

批次摘要由 `summarizeWakeTimerBatch`（`src/components/wake-timer.ts`）从 `mergeWakeTimerRequests` 的合并结果取前 120 字并折叠空白，而不是复用延后发送队列的“下一条”预览：唤醒是整批合并成一次发送，只预览首条会漏掉后面追加的内容。摘要以次要行渲染（`.composer-wake-timer-preview`），单行省略号收口，全文放 `title` 悬停查看，纯附件批次退化为“图片消息”。状态行组件是独立的 `src/components/WakeTimerStatus.tsx`，便于 SSR 渲染测试直接覆盖这一行文案。

“取消”通过纯逻辑把 `wakeTimerQueuedSends` 合并回 `draft` / `draftAttachments`，再清空批次 arm 数据。待唤醒内容早于用户取消前正在编辑的新草稿，因此文字和附件都按“待唤醒批次 → 当前草稿”的顺序合并；不能用单纯清空队列实现取消。ChatCard 点击取消前先提交尚未落盘的实时草稿，并把已排队附件立即补回本地 composer 预览，避免 React 状态同步期间出现内容已恢复但界面仍空白。

显式空继续项取消时没有文字或附件可回填，只需清空该等待意图并保留当前草稿；它仍按一个待唤醒项参与数量、Tab 标题与配置冻结状态。

Tab 标题由 `resolvePaneTabTitle`（`src/app-helpers.ts`）统一解析：工具卡固定标签优先，其次是会话自己的 `title`；只有既没有标题、又有 `wakeTimerQueuedSends` 的新会话才显示 `wakeTimerPendingStatus`（“待唤醒”），批次释放或取消后自然回落到“新会话”。非活动 Tab 的 memo 比较（`haveSameInactivePaneTabChrome`）把队列深度纳入 tab chrome，否则后台 Tab 的标题不会跟随批次变化刷新。

所有颜色使用 `src/index.css` 现有 token；菜单不增加多余阴影/双重边框。窄屏下状态行允许换行，动作保持可点击。

composer 设置菜单使用 portal 固定定位，并在计时器开关、模式切换或卡片尺寸变化后重新测量。菜单高度受卡片与视口可用空间共同约束；内容放不下时仅菜单内部滚动，不能越过卡片或窗口底边。

## 验证

- 严格红绿测试：schema/default/normalize、冻结目标、左邻解析、批次合并、到时判定、正常完成清理。
- 现有状态 reducer 测试覆盖新字段 patch/reset/复制行为。
- `pnpm test:quality`。
- `pnpm test:theme`；若仓库已知 Playwright runner 噪声阻断，则记录真实失败并使用可运行的定向 UI harness/截图检查 light、dark、桌面、窄屏。
- 功能完成后 `pnpm electron:build`，并按当前开发面重启运行时。

### 首条消息发送前
输入区与入队共用指定名单判定。无批次时展示条件和关闭按钮，关闭复用手动开关的 patch 并将焦点还给输入框。已有批次仍使用原状态行。
待答提问的输入会立即提交。待答期间，发送按钮和输入区暂停显示这条消息的延后提示，计划唤醒设置继续保留。
