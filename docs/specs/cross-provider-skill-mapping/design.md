# 跨 Provider Skill 映射与去重设计

## 核心模型

以规范化后的 Skill 名称作为映射键。映射的 Provider 顺序始终为：

1. 当前运行 Provider。
2. 开启互相复用时的另一 Provider。

现有 `discoverProviderSkills()` 已按传入 Provider 顺序保留第一个同名 Skill，因此统一使用
`getReusableSkillProviders(currentProvider, enabled)` 即可得到当前运行的有效 Skill 映射。

## 运行时注入

跨 Provider 系统提示词不再只扫描另一 Provider。它会：

1. 生成当前运行的完整有效 Skill 映射。
2. 只保留映射结果中 `skillProvider !== currentProvider` 的条目。
3. 排除本次已经通过 `/skill` 显式展开的 Skill 名称。
4. 把剩余条目作为“外部 Skill 名称 → SKILL.md 路径”的映射注入系统提示词。

这样可以同时避免：

- 当前 Provider 原生 Skill 与外部同名 Skill 重复。
- 显式 `/skill` 指令与通用外部 Skill 清单重复。

## 请求编排

`launchProviderRun()` 在启动 CLI 前先解析一次显式 Skill：

- `prepareProviderSkillReuse()` 只发现一次当前运行的有效 Skill 映射。
- 找到显式 Skill：使用已有 `buildSkillSlashPrompt()` 展开用户请求，并在格式化系统提示词前从外部 Skill 清单排除该名称。
- 未找到：保持原提示词，正常构建外部 Skill 映射。

斜杠菜单和显式解析继续复用相同的发现顺序，保证 UI 看到的 Skill 与实际执行的一致。

## 风险与边界

- Skill 名称来自 frontmatter 或目录名，并统一转为小写，因此按名称去重稳定且可解释。
- 首版不读取完整文件做内容哈希，避免每次运行增加额外 I/O，也避免不同名称但相似内容被误判为重复。
- 当前 Provider Skill 优先是安全默认值，因为该 Provider 可能已经原生加载对应目录。

## 2026-12-26：精简清单

同根目录下至少三个条目时，共享 `<name>/SKILL.md` 模板；名称仍取元数据，文件夹不一致时标出准确相对路径。保留完整触发说明。普通轮次只缓存有限量的元数据，逐次检查文件身份和变更时间，显式调用读取最新正文；关闭复用且没有斜杠命令时，原生引擎跳过宿主扫描。Pi 不自动执行用户扩展，改由宿主提供所选模型族的技能清单，开启复用时才包含其他族。

技能调用卡按当前服务商的斜杠命令清单匹配技能名，展开后可打开对应的 SKILL.md。找不到文件时保留调用详情。切换服务商后按新清单匹配，仅使用清单自身的条目。

## 项目技能来源和目录联接

只在技能根目录下识别带 SKILL.md 的直接子目录，不遍历联接目标的子树。用户技能目录允许外部联接；项目自身的联接限定在本工作区。原有 Provider 优先级、跨平台开关及显式调用去重不变。

## Codex 显式调用（2027-01-02）

Codex CLI 0.177.3 会把提示里的 `$技能名` 展开为独立的技能消息。宿主已内联正文时，开头只写普通名称和选定路径，避免重复附加或引入同名的另一份文件。保留原始参数和技能正文。超长文件仍保留原生触发和 UTF-8 读取提示。Pi 和其他 CLI 的写法保持不变。
