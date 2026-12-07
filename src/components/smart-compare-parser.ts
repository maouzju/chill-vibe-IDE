import type { SmartCompare3DKind, SmartCompare3DPart, Vec3 } from './smart-compare-3d'

export type SlayCardType = 'attack' | 'skill' | 'power'
export type SlayCardRarity = 'common' | 'uncommon' | 'rare'

export type ParsedSlayCard = {
  name: string
  type: SlayCardType
  rarity: SlayCardRarity
  cost: string
  description: string
  flavor: string
  artSvg: string | null
  accentColor: string
}

export type ParsedSlayCardsResult = {
  theme: string
  cards: ParsedSlayCard[]
  validSvgCount: number
}

export type ParsedPixelSprite = {
  title: string
  targetWidth: number
  targetHeight: number
  actualWidth: number
  actualHeight: number
  exactSizeMatch: boolean
  palette: Record<string, string>
  rows: string[]
  colorCount: number
  fillRatio: number
  notes: string
}

export type ParsedPixelArtResult = {
  theme: string
  sprites: ParsedPixelSprite[]
  exactMatchCount: number
}

export type ThreeModelTier = 'low' | 'mid' | 'high'

export type ParsedThreeModel = {
  tier: ThreeModelTier
  title: string
  notes: string
  parts: SmartCompare3DPart[]
}

export type ParsedThreeModelsResult = {
  subject: string
  models: ParsedThreeModel[]
  monotonicDetail: boolean
}

export type ParsedScene3D = {
  title: string
  parts: SmartCompare3DPart[]
}

export type ParsedAestheticTrioResult = {
  scene3d: ParsedScene3D | null
  sprites: ParsedPixelSprite[]
}

export type ParseOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; error: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value.trim() : fallback

export const extractJsonObject = (rawText: string): Record<string, unknown> | null => {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return null
  }

  // Fast path: fenced json block
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  for (const match of fenceMatches) {
    const candidate = match[1]?.trim()
    if (!candidate) continue
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (isRecord(parsed)) {
        return parsed
      }
    } catch {
      // Fall through to balanced scan
    }
  }

  // Balanced top-level object scan (string- and escape-aware)
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === String.fromCharCode(92)) {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) {
        start = i
      }
      depth += 1
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1
        if (depth === 0 && start !== -1) {
          const candidate = trimmed.slice(start, i + 1)
          try {
            const parsed = JSON.parse(candidate) as unknown
            if (isRecord(parsed)) {
              return parsed
            }
          } catch {
            // Keep scanning for another valid top-level object
          }
          start = -1
        }
      }
    }
  }

  return null
}

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'path',
  'circle',
  'ellipse',
  'rect',
  'polygon',
  'polyline',
  'line',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'filter',
  'fegaussianblur',
  'fedropshadow',
  'feoffset',
  'feblend',
  'fecolormatrix',
  'text',
  'tspan',
  'title',
])

const ALLOWED_SVG_ATTRS = new Set([
  'viewbox',
  'width',
  'height',
  'xmlns',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'transform',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'fx',
  'fy',
  'points',
  'id',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'clip-path',
  'mask',
  'filter',
  'stddeviation',
  'dx',
  'dy',
  'flood-color',
  'flood-opacity',
  'in',
  'in2',
  'mode',
  'result',
  'values',
  'type',
  'font-size',
  'font-weight',
  'font-family',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'preserveaspectratio',
])

const isSafeSvgAttrValue = (attrName: string, value: string): boolean => {
  const normalized = value.trim().toLowerCase()
  if (normalized.includes('javascript:') || normalized.includes('vbscript:') || normalized.includes('expression(')) {
    return false
  }
  if (attrName === 'href' || attrName === 'xlink:href') {
    return /^#[a-z0-9_-]+$/i.test(value.trim())
  }
  if (normalized.includes('url(')) {
    // Only allow internal fragment references like url(#grad1)
    const urls = [...value.matchAll(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi)]
    return urls.every((match) => match[2]?.trim().startsWith('#'))
  }
  return true
}

export const sanitizeInlineSvg = (rawSvg: string): string | null => {
  const trimmed = rawSvg.trim()
  const svgMatch = trimmed.match(/<svg\b[\s\S]*<\/svg>/i)
  if (!svgMatch) {
    return null
  }

  let body = svgMatch[0]
  // Remove dangerous container blocks completely before tag filtering
  body = body.replace(/<(script|foreignobject|iframe|object|embed|style|audio|video)\b[\s\S]*?<\/\1>/gi, '')
  body = body.replace(/<(script|foreignobject|iframe|object|embed|style|image)\b[^>]*\/?>/gi, '')
  body = body.replace(/<!--[\s\S]*?-->/g, '')

  // Filter tags and attributes strictly by whitelist.
  // Match self-closing slash separately so rawAttrs does not greedily swallow `/`.
  body = body.replace(
    /<(\/?)([a-zA-Z][\w:-]*)(\s[^<>]*?)?(\s*\/)?>/g,
    (_full, closingSlash: string, rawTag: string, rawAttrs = '', selfClose = '') => {
      const tagLower = rawTag.toLowerCase()
      const isClosing = closingSlash === '/'
      if (!ALLOWED_SVG_TAGS.has(tagLower)) {
        return ''
      }
      if (isClosing) {
        return `</${rawTag}>`
      }

      const safeAttrs: string[] = []
      let hasViewBox = false
      const attrPattern = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      let match: RegExpExecArray | null
      while ((match = attrPattern.exec(rawAttrs)) !== null) {
        const attrName = match[1]!
        const attrLower = attrName.toLowerCase()
        const attrValue = match[2] ?? match[3] ?? ''
        if (attrLower.startsWith('on')) {
          continue
        }
        if (!ALLOWED_SVG_ATTRS.has(attrLower)) {
          continue
        }
        if (!isSafeSvgAttrValue(attrLower, attrValue)) {
          continue
        }
        if (attrLower === 'viewbox') {
          hasViewBox = true
        }
        const escaped = attrValue.replace(/"/g, '&quot;')
        safeAttrs.push(`${attrName}="${escaped}"`)
      }

      if (tagLower === 'svg') {
        if (!hasViewBox) {
          safeAttrs.push('viewBox="0 0 240 160"')
        }
        if (!safeAttrs.some((a) => a.toLowerCase().startsWith('xmlns='))) {
          safeAttrs.push('xmlns="http://www.w3.org/2000/svg"')
        }
      }

      const isSelfClosing = selfClose.trim() === '/'
      const attrsString = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : ''
      return `<${rawTag}${attrsString}${isSelfClosing ? ' />' : '>'}`
    },
  )

  if (!/<svg\b/i.test(body) || !/<\/svg>/i.test(body)) {
    return null
  }
  return body
}

const normalizeSlayType = (value: unknown): SlayCardType => {
  const s = readString(value).toLowerCase()
  if (s === 'attack' || s.includes('攻')) return 'attack'
  if (s === 'power' || s.includes('能') || s.includes('力')) return 'power'
  return 'skill'
}

const normalizeSlayRarity = (value: unknown): SlayCardRarity => {
  const s = readString(value).toLowerCase()
  if (s === 'rare' || s.includes('罕') || s.includes('稀')) return 'rare'
  if (s === 'uncommon' || s.includes('少') || s.includes('精')) return 'uncommon'
  return 'common'
}

const normalizeHexColor = (value: unknown, fallback: string): string => {
  const s = readString(value)
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s)) {
    return s
  }
  return fallback
}

export const parseSlayCardsResult = (rawText: string): ParseOutcome<ParsedSlayCardsResult> => {
  const obj = extractJsonObject(rawText)
  if (!obj) {
    return { ok: false, error: '未找到合法 JSON 对象' }
  }
  const rawCards = Array.isArray(obj.cards) ? obj.cards : []
  if (rawCards.length === 0) {
    return { ok: false, error: 'JSON 中缺少 cards 数组' }
  }

  const cards: ParsedSlayCard[] = rawCards.slice(0, 6).map((item, idx) => {
    const rec = isRecord(item) ? item : {}
    const type = normalizeSlayType(rec.type)
    const defaultAccent = type === 'attack' ? '#ef4444' : type === 'power' ? '#a855f7' : '#38bdf8'
    const costRaw = rec.cost
    const cost =
      typeof costRaw === 'number' && Number.isFinite(costRaw)
        ? String(costRaw)
        : readString(costRaw, '1')
    const rawSvg = readString(rec.artSvg ?? rec.svg ?? rec.artworkSvg)
    return {
      name: readString(rec.name, `Card ${idx + 1}`),
      type,
      rarity: normalizeSlayRarity(rec.rarity),
      cost,
      description: readString(rec.description, ''),
      flavor: readString(rec.flavor, ''),
      artSvg: rawSvg ? sanitizeInlineSvg(rawSvg) : null,
      accentColor: normalizeHexColor(rec.accentColor ?? rec.color, defaultAccent),
    }
  })

  return {
    ok: true,
    data: {
      theme: readString(obj.theme, ''),
      cards,
      validSvgCount: cards.filter((c) => c.artSvg !== null).length,
    },
  }
}

const parseSinglePixelSprite = (item: unknown, fallbackTitle: string): ParsedPixelSprite => {
  const rec = isRecord(item) ? item : {}
  const targetWidth =
    typeof rec.width === 'number' && Number.isFinite(rec.width) && rec.width > 0
      ? Math.round(rec.width)
      : 32
  const targetHeight =
    typeof rec.height === 'number' && Number.isFinite(rec.height) && rec.height > 0
      ? Math.round(rec.height)
      : targetWidth

  const palette: Record<string, string> = {}
  if (isRecord(rec.palette)) {
    for (const [key, val] of Object.entries(rec.palette)) {
      if (!key || typeof val !== 'string') continue
      const trimmedVal = val.trim()
      if (trimmedVal.toLowerCase() === 'transparent' || trimmedVal === 'none' || trimmedVal === '') {
        palette[key[0]!] = 'transparent'
      } else if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmedVal)) {
        palette[key[0]!] = trimmedVal
      }
    }
  }

  const rows = Array.isArray(rec.rows)
    ? rec.rows
        .filter((row): row is string => typeof row === 'string')
        .map((row) => (row.endsWith(String.fromCharCode(13)) ? row.slice(0, -1) : row))
    : []

  const actualHeight = rows.length
  const widths = rows.map((row) => [...row].length)
  const actualWidth = widths.length > 0 ? Math.max(...widths) : 0
  const allRowsMatchTargetWidth = widths.length > 0 && widths.every((w) => w === targetWidth)
  const exactSizeMatch = actualHeight === targetHeight && allRowsMatchTargetWidth

  const usedColors = new Set<string>()
  let filledPixels = 0
  let totalPixels = 0
  for (const row of rows) {
    for (const ch of [...row]) {
      totalPixels += 1
      const color = palette[ch]
      if (color && color !== 'transparent') {
        filledPixels += 1
        usedColors.add(color.toLowerCase())
      }
    }
  }

  return {
    title: readString(rec.title ?? rec.name, fallbackTitle),
    targetWidth,
    targetHeight,
    actualWidth,
    actualHeight,
    exactSizeMatch,
    palette,
    rows,
    colorCount: usedColors.size,
    fillRatio: totalPixels > 0 ? filledPixels / totalPixels : 0,
    notes: readString(rec.notes, ''),
  }
}

export const parsePixelArtResult = (rawText: string): ParseOutcome<ParsedPixelArtResult> => {
  const obj = extractJsonObject(rawText)
  if (!obj) {
    return { ok: false, error: '未找到合法 JSON 对象' }
  }
  const rawSprites = Array.isArray(obj.sprites) ? obj.sprites : []
  if (rawSprites.length === 0) {
    return { ok: false, error: 'JSON 中缺少 sprites 数组' }
  }

  const sprites: ParsedPixelSprite[] = rawSprites
    .slice(0, 6)
    .map((item, idx) => parseSinglePixelSprite(item, `Sprite ${idx + 1}`))

  return {
    ok: true,
    data: {
      theme: readString(obj.theme, ''),
      sprites,
      exactMatchCount: sprites.filter((sprite) => sprite.exactSizeMatch).length,
    },
  }
}

const VALID_3D_KINDS = new Set<SmartCompare3DKind>([
  'box',
  'sphere',
  'cylinder',
  'cone',
  'torus',
  'octahedron',
])

const readVec3 = (value: unknown, fallback: Vec3): Vec3 => {
  if (!Array.isArray(value) || value.length < 3) {
    return fallback
  }
  const x = Number(value[0])
  const y = Number(value[1])
  const z = Number(value[2])
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return fallback
  }
  return [x, y, z]
}

const normalizeTier = (value: unknown, index: number): ThreeModelTier => {
  const s = readString(value).toLowerCase()
  if (s === 'low' || s.includes('低') || s.includes('粗')) return 'low'
  if (s === 'mid' || s === 'medium' || s.includes('中')) return 'mid'
  if (s === 'high' || s.includes('高') || s.includes('精')) return 'high'
  return (['low', 'mid', 'high'] as const)[Math.min(index, 2)]!
}

const parse3DParts = (rawParts: unknown): SmartCompare3DPart[] => {
  if (!Array.isArray(rawParts)) return []
  return rawParts.slice(0, 160).map((partItem) => {
    const p = isRecord(partItem) ? partItem : {}
    const kindRaw = readString(p.kind ?? p.type, 'box').toLowerCase() as SmartCompare3DKind
    const kind: SmartCompare3DKind = VALID_3D_KINDS.has(kindRaw) ? kindRaw : 'box'
    const emissiveRaw = readString(p.emissive)
    const opacityRaw = typeof p.opacity === 'number' && Number.isFinite(p.opacity) ? p.opacity : undefined
    return {
      kind,
      pos: readVec3(p.pos ?? p.position, [0, 0, 0]),
      rot: readVec3(p.rot ?? p.rotation, [0, 0, 0]),
      scale: readVec3(p.scale ?? p.size, [1, 1, 1]),
      color: normalizeHexColor(p.color, '#94a3b8'),
      ...(emissiveRaw && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(emissiveRaw)
        ? { emissive: emissiveRaw }
        : {}),
      ...(opacityRaw !== undefined ? { opacity: Math.max(0.1, Math.min(1, opacityRaw)) } : {}),
    }
  })
}

export const parseThreeModelsResult = (rawText: string): ParseOutcome<ParsedThreeModelsResult> => {
  const obj = extractJsonObject(rawText)
  if (!obj) {
    return { ok: false, error: '未找到合法 JSON 对象' }
  }
  const rawModels = Array.isArray(obj.models) ? obj.models : []
  if (rawModels.length === 0) {
    return { ok: false, error: 'JSON 中缺少 models 数组' }
  }

  const models: ParsedThreeModel[] = rawModels.slice(0, 4).map((item, idx) => {
    const rec = isRecord(item) ? item : {}
    return {
      tier: normalizeTier(rec.tier, idx),
      title: readString(rec.title ?? rec.name, `Tier ${idx + 1}`),
      notes: readString(rec.notes, ''),
      parts: parse3DParts(rec.parts),
    }
  })

  const monotonicDetail =
    models.length >= 2 &&
    models.every((model, idx) => (idx === 0 ? model.parts.length > 0 : model.parts.length > models[idx - 1]!.parts.length))

  return {
    ok: true,
    data: {
      subject: readString(obj.subject ?? obj.theme, ''),
      models,
      monotonicDetail,
    },
  }
}

export const parseAestheticTrioResult = (rawText: string): ParseOutcome<ParsedAestheticTrioResult> => {
  const obj = extractJsonObject(rawText)
  if (!obj) {
    return { ok: false, error: '未找到合法 JSON 对象' }
  }

  const rawScene = isRecord(obj.scene3d) ? obj.scene3d : isRecord(obj.scene) ? obj.scene : null
  const sceneParts = rawScene ? parse3DParts(rawScene.parts) : []
  const scene3d: ParsedScene3D | null =
    sceneParts.length > 0
      ? {
          title: readString(rawScene?.title ?? rawScene?.name, '动森场景'),
          parts: sceneParts,
        }
      : null

  const rawSprites = Array.isArray(obj.sprites) ? obj.sprites : []
  const sprites = rawSprites
    .slice(0, 3)
    .map((item, idx) => parseSinglePixelSprite(item, idx === 0 ? '64×64 像素画' : '32×32 像素画'))

  if (!scene3d && sprites.length === 0) {
    return { ok: false, error: 'JSON 中缺少 scene3d 与 sprites' }
  }

  return {
    ok: true,
    data: {
      scene3d,
      sprites,
    },
  }
}
