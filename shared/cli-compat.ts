import { z } from 'zod'

// A harness is installable without becoming a model family or a required dependency.
export const cliCompatProviderSchema = z.enum(['claude', 'codex', 'gemini', 'pi'])
export type CliCommand = z.infer<typeof cliCompatProviderSchema>

// 每次发版确认兼容了哪个 CLI 版本，就改这里——它是「这个 IDE 版本保证兼容的 CLI」唯一出处，
// 设置面板展示它、一键下载的也是它。验证手段：scripts/probe-codex-app-server.mjs、
// scripts/probe-codex-tool-schema.mjs，以及 claude -p --output-format stream-json 实跑一轮。
//
// version = 推荐版本（一键下载装它，也是兼容区间上限）；minVersion = 仍保证可用的最老版本。
// 区间 [minVersion, version] 内的 CLI 仍可用（不报错），但低于推荐版本时健康卡/横幅会建议对齐推荐版。
// 抬 version 时 minVersion 默认不动；只有当新代码真的依赖了新 CLI 才有的能力（参数/协议/工具）时才抬它。
// 2027-01-02: probe-local-native.mts --pool --pi verified Codex 0.177.3, Claude 2.1.358
// and Pi 1.12.0 against one local model, including resume and window limits. No new flags.
// 2026-12-24 claude 2.1.322→2.1.358：2.1.354 起 Opus 5.6 / Sonnet 5.6 成为官方默认模型（官方建议 2.1.354+），
//   minVersion 随之抬到 2.1.354。2.1.357/2.1.358 实测：--help 只增 --allow-account-switch（83→84），用到的参数全在；
//   stream-json 单发 + stream-json 输入常驻两轮、--resume、签名回传、Stop 钩子（background_tasks/session_crons）全通；
//   Opus/Sonnet 5.6 原生报告 1M 窗口且 modelUsage 键去掉 [1m] 后缀（读取端按去后缀匹配），上游模型 ID 不带后缀。
//   2.1.355~2.1.358 均为小修（2.1.358 只调 Windows auto 模式 rm 检查），推荐版本直接钉到 2.1.358。
// 2026-12-23: probe-claude-signed-resume.mts — Claude 2.1.322 forwards signed, hidden
// thinking across High → XHigh process replacement. No new CLI capability required.
// 2026-12-11: Codex 0.177.3 true-CLI model/list exposes gpt-6.3-astra; 0.177.1/0.176.1 do not.
// 0.177.3 app-server and spawn_agent tool probes passed, so both recommended and minimum versions are 0.177.3.
// 2026-12-15: probe-cross-provider-subagents.mjs verified HTTP MCP delegation in both directions
// between Claude 2.1.322, Codex 0.177.3 and Gemini 0.72.0, including Claude keepalive reuse.
// 2026-12-17: probe-codex-stale-resume.mts — 0.177.3 rejects empty and missing rollouts before
// turn/start. Verified replay with an image and native resume in a second process; no version change.
// 2026-12-17: probe-codex-transfer.mts — 0.177.3 accepted a 329k-character tool result and
// an inline image, then resumed without replay. turn/start input limit: 1,048,576 characters.
// 2026-12-17: probe-model-transfer.mjs — Claude 2.1.322, Codex 0.177.3 and Gemini 0.72.0
// accepted six-way handoffs and native follow-ups, including a Gemini --resume model change.
// 2026-09-29 升级实测：claude 2.1.280→2.1.284 --help 只增不删，stream-json/软打断/--resume 全通；
// codex 0.156.1→0.158.0 app-server 协议 schema 只增不删（gatewayOAuth 等），工具表逐项一致，真实回合通过。
// 2026-11-10 claude 2.1.284→2.1.322：用到的 21 个参数 --help 全在，stream-json 实跑 + stream-json 输入 --resume 通过。
//   minVersion 抬到 2.1.290：默认模型 claude-fable-5-2 在 2.1.280 上服务端直接 400「version 2.1.290 or newer is required」。
//   另验：--settings 注入的安全/完成边界钩子照常触发；续聊 result.total_cost_usd 两版都是整会话累计（非新版回归）；
//   MCP 工具改为先 ToolSearch 再调用，tool_result 里多出 {type:'tool_reference'}，claude-tool-result.ts 只取文字会安全跳过。
export const compatibleCliVersions: Record<CliCommand, { version: string; minVersion: string; npmPackage: string }> = {
  // 2026-12-26: probe-pi-harness.mts checks RPC agent_settled and the extension gate on Windows.
  pi: { version: '1.12.0', minVersion: '1.12.0', npmPackage: '@earendil-works/pi-coding-agent' },
  claude: { version: '2.1.358', minVersion: '2.1.354', npmPackage: '@anthropic-ai/claude-code' },
  codex: { version: '0.177.3', minVersion: '0.177.3', npmPackage: '@openai/codex' },
  // 2026-10-14 本机实测 0.24.5 的 `-o stream-json` / `--resume` / `--approval-mode` 均可用；
  // 2026-12-03 配套升级至 0.72.0（GEMINI_CLI_HOME overlay + hooksConfig + 鉴权/信任 env + .jsonl/slug 兼容），
  // minVersion 保持 0.24.0，已装 0.24.5 的老用户与新装 0.72.0 的用户均免折腾可用（docs/specs/gemini-cli-provider）。
  gemini: { version: '0.72.0', minVersion: '0.24.0', npmPackage: '@google/gemini-cli' },
}

const parseCliVersion = (version: string) => (version.match(/\d+/g) ?? []).slice(0, 3).map(Number)

/** 按数字逐段比较（2.1.100 > 2.1.99）；预发布后缀忽略。 */
export const compareCliVersions = (left: string, right: string) => {
  const a = parseCliVersion(left)
  const b = parseCliVersion(right)
  for (let index = 0; index < 3; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

export const isCliVersionInRange = (version: string | null | undefined, min: string, max: string) =>
  Boolean(version) && compareCliVersions(version!, min) >= 0 && compareCliVersions(version!, max) <= 0

export const cliCompatEntrySchema = z.object({
  provider: cliCompatProviderSchema,
  compatibleVersion: z.string(),
  // 可选：缺省时区间退化成只认 compatibleVersion 一个版本（旧行为）。
  minCompatibleVersion: z.string().optional(),
  installed: z.boolean(),
  active: z.boolean(),
  activeVersion: z.string().nullable(),
  systemVersion: z.string().nullable(),
  task: z
    .object({
      status: z.enum(['running', 'succeeded', 'failed']),
      message: z.string(),
    })
    .nullable(),
})

export const cliCompatStatusSchema = z.object({
  entries: z.array(cliCompatEntrySchema),
})

export const cliCompatRequestSchema = z.object({
  provider: cliCompatProviderSchema,
  active: z.boolean().optional(),
})

export type CliCompatEntry = z.infer<typeof cliCompatEntrySchema>
export type CliCompatStatus = z.infer<typeof cliCompatStatusSchema>
export type CliCompatRequest = z.infer<typeof cliCompatRequestSchema>

/**
 * 是否超出兼容区间（必须处理）：实际在用的那个 CLI（兼容私有副本优先，否则系统 CLI）落在区间内就不算。
 * 09-23 用户截图：系统 CLI 已是 v2.1.280 仍提示「下载兼容版并切换」。
 * 09-29 改成区间：IDE 抬了推荐版本后，区间内的系统 CLI / 旧兼容副本照常可用，不再逼用户跟着升级。
 * 设置面板和健康灯共用这一条判据。
 */
export const cliCompatNeedsAction = (entry: CliCompatEntry) => {
  const inUseVersion = entry.activeVersion ?? entry.systemVersion
  return !isCliVersionInRange(inUseVersion, entry.minCompatibleVersion ?? entry.compatibleVersion, entry.compatibleVersion)
}

/**
 * 在兼容区间内但低于推荐版本：还能用，但用户更新 Chill Vibe 后应强烈建议对齐推荐版本
 * （打补丁/新模型默认值/官方支持都跟推荐版走）。2026-12-24 用户要求。
 */
export const cliCompatBehindRecommended = (entry: CliCompatEntry) => {
  const inUseVersion = entry.activeVersion ?? entry.systemVersion
  return Boolean(inUseVersion) && !cliCompatNeedsAction(entry) &&
    compareCliVersions(inUseVersion!, entry.compatibleVersion) < 0
}

/** 需要向用户提示（必须处理 或 建议对齐推荐版）。 */
export const cliCompatNeedsPrompt = (entry: CliCompatEntry) =>
  cliCompatNeedsAction(entry) || cliCompatBehindRecommended(entry)
