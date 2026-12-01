# 局域网远程派发 — Tasks

- [x] SPEC：requirements / design / tasks
- [x] `tests/remote-dispatch.test.ts`：派发范围用例（先红）
- [x] `shared/schema.ts`：`add-tab` 可选 `cardId`
- [x] `server/remote-monitor.ts`：链接模型、范围判定、四个端点的范围过滤、生命周期解耦
- [x] `server/remote-monitor-page.ts`：scope 标题、失效遮罩、新建后自动打开、宽屏双栏
- [x] `scripts/smoke-remote-dispatch.mjs`：真服务 + 无头浏览器走完整流程（页面行为在这里验，不进假 DOM 装置）
- [x] `tests/theme-check.spec.ts`：弹窗派发区两套主题截图
- [x] `electron/backend.ts` / `main.ts` / `preload.ts` / `src/electron.d.ts` / `src/api.ts`：四个派发接口
- [x] `src/App.tsx` + `shared/i18n.ts` + `src/index.css`：弹窗里的派发区；执行器给 `add-tab` 传 cardId
- [x] 真实服务端到端自测 + 远程页面截图

## 后续（未做）

- 远程端贴图 / 附件上传通道
- 远程页面 Markdown / 代码高亮渲染
- 主人这边给「远程创建的会话」打标记
