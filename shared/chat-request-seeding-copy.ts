import type { AppLanguage } from './schema.js'

/**
 * 换会话 transcript 重放壳子的文案。原来住在 src/chat-request-seeding.ts（只有渲染进程用），
 * 用量统计要在服务端认出这层壳子（docs/specs/claude-usage-ledger FR-5），所以提到 shared。
 * `buildSeededPromptBody` 的行结构：
 *   intro / context / '' / transcriptLabel / transcript / '' / latestMessageLabel /
 *   latestTurn || emptyLatestMessage / '' / replyInstruction / doNotMentionFork / workStyleNote
 */
export const getSeededPromptCopy = (language: AppLanguage) =>
  language === 'en'
    ? {
        intro: 'Continue this conversation in a new session.',
        context: 'Treat the transcript below as prior context for the reply.',
        transcriptLabel: 'Prior transcript:',
        latestMessageLabel: 'Latest user message:',
        emptyLatestMessage:
          'Please continue. (The user sent an empty message, which means: keep working on the task above.)',
        replyInstruction: 'Reply to the latest user message using the prior transcript as context.',
        doNotMentionFork:
          'Do not mention that the conversation was forked or replayed unless the user asks.',
        workStyleNote:
          'The transcript is a condensed log, not a reply style to imitate: think as usual, and do not narrate each tool call; speak up only for findings, plan changes, or the final result.',
        attachedImagesLabel: 'Attached images',
        omittedTranscript: (count: number) =>
          `[Earlier transcript omitted: ${count} message${count === 1 ? '' : 's'}.]`,
        truncatedBlock: (omittedChars: number) =>
          `[Fork transcript truncated: ${omittedChars} characters omitted.]`,
      }
    : {
        intro: '请在一个新的会话里继续这段对话。',
        context: '把下面的 transcript 当作这次回复的已有上下文。',
        transcriptLabel: '已有 transcript：',
        latestMessageLabel: '当前用户消息：',
        emptyLatestMessage: '请继续。（用户发送了空消息，含义是：继续完成上面的任务。）',
        replyInstruction: '请基于上面的 transcript 回答当前用户消息。',
        doNotMentionFork: '除非用户主动问起，否则不要提到这是分叉或重放出来的上下文。',
        workStyleNote:
          '上面的 transcript 是压缩过的流水记录，不是回复风格的示范：照常思考，不要每调一次工具就汇报一句，有发现、计划变化或最终结果时再说。',
        attachedImagesLabel: '附图',
        omittedTranscript: (count: number) => `[更早的 transcript 已省略：${count} 条消息。]`,
        truncatedBlock: (omittedChars: number) => `[分叉上下文已截断：省略 ${omittedChars} 个字符。]`,
      }

/**
 * 切换接口后再切回原接口、复用原原生会话时，把期间在别的接口聊过的增量轮次附在
 * 当前用户消息前面的壳子文案。行结构与 `buildSeededPromptBody` 同形，供
 * `shared/claude-prompt-shell.ts` 统一剥壳统计。
 */
export const getRouteCatchUpPromptCopy = (language: AppLanguage) =>
  language === 'en'
    ? {
        intro: 'Continuing this existing session after a few turns on another endpoint.',
        context:
          'The turns below happened after your last message in this session. Treat them as seamless continuation context.',
        transcriptLabel: 'Additional turns since last message in this session:',
        latestMessageLabel: 'Latest user message:',
        emptyLatestMessage:
          'Please continue. (The user sent an empty message, which means: keep working on the task above.)',
        replyInstruction:
          'Reply to the latest user message with both this session history and the additional turns above in mind.',
        doNotMentionFork:
          'Do not mention endpoint switching or replayed turns unless the user asks.',
        workStyleNote:
          'The additional turns above are a condensed log, not a reply style to imitate: think as usual, and do not narrate each tool call; speak up only for findings, plan changes, or the final result.',
      }
    : {
        intro: '继续当前已有会话（中间曾切换到另一个接口聊了几轮）。',
        context: '下面的内容发生在本会话上一条消息之后，请把它们当作无缝衔接的补充上下文。',
        transcriptLabel: '本会话上一条消息之后的新增对话：',
        latestMessageLabel: '当前用户消息：',
        emptyLatestMessage: '请继续。（用户发送了空消息，含义是：继续完成上面的任务。）',
        replyInstruction: '请结合本会话原有上下文和上面的新增对话，回答当前用户消息。',
        doNotMentionFork: '除非用户主动问起，否则不要提到切换接口或补充上下文这件事。',
        workStyleNote:
          '上面的新增对话是压缩过的流水记录，不是回复风格的示范：照常思考，不要每调一次工具就汇报一句，有发现、计划变化或最终结果时再说。',
      }

export const buildSeededPromptBody = (
  language: AppLanguage,
  transcript: string,
  latestTurn: string,
  catchUp = false,
) => {
  const copy = catchUp ? getRouteCatchUpPromptCopy(language) : getSeededPromptCopy(language)
  return [
    copy.intro,
    copy.context,
    '',
    copy.transcriptLabel,
    transcript,
    '',
    copy.latestMessageLabel,
    latestTurn || copy.emptyLatestMessage,
    '',
    copy.replyInstruction,
    copy.doNotMentionFork,
    // 2026-12-03：重开的会话里一批模型照着 transcript 的流水账格式不再思考、每步报一句（pitfall #523）。
    copy.workStyleNote,
  ].join('\n')
}

/** 重放壳子里「当前用户消息」段末尾的附图说明行；统计提示词字符数时要剥掉。 */
export const getLatestTurnAttachmentLine = (language: AppLanguage, count: number, names: string) =>
  language === 'en'
    ? `The latest user turn includes ${count} attached image${count === 1 ? '' : 's'}: ${names}.`
    : `当前这条用户消息还包含 ${count} 张附图：${names}。`

/** 与 `getLatestTurnAttachmentLine` 同形的识别正则（两种语言）。 */
export const latestTurnAttachmentLinePattern =
  /^(?:当前这条用户消息还包含 \d+ 张附图|The latest user turn includes \d+ attached images?)/

export const seededPromptLanguages: readonly AppLanguage[] = ['zh-CN', 'en']
