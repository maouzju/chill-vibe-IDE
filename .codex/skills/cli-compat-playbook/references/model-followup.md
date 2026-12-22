# 跟进新模型 — 逐项 Checklist

触发：用户说「X 出了，跟进下」、端点上出现新型号、或服务端报「模型不支持 / 版本过旧」。
目标：**能在选择器里选、真能跑、档位正确、旧卡不坏、用量算得对。**

历史教训：型号名字像支持不等于真支持；只改目录不改档位会被逐型号拒绝；删旧别名会让已保存的卡解析失败。

---

## 1. 先探，别信名字与文档

- [ ] 对照官方当期模型总表，逐档比较已接入版本，检查同期发布的兄弟型号，不要只搜用户提到的一款。分别验证可用性，不能凭版本号推定发布。

- [ ] 用真 CLI 跑一轮（不是直发接口模拟），确认型号能透传到上游
- [ ] 抓请求体确认 CLI 没有把型号改道 / 替换成内部默认
- [ ] 若走中转站：确认该型号在这家上游真实可用；并发几次看是否间歇 404/400
- [ ] 记录**最低可用 CLI 版本**（Claude 新模型可能要求 `2.1.290+`，旧版 CLI 会直接 400）
- [ ] 记录档位边界：`none` / `minimal` / 最高档逐个试

产出：一段带日期的实测记录，写进 `shared/cli-compat.ts` 注释或 SPEC。

## 2. 模型目录（`shared/models.ts`）

- [ ] `MODEL_OPTIONS` 加入型号：`id`、显示名、`provider`、档位能力、价格
- [ ] 默认模型是否要换（`DEFAULT_*_MODEL`）
- [ ] 上一代型号：从普通选择器隐藏，但**保留解析**
- [ ] `MODEL_SUCCESSORS` 加升级映射（旧 → 新）
- [ ] `normalizeStoredModel` / `resolveSlashModel` / `inferProviderFromModel` 能认新 id 与旧别名
- [ ] 子 agent 目录只认内置列表，不要把自定义 / 本地模型塞进去

**守卫**：模型目录测试、选择器快照、旧卡加载测试。

## 3. 思考档位

- [ ] 该型号支持哪些档位？默认哪个？
- [ ] `effort=none` 是否合法（Codex 某些型号不支持，进 `CODEX_NONE_EFFORT_UNSUPPORTED_MODELS`）
- [ ] Claude：`--effort` 不收 `ultracode`，Ultracode 是卡级开关
- [ ] Codex：顶档是 `xhigh`
- [ ] Gemini：`auto/low/medium/high`，2.x 用 `thinkingBudget`，新版用 `thinkingLevel`
- [ ] 档位生效验证分两步：先看进程祖先链里的 `--effort`，再确认 CLI 真的认

**守卫**：`tests/reasoning*.test.ts`；真机抓请求体。

## 4. CLI 版本门禁

- [ ] 新模型是否需要抬高 `shared/cli-compat.ts` 的 `minVersion`
- [ ] 抬 `version` 时，`minVersion` 默认不动；只有代码真的依赖新能力才抬
- [ ] Claude 子 agent 别名用 `ANTHROPIC_DEFAULT_*_MODEL` 钉住，别依赖 CLI 默认
- [ ] 兼容区间内的旧 CLI 仍然可用（不要逼用户跟着升级）

**守卫**：`tests/cli-compat-needs-action.test.ts`。

## 5. 自动发现

- [ ] 从当前实际端点问模型列表（来源与 CLI 一致：应用内配置优先）
- [ ] 过滤：`-compact`、`auto-review`、embedding / tts / image、带日期的快照别名
- [ ] 只提示真正比同家族最新还新的型号；提示过就记名单，不再问
- [ ] 失败静默（超时 10s、不支持、没 key）
- [ ] 加入后写 `modelPickerCustomModels`，与设置页同一份数据
- [ ] 不自动改默认模型；不塞进子 agent / 超管目录

**守卫**：`tests/model-discovery*.test.ts`。

## 6. 定价与统计

- [ ] `shared/claude-pricing.ts`（或对应 provider）补价格
- [ ] 用量账本的型号归一能认别名
- [ ] 统计卡不出现「用量 0」或明显离谱的折算

**守卫**：`tests/*-usage-ledger.test.ts`。

## 7. UI

- [ ] 选择器显示新模型、旧型号隐藏
- [ ] 升级提示指向正确后继
- [ ] 滚轮切换不越界、不跳档
- [ ] 视觉快照更新（`pnpm test:theme`）

## 8. 验证矩阵

- [ ] 普通一轮
- [ ] `none` / 默认 / 最高档各一轮
- [ ] 工具调用一轮
- [ ] 子 agent 一轮（如果该模型支持）
- [ ] 长会话 + 续聊
- [ ] 已保存旧型号的卡能正常打开与继续
- [ ] 卡上换模型后会话策略正确（同 provider 同模型才可原生续）

## 常见坑

| 坑 | 后果 |
|---|---|
| 只加目录，没测 `none` 档 | 某些型号每轮被拒（Pitfall #392） |
| 删掉旧别名 | 旧卡 `normalizeStoredModel` 解析失败，回默认模型 |
| 自动发现不过滤快照/非对话模型 | 下拉里出现一堆不能用的型号 |
| 没加价格 | 统计卡显示 0 或离谱 |
| 忘了抬 `minVersion` | 新模型在旧 CLI 上服务端 400 |
| 子 agent 目录加了自定义模型 | 子 agent 换不了 baseUrl，启动失败 |
