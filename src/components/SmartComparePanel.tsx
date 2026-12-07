import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

import { getConfiguredModel, getPreferredReasoningEffort } from '../../shared/default-state'
import { isCodexNoneEffortUnsupportedModel, listSelectableModelCatalog } from '../../shared/models'
import {
  getReasoningOptionsForModel,
  isClaudeAlwaysThinkingModel,
  normalizeReasoningEffortForModel,
} from '../../shared/reasoning'
import {
  isCliLoginProfile,
  routingProviders,
  type AppLanguage,
  type AppSettings,
  type Provider,
  type ProviderProfile,
  type ProviderTurnUsage,
} from '../../shared/schema'
import { openChatStream, requestChat, stopChat, type ChatStreamSource } from '../api'
import { buildProjectedMeshFaces, buildThreeModelTriangles, type SmartCompare3DPart } from './smart-compare-3d'
import {
  extractJsonObject,
  parseAestheticTrioResult,
  parseSlayCardsResult,
  sanitizeInlineSvg,
  type ParsedPixelSprite,
  type ParsedScene3D,
  type ParsedSlayCard,
} from './smart-compare-parser'
import {
  buildSmartCompareRequest,
  getSmartComparePresets,
  type SmartComparePresetId,
} from './smart-compare-presets'

type SmartComparePanelProps = {
  hidden: boolean
  language: AppLanguage
  settings: AppSettings
  workspacePath: string
  onOpenProvidersTab: () => void
}

type RunStatus = 'idle' | 'streaming' | 'done' | 'error' | 'stopped'
type DetailTab = 'process' | 'raw' | 'params'

type EndpointRunState = {
  profileId: string
  profileName: string
  profileHost: string
  status: RunStatus
  streamId?: string
  startedAt: number
  firstTokenAt?: number
  finishedAt?: number
  content: string
  reasoning: string
  error: string
  usage?: ProviderTurnUsage
}

type FrozenRunConfig = {
  provider: Provider
  model: string
  reasoningEffort: string
  thinkingEnabled: boolean
  presetId: SmartComparePresetId
  prompt: string
}

const providerDisplayNames: Record<Provider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  gemini: 'Gemini',
}

const formatHostLabel = (profile: ProviderProfile, language: AppLanguage): string => {
  if (isCliLoginProfile(profile)) {
    return language === 'en' ? 'Official login' : '官方登录'
  }
  const raw = profile.baseUrl.trim()
  if (!raw) {
    return language === 'en' ? 'Default' : '默认端点'
  }
  try {
    return new URL(raw).host
  } catch {
    return raw.replace(/^https?:\/\//i, '').slice(0, 36)
  }
}

const formatSeconds = (ms: number | undefined): string => {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return '--'
  }
  return `${(ms / 1000).toFixed(1)}s`
}

const formatTokensOnly = (usage: ProviderTurnUsage | undefined): string => {
  if (!usage) return '--'
  const summed =
    (usage.inputTokens ?? 0) +
    (usage.outputTokens ?? 0) +
    (usage.cacheReadTokens ?? 0) +
    (usage.cacheCreationTokens ?? 0)
  const total = summed > 0 ? summed : usage.used
  if (total <= 0) return '--'
  return total >= 1000 ? `${(total / 1000).toFixed(1)}k tok` : `${total} tok`
}

const getBlindLabel = (index: number, language: AppLanguage): string => {
  const letter = String.fromCharCode(65 + (index % 26))
  return language === 'en' ? `Endpoint ${letter}` : `接口 ${letter}`
}

const isThinkingLockedForModel = (provider: Provider, model: string): boolean => {
  if (provider === 'gemini') return true
  if (provider === 'claude') return isClaudeAlwaysThinkingModel(model)
  return isCodexNoneEffortUnsupportedModel(model)
}

function PixelArtworkFrame({ sprite }: { sprite: ParsedPixelSprite }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const gridW = Math.max(1, sprite.actualWidth || sprite.targetWidth)
  const gridH = Math.max(1, sprite.actualHeight || sprite.targetHeight)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, gridW, gridH)
    for (let y = 0; y < sprite.rows.length; y += 1) {
      const chars = [...sprite.rows[y]!]
      for (let x = 0; x < chars.length; x += 1) {
        const color = sprite.palette[chars[x]!]
        if (color && color !== 'transparent') {
          ctx.fillStyle = color
          ctx.fillRect(x, y, 1, 1)
        }
      }
    }
  }, [gridH, gridW, sprite.palette, sprite.rows])

  const sizeText = sprite.exactSizeMatch
    ? `${sprite.targetWidth}×${sprite.targetHeight}`
    : `${sprite.actualWidth}×${sprite.actualHeight} ≠ ${sprite.targetWidth}×${sprite.targetHeight}`

  return (
    <figure className="sc-art-frame sc-art-pixel">
      <div className="sc-pixel-stage">
        <canvas
          ref={canvasRef}
          className="sc-pixel-canvas"
          width={gridW}
          height={gridH}
          aria-label={sprite.title}
        />
      </div>
      <figcaption className="sc-art-caption">
        <span className="sc-art-caption-title">{sprite.title}</span>
        <span className={`sc-art-caption-tag${sprite.exactSizeMatch ? '' : ' is-warn'}`}>
          {sizeText}
        </span>
      </figcaption>
    </figure>
  )
}

function Scene3DArtworkFrame({
  scene,
  yaw,
  pitch,
  wireframe,
  language,
  onOrbitDelta,
  onResetOrbit,
}: {
  scene: ParsedScene3D
  yaw: number
  pitch: number
  wireframe: boolean
  language: AppLanguage
  onOrbitDelta: (dx: number, dy: number) => void
  onResetOrbit: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null)

  const triangles = useMemo(
    () => buildThreeModelTriangles(scene.parts as readonly SmartCompare3DPart[]),
    [scene.parts],
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const width = canvas.width
    const height = canvas.height
    ctx.clearRect(0, 0, width, height)

    const faces = buildProjectedMeshFaces(triangles, {
      width,
      height,
      yaw,
      pitch,
    })

    for (const face of faces) {
      const [p0, p1, p2] = face.points
      ctx.save()
      ctx.globalAlpha = face.opacity
      ctx.beginPath()
      ctx.moveTo(p0[0], p0[1])
      ctx.lineTo(p1[0], p1[1])
      ctx.lineTo(p2[0], p2[1])
      ctx.closePath()
      ctx.fillStyle = face.fillStyle
      ctx.fill()
      ctx.strokeStyle = wireframe ? 'rgba(255, 255, 255, 0.55)' : face.strokeStyle
      ctx.lineWidth = wireframe ? 0.9 : 0.4
      ctx.stroke()
      ctx.restore()
    }
  }, [pitch, triangles, wireframe, yaw])

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragRef.current
    if (!active || active.pointerId !== event.pointerId) return
    const dx = event.clientX - active.lastX
    const dy = event.clientY - active.lastY
    active.lastX = event.clientX
    active.lastY = event.clientY
    onOrbitDelta(dx * 0.012, dy * 0.01)
  }

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null
    }
  }

  return (
    <figure className="sc-art-frame sc-art-3d">
      <div className="sc-3d-stage">
        <canvas
          ref={canvasRef}
          className="sc-3d-canvas"
          width={480}
          height={340}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={onResetOrbit}
          title={language === 'en' ? 'Drag to orbit · Double-click to reset' : '拖拽旋转 · 双击复位'}
        />
      </div>
      <figcaption className="sc-art-caption">
        <span className="sc-art-caption-title">{scene.title}</span>
        <span className="sc-art-caption-tag">3D</span>
      </figcaption>
    </figure>
  )
}

function SlayCardArtworkFrame({ card, language }: { card: ParsedSlayCard; language: AppLanguage }) {
  const typeLabel =
    language === 'en'
      ? card.type === 'attack'
        ? 'Attack'
        : card.type === 'power'
          ? 'Power'
          : 'Skill'
      : card.type === 'attack'
        ? '攻击'
        : card.type === 'power'
          ? '能力'
          : '技能'

  return (
    <article
      className={`sc-slay-card is-rarity-${card.rarity}`}
      style={{ '--slay-accent': card.accentColor } as React.CSSProperties}
    >
      <div className="sc-slay-head">
        <span className="sc-slay-cost">{card.cost}</span>
        <span className="sc-slay-name" title={card.name}>
          {card.name}
        </span>
        <span className="sc-slay-type">{typeLabel}</span>
      </div>
      <div className="sc-slay-art">
        {card.artSvg ? (
          <div className="sc-slay-svg" dangerouslySetInnerHTML={{ __html: card.artSvg }} />
        ) : (
          <div className="sc-art-empty">{language === 'en' ? 'No SVG' : '无插画'}</div>
        )}
      </div>
      <div className="sc-slay-body">
        <p className="sc-slay-desc">{card.description || '—'}</p>
        {card.flavor ? <p className="sc-slay-flavor">{card.flavor}</p> : null}
      </div>
    </article>
  )
}

export function SmartComparePanel({
  hidden,
  language,
  settings,
  workspacePath,
  onOpenProvidersTab,
}: SmartComparePanelProps) {
  const isEn = language === 'en'
  const presets = useMemo(() => getSmartComparePresets(language), [language])

  const initialProvider = useMemo<Provider>(() => {
    const sorted = [...routingProviders].sort(
      (a, b) =>
        (settings.providerProfiles[b]?.profiles.length ?? 0) -
        (settings.providerProfiles[a]?.profiles.length ?? 0),
    )
    return sorted[0] ?? 'claude'
  }, [settings.providerProfiles])

  const [provider, setProvider] = useState<Provider>(initialProvider)
  const profilesForProvider = useMemo(
    () => settings.providerProfiles[provider]?.profiles ?? [],
    [provider, settings.providerProfiles],
  )

  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>(() =>
    (settings.providerProfiles[initialProvider]?.profiles ?? []).slice(0, 3).map((p) => p.id),
  )

  const selectableModels = useMemo(
    () =>
      listSelectableModelCatalog({
        requestModels: settings.requestModels,
        localModelEntries: [],
      }).filter((entry) => entry.provider === provider),
    [provider, settings.requestModels],
  )

  const [model, setModel] = useState<string>(() => getConfiguredModel(settings, initialProvider))
  const [customModelMode, setCustomModelMode] = useState(false)
  const [thinkingEnabled, setThinkingEnabled] = useState(true)
  const [reasoningEffort, setReasoningEffort] = useState<string>(() =>
    getPreferredReasoningEffort(settings, initialProvider, getConfiguredModel(settings, initialProvider)),
  )
  const [presetId, setPresetId] = useState<SmartComparePresetId>('aesthetic-trio')
  const [promptDrafts, setPromptDrafts] = useState<Partial<Record<SmartComparePresetId, string>>>({})
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [blindMode, setBlindMode] = useState(false)
  const [threeOrbit, setThreeOrbit] = useState({ yaw: 0.65, pitch: 0.36 })
  const [threeWireframe, setThreeWireframe] = useState(false)

  const [runs, setRuns] = useState<EndpointRunState[]>([])
  const [frozenConfig, setFrozenConfig] = useState<FrozenRunConfig | null>(null)
  const [tickNow, setTickNow] = useState(() => Date.now())
  const [detailProfileId, setDetailProfileId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('process')

  const activeStreamsRef = useRef(new Map<string, { source: ChatStreamSource; streamId: string }>())

  const activePreset = useMemo(
    () => presets.find((p) => p.id === presetId) ?? presets[0]!,
    [presetId, presets],
  )
  const currentPrompt = promptDrafts[presetId] ?? activePreset.prompt

  const reasoningOptions = useMemo(
    () =>
      getReasoningOptionsForModel(provider, model, language).filter(
        (opt) => opt.value !== 'ultra' && opt.value !== 'ultracode',
      ),
    [language, model, provider],
  )
  const thinkingLocked = isThinkingLockedForModel(provider, model)

  const validSelectedProfileIds = useMemo(() => {
    const validIds = new Set(profilesForProvider.map((p) => p.id))
    return selectedProfileIds.filter((id) => validIds.has(id))
  }, [profilesForProvider, selectedProfileIds])

  const hasRunningStreams = useMemo(() => runs.some((r) => r.status === 'streaming'), [runs])

  useEffect(() => {
    if (!hasRunningStreams) return
    const timer = window.setInterval(() => setTickNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [hasRunningStreams])

  useEffect(() => {
    if (!detailProfileId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDetailProfileId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [detailProfileId])

  useEffect(
    () => () => {
      for (const active of activeStreamsRef.current.values()) {
        active.source.close()
        void stopChat(active.streamId, 'close-stream').catch(() => undefined)
      }
      activeStreamsRef.current.clear()
    },
    [],
  )

  const handleSelectProvider = useCallback(
    (nextProvider: Provider) => {
      setProvider(nextProvider)
      const nextProfiles = settings.providerProfiles[nextProvider]?.profiles ?? []
      setSelectedProfileIds(nextProfiles.slice(0, 3).map((p) => p.id))
      const nextModel = getConfiguredModel(settings, nextProvider)
      setModel(nextModel)
      setCustomModelMode(false)
      setThinkingEnabled(true)
      const preferred = getPreferredReasoningEffort(settings, nextProvider, nextModel)
      const safeEffort = preferred === 'ultra' || preferred === 'ultracode' ? 'high' : preferred
      setReasoningEffort(normalizeReasoningEffortForModel(nextProvider, nextModel, safeEffort))
    },
    [settings],
  )

  const handleModelChange = useCallback(
    (nextModel: string) => {
      setModel(nextModel)
      const nextNormalized = normalizeReasoningEffortForModel(provider, nextModel, reasoningEffort)
      const safeEffort = nextNormalized === 'ultra' || nextNormalized === 'ultracode' ? 'high' : nextNormalized
      setReasoningEffort(safeEffort)
      if (isThinkingLockedForModel(provider, nextModel)) {
        setThinkingEnabled(true)
      }
    },
    [provider, reasoningEffort],
  )

  const toggleProfileSelection = useCallback((profileId: string) => {
    setSelectedProfileIds((prev) =>
      prev.includes(profileId) ? prev.filter((id) => id !== profileId) : [...prev, profileId],
    )
  }, [])

  const closeSingleStream = useCallback((profileId: string, stopRemote: boolean) => {
    const active = activeStreamsRef.current.get(profileId)
    if (!active) return
    active.source.close()
    activeStreamsRef.current.delete(profileId)
    if (stopRemote) {
      void stopChat(active.streamId, 'manual').catch(() => undefined)
    }
  }, [])

  const stopAllRuns = useCallback(() => {
    for (const [profileId] of [...activeStreamsRef.current.entries()]) {
      closeSingleStream(profileId, true)
    }
    const now = Date.now()
    setRuns((prev) =>
      prev.map((item) =>
        item.status === 'streaming'
          ? { ...item, status: 'stopped', streamId: undefined, finishedAt: now }
          : item,
      ),
    )
  }, [closeSingleStream])

  const launchSingleProfile = useCallback(
    async (profile: ProviderProfile, config: FrozenRunConfig) => {
      closeSingleStream(profile.id, true)
      const startedAt = Date.now()

      const nextInitial: EndpointRunState = {
        profileId: profile.id,
        profileName: profile.name.trim() || formatHostLabel(profile, language),
        profileHost: formatHostLabel(profile, language),
        status: 'streaming',
        startedAt,
        content: '',
        reasoning: '',
        error: '',
      }

      setRuns((prev) => {
        const exists = prev.some((item) => item.profileId === profile.id)
        return exists
          ? prev.map((item) => (item.profileId === profile.id ? nextInitial : item))
          : [...prev, nextInitial]
      })

      try {
        const request = buildSmartCompareRequest({
          provider: config.provider,
          profileId: profile.id,
          workspacePath,
          model: config.model,
          reasoningEffort: config.reasoningEffort,
          thinkingEnabled: config.thinkingEnabled,
          language,
          prompt: config.prompt,
          presetId: config.presetId,
        })

        const { streamId } = await requestChat(request)

        setRuns((prev) =>
          prev.map((item) =>
            item.profileId === profile.id && item.startedAt === startedAt
              ? { ...item, streamId }
              : item,
          ),
        )

        const source = openChatStream(streamId, {
          onDelta: ({ content }) => {
            if (!content) return
            const now = Date.now()
            setRuns((prev) =>
              prev.map((item) =>
                item.profileId === profile.id && item.startedAt === startedAt
                  ? {
                      ...item,
                      firstTokenAt: item.firstTokenAt ?? now,
                      content: `${item.content}${content}`,
                    }
                  : item,
              ),
            )
          },
          onAssistantMessage: ({ content }) => {
            if (!content) return
            const now = Date.now()
            setRuns((prev) =>
              prev.map((item) =>
                item.profileId === profile.id && item.startedAt === startedAt
                  ? {
                      ...item,
                      firstTokenAt: item.firstTokenAt ?? now,
                      content: content.length >= item.content.length ? content : item.content,
                    }
                  : item,
              ),
            )
          },
          onActivity: (activity) => {
            if (activity.kind === 'reasoning' && activity.text) {
              const now = Date.now()
              setRuns((prev) =>
                prev.map((item) =>
                  item.profileId === profile.id && item.startedAt === startedAt
                    ? {
                        ...item,
                        firstTokenAt: item.firstTokenAt ?? now,
                        reasoning: item.reasoning
                          ? `${item.reasoning}

${activity.text}`
                          : activity.text,
                      }
                    : item,
                ),
              )
            }
          },
          onDone: (payload) => {
            closeSingleStream(profile.id, false)
            const now = Date.now()
            setRuns((prev) =>
              prev.map((item) =>
                item.profileId === profile.id && item.startedAt === startedAt
                  ? {
                      ...item,
                      status: payload.stopped ? 'stopped' : 'done',
                      streamId: undefined,
                      finishedAt: now,
                      usage: payload.usage ?? item.usage,
                    }
                  : item,
              ),
            )
          },
          onError: ({ message }) => {
            closeSingleStream(profile.id, false)
            const now = Date.now()
            setRuns((prev) =>
              prev.map((item) =>
                item.profileId === profile.id && item.startedAt === startedAt
                  ? {
                      ...item,
                      status: 'error',
                      streamId: undefined,
                      finishedAt: now,
                      error: message || (isEn ? 'Request failed.' : '请求失败。'),
                    }
                  : item,
              ),
            )
          },
        })

        activeStreamsRef.current.set(profile.id, { source, streamId })
      } catch (error) {
        const now = Date.now()
        const message = error instanceof Error ? error.message : String(error)
        setRuns((prev) =>
          prev.map((item) =>
            item.profileId === profile.id && item.startedAt === startedAt
              ? {
                  ...item,
                  status: 'error',
                  streamId: undefined,
                  finishedAt: now,
                  error: message,
                }
              : item,
          ),
        )
      }
    },
    [closeSingleStream, isEn, language, workspacePath],
  )

  const startAllCompare = useCallback(() => {
    const trimmedPrompt = currentPrompt.trim()
    if (!trimmedPrompt || !workspacePath) return
    const targetProfiles = profilesForProvider.filter((p) => validSelectedProfileIds.includes(p.id))
    if (targetProfiles.length === 0) return

    for (const [profileId] of [...activeStreamsRef.current.entries()]) {
      closeSingleStream(profileId, true)
    }

    const effectiveThinking = thinkingLocked ? true : thinkingEnabled
    const safeEffort = normalizeReasoningEffortForModel(provider, model, reasoningEffort)
    const config: FrozenRunConfig = {
      provider,
      model: model.trim(),
      reasoningEffort: safeEffort === 'ultra' || safeEffort === 'ultracode' ? 'high' : safeEffort,
      thinkingEnabled: effectiveThinking,
      presetId,
      prompt: trimmedPrompt,
    }
    setFrozenConfig(config)
    setTickNow(Date.now())
    setDetailProfileId(null)
    setRuns(
      targetProfiles.map((profile) => ({
        profileId: profile.id,
        profileName: profile.name.trim() || formatHostLabel(profile, language),
        profileHost: formatHostLabel(profile, language),
        status: 'streaming',
        startedAt: Date.now(),
        content: '',
        reasoning: '',
        error: '',
      })),
    )

    void Promise.allSettled(targetProfiles.map((profile) => launchSingleProfile(profile, config)))
  }, [
    closeSingleStream,
    currentPrompt,
    language,
    launchSingleProfile,
    model,
    presetId,
    profilesForProvider,
    provider,
    reasoningEffort,
    thinkingEnabled,
    thinkingLocked,
    validSelectedProfileIds,
    workspacePath,
  ])

  const handleStopSingle = useCallback(
    (profileId: string) => {
      closeSingleStream(profileId, true)
      const now = Date.now()
      setRuns((prev) =>
        prev.map((item) =>
          item.profileId === profileId && item.status === 'streaming'
            ? { ...item, status: 'stopped', streamId: undefined, finishedAt: now }
            : item,
        ),
      )
    },
    [closeSingleStream],
  )

  const handleRerunSingle = useCallback(
    (profileId: string) => {
      const config = frozenConfig
      if (!config) return
      const target = settings.providerProfiles[config.provider]?.profiles.find((p) => p.id === profileId)
      if (!target) return
      void launchSingleProfile(target, config)
    },
    [frozenConfig, launchSingleProfile, settings.providerProfiles],
  )

  const handleOrbitDelta = useCallback((dx: number, dy: number) => {
    setThreeOrbit((prev) => ({
      yaw: prev.yaw + dx,
      pitch: Math.max(-1.25, Math.min(1.25, prev.pitch + dy)),
    }))
  }, [])

  const resetOrbit = useCallback(() => {
    setThreeOrbit({ yaw: 0.65, pitch: 0.36 })
  }, [])

  const openDetailModal = useCallback((profileId: string, preferredTab: DetailTab = 'process') => {
    setDetailProfileId(profileId)
    setDetailTab(preferredTab)
  }, [])

  const activePresetIdForResults = frozenConfig?.presetId ?? presetId
  const canStart =
    validSelectedProfileIds.length > 0 &&
    currentPrompt.trim().length > 0 &&
    Boolean(workspacePath)

  const detailRunIndex = detailProfileId ? runs.findIndex((r) => r.profileId === detailProfileId) : -1
  const detailRun = detailRunIndex >= 0 ? runs[detailRunIndex]! : null

  return (
    <div className="sc-shell" hidden={hidden}>
      <div className="sc-bar">
        <div className="sc-bar-row">
          <div className="sc-seg" role="tablist" aria-label={isEn ? 'Provider' : '服务商'}>
            {routingProviders.map((item) => {
              const count = settings.providerProfiles[item]?.profiles.length ?? 0
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={provider === item}
                  className={`sc-seg-btn${provider === item ? ' is-active' : ''}`}
                  onClick={() => handleSelectProvider(item)}
                >
                  {providerDisplayNames[item]}
                  <span className="sc-seg-count">{count}</span>
                </button>
              )
            })}
          </div>

          <span className="sc-divider" aria-hidden="true" />

          <div className="sc-profiles">
            {profilesForProvider.length === 0 ? (
              <button type="button" className="btn btn-ghost btn-xs" onClick={onOpenProvidersTab}>
                {isEn ? '+ Add endpoints' : '+ 去配置接口'}
              </button>
            ) : (
              profilesForProvider.map((profile, idx) => {
                const selected = validSelectedProfileIds.includes(profile.id)
                const label = profile.name.trim() || `${providerDisplayNames[provider]} #${idx + 1}`
                return (
                  <button
                    key={profile.id}
                    type="button"
                    aria-pressed={selected}
                    className={`sc-profile-pill${selected ? ' is-selected' : ''}`}
                    onClick={() => toggleProfileSelection(profile.id)}
                    title={formatHostLabel(profile, language)}
                  >
                    <span className="sc-profile-dot" aria-hidden="true" />
                    {label}
                  </button>
                )
              })
            )}
          </div>

          <div className="sc-bar-right">
            <label className="sc-check">
              <input
                type="checkbox"
                checked={blindMode}
                onChange={(event) => setBlindMode(event.target.checked)}
              />
              <span>{isEn ? 'Blind' : '盲测'}</span>
            </label>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setPromptExpanded((prev) => !prev)}
            >
              {isEn ? 'Prompt' : '提示词'}
            </button>
            {hasRunningStreams ? (
              <button type="button" className="btn btn-danger btn-sm" onClick={stopAllRuns}>
                {isEn ? 'Stop' : '停止'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary btn-sm sc-run-btn"
              disabled={!canStart}
              onClick={startAllCompare}
            >
              {isEn
                ? `Compare (${validSelectedProfileIds.length})`
                : `开始对比 (${validSelectedProfileIds.length})`}
            </button>
          </div>
        </div>

        <div className="sc-bar-row sc-bar-row-sub">
          <div className="sc-param-inline">
            {customModelMode ? (
              <input
                type="text"
                className="input sc-input"
                aria-label={isEn ? 'Model' : '模型'}
                value={model}
                onChange={(event) => handleModelChange(event.target.value)}
                placeholder={isEn ? 'Model ID' : '输入模型 ID'}
              />
            ) : (
              <select
                className="input sc-select"
                aria-label={isEn ? 'Model' : '模型'}
                value={selectableModels.some((m) => m.model === model) ? model : '__custom__'}
                onChange={(event) => {
                  if (event.target.value === '__custom__') {
                    setCustomModelMode(true)
                  } else {
                    handleModelChange(event.target.value)
                  }
                }}
              >
                {selectableModels.map((entry) => (
                  <option key={entry.model} value={entry.model}>
                    {entry.label}
                  </option>
                ))}
                {!selectableModels.some((m) => m.model === model) && model ? (
                  <option value={model}>{model}</option>
                ) : null}
                <option value="__custom__">{isEn ? 'Custom…' : '自定义…'}</option>
              </select>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setCustomModelMode((prev) => !prev)}
            >
              {customModelMode ? (isEn ? 'List' : '列表') : isEn ? 'Edit' : '手填'}
            </button>
          </div>

          <div className="sc-param-inline">
            {!thinkingLocked ? (
              <label className="sc-check">
                <input
                  type="checkbox"
                  checked={thinkingEnabled}
                  onChange={(event) => setThinkingEnabled(event.target.checked)}
                />
                <span>{isEn ? 'Think' : '思考'}</span>
              </label>
            ) : null}
            <select
              className="input sc-select-effort"
              aria-label={isEn ? 'Reasoning effort' : '思考档位'}
              value={reasoningEffort}
              onChange={(event) => {
                setReasoningEffort(event.target.value)
                if (!thinkingLocked && !thinkingEnabled) {
                  setThinkingEnabled(true)
                }
              }}
            >
              {reasoningOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <span className="sc-divider" aria-hidden="true" />

          <div className="sc-seg" role="radiogroup" aria-label={isEn ? 'Preset' : '评测题'}>
            {presets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={presetId === preset.id}
                className={`sc-seg-btn${presetId === preset.id ? ' is-active' : ''}`}
                onClick={() => {
                  setPresetId(preset.id)
                  if (preset.id === 'custom') {
                    setPromptExpanded(true)
                  }
                }}
                title={preset.shortHint}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="sc-bar-right">
            {runs.length > 0 && activePresetIdForResults === 'aesthetic-trio' ? (
              <>
                <button
                  type="button"
                  className={`btn btn-ghost btn-xs${threeWireframe ? ' is-active' : ''}`}
                  onClick={() => setThreeWireframe((prev) => !prev)}
                >
                  {isEn ? 'Wireframe' : '线框'}
                </button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={resetOrbit}>
                  {isEn ? 'Reset 3D' : '复位视角'}
                </button>
              </>
            ) : null}
            {runs.length > 0 && blindMode ? (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setBlindMode(false)}
              >
                {isEn ? 'Reveal' : '揭晓名称'}
              </button>
            ) : null}
          </div>
        </div>

        {promptExpanded || presetId === 'custom' ? (
          <div className="sc-prompt-drawer">
            <textarea
              className="input sc-prompt-input"
              rows={presetId === 'custom' ? 3 : 5}
              value={currentPrompt}
              onChange={(event) =>
                setPromptDrafts((prev) => ({
                  ...prev,
                  [presetId]: event.target.value,
                }))
              }
              placeholder={isEn ? 'Prompt…' : '输入提示词…'}
            />
            {promptDrafts[presetId] !== undefined && presetId !== 'custom' ? (
              <button
                type="button"
                className="btn btn-ghost btn-xs sc-prompt-reset"
                onClick={() =>
                  setPromptDrafts((prev) => {
                    const next = { ...prev }
                    delete next[presetId]
                    return next
                  })
                }
              >
                {isEn ? 'Reset' : '恢复默认'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {runs.length === 0 ? (
        <div className="sc-idle-hint">
          {activePreset.shortHint}
        </div>
      ) : (
        <div className="sc-list">
          {runs.map((run, index) => {
            const displayTitle = blindMode ? getBlindLabel(index, language) : run.profileName
            const elapsedMs =
              run.finishedAt !== undefined
                ? run.finishedAt - run.startedAt
                : run.status === 'streaming'
                  ? Math.max(0, tickNow - run.startedAt)
                  : undefined

            const trioParsed =
              activePresetIdForResults === 'aesthetic-trio' && run.content
                ? parseAestheticTrioResult(run.content)
                : null
            const slayParsed =
              activePresetIdForResults === 'slay-cards' && run.content
                ? parseSlayCardsResult(run.content)
                : null

            const customSvg =
              activePresetIdForResults === 'custom' && run.content
                ? sanitizeInlineSvg(run.content)
                : null
            const customJson =
              activePresetIdForResults === 'custom' && run.content && !customSvg
                ? extractJsonObject(run.content)
                : null

            const hasRenderableArt =
              (activePresetIdForResults === 'aesthetic-trio' && Boolean(trioParsed?.ok)) ||
              (activePresetIdForResults === 'slay-cards' && Boolean(slayParsed?.ok)) ||
              (activePresetIdForResults === 'custom' && Boolean(run.content))

            return (
              <section key={run.profileId} className="sc-row">
                <header className="sc-row-head">
                  <div className="sc-row-left">
                    <span className={`sc-state-dot is-${run.status}`} aria-hidden="true" />
                    <h4 className="sc-row-name">{displayTitle}</h4>
                    {run.status === 'streaming' ? (
                      <button
                        type="button"
                        className="sc-status-link"
                        onClick={() => openDetailModal(run.profileId, 'process')}
                      >
                        {isEn ? 'Running…' : '生成中…'}
                      </button>
                    ) : run.status === 'error' ? (
                      <button
                        type="button"
                        className="sc-status-link is-error"
                        onClick={() => openDetailModal(run.profileId, 'process')}
                      >
                        {isEn ? 'Failed · View error' : '出错 · 查看原因'}
                      </button>
                    ) : run.status === 'stopped' ? (
                      <span className="sc-status-muted">{isEn ? 'Stopped' : '已停止'}</span>
                    ) : null}
                  </div>

                  <div className="sc-row-right">
                    <span className="sc-stat">{formatSeconds(elapsedMs)}</span>
                    <span className="sc-stat">{formatTokensOnly(run.usage)}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => openDetailModal(run.profileId, run.status === 'error' ? 'process' : 'raw')}
                    >
                      {isEn ? 'Details' : '详情'}
                    </button>
                    {run.status === 'streaming' ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => handleStopSingle(run.profileId)}
                      >
                        {isEn ? 'Stop' : '停止'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => handleRerunSingle(run.profileId)}
                      >
                        {isEn ? 'Rerun' : '重跑'}
                      </button>
                    )}
                  </div>
                </header>

                {!hasRenderableArt ? (
                  <button
                    type="button"
                    className="sc-row-placeholder"
                    onClick={() => openDetailModal(run.profileId, 'process')}
                  >
                    {run.status === 'streaming'
                      ? isEn
                        ? `Generating (${run.content.length} chars) · Click to inspect live progress`
                        : `正在生成（已收 ${run.content.length} 字）· 点击查看过程`
                      : run.status === 'error'
                        ? isEn
                          ? 'Request failed · Click to inspect error details'
                          : '请求失败 · 点击查看报错详情'
                        : isEn
                          ? 'Output not parsed · Click to inspect raw response'
                          : '未能解析出图像结构 · 点击查看原始输出'}
                  </button>
                ) : activePresetIdForResults === 'aesthetic-trio' && trioParsed?.ok ? (
                  <div className="sc-gallery">
                    {trioParsed.data.scene3d ? (
                      <Scene3DArtworkFrame
                        scene={trioParsed.data.scene3d}
                        yaw={threeOrbit.yaw}
                        pitch={threeOrbit.pitch}
                        wireframe={threeWireframe}
                        language={language}
                        onOrbitDelta={handleOrbitDelta}
                        onResetOrbit={resetOrbit}
                      />
                    ) : (
                      <div className="sc-art-frame sc-art-missing">
                        {isEn ? 'Missing 3D scene' : '缺少 3D 场景'}
                      </div>
                    )}
                    {trioParsed.data.sprites.slice(0, 2).map((sprite, sIdx) => (
                      <PixelArtworkFrame key={`${sprite.title}-${sIdx}`} sprite={sprite} />
                    ))}
                  </div>
                ) : activePresetIdForResults === 'slay-cards' && slayParsed?.ok ? (
                  <div className="sc-gallery">
                    {slayParsed.data.cards.slice(0, 3).map((card, cIdx) => (
                      <SlayCardArtworkFrame
                        key={`${card.name}-${cIdx}`}
                        card={card}
                        language={language}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="sc-custom-result">
                    {customSvg ? (
                      <div className="sc-custom-svg" dangerouslySetInnerHTML={{ __html: customSvg }} />
                    ) : null}
                    <pre className="sc-pre">
                      {customJson ? JSON.stringify(customJson, null, 2) : run.content}
                    </pre>
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}

      {detailRun ? (
        <div
          className="sc-modal-backdrop"
          role="presentation"
          onClick={() => setDetailProfileId(null)}
        >
          <div
            className="sc-modal"
            role="dialog"
            aria-modal="true"
            aria-label={isEn ? 'Run details' : '运行详情'}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="sc-modal-head">
              <div className="sc-modal-title-wrap">
                <h3 className="sc-modal-title">
                  {blindMode ? getBlindLabel(detailRunIndex, language) : detailRun.profileName}
                </h3>
                {!blindMode ? (
                  <span className="sc-modal-host">{detailRun.profileHost}</span>
                ) : null}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setDetailProfileId(null)}
              >
                {isEn ? 'Close' : '关闭'}
              </button>
            </header>

            <div className="sc-modal-metrics">
              <span>
                {isEn ? 'TTFT' : '首字'}{' '}
                {formatSeconds(
                  detailRun.firstTokenAt !== undefined
                    ? detailRun.firstTokenAt - detailRun.startedAt
                    : undefined,
                )}
              </span>
              <span>
                {isEn ? 'Total' : '总耗时'}{' '}
                {formatSeconds(
                  detailRun.finishedAt !== undefined
                    ? detailRun.finishedAt - detailRun.startedAt
                    : detailRun.status === 'streaming'
                      ? Math.max(0, tickNow - detailRun.startedAt)
                      : undefined,
                )}
              </span>
              <span>{formatTokensOnly(detailRun.usage)}</span>
              {typeof detailRun.usage?.costUsd === 'number' && detailRun.usage.costUsd > 0 ? (
                <span>${detailRun.usage.costUsd.toFixed(4)}</span>
              ) : null}
            </div>

            {detailRun.error ? (
              <div className="sc-modal-error" role="alert">
                {detailRun.error}
              </div>
            ) : null}

            <div className="sc-modal-tabs">
              <button
                type="button"
                className={`sc-modal-tab${detailTab === 'process' ? ' is-active' : ''}`}
                onClick={() => setDetailTab('process')}
              >
                {isEn ? 'Process & Thinking' : '过程与思考'}
              </button>
              <button
                type="button"
                className={`sc-modal-tab${detailTab === 'raw' ? ' is-active' : ''}`}
                onClick={() => setDetailTab('raw')}
              >
                {isEn ? 'Raw output' : '原始输出'}
              </button>
              <button
                type="button"
                className={`sc-modal-tab${detailTab === 'params' ? ' is-active' : ''}`}
                onClick={() => setDetailTab('params')}
              >
                {isEn ? 'Parameters' : '运行参数'}
              </button>
            </div>

            <div className="sc-modal-body">
              {detailTab === 'process' ? (
                <pre className="sc-pre sc-modal-pre">
                  {detailRun.reasoning
                    ? detailRun.reasoning
                    : detailRun.status === 'streaming'
                      ? detailRun.content || (isEn ? 'Waiting for stream output…' : '等待模型返回中…')
                      : detailRun.error || (isEn ? 'No reasoning captured.' : '无额外思考记录。')}
                </pre>
              ) : detailTab === 'raw' ? (
                <pre className="sc-pre sc-modal-pre">
                  {detailRun.content || (isEn ? '(empty)' : '（暂无原始输出）')}
                </pre>
              ) : (
                <pre className="sc-pre sc-modal-pre">
                  {JSON.stringify(
                    {
                      provider: frozenConfig?.provider,
                      model: frozenConfig?.model,
                      thinkingEnabled: frozenConfig?.thinkingEnabled,
                      reasoningEffort: frozenConfig?.reasoningEffort,
                      disableSubagents: true,
                      readOnly: true,
                    },
                    null,
                    2,
                  )}
                </pre>
              )}
            </div>

            <footer className="sc-modal-foot">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleRerunSingle(detailRun.profileId)}
              >
                {isEn ? 'Rerun this endpoint' : '重跑此接口'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm sc-run-btn"
                onClick={() => setDetailProfileId(null)}
              >
                {isEn ? 'Done' : '完成'}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  )
}
