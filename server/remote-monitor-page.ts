// 手机监工页面：单文件内联 HTML/CSS/JS，零外部依赖，不进 Vite 构建管线。
// V2 起可互动：发需求 / 停止 / 新建会话 / 调模型档位，全部 POST /api/actions
// 由渲染进程复用电脑端 handler 执行；贴图先 POST /api/attachments 存进主机附件目录，再随消息带回执。
// 详情页以落库历史为准，实时流只补「历史里还没有的那一截」（见 buildDetailBlocks）。
// 所有会话文本一律走 textContent 渲染，
// 绝不 innerHTML 插值 agent 输出。页内脚本刻意避免模板字符串，绕开外层
// TS 模板的转义。
export const renderRemoteMonitorPage = () => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Chill Vibe 监工</title>
<style>
  :root {
    --bg: #0d1117; --panel: #161b22; --border: #30363d;
    --text: #e6edf3; --muted: #8b949e; --accent: #58a6ff;
    --ok: #3fb950; --run: #d29922; --err: #f85149;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { min-height: 100%; }
  body {
    background: var(--bg); color: var(--text);
    font: 15px/1.6 -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    padding-bottom: env(safe-area-inset-bottom);
  }
  header {
    position: sticky; top: 0; z-index: 10;
    display: flex; align-items: center; gap: 10px;
    padding: calc(10px + env(safe-area-inset-top)) 14px 10px;
    background: rgba(13,17,23,0.92); backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
  }
  header h1 { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; font-weight: 600; flex: 1; }
  .conn-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--err); flex: none; }
  .conn-dot.is-on { background: var(--ok); }
  .sound-btn {
    border: 1px solid var(--border); background: var(--panel); color: var(--muted);
    border-radius: 8px; padding: 5px 10px; font-size: 13px;
  }
  .sound-btn.is-on { color: var(--ok); border-color: var(--ok); }
  main { padding: 12px 12px 32px; max-width: 720px; margin: 0 auto; }
  main#detailView { padding-bottom: 150px; }
  .col-head { display: flex; align-items: center; gap: 8px; margin: 14px 4px 6px; }
  .col-title { color: var(--muted); font-size: 12px; flex: 1; }
  .col-add {
    border: 1px solid var(--border); background: var(--panel); color: var(--accent);
    border-radius: 999px; padding: 2px 10px; font-size: 12px;
  }
  .card {
    display: block; width: 100%; text-align: left;
    background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
    padding: 12px 14px; margin-bottom: 10px; color: var(--text);
  }
  .card-row { display: flex; align-items: center; gap: 8px; }
  .card-title { font-weight: 600; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { font-size: 11px; border-radius: 999px; padding: 2px 8px; border: 1px solid var(--border); color: var(--muted); flex: none; }
  .badge.is-streaming { color: var(--run); border-color: var(--run); }
  .badge.is-error { color: var(--err); border-color: var(--err); }
  .badge.is-done { color: var(--ok); border-color: var(--ok); }
  .card-meta { color: var(--muted); font-size: 12px; margin-top: 3px; }
  .card-preview { color: var(--muted); font-size: 13px; margin-top: 6px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .back-btn { flex: none; border: none; background: none; color: var(--accent); font-size: 14px; padding: 5px 0; }
  .detail-title { font-size: 17px; margin: 4px 0 8px; }
  .picker-row { display: flex; gap: 8px; margin-bottom: 12px; }
  .close-session-btn {
    flex: 0 0 auto;
    background: transparent; color: var(--muted);
    border: 1px solid var(--border); border-radius: 8px;
    padding: 7px 10px; font-size: 13px; cursor: pointer;
  }
  .close-session-btn:hover { color: var(--err); border-color: var(--err); }
  .picker-row select {
    flex: 1; min-width: 0;
    background: var(--panel); color: var(--text);
    border: 1px solid var(--border); border-radius: 8px;
    padding: 7px 8px; font-size: 13px;
  }
  .msg { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
  .msg.live { border-color: var(--run); }
  .msg.user { border-left: 3px solid var(--accent); background: rgba(88,166,255,0.07); }
  .msg.sys { color: var(--muted); font-size: 13px; }
  .history-loading { color: var(--muted); font-size: 13px; text-align: center; padding: 12px 0; }
  details.tool-group { border-left: 3px solid var(--border); background: var(--panel); border-radius: 6px; margin-bottom: 8px; }
  details.tool-group > summary { list-style: none; cursor: pointer; padding: 8px 10px; font-size: 13px; color: var(--muted); display: flex; align-items: center; gap: 8px; }
  details.tool-group > summary::-webkit-details-marker { display: none; }
  .tool-group-chevron { flex: none; font-size: 10px; transition: transform .15s; }
  details.tool-group[open] > .tool-group-chevron, details.tool-group[open] > summary .tool-group-chevron { transform: rotate(90deg); }
  .tool-group-count { flex: none; margin-left: auto; font-size: 11px; border: 1px solid var(--border); border-radius: 999px; padding: 1px 8px; }
  .tool-group-body { padding: 0 8px 8px; }
  .tool-group-body .act { margin-bottom: 6px; }
  .act { border-left: 3px solid var(--accent); background: var(--panel); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; font-size: 13px; color: var(--muted); word-break: break-word; }
  .act.edits { border-left-color: var(--ok); }
  .act.ask { border-left-color: var(--run); color: var(--text); }
  .act-line { padding: 1px 0; }
  .tool-input { font-family: ui-monospace, Consolas, monospace; font-size: 12px; padding: 1px 0; word-break: break-all; }
  .edit-file { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
  .edit-path { flex: 1; word-break: break-all; color: var(--text); }
  .lines-add { color: var(--ok); flex: none; }
  .lines-del { color: var(--err); flex: none; }
  details.patch { margin-top: 4px; }
  details.patch summary { color: var(--accent); font-size: 12px; cursor: pointer; }
  details.patch pre { overflow-x: auto; font-size: 11px; line-height: 1.45; background: #0a0d12; border-radius: 6px; padding: 8px; margin-top: 6px; }
  .empty { color: var(--muted); text-align: center; padding: 48px 0; }
  .composer {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 20;
    background: rgba(13,17,23,0.96); backdrop-filter: blur(8px);
    border-top: 1px solid var(--border);
    padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  }
  .composer-inner { max-width: 720px; margin: 0 auto; display: flex; gap: 8px; align-items: flex-end; }
  .composer textarea {
    flex: 1; min-height: 42px; max-height: 120px; resize: none;
    background: var(--panel); color: var(--text);
    border: 1px solid var(--border); border-radius: 10px;
    padding: 10px 12px; font: inherit; font-size: 14px;
  }
  .composer textarea:focus { outline: none; border-color: var(--accent); }
  .send-btn, .stop-btn {
    flex: none; border: none; border-radius: 10px;
    padding: 10px 16px; font-size: 14px; font-weight: 600;
  }
  .send-btn { background: var(--accent); color: #08131f; }
  .send-btn:disabled { opacity: 0.45; }
  .stop-btn { background: transparent; color: var(--err); border: 1px solid var(--err); }
  .jump-bottom {
    position: fixed; right: 16px; bottom: calc(96px + env(safe-area-inset-bottom)); z-index: 25;
    border: 1px solid var(--border); background: var(--panel); color: var(--accent);
    border-radius: 999px; padding: 8px 14px; font-size: 13px;
    box-shadow: 0 6px 18px rgba(0,0,0,0.45);
  }
  .notice { position: fixed; left: 50%; bottom: 88px; transform: translateX(-50%); background: var(--panel); border: 1px solid var(--ok); color: var(--text); border-radius: 10px; padding: 10px 16px; font-size: 14px; box-shadow: 0 8px 24px rgba(0,0,0,0.5); opacity: 0; pointer-events: none; transition: opacity .25s; max-width: 90vw; z-index: 30; }
  .notice.show { opacity: 1; }
  .notice.is-error { border-color: var(--err); }
  .card.is-selected { border-color: var(--accent); }
  .msg.pending { opacity: 0.6; }
  .msg-images { display: flex; flex-wrap: wrap; gap: 6px; }
  .msg-text + .msg-images { margin-top: 8px; }
  .msg-images img {
    display: block; max-width: 220px; max-height: 160px; border-radius: 8px;
    border: 1px solid var(--border); cursor: zoom-in; background: #0a0d12;
  }
  .composer-attachments { max-width: 720px; margin: 0 auto 8px; display: flex; flex-wrap: wrap; gap: 8px; }
  .composer-attachments[hidden] { display: none; }
  .attach-chip {
    position: relative; width: 56px; height: 56px; flex: none;
    border-radius: 8px; overflow: hidden; border: 1px solid var(--border); background: var(--panel);
  }
  .attach-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .attach-chip.is-uploading img { opacity: 0.4; }
  .attach-remove {
    position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0;
    border: none; border-radius: 50%; background: rgba(0,0,0,0.7); color: #fff; font-size: 12px; line-height: 18px;
  }
  .attach-btn {
    flex: none; border: 1px solid var(--border); background: var(--panel); color: var(--muted);
    border-radius: 10px; padding: 10px 12px; font-size: 14px;
  }
  .composer.is-dragover textarea { border-color: var(--accent); }
  body.has-attachments main#detailView { padding-bottom: 216px; }
  .lightbox {
    position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.88); cursor: zoom-out;
  }
  .lightbox[hidden] { display: none; }
  .lightbox img { max-width: 94vw; max-height: 94vh; }
  .revoked {
    position: fixed; inset: 0; z-index: 50;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    background: var(--bg); color: var(--text); text-align: center; padding: 24px;
  }
  .revoked[hidden] { display: none; }
  .revoked-title { font-size: 18px; font-weight: 600; }
  .revoked-body { color: var(--muted); font-size: 14px; }
  /* 宽屏且打开了会话：左边会话列表、右边对话，接近电脑端的并排体验。手机窄屏不受影响。 */
  @media (min-width: 960px) {
    body.has-detail #listView {
      display: block; position: fixed; top: 50px; bottom: 0; left: 0; width: 320px;
      max-width: none; margin: 0; padding: 4px 12px 24px; overflow-y: auto;
      border-right: 1px solid var(--border); background: var(--bg);
    }
    body.has-detail #detailView { margin: 0 0 0 320px; max-width: none; padding-left: 32px; padding-right: 32px; }
    body.has-detail #detailView > * { max-width: 860px; margin-left: auto; margin-right: auto; }
    body.has-detail .composer { left: 320px; }
    body.has-detail .composer-inner, body.has-detail .composer-attachments { max-width: 860px; }
    body.has-detail .back-btn { display: none; }
    body.has-detail .detail-title { display: none; }
  }
</style>
</head>
<body>
<header>
  <button class="back-btn" id="backBtn" type="button" hidden>‹ 返回列表</button>
  <span class="conn-dot" id="connDot"></span>
  <h1 id="headerTitle">Chill Vibe 监工</h1>
  <button class="sound-btn" id="soundBtn" type="button">🔕 提醒</button>
</header>
<main id="listView"><div class="empty">加载中…</div></main>
<main id="detailView" hidden>
  <h2 class="detail-title" id="detailTitle"></h2>
  <div class="picker-row">
    <select id="modelSelect" aria-label="模型"></select>
    <select id="effortSelect" aria-label="推理档位"></select>
    <button class="close-session-btn" id="closeSessionBtn" type="button" hidden>关闭会话</button>
  </div>
  <div id="detailBody"></div>
</main>
<div class="composer" id="composer" hidden>
  <div class="composer-attachments" id="attachRow" hidden></div>
  <div class="composer-inner">
    <button class="attach-btn" id="attachBtn" type="button" title="添加图片" aria-label="添加图片">图片</button>
    <input id="fileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
    <textarea id="promptInput" rows="1" placeholder="输入需求，可以直接粘贴图片…"></textarea>
    <button class="stop-btn" id="stopBtn" type="button" hidden>停止</button>
    <button class="send-btn" id="sendBtn" type="button">发送</button>
  </div>
</div>
<button class="jump-bottom" id="jumpBottomBtn" type="button" hidden>↓ 回到底部</button>
<div class="notice" id="notice"></div>
<div class="lightbox" id="lightbox" hidden><img id="lightboxImg" alt=""></div>
<div class="revoked" id="revokedView" hidden>
  <div class="revoked-title">链接已失效</div>
  <div class="revoked-body">主机已经收回了这条链接，需要的话请找对方重新要一条。</div>
</div>
<script>
(function () {
  'use strict'
  var token = new URLSearchParams(location.search).get('token') || ''
  var listView = document.getElementById('listView')
  var detailView = document.getElementById('detailView')
  var backBtn = document.getElementById('backBtn')
  var headerTitle = document.getElementById('headerTitle')
  var detailTitle = document.getElementById('detailTitle')
  var detailBody = document.getElementById('detailBody')
  var connDot = document.getElementById('connDot')
  var noticeEl = document.getElementById('notice')
  var soundBtn = document.getElementById('soundBtn')
  var composerEl = document.getElementById('composer')
  var promptInput = document.getElementById('promptInput')
  var sendBtn = document.getElementById('sendBtn')
  var stopBtn = document.getElementById('stopBtn')
  var closeSessionBtn = document.getElementById('closeSessionBtn')
  var modelSelect = document.getElementById('modelSelect')
  var effortSelect = document.getElementById('effortSelect')
  var jumpBottomBtn = document.getElementById('jumpBottomBtn')
  var revokedView = document.getElementById('revokedView')
  var attachRow = document.getElementById('attachRow')
  var attachBtn = document.getElementById('attachBtn')
  var fileInput = document.getElementById('fileInput')
  var lightbox = document.getElementById('lightbox')
  var lightboxImg = document.getElementById('lightboxImg')
  // 输入框里还没发出去的图：{ previewUrl, uploading, attachment }
  var pendingAttachments = []
  // cardId -> [{ content, images, baseCount }]：本页刚发出、主机那边还没回显的消息。
  var echoesByCard = new Map()
  var followUpTimers = []
  var baseTitle = document.title
  var baseHeader = headerTitle.textContent
  // 派发链接的快照才带 scope：{ kind: 'dispatch', projectName, access, closedCardIds }。手机监工没有。
  var scope = null
  var revoked = false
  var eventSource = null

  function applyScope(next) {
    scope = next || null
    if (!scope) { return }
    var nextHeader = scope.projectName + ' · 远程派发'
    if (nextHeader === baseHeader) { return }
    baseHeader = nextHeader
    baseTitle = scope.projectName + ' · Chill Vibe'
    if (doneCount === 0) { document.title = baseTitle }
    if (!selectedCardId) { headerTitle.textContent = baseHeader }
  }

  // 主机作废了链接：停掉自动重连，整页换成说明，不让人对着一个不会再动的页面干等。
  function markRevoked() {
    if (revoked) { return }
    revoked = true
    revokedView.hidden = false
    connDot.classList.remove('is-on')
    if (eventSource) { eventSource.close() }
  }

  function isNearBottom() {
    return window.innerHeight + window.scrollY >= document.body.scrollHeight - 160
  }

  // 必须在清空 detailBody 之前调用：清空瞬间页面变矮，scrollY 被浏览器
  // 钳到顶，事后再看 isNearBottom() 会恒真，输出一来就把人拉回底部。
  function captureScrollAnchor() {
    return { nearBottom: isNearBottom() }
  }

  function updateJumpBottom() {
    jumpBottomBtn.hidden = detailView.hidden || isNearBottom()
  }

  jumpBottomBtn.addEventListener('click', function () {
    window.scrollTo(0, document.body.scrollHeight)
    updateJumpBottom()
  })
  window.addEventListener('scroll', updateJumpBottom, { passive: true })
  window.addEventListener('resize', updateJumpBottom)

  // streamId -> { cardId, liveText, items, texts, acts, state }
  var streams = new Map()
  // cardId -> [streamId...]（按首次出现顺序，详情页串联渲染多轮）
  var cardStreams = new Map()
  // cardId -> { entries, itemIds: Set, textKeys: Set, loading }
  // 落库历史转录；实时流按 itemId / 文本内容与它去重。
  var historyByCard = new Map()
  var cardsById = new Map()
  var columns = []
  var selectedCardId = null
  var doneCount = 0
  var notifiedStreams = new Set()
  var audioCtx = null
  var soundEnabled = false
  var snapshotTimer = null

  soundBtn.addEventListener('click', function () {
    soundEnabled = !soundEnabled
    if (soundEnabled && !audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)() } catch (e) {}
    }
    if (audioCtx && audioCtx.state === 'suspended') { audioCtx.resume() }
    soundBtn.textContent = soundEnabled ? '🔔 提醒' : '🔕 提醒'
    soundBtn.classList.toggle('is-on', soundEnabled)
    if (soundEnabled && 'Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission() } catch (e) {}
    }
  })

  function beep() {
    if (!soundEnabled || !audioCtx) { return }
    try {
      var osc = audioCtx.createOscillator()
      var gain = audioCtx.createGain()
      osc.connect(gain); gain.connect(audioCtx.destination)
      osc.frequency.value = 880
      gain.gain.setValueAtTime(0.25, audioCtx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.6)
      osc.start(); osc.stop(audioCtx.currentTime + 0.6)
    } catch (e) {}
  }

  function showNotice(text, isError) {
    noticeEl.textContent = text
    noticeEl.classList.toggle('is-error', Boolean(isError))
    noticeEl.classList.add('show')
    setTimeout(function () { noticeEl.classList.remove('show') }, 4000)
  }

  function postAction(command, okText, onAccepted) {
    return fetch('/api/actions?token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    }).then(function (response) {
      if (response.status === 202) {
        if (okText) { showNotice(okText) }
        followUpSnapshots()
        if (onAccepted) { response.json().then(onAccepted).catch(function () {}) }
        return true
      }
      if (response.status === 401) {
        markRevoked()
      } else if (response.status === 410) {
        // 会话已被主机关掉：拉一次快照，由 loadSnapshot 统一退回列表并说明。
        loadSnapshot()
      } else if (response.status === 403) {
        showNotice('没有操作这个会话的权限', true)
      } else if (response.status === 503) {
        showNotice('电脑端窗口暂时不可用，稍后再试', true)
      } else {
        showNotice('操作失败（' + response.status + '）', true)
      }
      return false
    }).catch(function () {
      showNotice('网络错误，操作未送达', true)
      return false
    })
  }

  function notifyFinished(streamId, isError) {
    if (notifiedStreams.has(streamId)) { return }
    notifiedStreams.add(streamId)
    doneCount += 1
    document.title = (isError ? '❌ ' : '✅ ') + doneCount + ' 个跑完 · ' + baseTitle
    var info = streams.get(streamId)
    var card = info && info.cardId ? cardsById.get(info.cardId) : null
    var name = card ? card.title : '会话'
    var text = isError ? (name + ' 出错了') : (name + ' 跑完了')
    if (navigator.vibrate) { try { navigator.vibrate([200, 100, 200]) } catch (e) {} }
    beep()
    showNotice(text, isError)
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('Chill Vibe 监工', { body: text }) } catch (e) {}
    }
  }

  // origin 只有 App 自己发起的回合才带（目前只有上下文快满时的自动 /compact）。
  function getStream(streamId, cardId, origin) {
    var entry = streams.get(streamId)
    if (!entry) {
      entry = { cardId: cardId, liveText: '', items: [], texts: new Map(), acts: new Map(), state: 'streaming', endedAt: 0 }
      streams.set(streamId, entry)
      scheduleSnapshot()
    }
    if (cardId && !entry.cardId) { entry.cardId = cardId }
    if (origin && !entry.origin) { entry.origin = origin }
    if (entry.cardId) {
      var order = cardStreams.get(entry.cardId)
      if (!order) { order = []; cardStreams.set(entry.cardId, order) }
      if (order.indexOf(streamId) < 0) { order.push(streamId) }
    }
    return entry
  }

  function handleStreamEvent(payload) {
    var entry = getStream(payload.streamId, payload.cardId, payload.origin)
    // 自动压缩回合是 App 替用户跑的，紧接着就是用户真正那条消息：跟电脑端一样不响铃、
    // 不震动、不弹「跑完了」（被停也不提醒），否则一条消息要响两次。
    var silent = entry.origin === 'auto-compact'
    var kind = payload.event
    var data = payload.data || {}

    if (kind === 'delta') {
      entry.liveText += (data.content || '')
    } else if (kind === 'user_message') {
      // 每轮的用户需求（手机或电脑发的都有）：进块列表，渲染时与落库
      // 历史里的同文 user 消息去重。
      entry.items.push({ type: 'user', content: data.content || '' })
    } else if (kind === 'assistant_message') {
      if (!entry.texts.has(data.itemId)) { entry.items.push({ type: 'text', id: data.itemId }) }
      entry.texts.set(data.itemId, data.content || '')
      entry.liveText = ''
    } else if (kind === 'activity') {
      if (!entry.acts.has(data.itemId)) { entry.items.push({ type: 'act', id: data.itemId }) }
      entry.acts.set(data.itemId, data)
    } else if (kind === 'done') {
      entry.state = data && data.stopped ? 'stopped' : 'done'
      entry.endedAt = Date.now()
      if (!silent) { notifyFinished(payload.streamId, false) }
      followUpSnapshots()
    } else if (kind === 'error') {
      entry.state = 'error'
      entry.endedAt = Date.now()
      if (!silent) { notifyFinished(payload.streamId, true) }
      followUpSnapshots()
    }

    if (selectedCardId && entry.cardId === selectedCardId) { renderDetail() }
    // 宽屏双栏下列表一直在左边，打开着详情也要更新徽章。
    if (kind === 'done' || kind === 'error') { renderList() }
  }

  function streamIdsForCard(card) {
    var order = cardStreams.get(card.id)
    if (order && order.length) { return order }
    return card.streamId ? [card.streamId] : []
  }

  // 卡片最后一条流；已经结束（跑完 / 出错）的自动压缩回合不算数，退回快照里的状态，
  // 免得徽章闪一下「已完成」/「出错」——它后面紧跟着用户那条真正的消息。
  function lastStreamOfCard(card) {
    var ids = streamIdsForCard(card)
    var last = ids.length ? streams.get(ids[ids.length - 1]) : null
    if (last && last.origin === 'auto-compact' && (last.state === 'done' || last.state === 'error')) {
      return null
    }
    return last
  }

  function isCardRunning(card) {
    var last = lastStreamOfCard(card)
    if (last) { return last.state === 'streaming' }
    return card.status === 'streaming'
  }

  function statusOfCard(card) {
    var last = lastStreamOfCard(card)
    if (last) {
      if (last.state === 'streaming') { return 'streaming' }
      if (last.state === 'error') { return 'error' }
      return 'done'
    }
    return card.status
  }

  function renderList() {
    listView.textContent = ''
    var hasAny = false
    columns.forEach(function (column) {
      hasAny = true
      var head = document.createElement('div')
      head.className = 'col-head'
      var colTitle = document.createElement('span')
      colTitle.className = 'col-title'
      colTitle.textContent = column.title
      var addBtn = document.createElement('button')
      addBtn.type = 'button'
      addBtn.className = 'col-add'
      addBtn.textContent = '＋ 新会话'
      addBtn.addEventListener('click', function () {
        postAction({ type: 'add-tab', columnId: column.id }, '已创建新会话', function (payload) {
          if (payload && payload.cardId) { awaitNewCard(payload.cardId, 0) }
        })
      })
      head.appendChild(colTitle); head.appendChild(addBtn)
      listView.appendChild(head)
      column.cards.forEach(function (card) {
        cardsById.set(card.id, card)
        var btn = document.createElement('button')
        btn.type = 'button'
        btn.className = card.id === selectedCardId ? 'card is-selected' : 'card'
        var row = document.createElement('div')
        row.className = 'card-row'
        var title = document.createElement('span')
        title.className = 'card-title'
        title.textContent = card.title
        var badge = document.createElement('span')
        var status = statusOfCard(card)
        badge.className = 'badge is-' + status
        badge.textContent = status === 'streaming' ? '运行中' : status === 'error' ? '出错' : status === 'done' ? '已完成' : '空闲'
        row.appendChild(title); row.appendChild(badge)
        var meta = document.createElement('div')
        meta.className = 'card-meta'
        meta.textContent = card.provider + (card.model ? ' · ' + card.model : '')
        btn.appendChild(row); btn.appendChild(meta)
        if (card.lastMessagePreview) {
          var preview = document.createElement('div')
          preview.className = 'card-preview'
          preview.textContent = card.lastMessagePreview
          btn.appendChild(preview)
        }
        btn.addEventListener('click', function () { openDetail(card.id) })
        listView.appendChild(btn)
      })
    })
    if (!hasAny) {
      var empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = scope ? '这个项目已经不在了' : '还没有会话卡片'
      listView.appendChild(empty)
    } else if (scope && !columns.some(function (column) { return column.cards.length > 0 })) {
      var hint = document.createElement('div')
      hint.className = 'empty'
      // 会话被主机关光了：提示条几秒就收起，这里留一句常驻的，不然看着像从没开过会话。
      hint.textContent = (scope.closedCardIds || []).length
        ? '之前的会话已被主机关闭，点上面的「＋ 新会话」重新开始'
        : '还没有会话，点上面的「＋ 新会话」开始'
      listView.appendChild(hint)
    }
  }

  // 派发链接新建会话：服务端回了新卡的 id，但快照读的是电脑端落盘后的状态，会晚一小会儿。
  // 轮询到它出现就直接打开，省得对方再去列表里找。
  function awaitNewCard(cardId, attempt) {
    loadSnapshot().then(function () {
      if (revoked) { return }
      if (cardsById.has(cardId)) { openDetail(cardId); return }
      if (attempt < 20) { setTimeout(function () { awaitNewCard(cardId, attempt + 1) }, 500) }
    })
  }

  function renderPickers(card) {
    modelSelect.textContent = ''
    ;(card.modelOptions || []).forEach(function (option) {
      var el = document.createElement('option')
      el.value = option.provider + ':' + option.model
      el.dataset.provider = option.provider
      el.dataset.model = option.model
      el.textContent = option.label
      modelSelect.appendChild(el)
    })
    modelSelect.value = card.provider + ':' + (card.model || '')
    effortSelect.textContent = ''
    ;(card.reasoningOptions || []).forEach(function (option) {
      var el = document.createElement('option')
      el.value = option.value
      el.textContent = option.label
      effortSelect.appendChild(el)
    })
    if (card.reasoningEffort) { effortSelect.value = card.reasoningEffort }
  }

  modelSelect.addEventListener('change', function () {
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    var selectedOption = modelSelect.options[modelSelect.selectedIndex]
    if (!card || !selectedOption) { return }
    postAction(
      {
        type: 'set-card-model',
        cardId: card.id,
        provider: selectedOption.dataset.provider,
        model: selectedOption.dataset.model || '',
      },
      '模型已切换',
    )
  })

  effortSelect.addEventListener('change', function () {
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    if (!card || !effortSelect.value) { return }
    postAction(
      { type: 'set-card-reasoning-effort', cardId: card.id, reasoningEffort: effortSelect.value },
      '推理档位已调整',
    )
  })

  // 落库历史是详情页的底稿。silent = 已经有一份在显示，后台换新的，不闪「正在加载」也不动滚动位置。
  function loadCardHistory(cardId, silent) {
    var record = silent ? historyByCard.get(cardId) : null
    if (record && record.fetching) { return }
    if (!record) {
      record = { entries: [], loading: true, fetching: false, fetchedAt: 0, revision: undefined }
      historyByCard.set(cardId, record)
    }
    record.fetching = true
    var startedAt = Date.now()
    var card = cardsById.get(cardId)
    var revision = card ? card.revision : undefined
    fetch('/api/history?cardId=' + encodeURIComponent(cardId) + '&token=' + encodeURIComponent(token))
      .then(function (response) { return response.ok ? response.json() : null })
      .then(function (payload) {
        record.loading = false
        record.fetching = false
        if (payload && payload.messages) {
          record.entries = payload.messages
          record.fetchedAt = startedAt
          record.revision = revision
        }
        if (selectedCardId === cardId) {
          renderDetail()
          if (!silent) { window.scrollTo(0, document.body.scrollHeight) }
        }
      })
      .catch(function () {
        record.loading = false
        record.fetching = false
        if (selectedCardId === cardId) { renderDetail() }
      })
  }

  // 快照里这张卡的转录指纹变了（主机落盘了新内容）→ 后台重拉历史。
  // 症状：2026-12-01 用户——对方发完消息页面上什么都没有、也看不到历史对话。
  // 根因：历史只在点开会话那一刻拉一次；而会话正在跑时发的消息是插进当前回合 / 排队的，
  //   主机不会新开一轮，页面一条事件都收不到。
  // 不做定时轮询历史：每次都要主机整份读盘，只在「确实变了」时拉。
  function refreshHistoryIfStale() {
    if (!selectedCardId) { return }
    var card = cardsById.get(selectedCardId)
    var record = historyByCard.get(selectedCardId)
    if (!card || !record || record.fetching || card.revision === undefined) { return }
    if (card.revision !== record.revision) { loadCardHistory(selectedCardId, true) }
  }

  function openDetail(cardId) {
    selectedCardId = cardId
    var card = cardsById.get(cardId)
    detailTitle.textContent = card ? card.title : ''
    headerTitle.textContent = card ? card.title : '会话详情'
    backBtn.hidden = false
    if (card) { renderPickers(card) }
    listView.hidden = true
    detailView.hidden = false
    composerEl.hidden = false
    document.body.classList.add('has-detail')
    renderList()
    loadCardHistory(cardId)
    renderDetail()
    window.scrollTo(0, document.body.scrollHeight)
  }

  function closeDetail() {
    selectedCardId = null
    backBtn.hidden = true
    headerTitle.textContent = baseHeader
    detailView.hidden = true
    composerEl.hidden = true
    listView.hidden = false
    document.body.classList.remove('has-detail')
    renderList()
    window.scrollTo(0, 0)
    updateJumpBottom()
  }

  backBtn.addEventListener('click', closeDetail)

  function userMessageCount(cardId, content) {
    var key = content.trim()
    var record = historyByCard.get(cardId)
    var inHistory = 0
    if (record) {
      record.entries.forEach(function (entry) {
        if (entry.role === 'user' && (entry.content || '').trim() === key) { inHistory += 1 }
      })
    }
    var inStreams = 0
    ;(cardStreams.get(cardId) || []).forEach(function (id) {
      var entry = streams.get(id)
      if (!entry) { return }
      entry.items.forEach(function (item) {
        if (item.type === 'user' && (item.content || '').trim() === key) { inStreams += 1 }
      })
    })
    // 历史最终会包含流里的每一条，所以取较大者而不是相加。
    return Math.max(inHistory, inStreams)
  }

  // 还没被主机回显的本地消息：同文消息数比发出时多了，说明主机那边已经有它了。
  function pendingEchoes(cardId) {
    var list = echoesByCard.get(cardId) || []
    var alive = list.filter(function (echo) { return userMessageCount(cardId, echo.content) <= echo.baseCount })
    if (alive.length !== list.length) { echoesByCard.set(cardId, alive) }
    return alive
  }

  function renderAttachRow() {
    attachRow.textContent = ''
    pendingAttachments.forEach(function (item) {
      var chip = document.createElement('div')
      chip.className = item.uploading ? 'attach-chip is-uploading' : 'attach-chip'
      if (item.previewUrl) {
        var img = document.createElement('img')
        img.src = item.previewUrl
        img.alt = ''
        chip.appendChild(img)
      }
      var removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'attach-remove'
      removeBtn.textContent = '×'
      removeBtn.setAttribute('aria-label', '移除图片')
      removeBtn.addEventListener('click', function () { removeAttachment(item) })
      chip.appendChild(removeBtn)
      attachRow.appendChild(chip)
    })
    attachRow.hidden = pendingAttachments.length === 0
    document.body.classList.toggle('has-attachments', pendingAttachments.length > 0)
  }

  function removeAttachment(item) {
    item.removed = true
    pendingAttachments = pendingAttachments.filter(function (entry) { return entry !== item })
    renderAttachRow()
  }

  function addFiles(files) {
    Array.prototype.forEach.call(files, function (file) {
      if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].indexOf(file.type) < 0) {
        showNotice('只支持 PNG / JPG / WebP / GIF 图片', true)
        return
      }
      if (file.size > 10 * 1024 * 1024) {
        showNotice('图片不能超过 10MB', true)
        return
      }
      var item = { previewUrl: '', uploading: true, attachment: null, removed: false }
      pendingAttachments.push(item)
      renderAttachRow()
      var reader = new FileReader()
      reader.onerror = function () {
        removeAttachment(item)
        showNotice('图片读取失败', true)
      }
      reader.onload = function () {
        var dataUrl = String(reader.result || '')
        item.previewUrl = dataUrl
        renderAttachRow()
        fetch('/api/attachments?token=' + encodeURIComponent(token), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name || undefined,
            mimeType: file.type,
            dataBase64: dataUrl.slice(dataUrl.indexOf(',') + 1),
          }),
        }).then(function (response) {
          if (response.status === 401) { markRevoked(); return null }
          if (response.status !== 201) { throw new Error('upload rejected') }
          return response.json()
        }).then(function (payload) {
          if (!payload || item.removed) { return }
          item.uploading = false
          item.attachment = payload.attachment
          renderAttachRow()
        }).catch(function () {
          removeAttachment(item)
          showNotice('图片上传失败', true)
        })
      }
      reader.readAsDataURL(file)
    })
  }

  attachBtn.addEventListener('click', function () { fileInput.click() })
  fileInput.addEventListener('change', function () {
    addFiles(fileInput.files || [])
    fileInput.value = ''
  })
  // 粘贴走的是 paste 事件自带的剪贴板数据，局域网 HTTP 下也能用（受限的是异步剪贴板 API）。
  promptInput.addEventListener('paste', function (event) {
    var items = (event.clipboardData && event.clipboardData.items) || []
    var files = []
    for (var index = 0; index < items.length; index += 1) {
      if (items[index].kind === 'file') {
        var file = items[index].getAsFile()
        if (file) { files.push(file) }
      }
    }
    if (files.length) {
      event.preventDefault()
      addFiles(files)
    }
  })
  composerEl.addEventListener('dragover', function (event) {
    event.preventDefault()
    composerEl.classList.add('is-dragover')
  })
  composerEl.addEventListener('dragleave', function () { composerEl.classList.remove('is-dragover') })
  composerEl.addEventListener('drop', function (event) {
    event.preventDefault()
    composerEl.classList.remove('is-dragover')
    if (event.dataTransfer && event.dataTransfer.files) { addFiles(event.dataTransfer.files) }
  })

  function openLightbox(src) {
    lightboxImg.src = src
    lightbox.hidden = false
  }
  lightbox.addEventListener('click', function () { lightbox.hidden = true })

  function sendPrompt() {
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    var prompt = promptInput.value.trim()
    if (!card || sendBtn.disabled) { return }
    if (pendingAttachments.some(function (item) { return item.uploading })) {
      showNotice('图片还在上传，稍等一下', true)
      return
    }
    var ready = pendingAttachments.slice()
    if (!prompt && !ready.length) { return }
    var command = { type: 'send-message', cardId: card.id, prompt: prompt }
    if (ready.length) { command.attachments = ready.map(function (item) { return item.attachment }) }
    var echo = {
      content: prompt,
      images: ready.map(function (item) { return item.previewUrl }),
      baseCount: userMessageCount(card.id, prompt),
    }
    sendBtn.disabled = true
    postAction(command, '已发送').then(function (ok) {
      sendBtn.disabled = false
      if (!ok) { return }
      promptInput.value = ''
      promptInput.style.height = ''
      pendingAttachments = []
      renderAttachRow()
      // 不等主机回显：自己发的话立刻出现在对话里。
      var list = echoesByCard.get(card.id) || []
      list.push(echo)
      echoesByCard.set(card.id, list)
      if (selectedCardId === card.id) {
        renderDetail()
        window.scrollTo(0, document.body.scrollHeight)
      }
    })
  }

  sendBtn.addEventListener('click', sendPrompt)
  promptInput.addEventListener('input', function () {
    promptInput.style.height = ''
    promptInput.style.height = Math.min(promptInput.scrollHeight, 120) + 'px'
  })
  // 和电脑端一样：回车发送，Shift+回车换行。手机软键盘的回车留给换行。
  var enterSends = Boolean(window.matchMedia && window.matchMedia('(pointer: fine)').matches)
  promptInput.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !lightbox.hidden) { lightbox.hidden = true; return }
    if (!enterSends || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) { return }
    event.preventDefault()
    sendPrompt()
  })

  // 对方不用了的会话：这边关掉，主机那边对应的 tab 跟着关。
  closeSessionBtn.addEventListener('click', function () {
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    if (!card || !card.closable) { return }
    if (!window.confirm('关闭这个会话？主机那边也会一起关掉，正在跑的任务会停止。')) { return }
    postAction({ type: 'close-tab', cardId: card.id }, '会话已关闭').then(function (ok) {
      if (!ok) { return }
      echoesByCard.delete(card.id)
      cardsById.delete(card.id)
      columns.forEach(function (column) {
        column.cards = column.cards.filter(function (entry) { return entry.id !== card.id })
      })
      if (selectedCardId === card.id) { closeDetail() }
    })
  })

  stopBtn.addEventListener('click', function () {
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    if (!card) { return }
    postAction({ type: 'stop-stream', cardId: card.id }, '已请求停止')
  })

  function renderActivity(container, act) {
    var box = document.createElement('div')
    box.className = 'act' + (act.kind === 'edits' ? ' edits' : '')
    if (act.kind === 'edits' && act.files) {
      var head = document.createElement('div')
      head.textContent = '📝 改动 ' + act.files.length + ' 个文件'
      box.appendChild(head)
      act.files.forEach(function (file) {
        var rowEl = document.createElement('div')
        rowEl.className = 'edit-file'
        var pathEl = document.createElement('span')
        pathEl.className = 'edit-path'
        pathEl.textContent = file.path
        var addEl = document.createElement('span')
        addEl.className = 'lines-add'
        addEl.textContent = '+' + (file.addedLines || 0)
        var delEl = document.createElement('span')
        delEl.className = 'lines-del'
        delEl.textContent = '-' + (file.removedLines || 0)
        rowEl.appendChild(pathEl); rowEl.appendChild(addEl); rowEl.appendChild(delEl)
        box.appendChild(rowEl)
        if (file.patch) {
          var det = document.createElement('details')
          det.className = 'patch'
          var sum = document.createElement('summary')
          sum.textContent = '查看 patch'
          var pre = document.createElement('pre')
          pre.textContent = file.patch
          det.appendChild(sum); det.appendChild(pre)
          box.appendChild(det)
        }
      })
    } else if (act.kind === 'command') {
      box.textContent = '💻 ' + (act.command || '') + (act.status === 'in_progress' ? ' · 运行中' : '')
    } else if (act.kind === 'reasoning') {
      var detR = document.createElement('details')
      var sumR = document.createElement('summary')
      sumR.textContent = '🧠 思考过程'
      var preR = document.createElement('div')
      preR.style.whiteSpace = 'pre-wrap'
      preR.textContent = act.text || act.content || act.summary || ''
      detR.appendChild(sumR); detR.appendChild(preR)
      box.appendChild(detR)
    } else if (act.kind === 'tool') {
      var toolHead = document.createElement('div')
      toolHead.textContent = '🔧 ' + (act.summary || act.toolName || '工具调用')
      box.appendChild(toolHead)
      var inputKeys = act.toolInput ? Object.keys(act.toolInput) : []
      if (inputKeys.length) {
        var detT = document.createElement('details')
        detT.className = 'patch'
        var sumT = document.createElement('summary')
        sumT.textContent = (act.toolName || '工具') + ' 参数'
        detT.appendChild(sumT)
        inputKeys.forEach(function (key) {
          var rowT = document.createElement('div')
          rowT.className = 'tool-input'
          rowT.textContent = key + ': ' + act.toolInput[key]
          detT.appendChild(rowT)
        })
        box.appendChild(detT)
      }
    } else if (act.kind === 'todo') {
      var todoItems = act.items || []
      var doneItems = todoItems.filter(function (it) { return it.status === 'completed' }).length
      var todoHead = document.createElement('div')
      todoHead.textContent = '📋 任务清单 ' + doneItems + '/' + todoItems.length
      box.appendChild(todoHead)
      todoItems.forEach(function (it) {
        var rowI = document.createElement('div')
        rowI.className = 'act-line'
        var mark = it.status === 'completed' ? '✅' : it.status === 'in_progress' ? '▶️' : '⬜'
        rowI.textContent = mark + ' ' + (it.status === 'in_progress' && it.activeForm ? it.activeForm : it.content)
        box.appendChild(rowI)
      })
    } else if (act.kind === 'agents') {
      var agentHead = document.createElement('div')
      agentHead.textContent = act.view === 'status'
        ? '🤖 正在运行的子智能体'
        : '🤖 子智能体' + (act.tool ? ' · ' + act.tool : '')
      box.appendChild(agentHead)
      if (act.view === 'status' && !(act.agents || []).length) {
        var emptyAgents = document.createElement('div')
        emptyAgents.className = 'act-line'
        emptyAgents.textContent = '没有正在运行的子智能体。'
        box.appendChild(emptyAgents)
      }
      ;(act.agents || []).forEach(function (agentEntry) {
        var rowA = document.createElement('div')
        rowA.className = 'act-line'
        rowA.textContent = (agentEntry.path || agentEntry.nickname || agentEntry.role || agentEntry.threadId) + ' · ' + (agentEntry.status || '')
        box.appendChild(rowA)
        ;(agentEntry.activity || []).slice(-3).forEach(function (activityLine) {
          var activityRow = document.createElement('div')
          activityRow.className = 'act-line'
          activityRow.textContent = '  ' + activityLine
          box.appendChild(activityRow)
        })
      })
    } else if (act.kind === 'ask-user') {
      box.classList.add('ask')
      var questionList = act.questions && act.questions.length ? act.questions : [act]
      questionList.forEach(function (questionEntry) {
        var headQ = document.createElement('div')
        headQ.textContent = '❓ ' + (questionEntry.question || '等待你的输入')
        box.appendChild(headQ)
        ;(questionEntry.options || []).forEach(function (option) {
          var rowO = document.createElement('div')
          rowO.className = 'act-line'
          rowO.textContent = '· ' + option.label + (option.description ? '：' + option.description : '')
          box.appendChild(rowO)
        })
      })
    } else if (act.kind === 'compaction') {
      box.textContent = '🗜️ 上下文已压缩，会话继续'
    } else {
      box.textContent = '⚙️ ' + (act.kind || 'activity')
    }
    container.appendChild(box)
  }

  // 与电脑端一致：连续的命令/工具/改动活动折叠成一个摘要组，默认收起。
  function isGroupableAct(act) {
    return act && (act.kind === 'command' || act.kind === 'tool' || act.kind === 'edits')
  }

  function toolGroupSummary(acts) {
    var commands = 0
    var tools = 0
    var files = 0
    acts.forEach(function (act) {
      if (act.kind === 'command') { commands += 1 }
      else if (act.kind === 'tool') { tools += 1 }
      else if (act.kind === 'edits') { files += (act.files || []).length }
    })
    var parts = []
    if (commands) { parts.push('执行了 ' + commands + ' 条命令') }
    if (files) { parts.push('改动 ' + files + ' 个文件') }
    if (tools) { parts.push('调用了 ' + tools + ' 次工具') }
    return parts.join('，') || '工具活动'
  }

  // 用户手动展开的组跨重渲染记住（renderDetail 每次全量重建 DOM）。
  var expandedGroups = new Set()

  function renderToolGroup(container, groupBlocks, groupKey, forceOpen) {
    var acts = groupBlocks.map(function (block) { return block.act })
    var det = document.createElement('details')
    det.className = 'tool-group'
    var shouldOpen = forceOpen || expandedGroups.has(groupKey)
    if (shouldOpen) { det.open = true }
    if (shouldOpen && !expandedGroups.has(groupKey)) {
      // 程序性展开（流式中的最新组）触发的首次 toggle 不算用户操作。
      det.dataset.auto = '1'
    }
    det.addEventListener('toggle', function () {
      if (det.dataset.auto === '1') { delete det.dataset.auto; return }
      if (det.open) { expandedGroups.add(groupKey) } else { expandedGroups.delete(groupKey) }
    })
    var sum = document.createElement('summary')
    var chevron = document.createElement('span')
    chevron.className = 'tool-group-chevron'
    chevron.textContent = '▶'
    var text = document.createElement('span')
    text.textContent = toolGroupSummary(acts)
    var count = document.createElement('span')
    count.className = 'tool-group-count'
    count.textContent = String(acts.length)
    sum.appendChild(chevron); sum.appendChild(text); sum.appendChild(count)
    det.appendChild(sum)
    var body = document.createElement('div')
    body.className = 'tool-group-body'
    acts.forEach(function (act) { renderActivity(body, act) })
    det.appendChild(body)
    container.appendChild(det)
  }

  // 主机给每条助手消息 / 活动的落库 id 里都带着它所属回合的 streamId
  //（src/app-helpers.ts createStructuredMessageId），据此认出「历史里的这条属于哪一轮」。
  function entryBelongsToStream(entry, streamId) {
    return typeof entry.id === 'string' && entry.id.indexOf(':' + streamId + ':') >= 0
  }

  function attachmentUrls(attachments) {
    return (attachments || []).map(function (attachment) {
      return '/api/attachment?id=' + encodeURIComponent(attachment.id) + '&token=' + encodeURIComponent(token)
    })
  }

  // 落库历史 + 实时流归一成一个待渲染块列表，供统一分组。
  // 历史是底稿；一轮流只在「历史还没完整收进它」期间自己画（liveIds），期间历史里属于它的
  // 半截内容让位给流，免得同一段话出现两遍。流结束且之后拉到的历史已经有它，就完全交给历史。
  function buildDetailBlocks(history, knownStreamIds, echoes) {
    var blocks = []
    var entries = history ? history.entries : []
    var fetchedAt = history ? history.fetchedAt : 0

    var liveIds = knownStreamIds.filter(function (id) {
      var entry = streams.get(id)
      if (entry.state === 'streaming' || !history || history.loading || fetchedAt <= entry.endedAt) { return true }
      var hasOutput = Boolean(entry.liveText) || entry.items.some(function (item) { return item.type !== 'user' })
      if (hasOutput) {
        return !entries.some(function (historyEntry) { return entryBelongsToStream(historyEntry, id) })
      }
      // 只有一句用户消息、没有任何输出的回合：历史里有这句话才算交接完。
      return entry.items.some(function (item) {
        return !entries.some(function (historyEntry) {
          return historyEntry.role === 'user' && (historyEntry.content || '').trim() === (item.content || '').trim()
        })
      })
    })

    var shown = entries.filter(function (historyEntry) {
      return !liveIds.some(function (id) { return entryBelongsToStream(historyEntry, id) })
    })
    var shownItemIds = new Set()
    shown.forEach(function (historyEntry) {
      if (historyEntry.itemId) { shownItemIds.add(historyEntry.itemId) }
      if (historyEntry.activity) {
        blocks.push({ type: 'act', act: historyEntry.activity, key: historyEntry.itemId || historyEntry.id })
      } else {
        blocks.push({
          type: 'msg',
          role: historyEntry.role,
          content: historyEntry.content,
          images: attachmentUrls(historyEntry.attachments),
        })
      }
    })
    if (history && history.loading) { blocks.push({ type: 'loading' }) }

    // 历史末尾、最后一条助手输出之后的用户消息：就是还在画的这几轮的开场白（主机一发就落库了），
    // 流里的同一句不再重复。只看末尾这一段，更早的同文消息（比如又一次「继续」）不会误伤。
    var tailUsers = []
    for (var index = shown.length - 1; index >= 0; index -= 1) {
      var tail = shown[index]
      if (tail.role === 'user') { tailUsers.push((tail.content || '').trim()) }
      else if (tail.role === 'assistant' || tail.activity) { break }
    }

    liveIds.forEach(function (id) {
      var entry = streams.get(id)
      entry.items.forEach(function (item) {
        if (item.type === 'user') {
          var seenAt = tailUsers.indexOf((item.content || '').trim())
          if (seenAt >= 0) { tailUsers.splice(seenAt, 1); return }
          blocks.push({ type: 'msg', role: 'user', content: item.content })
        } else if (item.type === 'text') {
          if (shownItemIds.has(item.id)) { return }
          blocks.push({ type: 'msg', role: 'assistant', content: entry.texts.get(item.id) || '' })
        } else {
          if (shownItemIds.has(item.id)) { return }
          blocks.push({ type: 'act', act: entry.acts.get(item.id) || {}, key: id + ':' + item.id })
        }
      })
      if (entry.liveText) {
        // 回合结束后还留着的增量文本就是最终文本，不再画成「正在输出」。
        blocks.push(
          entry.state === 'streaming'
            ? { type: 'live', text: entry.liveText }
            : { type: 'msg', role: 'assistant', content: entry.liveText },
        )
      }
    })

    // 自动压缩回合跑完 / 出错不落「本轮已完成 / 出错结束」；被停照常显示「已停止」。
    var lastId = knownStreamIds.length ? knownStreamIds[knownStreamIds.length - 1] : null
    var last = lastId ? streams.get(lastId) : null
    if (last && last.state !== 'streaming' && (last.origin !== 'auto-compact' || last.state === 'stopped')) {
      blocks.push({ type: 'state', state: last.state })
    }

    echoes.forEach(function (echo) {
      blocks.push({ type: 'msg', role: 'user', content: echo.content, images: echo.images, pending: true })
    })
    return blocks
  }

  function renderBlocks(container, blocks, streamingActive) {
    var i = 0
    while (i < blocks.length) {
      var block = blocks[i]
      if (block.type === 'act' && isGroupableAct(block.act)) {
        var group = []
        var j = i
        while (j < blocks.length && blocks[j].type === 'act' && isGroupableAct(blocks[j].act)) {
          group.push(blocks[j])
          j += 1
        }
        // 流式进行中且组是最后一个块时保持展开（对齐电脑端），
        // agent 一旦继续输出别的内容就自动折叠。
        var isTrailing = j >= blocks.length
        renderToolGroup(container, group, group[0].key || 'g' + i, streamingActive && isTrailing)
        i = j
        continue
      }
      if (block.type === 'act') {
        renderActivity(container, block.act)
      } else if (block.type === 'msg') {
        var msg = document.createElement('div')
        msg.className = (block.role === 'user' ? 'msg user' : block.role === 'system' ? 'msg sys' : 'msg') +
          (block.pending ? ' pending' : '')
        if (block.images && block.images.length) {
          if (block.content) {
            var msgText = document.createElement('div')
            msgText.className = 'msg-text'
            msgText.textContent = block.content
            msg.appendChild(msgText)
          }
          var gallery = document.createElement('div')
          gallery.className = 'msg-images'
          block.images.forEach(function (src) {
            var image = document.createElement('img')
            image.src = src
            image.alt = '图片'
            image.loading = 'lazy'
            image.addEventListener('click', function () { openLightbox(src) })
            gallery.appendChild(image)
          })
          msg.appendChild(gallery)
        } else {
          msg.textContent = block.content
        }
        container.appendChild(msg)
      } else if (block.type === 'live') {
        var live = document.createElement('div')
        live.className = 'msg live'
        live.textContent = block.text
        container.appendChild(live)
      } else if (block.type === 'loading') {
        var loading = document.createElement('div')
        loading.className = 'history-loading'
        loading.textContent = '正在加载历史…'
        container.appendChild(loading)
      } else if (block.type === 'state') {
        var doneEl = document.createElement('div')
        doneEl.className = 'act'
        doneEl.textContent = block.state === 'error' ? '❌ 本轮出错结束' : block.state === 'stopped' ? '⏹ 已停止' : '✅ 本轮已完成'
        container.appendChild(doneEl)
      }
      i += 1
    }
  }

  function updateComposerState(card) {
    var running = card ? isCardRunning(card) : false
    stopBtn.hidden = !running
    // 只有经这条链接开的会话才能在这儿关；主机的会话、手机监工都不给。
    closeSessionBtn.hidden = !(card && card.closable)
  }

  function renderDetail() {
    var anchor = captureScrollAnchor()
    detailBody.textContent = ''
    var card = selectedCardId ? cardsById.get(selectedCardId) : null
    updateComposerState(card)
    var history = card ? historyByCard.get(card.id) : null
    var hasHistory = history && (history.entries.length > 0 || history.loading)
    var ids = card ? streamIdsForCard(card) : []
    var known = ids.filter(function (id) { return streams.has(id) })
    var echoes = card ? pendingEchoes(card.id) : []
    if (!card || (known.length === 0 && !hasHistory && echoes.length === 0)) {
      var emptyEl = document.createElement('div')
      emptyEl.className = 'empty'
      emptyEl.textContent = '这张卡还没有任何输出，输入需求即可开始'
      detailBody.appendChild(emptyEl)
      updateJumpBottom()
      return
    }
    var lastStream = known.length ? streams.get(known[known.length - 1]) : null
    var streamingActive = Boolean(lastStream && lastStream.state === 'streaming')
    renderBlocks(detailBody, buildDetailBlocks(history || null, known, echoes), streamingActive)
    if (anchor.nearBottom) { window.scrollTo(0, document.body.scrollHeight) }
    updateJumpBottom()
  }

  function loadSnapshot() {
    return fetch('/api/snapshot?token=' + encodeURIComponent(token))
      .then(function (response) {
        if (response.status === 401) { markRevoked(); return null }
        return response.json()
      })
      .then(function (snapshot) {
        if (!snapshot) { return }
        applyScope(snapshot.scope)
        columns = snapshot.columns || []
        // 派发范围会变（权限被收回、会话被主机关掉）：不在快照里的卡不能留在本地。
        if (scope) { cardsById.clear() }
        columns.forEach(function (column) {
          column.cards.forEach(function (card) { cardsById.set(card.id, card) })
        })
        if (!selectedCardId) { renderList() }
        else {
          var card = cardsById.get(selectedCardId)
          if (card) {
            detailTitle.textContent = card.title
            headerTitle.textContent = card.title
            renderPickers(card)
            updateComposerState(card)
            renderList()
            refreshHistoryIfStale()
          } else if (scope) {
            // 主机关掉的要说出来，不让会话凭空消失；权限被收回的照旧只退回列表。
            var closedByHost = (scope.closedCardIds || []).indexOf(selectedCardId) >= 0
            echoesByCard.delete(selectedCardId)
            closeDetail()
            if (closedByHost) { showNotice('这个会话已被主机关闭', true) }
          }
        }
      })
      .catch(function () {})
  }

  function scheduleSnapshot(delay) {
    if (snapshotTimer) { return }
    snapshotTimer = setTimeout(function () {
      snapshotTimer = null
      loadSnapshot()
    }, typeof delay === 'number' ? delay : 1200)
  }

  // 主机落盘比事件晚一拍（排队写盘）：动作 / 回合结束之后再补看两次，拿到落盘后的最终内容。
  // 有界的三次，不做常驻轮询 —— 每次快照都要主机整份读盘。
  function followUpSnapshots() {
    scheduleSnapshot()
    followUpTimers.forEach(function (timer) { clearTimeout(timer) })
    followUpTimers = [4000, 10000].map(function (delay) {
      return setTimeout(function () { if (!revoked) { loadSnapshot() } }, delay)
    })
  }

  function connect() {
    var source = new EventSource('/api/events?token=' + encodeURIComponent(token))
    eventSource = source
    source.addEventListener('stream', function (event) {
      try { handleStreamEvent(JSON.parse(event.data)) } catch (e) {}
    })
    source.addEventListener('revoked', markRevoked)
    // 主机改了这条链接的权限：能看到的会话变了，重新拉一次。
    source.addEventListener('scope', function () { loadSnapshot() })
    // 主机落盘了看得见的变化（电脑端操作、插话等）：短延迟合并后重拉。
    source.addEventListener('state', function () { scheduleSnapshot(300) })
    source.onopen = function () {
      connDot.classList.add('is-on')
      // 断线期间漏掉的变化补回来；首次连上时首屏快照已经在拉了。
      if (hasConnectedOnce) { scheduleSnapshot(300) }
      hasConnectedOnce = true
    }
    source.onerror = function () {
  // 症状：2026-12-02 用户——远程网页更新不及时，有时要刷新才有最新状态。
  // 根因：只在流事件时重拉快照；电脑端只落盘不起新流的改动（新建 / 关会话、改名、插话）收不到，
  //   手机切后台 / 断网回来不补拉，连接被浏览器判死（readyState CLOSED）后也不会自己重连。
  var hasConnectedOnce = false
  var reconnectTimer = null

  function reconnectIfClosed() {
    if (revoked || !eventSource || eventSource.readyState !== 2) { return }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    connect()
  }

      connDot.classList.remove('is-on')
      // 断线可能是链接被作废而没收到通知（比如刚好掉线）：拉一次快照，401 就落到失效页。
      if (scope) { scheduleSnapshot() }
    }
  }

  loadSnapshot()
  connect()
})()
</script>
</body>
      if (source !== eventSource) { return }
</html>
`
      // 浏览器放弃自动重连（CLOSED）时自己隔几秒再连。
      if (source.readyState === 2 && !revoked && !reconnectTimer) {
        reconnectTimer = setTimeout(function () {
          reconnectTimer = null
          reconnectIfClosed()
        }, 3000)
      }
  // 手机锁屏 / 切走再回来：连接多半已被系统掐过，状态也可能过时了。
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || revoked) { return }
    reconnectIfClosed()
    scheduleSnapshot(0)
  })
  window.addEventListener('pageshow', function (event) {
    if (!event || !event.persisted || revoked) { return }
    reconnectIfClosed()
    scheduleSnapshot(0)
  })

