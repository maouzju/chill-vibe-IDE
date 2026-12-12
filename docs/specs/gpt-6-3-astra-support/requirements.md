# Requirements: GPT-6.3 Astra 与 Codex CLI 兼容升级

## 目标

在不静默迁移用户已有默认模型、卡片模型或会话模型的前提下，让 Chill Vibe IDE 跟上 Codex CLI 0.177.3 的 GPT-6.3 Astra 模型目录，并把 Codex 兼容版本更新到已实测可用的版本。

## 需求

1. 普通 Codex 模型选择器、斜杠命令、头脑风暴请求目录和共享模型目录提供 `gpt-6.3-astra`。
2. 裸别名 `astra` 跟随 GPT-6.3 Astra；精确的 `gpt-6.2-astra` / `6.2-astra` 仍解析到旧模型，保证旧卡与历史命令不变。
3. GPT-6.2 Astra 从普通选择器隐藏但保留别名、显式命令、已保存模型和恢复路径。
4. `gpt-6.2-astra` 与历史 `gpt-6-astra` 的升级提示指向 `gpt-6.3-astra`，不自动改写模型。
5. GPT-6.3 Astra 的固定推理档位与 Codex CLI 0.177.3 `model/list` 保持一致：`low`、`medium`、`high`、`xhigh`、`max`、`ultra`；新卡默认 `low`，关闭思考仍发送合法的 `low`，不发送 `none`。
6. GPT-6.3 Astra 不发送 `personality` 参数；现有 Fast/service tier 行为保持不变。
7. `shared/cli-compat.ts` 将 Codex 推荐兼容版本更新为 `0.177.3`，最低保证版本提升到 `0.177.3`，因为 0.177.1 与 0.176.1 的真实 `model/list` 不含 GPT-6.3 Astra。
8. 不在本切片引入 `persistent` 长任务模式 UI；它需要独立的长任务生命周期、停止/恢复和状态展示设计。本切片只保证 GPT-6.3 Astra 的固定档位请求合法。

## 验收标准

- `gpt-6.3-astra` 在选择器和请求目录中可见，`gpt-6.2-astra` 不可见但旧解析路径通过。
- 新旧 Astra 的升级映射、推理档位、关闭思考和 personality 规则均有守卫测试。
- Codex CLI 兼容状态显示 `0.177.3` / `0.177.3` 区间。
- 真 CLI 0.177.3 `model/list` 与工具定义探针通过，并保留探针输出结论。
- 相关 Node 测试、质量检查和 Electron 构建通过；主题检查若被仓库已知 Playwright runner 问题阻断，必须明确记录。
