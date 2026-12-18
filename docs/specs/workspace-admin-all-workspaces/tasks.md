# 任务：超管 MCP 跨工作区

- [x] T1 红：mirror 测试补 `title` 与空列不再返回 null；MCP 测试补跨工作区 list/read/write/create/await 与桥接 `/workspaces`
- [x] T2 绿：schema `title` + mirror builder + 签名
- [x] T3 绿：session `readWorkspaceSessionMirrors` + bridge `/workspaces`
- [x] T4 绿：MCP `fetchWorkspaces`、`buildWorkspacesSessionsText`、目标列解析、`create_session.columnId`、校验与描述
- [x] T5 绿：runtime 系统提示（中英文）
- [x] T6 绿：App.tsx `admin-await-sessions` 跨列名单 + 镜像发布
- [x] T7 验证：`node --test tests/automation-board-mcp.test.ts tests/automation-board-mirror.test.ts` + `pnpm test:quality` + `pnpm electron:build`
