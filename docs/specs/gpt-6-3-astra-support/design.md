# Design: GPT-6.3 Astra 与 Codex CLI 兼容升级

## 模型目录

在 `shared/models.ts` 增加可见的 `GPT-6.3 Astra` 条目：

- id：`gpt-6.3-astra`
- 裸 `astra`、`6.3` 等别名指向新条目
- `gpt-6.2-astra` 改为 hidden，但保留精确别名
- `MODEL_SUCCESSORS` 增加 `gpt-6.2-astra -> gpt-6.3-astra` 与 `gpt-6-astra -> gpt-6.3-astra`

不要修改 `DEFAULT_CODEX_MODEL`：模型升级提示应让用户确认，不静默改变现有默认选择。

## 推理与请求

继续复用 `isCodexNoneEffortUnsupportedModel()` 作为单一判定出口，把 `gpt-6.3-astra` 加入不接受 `none` / `personality` 的型号集合。把它加入 Astra/Sol 的固定六档目录，默认档由该判定统一落到 `low`。

不把 `persistent` 直接塞进现有普通档位菜单：当前卡片生命周期和渲染状态没有长任务语义，直接暴露会让停止、恢复和完成判定失真。后续若接入，单独设计并以 Codex app-server 的长期任务事件为边界。

## CLI 兼容区间

更新 `shared/cli-compat.ts`：

```ts
codex: { version: '0.177.3', minVersion: '0.177.3', npmPackage: '@openai/codex' }
```

记录真实探针结论：

- 0.177.3 `model/list`：GPT-6.3 Astra 存在，固定档位为 low/medium/high/xhigh/max/ultra，supportsPersonality=false。
- 0.177.1、0.176.1：`model/list` 不含 GPT-6.3 Astra。
- 0.177.3 `probe-codex-tool-schema.mjs --model gpt-6.3-astra`：spawn_agent 工具表含 `model` 与 `reasoning_effort`，工具位于 `input.additional_tools`。

## 验证

先让模型目录、推理和兼容版本测试在旧代码上失败，再修改生产代码。随后运行：

- GPT-6.3 Astra 相关 Node 单测
- `pnpm test:quality`
- `pnpm test:theme`（必要时记录已知 runner 问题）
- `pnpm electron:build`
- 真 CLI 0.177.3 工具探针

## 上下文窗口（2026-12-12）
Codex 0.177.3 实测：默认 258400，用户在 config.toml 顶层配置 model_context_window = 1000000 后返回 828400，改为 2000000 也相同。显式配置优先，未配置时按所选模型最大值启动线程，见 project-codex-accounts。旧卡重启会先显示上一次保存值，下一次主线程用量事件才刷新。应用的 80% 阈值与 CLI 原生压缩独立。参考 https://learn.chatgpt.com/docs/config-file/config-reference 。
