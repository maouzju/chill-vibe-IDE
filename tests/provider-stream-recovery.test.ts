import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyProviderStreamErrorRecovery,
  resolveLocalStreamStallTimeoutMs,
  shouldRecoverEmptyToolCallTurn,
  structuredActivityCountsAsTurnOutput,
} from '../server/provider-stream-recovery.ts'

test('provider unexpected completion with an existing session becomes resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Claude ended without emitting a terminal completion event.',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})


// The Claude CLI surfaces a relay dropping the socket partway through a reply as
// "API Error: Connection closed mid-response." — same class as "closed before
// completion", and the pooled CLI process often keeps working afterwards, so
// dead-ending the card here shows "重连失败" over a card that is still visibly
// running (2026-07-31 实测).
test('relay closing the connection mid-response after a live session is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'API Error: Connection closed mid-response. The response above may be incomplete.',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

// 2026-11-29：关掉 CLI 的非流式降级后（pitfall #498），流被截断时 CLI 直接用这条固定文案收尾
// （钉住的 2.1.322 实测）。它必须能自动续传，否则「白耗半小时」只是换成「红在那里等人点」。
test('the CLI stream-truncated terminal error after a live session is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'API Error: Connection to the API was lost (StreamTruncated). This is usually temporary — try again.',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('provider zero status exit after a live session is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Codex exited with status code: 0',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})


test('capacity errors after a live session are resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Selected model is at capacity. Please try a different model.',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('encrypted content verification failures after a live session are resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      '{"error":{"message":"The encrypted content gAAA...ng== could not be verified. Reason: Encrypted content could not be decrypted or parsed.","type":"new_api_error","code":"invalid_encrypted_content"}}',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('third-party extra-usage 403 after a live session is resumable because credits can be claimed externally', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Failed to authenticate. API Error: 403 {"error":{"message":"Third-party apps now draw from your extra usage, not your plan limits. We\'ve added a $200 credit to get you started. Claim it at ***.ai/settings/usage and keep going.","type":"<nil>"},"type":"error"}',
      'switch-config',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('Anthropic malformed tool-call turns after a live session are resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      "The model's tool call could not be parsed (retry also failed).",
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('the malformed tool-call retry prompt itself is also treated as resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Your tool call was malformed and could not be parsed. Please retry.',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('a mid-stream socket disconnect after a live session is resumable', () => {
  // The Anthropic SDK / Node fetch (undici) surfaces a dropped socket mid-stream
  // as "The socket connection was closed unexpectedly". That is a transient
  // network disconnect (same class as "closed before completion"), so with an
  // existing session it should auto-resume instead of dead-ending the chat.
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'API Error: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

for (const reason of [
  'Our servers are currently overloaded. Please try again later.',
  'Upstream stream ended without a terminal event',
  'ChatGPT: Post "https://chatgpt.com/backend-api/codex/responses": EOF (502: you can retry your request)',
]) {
  test(`Codex native retry exhaustion resumes the fixed upstream error: ${reason}`, () => {
    const message = `stream disconnected before completion: ${reason}`
    assert.deepEqual(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message), {
      recoverable: true,
      recoveryMode: 'resume-session',
    })
    assert.deepEqual(classifyProviderStreamErrorRecovery({}, message), {})
    assert.deepEqual(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message, 'env-setup'), {})
    assert.deepEqual(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message, 'switch-config'), {})
  })
}

test('Codex native retry classification does not retry generic or authentication errors', () => {
  for (const reason of ['invalid model', '401 Unauthorized', 'invalid API key', 'EOF (400: bad input)', 'bad request\nEOF']) {
    assert.deepEqual(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' },
      'stream disconnected before completion: ' + reason), {}, reason)
  }
  for (const message of ['server error', 'overloaded', 'terminal event', '401 Unauthorized', 'Invalid API key']) {
    assert.deepEqual(classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message), {})
  }
})

// Claude/Codex can surface a brief upstream outage as the literal
// "API Error: Unable to connect to API (ConnectionRefused)" instead of a socket
// close. It is still safe to resume the unfinished turn once a native session
// exists; without this guard the card jumps straight to a permanent error bubble.
test('an explicit API connection refusal after a live session is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Unable to connect to API (ConnectionRefused)',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('common connection-refused spellings stay resumable', () => {
  for (const message of [
    'API Error: Unable to connect to API (connection refused)',
    'API Error: connect ECONNREFUSED 127.0.0.1:443',
  ]) {
    assert.deepEqual(
      classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message),
      {
        recoverable: true,
        recoveryMode: 'resume-session',
      },
      message,
    )
  }
})

test('an API connection refusal without a native session is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: undefined },
      'API Error: Unable to connect to API (ConnectionRefused)',
    ),
    {},
  )
})

test('an empty or malformed HTTP 200 upstream response after a live session is resumable', () => {
  // A proxy/gateway in front of Claude can intermittently return HTTP 200 with an
  // empty or malformed body, and the CLI surfaces it verbatim as
  // "API returned an empty or malformed response (HTTP 200)". That is a transient
  // upstream failure in the same class as a dropped socket: the turn produced no
  // real assistant output, so with an existing session it must auto-resume
  // instead of dead-ending the chat with a stray error bubble and the half
  // fragments left over from the broken stream.
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway intercepting the request',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('setup and routing errors stay non-recoverable even with a session', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: 'session-1',
      },
      'Codex exited with status code: 1',
      'switch-config',
    ),
    {},
  )
})

test('errors without a session id are not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      {
        sessionId: undefined,
      },
      'Claude ended without emitting a terminal completion event.',
    ),
    {},
  )
})

test('a turn whose only output was a tool call typed as text is auto-resumed', () => {
  // Claude typed a tool call as prose (so nothing executed), the stripper removed
  // it, and no real activity or text survived. The non-error `result` would
  // otherwise dead-end the chat ("老是停住"); classify it as resumable so the
  // bounded renderer retry machinery re-issues a fresh turn.
  assert.deepEqual(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity: false,
      sawMeaningfulAssistantText: false,
      hasSessionId: true,
    }),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('a turn that actually ran a tool is not treated as a dead-end', () => {
  assert.equal(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity: true,
      sawMeaningfulAssistantText: false,
      hasSessionId: true,
    }),
    null,
  )
})

test('assistant prose alone does not prevent malformed typed-tool recovery', () => {
  assert.deepEqual(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity: false,
      sawMeaningfulAssistantText: true,
      hasSessionId: true,
    }),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('a Claude turn with only prose plus a stripped typed tool call is auto-resumed', () => {
  // Claude can emit a small lead-in such as "先把任务设为进行中。" and then type a
  // tool call as XML instead of issuing a native tool_use block. The prose alone
  // is not enough proof that the requested work happened; if no real structured
  // activity followed, the renderer should resume the session instead of ending
  // on a misleading chat bubble.
  assert.deepEqual(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity: false,
      sawMeaningfulAssistantText: true,
      hasSessionId: true,
    }),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('an ordinary empty turn with no stripped tool call is not auto-resumed', () => {
  assert.equal(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: false,
      sawStructuredActivity: false,
      sawMeaningfulAssistantText: false,
      hasSessionId: true,
    }),
    null,
  )
})

test('a dead-end tool-call turn without a session id cannot be resumed', () => {
  assert.equal(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity: false,
      sawMeaningfulAssistantText: false,
      hasSessionId: false,
    }),
    null,
  )
})

test('stall watchdog disarms while a tool command is running (CLI owns its own timeout)', () => {
  // While the claude CLI executes a Bash command it emits no stdout for the whole
  // command duration. Arming the watchdog then would false-kill a legitimately
  // long command, so it must disarm (null) whenever a command is in progress.
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 1,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
    }),
    null,
  )
})

test('stall watchdog uses the between-events timeout once output has started', () => {
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
    }),
    120_000,
  )
})

test('stall watchdog uses the first-byte timeout before any output arrives', () => {
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: false,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
    }),
    90_000,
  )
})

test('stall watchdog stays patient while a background-await tool (Workflow/subagent) is in flight', () => {
  // `claude -p` synchronously waits for a dispatched Workflow/subagent (default
  // cap 10 min), emitting no stdout for the whole run. The watchdog must use that
  // long ceiling instead of the 120s stall window, or it false-kills the CLI
  // mid-workflow. The result still streams back on the same turn afterwards.
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      backgroundAwaitActive: true,
      backgroundAwaitTimeoutMs: 660_000,
    }),
    660_000,
  )
})

test('stall watchdog fully disarms when a background-await wait is uncapped', () => {
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      backgroundAwaitActive: true,
      backgroundAwaitTimeoutMs: null,
    }),
    null,
  )
})

test('an open command still disarms the watchdog even with a background-await in flight', () => {
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 1,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      backgroundAwaitActive: true,
      backgroundAwaitTimeoutMs: 660_000,
    }),
    null,
  )
})

test('an open command that never completes is still bounded by the absolute hard cap', () => {
  // A command whose `completed` event never arrives (process silently dies, SSE
  // drops, HTTP200 empty) otherwise disarms the watchdog forever, spinning the
  // card in `streaming` indefinitely with recovery=None (observed in the field:
  // 5 cards stuck streaming, main.log silent for 14 min). The absolute hard cap
  // is a last-resort ceiling far above any legitimate command so the card can
  // still settle instead of hanging forever.
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 1,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      absoluteHardCapMs: 900_000,
    }),
    900_000,
  )
})

test('an uncapped background-await is still bounded by the absolute hard cap', () => {
  // backgroundAwaitTimeoutMs=null means "wait without limit" — but a CLI wedged
  // waiting on a background task that never returns would then hang forever. The
  // hard cap bounds that too.
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      backgroundAwaitActive: true,
      backgroundAwaitTimeoutMs: null,
      absoluteHardCapMs: 900_000,
    }),
    900_000,
  )
})

test('the absolute hard cap never shortens a normal (armed) stall window', () => {
  // When the watchdog is already armed with a concrete window, the hard cap must
  // not clamp it below the intended value — it only rescues the disarmed cases.
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 0,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
      absoluteHardCapMs: 900_000,
    }),
    120_000,
  )
})

test('without an absolute hard cap, disarm behavior is unchanged (backward compatible)', () => {
  assert.equal(
    resolveLocalStreamStallTimeoutMs({
      sawStreamOutput: true,
      openCommandCount: 1,
      firstByteTimeoutMs: 90_000,
      stallTimeoutMs: 120_000,
    }),
    null,
  )
})

test('reasoning activity does not count as turn output, while real work does', () => {
  // Reasoning/thinking is the model's internal monologue, not user-facing work.
  // It must NOT mark the turn as having produced output, or enabling thinking
  // (now on by default) would silently disable the typed-as-text tool-call
  // recovery whenever a turn also emits a thinking block.
  assert.equal(structuredActivityCountsAsTurnOutput('reasoning'), false)
  assert.equal(structuredActivityCountsAsTurnOutput('command'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('tool'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('edits'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('todo'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('compaction'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('ask-user'), true)
  assert.equal(structuredActivityCountsAsTurnOutput('agents'), true)
})

test('a turn that only emitted thinking plus a phantom tool call still recovers', () => {
  // Mirror the providers.ts fold: only non-reasoning activities flip the flag,
  // so a thinking-only turn whose sole concrete output was a stripped
  // (typed-as-text) tool call must still auto-resume.
  const sawStructuredActivity = (['reasoning'] as const).some(structuredActivityCountsAsTurnOutput)

  assert.deepEqual(
    shouldRecoverEmptyToolCallTurn({
      consumedRealToolCallBlock: true,
      sawStructuredActivity,
      sawMeaningfulAssistantText: false,
      hasSessionId: true,
    }),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

// 症状：卡片 22 秒后红出 `[ede_diagnostic] result_type=assistant
//   last_content_type=none stop_reason=null`，并停在「重连失败 / 手动续传」——
//   要用户手点才能继续。
// 根因：2026-08-14 现场。这是 claude CLI 的 `buo()` 终结判据没通过——最后一条
//   assistant 消息的 content 里**一个 block 都没有**（last_content_type=none）、
//   stop_reason 也是 null，即中转返回了 HTTP 200 的空回复。它与名单里
//   'empty or malformed response' 是同一类瞬时上游故障，重发一轮通常就好。
// 为什么判据取 `last_content_type=none` 而不是整个 `[ede_diagnostic]` 前缀：
//   同一个 errors[0] 还会拼上后续真实异常，只有"空内容"这一种才确定是瞬时的。
test('an empty assistant reply from the relay is resumable instead of dead-ending', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      '[ede_diagnostic] result_type=assistant last_content_type=none stop_reason=null',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

// 没有 session 就无从 resume —— 保持既有护栏。
test('an empty assistant reply without a session is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: '' },
      '[ede_diagnostic] result_type=assistant last_content_type=none stop_reason=null',
    ),
    {},
  )
})

// 内容真的产出过（last_content_type=text）却仍以 error_during_execution 收尾时，
// 不是空响应那一类，不能盲目续传。
test('a diagnostic that reports real content is not treated as an empty relay reply', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      '[ede_diagnostic] result_type=assistant last_content_type=text stop_reason=null',
    ),
    {},
  )
})

// 症状：卡片红出 `API Error: Repeated 529 Overloaded errors. The API is at
//   capacity — this is usually temporary. Try again in a moment. If it persists,
//   check your inference gateway (relay-a.example).`，停在「重连失败」等手点。
// 根因：2026-09-03 现场。这是 claude CLI 自身重试 529 耗尽后的固定文案，与名单里
//   'model is at capacity' 是同一类瞬时上游容量故障，但词形不同（"API is at
//   capacity" / "529 Overloaded"），现有名单命不中。
test('repeated 529 overloaded errors are resumable instead of dead-ending', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary. Try again in a moment. If it persists, check your inference gateway (relay-a.example).',
    ),
    {
      recoverable: true,
      recoveryMode: 'resume-session',
    },
  )
})

test('repeated 529 overloaded errors without a session are not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: '' },
      'API Error: Repeated 529 Overloaded errors. The API is at capacity — this is usually temporary.',
    ),
    {},
  )
})

// 2026-09-03 从 claude.exe 抠出的固定文案表：CLI 把所有 HTTP ≥500 统一收尾成
//   `API Error: <上游文案>. This is a server-side issue, usually temporary — try again
//   in a moment.`，把模型级过载收尾成 `<Model> is experiencing high load, please use
//   /model to switch to Sonnet`。两者都是 CLI 自己判定的瞬时故障，与 529 同类。
test('generic 5xx server-side errors are resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: 502 Bad Gateway. This is a server-side issue, usually temporary — try again in a moment.',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('model high-load errors are resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Opus is experiencing high load, please use /model to switch to Sonnet',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

// 同一张表里 `Unable to connect to API: SSL certificate ...` 是证书/代理配置的永久错，
// 与 ConnectionRefused 共用前缀但不该续传——续传只会把同一条红错再刷 N 遍。
test('SSL certificate connection failures are not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Unable to connect to API: SSL certificate verification failed. Check your proxy or corporate SSL certificate configuration.',
    ),
    {},
  )
})

// 症状：卡片红出 `API Error: Unable to connect to API (UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)`
//   停在终态，用户只能手点续传。
// 根因：2026-09-10 现场（server.log apiErrorStatus=null，同节点前后几分钟都正常）。
//   这是 Bun 的兜底 TLS 码——CLI 把它按 `Unable to connect to API (${code})` 原样透传，
//   而 CLI 自己归类出的证书错走的是冒号形式 `Unable to connect to API: SSL certificate …`。
//   上面为 pitfall #358 加的"含 certificate 即永久错"排除把这个瞬时码一起吃掉了。
test('the Bun fallback TLS code UNKNOWN_CERTIFICATE_VERIFICATION_ERROR is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Unable to connect to API (UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('UNKNOWN_CERTIFICATE_VERIFICATION_ERROR without a native session is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: undefined },
      'API Error: Unable to connect to API (UNKNOWN_CERTIFICATE_VERIFICATION_ERROR)',
    ),
    {},
  )
})

// CLI 自己归类出的证书错（冒号形式）仍然是永久配置错，不能被上面的放行带偏。
test('CLI-classified certificate failures stay non-resumable next to the transient code', () => {
  for (const message of [
    'API Error: Unable to connect to API: Self-signed certificate detected. Check your proxy or corporate SSL certificates',
    'API Error: Unable to connect to API: SSL certificate has expired',
    'API Error: Unable to connect to API: SSL certificate hostname mismatch',
    'API Error: Unable to connect to API: SSL error (CERT_HAS_EXPIRED)',
  ]) {
    assert.deepEqual(
      classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message),
      {},
      message,
    )
  }
})

// 症状：中转站（relay-a.example）容量耗尽时回 `503 No accounts are currently available`。
// 现状：claude CLI 给所有 ≥500 加的固定后缀 "This is a server-side issue, usually temporary"
//   已经能命中名单（2026-09-10 现场连续 5 条 503 后自动续上）。这里把中转站自己的
//   文案也钉进名单，让不带 CLI 后缀的形态（Codex 路径 / CLI 改文案）同样可恢复。
test('a relay 503 "No accounts are currently available" is resumable with the CLI suffix', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: 503 No accounts are currently available. Please try again later. (request id: 20260910225730272-69c09d65) (request id: 202609101457302676198128268d9d6nVd0RNip) (request id: 202609101457302136089828268d9d6d2kAgPkd) (request id: 202609101457301125382888268d9d6Hsy4mFM6). This is a server-side issue, usually temporary — try again in a moment. If it persists, check your inference gateway (relay-a.example).',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('a relay 503 "No accounts are currently available" is resumable without the CLI suffix', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: 503 No accounts are currently available. Please try again later. (request id: 20260910225730272-69c09d65)',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('a relay 503 "No accounts are currently available" without a session is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: undefined },
      'API Error: 503 No accounts are currently available. Please try again later.',
    ),
    {},
  )
})

// 症状：卡片红出 `API Error: Request rejected (429) · 上游已负载，请稍后重试
//   (request id: ...)` 停在终态，用户只能手点续传（2026-09-19 现场截图，已跑 15 分 40 秒）。
// 根因：429 是 <500，claude CLI 不会给它加 "This is a server-side issue, usually
//   temporary" 后缀，名单里所有容量类词形（529/at capacity/high load/503 no accounts）
//   全都命不中，于是走最终失败分支。它与 503 账号池耗尽同属中转站瞬时限流，
//   稍等再续一轮通常就好。
// 被否决：不拿裸 '429' 当判据——工具输出里回显的 HTTP 日志也会带这个数字；
//   只接 CLI 的 `request rejected (429)` 词形和中转站自己的「上游已负载」中文文案。
test('a relay 429 "Request rejected" rate-limit is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: Request rejected (429) · 上游已负载，请稍后重试 (request id: 20260919233329775-cdcec3ee) (request id: 202609191533297467033308268d9d6TNLdyXTt)',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('a bare 429 rate-limit phrase is resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: 429 Too Many Requests. Rate limit exceeded, please retry later.',
    ),
    { recoverable: true, recoveryMode: 'resume-session' },
  )
})

test('a relay 429 without a session is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: undefined },
      'API Error: Request rejected (429) · 上游已负载，请稍后重试',
    ),
    {},
  )
})

// 护栏：跨行拼凑不算限流文案。rateLimitPattern 的窗口原本是 [\s\S]{0,200}，
// 能横跨换行把「某行回显的 429 日志」和「另一行无关的 rate limit 字样」凑成一条
// 可恢复错误，于是一个永久错误被反复续传到 retry budget 耗尽。限流文案自己永远
// 在同一行里，把窗口收到行内即可，不影响任何真实词形。
test('a 429 and an unrelated rate-limit phrase on different lines are not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      [
        'API Error: authentication failed (invalid api key)',
        'tool output: GET /v1/quota -> HTTP 429 logged at 12:01',
        'tool output: configured rate limit is 60 requests per minute',
      ].join('\n'),
    ),
    {},
  )
})
// 护栏：工具输出里回显的 429 日志行不能被当成可恢复错误。
test('a 429 echoed inside tool output text is not resumable', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      'API Error: curl exited with 22; the server replied with HTTP/1.1 429 while fetching the changelog',
    ),
    {},
  )
})

// 症状：Gemini 卡红出 `[API Error: Resource not found]` 停在终态，像卡住（2026-11-30 用户截图，
//   重启后 3 张卡同一秒一起红）。
// 根因：2026-11-30 实测当前 Gemini 中转站同一型号并发 8 次请求有 1 次回 `404 Resource not found`，
//   其余 200——中转站间歇转发失败，不是型号真不存在；名单里没有这句，于是走最终失败分支。
// 被否决：不拿裸 404 / not found 当判据——型号真不存在时 Google 的文案是
//   `models/xxx is not found for API version ...`，那种续传只会刷满预算。
test('a relay "[API Error: Resource not found]" from Gemini is resumable', () => {
  for (const message of [
    '[API Error: Resource not found]',
    '[API Error: Resource not found (Status: NOT_FOUND)]',
    'Resource not found (404 NOT_FOUND)',
  ]) {
    assert.deepEqual(
      classifyProviderStreamErrorRecovery({ sessionId: 'session-1' }, message),
      { recoverable: true, recoveryMode: 'resume-session' },
      message,
    )
  }
})

test('a genuine Gemini model-not-found error stays terminal', () => {
  assert.deepEqual(
    classifyProviderStreamErrorRecovery(
      { sessionId: 'session-1' },
      '[API Error: models/gemini-9-foo is not found for API version v1beta, or is not supported for generateContent. (Status: NOT_FOUND)]',
    ),
    {},
  )
})
