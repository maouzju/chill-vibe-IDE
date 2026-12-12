# 边界
Codex 0.177.3 真机本地回环探针：persistent 生成 persistent_mode 和 24 小时预算指令，线上的 reasoning.effort 为 disabled；不是第七个普通档位。只经 turn/start 明确请求，不启动宿主循环。沿用 turn/interrupt、thread/resume 和 turn/completed；继续长任务需再次指明。拒绝时不偷偷降档。
仅 Astra 的 app-server 进程启用 step_model_switching 和 experimentalApi。复用已有注入桥的独立控制消息，按 threadId+turnId 校验，不能转为聊天。异步问题仍用问题卡，优先 steer，拒绝则排队。阻塞问题仍用原 XML。
附件沿用受限上传目录和大小上限，不从提示词读取文件。localImage 请求 original，CLI 可能自行处理；localAudio 先支持已验证 WAV。老 CLI 不支持时报告错误，不重复提交。

## 用户入口与验证
在 GPT-6.3 Astra 卡中输入 `/persistent 检查并修复……`，或从斜杠菜单选取。一次一条；不会自动替用户开启下一轮。运行中选择普通档位只影响后续步骤和卡片的下次发送；不强制改变正在生成的内容或子代理。
粘贴或拖入不超过 10 MB 的 WAV。旧录音不随切换模型或补历史重新上传。原图请求仍由 CLI 控制编码和尺寸；0.177.3 实测 4096×3072 会变成 3669×2752。
执行 `node scripts/probe-astra-native.mjs` 可在本机回环复核请求、工具、改档和停止，无需向上游提交测试任务。
