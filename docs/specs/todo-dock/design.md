# 任务清单沉底面板 — Design

- 数据：`selectDockedTodo(messages)`（`src/components/chat-card-parsing.ts`）倒序找最新一张可解析的 todo 快照；空清单返回 null；全部完成且其后出现 user 消息返回 null。
- 转录：`buildRenderableMessages` 跳过 todo 消息（与 `selectDockedAgentStatus` 送子代理状态卡沉底同一套路，见 `docs/specs/claude-subagent-progress` Slice 3）。
- 视图：`StructuredTodoDock`（`src/components/StructuredBlocks.tsx`），收起状态是组件内 state，面板卸载即重置。挂在 `ChatTranscript` 的 `.todo-dock-shell`。
- 样式：`src/index.css` 的 `.structured-todo-dock*`；列表 `max-height: 7.6rem` 滚动。
- 旧的 `StructuredTodoCard` 保留给 `MessageBubble` 的直渲路径。
