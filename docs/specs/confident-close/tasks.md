# 自信关闭 — 任务

- [x] `shared/confident-close-marker.ts`：解析 / 剥离 / 约定文案 / 判定。
- [x] 设置 `confidentCloseEnabled` + 请求字段 + 四个系统提示拼装点 + Claude 常驻进程签名。
- [x] `App.tsx`：回合结束挂定时器 → 重新判定 → `closeTab` → 通知与恢复。
- [x] 设置开关、通知浮层、i18n、正文隐藏标记。
- [x] `tests/confident-close-marker.test.ts` + 主题快照。
- [x] 已有会话开关即时生效：Gemini 续聊补带一次约定（`server/agent-convention-sync.ts`），Codex resume 实测已按当前指令走（C1，2026-12-03）。
