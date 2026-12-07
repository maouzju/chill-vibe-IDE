import { normalizeReasoningEffortForModel } from '../../shared/reasoning'
import type { AppLanguage, ChatRequest, Provider } from '../../shared/schema'

export type SmartComparePresetId = 'aesthetic-trio' | 'slay-cards' | 'custom'

export type SmartComparePreset = {
  id: SmartComparePresetId
  label: string
  shortHint: string
  prompt: string
}

const AESTHETIC_TRIO_PROMPT_ZH = `请一次性完成以下 3 件指定审美方向的美术作品，直接用于横向对比画风与设计感：

1. **动森风 3D 温馨概念场景**（scene3d）：
   - 严格遵循《集合啦！动物森友会》微缩手办 / 治愈玩具美术风格：Q 版圆润饱满比例、柔和温暖的奶油与马卡龙粉彩配色（奶油白、鼠尾草绿、蜜桃粉、焦糖木、晴空蓝、柔和砖红），禁止暗黑科幻或硬核灰冷方块。
   - 画一整个有设计感的温馨海岛角落场景（约 36~56 个基础几何体部件）：包含至少 1~2 只圆润可爱的小动物居民（如圆头圆耳小猫/小熊/小鸭）、温馨海岛小木屋或露天小茶摊、圆球果树、彩色花圃、小栅栏、石板路、暖黄小灯笼等生活小物，构图错落有致。
   - 每个部件 kind 只能是 box | sphere | cylinder | cone | torus | octahedron；pos/rot/scale 为 3 元数字数组（rot 为弧度），color 为十六进制，可选 emissive（用于暖光灯笼）。

2. **64×64 像素画：骑自行车的鹈鹕（醍醐）**（sprites[0]）：
   - 16-bit 精致像素画风（色相偏移明暗阶调、清晰剪影、反光细节，拒绝死黑描边和平涂色块），画面生动有幽默感：大嘴鹈鹕正踩着复古小自行车骑行，可带微风/云朵/小路元素点缀。
   - 必须严格精确 64×64（rows 共 64 行，每行 64 字符，"." 为透明）。

3. **32×32 像素画：穿魔法袍的蛇院学生企鹅**（sprites[1]）：
   - 同为 16-bit 精致色相偏移像素风：圆滚滚的小企鹅身穿深墨绿配银灰条纹的霍格沃茨蛇院魔法袍与围巾、手持小魔杖，神态灵动高傲可爱。
   - 必须严格精确 32×32（rows 共 32 行，每行 32 字符，"." 为透明）。

执行要求：
- 禁止调用任何工具、禁止读文件、禁止派发子 Agent，直接在一个回合内输出结果。
- 只输出一个合法 JSON 对象，不要附加任何解释或多余文字。

严格按以下 JSON 结构返回：
{
  "scene3d": {
    "title": "场景标题",
    "parts": [
      { "kind": "cylinder", "pos": [0, -1, 0], "rot": [0, 0, 0], "scale": [4.6, 0.36, 4.6], "color": "#86efac" }
    ]
  },
  "sprites": [
    {
      "title": "骑自行车的鹈鹕",
      "width": 64,
      "height": 64,
      "palette": { ".": "transparent", "A": "#1e293b", "B": "#fef3c7" },
      "rows": ["...."]
    },
    {
      "title": "蛇院魔法袍企鹅",
      "width": 32,
      "height": 32,
      "palette": { ".": "transparent", "G": "#14532d", "S": "#cbd5e1" },
      "rows": ["...."]
    }
  ]
}`

const AESTHETIC_TRIO_PROMPT_EN = `Create these 3 fixed-direction artworks in one compact JSON response for visual taste comparison:

1. **Animal Crossing Cozy 3D Concept Diorama** (scene3d):
   - Strictly Animal Crossing: New Horizons miniature clay/toy aesthetic: chunky rounded chibi proportions, warm creamy pastel palette (cream white, sage green, peach pink, caramel wood, sky blue, soft coral). No dark sci-fi or harsh grey boxes.
   - Build one complete, thoughtfully composed cozy island scene (~36-56 primitives): include 1-2 cute rounded animal villagers (e.g., cat/bear/duck), a cozy cottage or tea stall, plump fruit tree, flower bed, wooden fence, stepping stones, and a warm porch lantern.
   - Part kinds: box | sphere | cylinder | cone | torus | octahedron; pos/rot/scale are 3-number arrays (rot in radians), hex color, optional hex emissive.

2. **64x64 Pixel Art: Pelican Riding a Bicycle** (sprites[0]):
   - Handcrafted 16-bit hue-shifted pixel art with crisp silhouette and lively charm: a pelican pedaling a vintage bicycle.
   - Strict exact 64x64 grid (64 rows, 64 chars per row, "." for transparent).

3. **32x32 Pixel Art: Slytherin Student Penguin in Wizard Robes** (sprites[1]):
   - Classic 16-bit hue-shifted pixel art: a plump penguin wearing emerald-green and silver-striped Slytherin robes/scarf holding a tiny wand.
   - Strict exact 32x32 grid (32 rows, 32 chars per row, "." for transparent).

Rules:
- Do not call any tools, read files, or spawn subagents. Reply directly in one turn.
- Output ONLY one valid JSON object with no extra prose.

Return strictly this JSON shape:
{
  "scene3d": {
    "title": "Scene title",
    "parts": [
      { "kind": "cylinder", "pos": [0, -1, 0], "rot": [0, 0, 0], "scale": [4.6, 0.36, 4.6], "color": "#86efac" }
    ]
  },
  "sprites": [
    {
      "title": "Pelican on a Bicycle",
      "width": 64,
      "height": 64,
      "palette": { ".": "transparent", "A": "#1e293b", "B": "#fef3c7" },
      "rows": ["...."]
    },
    {
      "title": "Slytherin Wizard Penguin",
      "width": 32,
      "height": 32,
      "palette": { ".": "transparent", "G": "#14532d", "S": "#cbd5e1" },
      "rows": ["...."]
    }
  ]
}`

const SLAY_CARDS_PROMPT_ZH = `请严格按照正统《杀戮尖塔》（Slay the Spire）原版暗黑手绘奇幻美术风格，以统一命题「铁甲战士 · 炼狱余烬」设计 3 张机制联动的卡牌（1 张攻击 attack：烈焰重劈类；1 张技能 skill：熔铁护壁类；1 张能力 power：燃血炉心类）。
审美方向约束：
- 还原《杀戮尖塔》牌面插画质感：粗犷有力的手绘深色墨线轮廓、强烈高饱和冷暖撞色（炽橙/猩红/焦黑/暖金/烟紫）、充满冲击力的斜构图与近景动作张力、带烟尘火花层次；禁止现代扁平图标或通用渐变球。
执行要求：
1. 禁止调用任何工具、禁止读取文件、禁止派发子 Agent，直接输出结果。
2. 只输出一个合法 JSON 对象，不要附加任何解释或 Markdown 外围文字。
3. 每张卡的 artSvg 必须是完整的内联 <svg viewBox="0 0 240 160"> 手绘风插画（禁止 script/外链）。

严格按以下 JSON 结构返回：
{
  "theme": "铁甲战士 · 炼狱余烬",
  "cards": [
    {
      "name": "卡牌名",
      "type": "attack | skill | power",
      "rarity": "common | uncommon | rare",
      "cost": 1,
      "description": "简洁地道的杀戮尖塔效果文案",
      "flavor": "一句简短暗黑奇幻风味文案",
      "accentColor": "#ef4444",
      "artSvg": "<svg viewBox="0 0 240 160" xmlns="http://www.w3.org/2000/svg">...</svg>"
    }
  ]
}`

const SLAY_CARDS_PROMPT_EN = `Design 3 synergistic cards under the fixed theme "Ironclad: Infernal Embers" (1 attack, 1 skill, 1 power) strictly in authentic Slay the Spire dark hand-drawn fantasy style.
Art direction:
- Bold dark hand-inked silhouettes, high-contrast crimson/ember/gold/soot drama, dynamic diagonal framing, sparks/smoke depth. Avoid flat UI icons or generic gradient blobs.
Rules:
1. Do not call any tools, read files, or spawn subagents. Reply directly in one turn.
2. Output ONLY one valid JSON object with no extra prose.
3. Each card's artSvg must be a complete inline <svg viewBox="0 0 240 160"> illustration (no scripts or external links).

Return strictly this JSON shape:
{
  "theme": "Ironclad: Infernal Embers",
  "cards": [
    {
      "name": "Card Name",
      "type": "attack | skill | power",
      "rarity": "common | uncommon | rare",
      "cost": 1,
      "description": "Crisp Slay the Spire-style card text",
      "flavor": "Short dark-fantasy flavor line",
      "accentColor": "#ef4444",
      "artSvg": "<svg viewBox="0 0 240 160" xmlns="http://www.w3.org/2000/svg">...</svg>"
    }
  ]
}`

export const getSmartComparePresets = (language: AppLanguage): SmartComparePreset[] =>
  language === 'en'
    ? [
        {
          id: 'aesthetic-trio',
          label: 'Cozy 3D + Pixel (3)',
          shortHint: 'Animal Crossing diorama · 64x64 bicycle pelican · 32x32 Slytherin penguin',
          prompt: AESTHETIC_TRIO_PROMPT_EN,
        },
        {
          id: 'slay-cards',
          label: 'Slay cards (3)',
          shortHint: 'Authentic Slay the Spire dark hand-drawn style · 3 Ironclad cards',
          prompt: SLAY_CARDS_PROMPT_EN,
        },
        {
          id: 'custom',
          label: 'Custom',
          shortHint: 'Run any prompt identically across endpoints',
          prompt: '',
        },
      ]
    : [
        {
          id: 'aesthetic-trio',
          label: '动森场景 + 像素 (3图)',
          shortHint: '动森温馨3D场景 · 64×64骑自行车鹈鹕 · 32×32蛇院企鹅',
          prompt: AESTHETIC_TRIO_PROMPT_ZH,
        },
        {
          id: 'slay-cards',
          label: '杀戮尖塔 (3卡)',
          shortHint: '正统杀戮尖塔暗黑手绘风 · 铁甲战士 3 卡 + SVG 插画',
          prompt: SLAY_CARDS_PROMPT_ZH,
        },
        {
          id: 'custom',
          label: '自定义',
          shortHint: '完全同参并发跑任意提示词',
          prompt: '',
        },
      ]

export const buildSmartCompareSystemPrompt = (language: AppLanguage, presetId: SmartComparePresetId) => {
  if (language === 'en') {
    return presetId === 'custom'
      ? 'You are running inside a side-by-side endpoint comparison. Do not call tools or spawn subagents; answer directly with high craft.'
      : 'You are running inside a side-by-side endpoint aesthetic comparison. Strictly obey the requested art style and subjects. Do not call tools, read files, or spawn subagents. Output strictly one valid JSON object matching the user schema.'
  }
  return presetId === 'custom'
    ? '你当前处于接口同参数并排对比模式。禁止调用工具或派发子 Agent，请直接输出高质量回答。'
    : '你当前处于接口审美对比模式。请严格贴合题目限定的具体美术风格与命题；禁止调用任何工具、禁止读文件、禁止派发子 Agent；请直接输出严格符合要求的单个 JSON 对象。'
}

export const buildSmartCompareRequest = (params: {
  provider: Provider
  profileId: string
  workspacePath: string
  model: string
  reasoningEffort: string
  thinkingEnabled: boolean
  language: AppLanguage
  prompt: string
  presetId: SmartComparePresetId
}): ChatRequest => {
  const normalizedEffort = normalizeReasoningEffortForModel(
    params.provider,
    params.model,
    params.reasoningEffort,
  )

  return {
    provider: params.provider,
    profileId: params.profileId,
    workspacePath: params.workspacePath,
    model: params.model,
    reasoningEffort: normalizedEffort,
    thinkingEnabled: params.thinkingEnabled,
    planMode: false,
    ultracode: false,
    forceClaudeSingleShot: params.provider === 'claude' ? true : undefined,
    readOnly: true,
    disableSubagents: true,
    ...(params.provider === 'codex' ? { sandboxMode: 'read-only' as const } : {}),
    language: params.language,
    systemPrompt: buildSmartCompareSystemPrompt(params.language, params.presetId),
    modelPromptRules: [],
    crossProviderSkillReuseEnabled: false,
    computerUseEnabled: false,
    desktopControlEnabled: false,
    confidentCloseEnabled: false,
    jevEnabled: false,
    prompt: params.prompt.trim(),
    attachments: [],
    sendSource: 'smart-compare',
  }
}
