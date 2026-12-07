import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildProjectedMeshFaces,
  buildThreeModelTriangles,
  type SmartCompare3DPart,
} from '../src/components/smart-compare-3d.js'
import {
  extractJsonObject,
  parseAestheticTrioResult,
  parsePixelArtResult,
  parseSlayCardsResult,
  parseThreeModelsResult,
  sanitizeInlineSvg,
} from '../src/components/smart-compare-parser.js'
import {
  buildSmartCompareRequest,
  getSmartComparePresets,
} from '../src/components/smart-compare-presets.js'

test('extractJsonObject parses fenced JSON and prose-wrapped JSON while ignoring braces inside strings', () => {
  const fenced = [
    'Here is my design:',
    '```json',
    '{"theme":"Frost {Vault}","cards":[]}',
    '```',
    'Hope you like it!',
  ].join('\n')
  assert.deepEqual(extractJsonObject(fenced), { theme: 'Frost {Vault}', cards: [] })

  const bare = 'Result: {"sprites":[{"title":"Potion","width":8,"height":8}]} done.'
  assert.deepEqual(extractJsonObject(bare), {
    sprites: [{ title: 'Potion', width: 8, height: 8 }],
  })

  assert.equal(extractJsonObject('no json here'), null)
})

test('sanitizeInlineSvg preserves clean vector art and strips scripts, event handlers, foreignObject, and external hrefs', () => {
  const malicious = `
    <svg viewBox="0 0 240 160" onload="alert(1)">
      <script>window.pwn = true</script>
      <foreignObject width="100" height="100"><div>evil</div></foreignObject>
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#1a1428" />
          <stop offset="100%" stop-color="#4c1d95" />
        </linearGradient>
      </defs>
      <rect width="240" height="160" fill="url(#bg)" onclick="evil()" />
      <a href="javascript:alert(2)"><path d="M10 10 L50 50" stroke="#f59e0b" stroke-width="4" /></a>
      <image href="https://evil.example/track.png" width="10" height="10" />
    </svg>
  `
  const sanitized = sanitizeInlineSvg(malicious)
  assert.ok(sanitized, 'expected sanitized SVG to be returned')
  assert.doesNotMatch(sanitized!, /<script/i)
  assert.doesNotMatch(sanitized!, /foreignObject/i)
  assert.doesNotMatch(sanitized!, /onload|onclick/i)
  assert.doesNotMatch(sanitized!, /javascript:/i)
  assert.doesNotMatch(sanitized!, /https:\/\/evil\.example/i)
  assert.match(sanitized!, /<linearGradient/i)
  assert.match(sanitized!, /<rect\b[^>]*\/>/i)
  assert.match(sanitized!, /<path\b[^>]*\/>/i)
  assert.match(sanitized!, /viewBox="0 0 240 160"/i)
})

test('parseSlayCardsResult validates card fields and SVG art health', () => {
  const raw = JSON.stringify({
    theme: '烬火炼金',
    cards: [
      {
        name: '余烬斩',
        type: 'attack',
        rarity: 'common',
        cost: 1,
        description: '造成 8 点伤害，附加 2 层灼烧。',
        flavor: '火舌舔过铁刃。',
        artSvg: '<svg viewBox="0 0 240 160"><rect width="240" height="160" fill="#201218"/><path d="M40 130 L180 30" stroke="#fb923c" stroke-width="10"/></svg>',
      },
      {
        name: '灰盾',
        type: 'skill',
        rarity: 'uncommon',
        cost: 1,
        description: '获得 9 点格挡。',
        flavor: '热灰结壳。',
        artSvg: '<svg viewBox="0 0 240 160"><circle cx="120" cy="80" r="46" fill="#38bdf8"/></svg>',
      },
      {
        name: '炉心觉醒',
        type: 'power',
        rarity: 'rare',
        cost: 2,
        description: '每回合开始时获得 1 点能量。',
        flavor: '心跳如风箱。',
        artSvg: 'not an svg',
      },
    ],
  })

  const parsed = parseSlayCardsResult(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.data.theme, '烬火炼金')
  assert.equal(parsed.data.cards.length, 3)
  assert.equal(parsed.data.validSvgCount, 2)
  assert.equal(parsed.data.cards[0]!.type, 'attack')
  assert.equal(parsed.data.cards[2]!.artSvg, null)
})

test('parsePixelArtResult checks exact target grid dimensions and computes fill coverage', () => {
  const exact8 = Array.from({ length: 8 }, () => '..AABB..')
  const wrong16 = Array.from({ length: 15 }, () => 'A'.repeat(14))
  const raw = JSON.stringify({
    theme: '地牢遗物',
    sprites: [
      {
        title: '生命药水',
        width: 8,
        height: 8,
        palette: { '.': 'transparent', A: '#ef4444', B: '#fca5a5' },
        rows: exact8,
      },
      {
        title: '畸形剑',
        width: 16,
        height: 16,
        palette: { '.': 'transparent', A: '#94a3b8' },
        rows: wrong16,
      },
    ],
  })

  const parsed = parsePixelArtResult(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.data.sprites.length, 2)
  assert.equal(parsed.data.exactMatchCount, 1)
  assert.equal(parsed.data.sprites[0]!.exactSizeMatch, true)
  assert.equal(parsed.data.sprites[0]!.actualWidth, 8)
  assert.equal(parsed.data.sprites[0]!.actualHeight, 8)
  assert.equal(parsed.data.sprites[0]!.colorCount, 2)
  assert.equal(parsed.data.sprites[1]!.exactSizeMatch, false)
  assert.equal(parsed.data.sprites[1]!.actualWidth, 14)
  assert.equal(parsed.data.sprites[1]!.actualHeight, 15)
})

test('parseThreeModelsResult parses escalating LOD tiers and projects 3D geometry cleanly', () => {
  const mkParts = (count: number): SmartCompare3DPart[] =>
    Array.from({ length: count }, (_, index) => ({
      kind: (['box', 'cylinder', 'cone', 'sphere', 'torus', 'octahedron'] as const)[index % 6]!,
      pos: [0, index * 0.4, 0],
      rot: [0, 0.2 * index, 0],
      scale: [1, 0.5, 1],
      color: '#60a5fa',
    }))

  const raw = JSON.stringify({
    subject: '奥术灯塔',
    models: [
      { tier: 'low', title: '低模', parts: mkParts(8) },
      { tier: 'mid', title: '中模', parts: mkParts(18) },
      { tier: 'high', title: '精模', parts: mkParts(32) },
    ],
  })

  const parsed = parseThreeModelsResult(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.data.models.length, 3)
  assert.equal(parsed.data.monotonicDetail, true)

  const triangles = buildThreeModelTriangles(parsed.data.models[2]!.parts)
  assert.ok(triangles.length > 100, 'expected non-trivial triangulated geometry')
  const projected = buildProjectedMeshFaces(triangles, {
    width: 240,
    height: 180,
    yaw: 0.65,
    pitch: 0.42,
  })
  assert.ok(projected.length > 0, 'expected visible depth-sorted faces')
  for (let i = 1; i < projected.length; i += 1) {
    assert.ok(
      projected[i - 1]!.depth >= projected[i]!.depth,
      'expected painter-sorted faces from farthest to nearest',
    )
  }
})

test('parseAestheticTrioResult parses a full 3D scene plus 64x64 and 32x32 pixel artworks', () => {
  const raw = JSON.stringify({
    scene3d: {
      title: '动森海岛茶摊',
      parts: [
        { kind: 'cylinder', pos: [0, -1, 0], rot: [0, 0, 0], scale: [4, 0.35, 4], color: '#86efac' },
        { kind: 'sphere', pos: [0.8, -0.4, 0.5], rot: [0, 0, 0], scale: [0.55, 0.55, 0.55], color: '#fde68a' },
      ],
    },
    sprites: [
      {
        title: '骑自行车的鹈鹕',
        width: 64,
        height: 64,
        palette: { '.': 'transparent', A: '#f59e0b' },
        rows: Array.from({ length: 64 }, () => 'A'.repeat(64)),
      },
      {
        title: '蛇院魔法袍企鹅',
        width: 32,
        height: 32,
        palette: { '.': 'transparent', G: '#14532d' },
        rows: Array.from({ length: 32 }, () => 'G'.repeat(32)),
      },
    ],
  })

  const parsed = parseAestheticTrioResult(raw)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.data.scene3d?.parts.length, 2)
  assert.equal(parsed.data.sprites.length, 2)
  assert.equal(parsed.data.sprites[0]!.exactSizeMatch, true)
  assert.equal(parsed.data.sprites[1]!.exactSizeMatch, true)
})

test('buildSmartCompareRequest creates identical parameters across profiles except profileId and enforces no-subagents', () => {
  const presets = getSmartComparePresets('zh-CN')
  assert.deepEqual(
    presets.map((preset) => preset.id),
    ['aesthetic-trio', 'slay-cards', 'custom'],
  )
  assert.match(presets[0]!.prompt, /动物森友会.*小动物/s)
  assert.match(presets[0]!.prompt, /64×64.*鹈鹕/s)
  assert.match(presets[0]!.prompt, /32×32.*蛇院.*企鹅/s)
  assert.match(presets[1]!.prompt, /杀戮尖塔.*暗黑手绘/s)

  const reqA = buildSmartCompareRequest({
    provider: 'claude',
    profileId: 'profile-a',
    workspacePath: '/tmp/ws',
    model: 'claude-opus-5',
    reasoningEffort: 'high',
    thinkingEnabled: true,
    language: 'zh-CN',
    prompt: presets[0]!.prompt,
    presetId: 'aesthetic-trio',
  })
  const reqB = buildSmartCompareRequest({
    provider: 'claude',
    profileId: 'profile-b',
    workspacePath: '/tmp/ws',
    model: 'claude-opus-5',
    reasoningEffort: 'high',
    thinkingEnabled: true,
    language: 'zh-CN',
    prompt: presets[0]!.prompt,
    presetId: 'aesthetic-trio',
  })

  assert.equal(reqA.profileId, 'profile-a')
  assert.equal(reqB.profileId, 'profile-b')
  assert.equal(reqA.disableSubagents, true)
  assert.equal(reqA.readOnly, true)
  assert.equal(reqA.forceClaudeSingleShot, true)
  assert.equal(reqA.ultracode, false)
  assert.equal(reqA.crossProviderSkillReuseEnabled, false)
  assert.deepEqual({ ...reqA, profileId: 'same' }, { ...reqB, profileId: 'same' })
})
