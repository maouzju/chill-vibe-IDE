# 模型选择器：滚轮切换 + 自定义下拉项 — Tasks

1. [x] 红：选项构建 / 步进 / 设置归一化 / 累积器用例合并在 `tests/model-picker-customization.test.ts`（已注册进 `tests/index.test.ts`）。确认失败。
2. [x] schema + default-state：新增两个设置字段、默认值、归一化。
3. [x] `shared/models.ts`：`getModelPickerOptionKey` / `isModelPickerOptionEnabled` / `listConfigurableModelPickerOptions` / `isValidCustomPickerModelName` / `buildModelPickerOptions` / `stepModelPickerOption`。
4. [x] `src/components/wheel-step.ts` 抽累积器，思考旋钮改用。
5. [x] ChatCard：选项改走 `buildModelPickerOptions`；滚轮预览 + 延迟提交。
6. [x] Props 透传 + memo 比较器。
7. [x] 设置面板 `model-picker` 分组 + 文案 + settings-model 目录。
8. [x] Playwright：`tests/model-picker-wheel.spec.ts`（滚轮预览+一次提交、滚回原样不落盘、下拉吃设置、设置开关/自定义项增删）；theme-check `model-picker-settings-{dark,light}`。
9. [x] `pnpm test:quality`、窄测试、快照；AGENTS.md 坑位表补 #405；打包。
10. [x] 验证同帧连滚后立即发送：最终请求档位、思考开关、即时保存次数及模型偏好恢复。

## 官号额度

- [x] 复现重新打开时残留旧数字和失败后立即重试仍命中缓存。修复后验证主号、备用号切换，0.8% 余量和深浅主题。

1. 先验证额度换算、异常及登录隔离，再接入 CLI 和桌面桥。
2. 接入共用模型菜单，验证双主题、窄屏、未登录和查询失败。

已验证：本机 Codex 仅返回周额度，按实际周期显示。覆盖账号切换时丢弃旧响应、仅 API key、并发读取、无重置时间、离线回退，以及深浅主题的登录和未登录菜单。
