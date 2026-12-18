# 超管 MCP：跨工作区（所有工作区列）

## 背景

用户反馈（2026-12-18）：超管（`card.adminAccess === true` 的会话）被问"几十个任务怎么样了"时，
只能看到自己所在工作区列（brain）的 5 个会话，回答说「工作区工具只能看到当前 brain 工作区的 5 个会话」，
然后绕道去读本地数据文件找其它工作区的会话。

超管 MCP（`chill_vibe_workspace`）自上线起的作用域就是**调用者所在的那一列工作区**：
镜像按 `columnId` 发布、`list_sessions` 只拉自己那一列、写命令的 `columnId` 取自子进程环境变量
（`CHILL_VIBE_ADMIN_MCP_COLUMN_ID`）。用户在同一台 Chill Vibe 里开了多个工作区列时，
超管对其它列完全失明、也无法操作。

## 目标

把超管权限从「本工作区列」扩到**整个应用里的所有工作区列**：
看得到、读得到、写得到任意工作区里的会话。

## 验收标准

### 可见性

- AC1：`list_sessions` 列出**所有工作区**的会话，按工作区分组；每组带工作区 `columnId`、标题、路径，
  以及该工作区是否有看板卡；调用者自己所在的工作区要标明「your workspace」。
- AC2：没有会话的空工作区也要出现在列表里（以便 `create_session` 往空工作区派活）。
- AC3：调用者自己仍然被排除在 `list_sessions` 之外；其它工作区的会话全部可见（含普通 tab 会话）。
- AC4：`read_session` 可读任意工作区的会话（服务端 `/session` 本就按 cardId 全镜像查找，不变）。

### 写操作

- AC5：`send_session_message` / `move_session_to_lane` / `set_session_wake_timer` 的 `cardId`
  可以是任意工作区的会话；命令里的 `columnId` 由 MCP 按镜像解析为**目标会话所属的工作区**，
  渲染端按该列执行（行为与在本列操作完全一致）。
- AC6：`cardId` 在任何工作区都找不到时，MCP 当场报错且不投递命令；不再把幽灵 id 投给渲染端静默 no-op。
- AC7：`create_session` 新增可选参数 `columnId`（来自 `list_sessions`），默认仍是调用者自己的工作区；
  指定不存在的工作区时报错并列出可选工作区。新会话依旧不继承超管权限。
- AC8：`wake_me_when_sessions_finish` 的 `cardIds` 可以点名任意工作区的会话；省略时仍表示
  「自己工作区里所有其它 agent 会话」。`set_session_wake_timer` 的 `cardIds` 同样可跨工作区。
- AC9：`move_session_to_lane` 省略 `cardId`（自我归档）与 `wake_me_when_sessions_finish`
  的目标仍是调用者自己/自己的列，行为不变。
- AC10：渲染端 `admin-await-sessions` 的等待名单解析在 `targetCardIds` 非空时跨全部列查找；
  为空时仍只取调用者所在列（与 AC8 一致）。完成广播 / 释放逻辑本就按全 state 扫描，不改。

### 桥接与镜像

- AC11：`workspaceSessionMirrorSchema` 增加 `title`（工作区列标题，默认空串）；镜像始终发布
  （空工作区也发一份 `sessions: []` 的镜像），不再因「没有会话也没有看板」而返回 null。
- AC12：桥接新增 `GET /workspaces` → `{ mirrors: WorkspaceSessionMirror[] }`（同一套 token/loopback 校验）；
  旧路由 `GET /workspace?columnId=` 保留。MCP 侧 `/workspaces` 404（旧宿主）时回退到单列路由。
- AC13：系统提示（中英文）改为「所有工作区」口径，并说明 `create_session` 的 `columnId`。

## 非目标

- 不做「跨应用实例」或「读取磁盘上的 CLI 原生会话文件」。
- 不新增第 8 个工具，不改变 7 个工具的名字。
- 不改变 `adminAccess` 的授予点（仍只能由用户在界面上开）。
