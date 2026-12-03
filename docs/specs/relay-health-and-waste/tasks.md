# 任务

- [x] T1 `shared/relay-health.ts`：中转站键、选路、近 1 小时健康度汇总、首字判定；单测先红后绿。
- [x] T2 `proxy-stats-store` 加 `upstream` / `firstTokenMs` 与首字句柄；断线续传代理三条流式路径与 Gemini 清洗代理接上；单测。
- [x] T3 `server/turn-waste-ledger.ts` + IPC + web 路由；单测（累加、按天、截断、坏输入、持久化）。
- [x] T4 渲染端：收尾记账器、统计卡「额外消耗」、设置中转站条目健康度行；文案；样式。
- [x] T5 视觉快照（统计卡、路由条目）两套主题；无头截图自查。
