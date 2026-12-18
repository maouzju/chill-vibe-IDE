// 远程网页（手机监工 / 局域网派发共用）：单文件内联 HTML/CSS/JS，零外部依赖，不进 Vite 构建管线。
// 可互动：发需求 / 停止 / 新建 / 关闭会话 / 调模型档位，全部 POST /api/actions，由渲染进程复用电脑端 handler 执行；
// 贴图先 POST /api/attachments 存进主机附件目录，再随消息带回执。
// 布局（2026-12-02 起，用户要求和电脑端统一）：tab + 可任意切分的分栏。每个分栏一条 tab 栏（tab 带 ×）、
// 一块对话区、一个输入框；把 tab 拖到别的分栏边缘就切分，拖到中间 / tab 栏就并进去。布局只存在这台设备的
// localStorage 里，不回写主机。窄屏（手机）只显示一个分栏，tab 栏里列出全部会话。
// 对话区以落库历史为准，实时流只补「历史里还没有的那一截」（见 buildDetailBlocks）。
// 所有会话文本一律走 textContent 渲染，绝不 innerHTML 插值 agent 输出。
// 页内脚本刻意避免模板字符串和反斜杠，绕开外层 TS 模板的转义。
export const renderRemoteMonitorPage = () => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="color-scheme" content="dark">
<title>Chill Vibe 监工</title>
<style>
  /* 配色取自电脑端深色主题（src/index.css :root[data-theme='dark']），两边看着是同一个应用。 */
  :root {
    --page: #111620; --strip: #0c1018; --panel: rgba(28,34,46,0.96); --panel-soft: rgba(21,26,36,0.78);
    --line: rgba(226,234,255,0.1); --line-strong: rgba(226,234,255,0.18);
    --ink-1: #eef2ff; --ink-2: #ced6eb; --ink-3: #99a6c3; --ink-4: #68738b;
    --accent: #7e9df0; --accent-soft: rgba(126,157,240,0.15); --accent-line: rgba(126,157,240,0.42);
    --ok: #6fcf97; --run: #d7a276; --err: #ff826b;
    --text: var(--ink-1); --muted: var(--ink-3); --border: var(--line-strong);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    display: flex; flex-direction: column; overflow: hidden;
    background: var(--page); color: var(--text);
    font: 14px/1.6 -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  button, select, textarea { font: inherit; }
  button { cursor: pointer; }
  header {
    flex: none; display: flex; align-items: center; gap: 10px;
    padding: calc(6px + env(safe-area-inset-top)) 12px 6px;
    background: var(--strip); border-bottom: 1px solid var(--line);
  }
  header h1 { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; flex: 1; color: var(--ink-2); }
  .conn-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--err); flex: none; }
  .conn-dot.is-on { background: var(--ok); }
  .header-select {
    min-width: 0; max-width: 46vw; background: var(--panel); color: var(--ink-2);
    border: 1px solid var(--line-strong); border-radius: 8px; padding: 3px 8px; font-size: 13px;
  }
  .header-select[hidden] { display: none; }
  /* 手机上标题和工作区下拉挤不下：有下拉时标题让位（下拉本身就说明了在看哪个项目）。 */
  @media (max-width: 760px) {
    body.has-workspaces header h1 { display: none; }
    body.has-workspaces .header-select { flex: 1; max-width: none; }
  }
  .sound-btn {
    flex: none; border: 1px solid var(--line-strong); background: transparent; color: var(--muted);
    border-radius: 8px; padding: 3px 10px; font-size: 13px;
  }
  .sound-btn.is-on { color: var(--ok); border-color: var(--ok); }
  .workspace { flex: 1; min-height: 0; display: flex; padding-bottom: env(safe-area-inset-bottom); }
  .workspace > * { flex: 1 1 0px; min-width: 0; min-height: 0; }
  .split { display: flex; min-width: 0; min-height: 0; }
  .split.is-row { flex-direction: row; }
  .split.is-column { flex-direction: column; }
  .split-handle { flex: 0 0 5px; background: var(--strip); touch-action: none; }
  .split.is-row > .split-handle { cursor: col-resize; }
  .split.is-column > .split-handle { cursor: row-resize; }
  .split-handle:hover, .split-handle.is-dragging { background: var(--accent-line); }
  .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--page); }
  .tab-strip { flex: none; display: flex; align-items: stretch; height: 34px; background: var(--strip); border-bottom: 1px solid var(--line); }
  .tab-strip.is-drop-target { background: rgba(126,157,240,0.12); }
  .tab-list { flex: 1; min-width: 0; display: flex; overflow-x: auto; scrollbar-width: none; }
  .tab-list::-webkit-scrollbar { display: none; }
  .tab {
    flex: 0 1 auto; min-width: 84px; max-width: 220px; display: flex; align-items: center; gap: 7px;
    padding: 0 4px 0 12px; color: var(--ink-3); border-right: 1px solid var(--line);
    border-top: 2px solid transparent; user-select: none; -webkit-user-select: none; cursor: pointer; white-space: nowrap;
  }
  .tab:hover { color: var(--ink-2); background: rgba(126,157,240,0.06); }
  .tab.is-active { background: var(--page); color: var(--ink-1); }
  .pane.is-focused .tab.is-active { border-top-color: var(--accent); }
  .tab.is-drop-before { box-shadow: inset 2px 0 0 var(--accent); }
  .tab-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--ink-4); }
  .tab-dot.is-streaming { background: var(--run); animation: tab-pulse 1.2s ease-in-out infinite; }
  .tab-dot.is-done { background: var(--ok); }
  .tab-dot.is-error { background: var(--err); }
  @keyframes tab-pulse { 50% { opacity: 0.35; } }
  .tab-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 13px; }
  .tab-close {
    flex: none; width: 22px; height: 22px; border: none; border-radius: 5px; background: transparent;
    color: var(--ink-4); font-size: 16px; line-height: 22px; visibility: hidden;
  }
  .tab:hover .tab-close, .tab.is-active .tab-close { visibility: visible; }
  .tab-close:hover { color: var(--err); background: rgba(255,130,107,0.12); }
  .tab-close[hidden] { display: none; }
  @media (hover: none) { .tab-close { visibility: visible; } }
  .tab-add { flex: none; width: 36px; border: none; border-left: 1px solid var(--line); background: transparent; color: var(--ink-3); font-size: 18px; }
  .tab-add:hover { color: var(--accent); }
  .pane-main { flex: 1; min-height: 0; position: relative; }
  .pane-body { position: absolute; inset: 0; overflow-y: auto; padding: 12px 14px 20px; -webkit-overflow-scrolling: touch; }
  .pane-body > * { max-width: 860px; margin-left: auto; margin-right: auto; }
  body.is-dragging-tab .pane-body { pointer-events: none; }
  .drop-hint { position: absolute; pointer-events: none; background: var(--accent-soft); border: 1px solid var(--accent-line); border-radius: 6px; z-index: 5; }
  .drop-hint[hidden] { display: none; }
  .jump-bottom {
    position: absolute; right: 14px; bottom: 12px; z-index: 4;
    border: 1px solid var(--line-strong); background: var(--panel); color: var(--accent);
    border-radius: 999px; padding: 5px 12px; font-size: 12px; box-shadow: 0 6px 18px rgba(0,0,0,0.45);
  }
  .jump-bottom[hidden] { display: none; }
  .pane-composer { flex: none; padding: 6px 8px 8px; border-top: 1px solid var(--line); }
  .pane-composer[hidden] { display: none; }
  .composer-box {
    max-width: 860px; margin: 0 auto; background: var(--panel); border: 1px solid var(--line-strong);
    border-radius: 12px; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px;
  }
  .composer-box:focus-within, .pane-composer.is-dragover .composer-box { border-color: var(--accent-line); }
  .prompt-input {
    width: 100%; min-height: 36px; max-height: 160px; resize: none; border: none; outline: none;
    background: transparent; color: var(--text); padding: 4px; font-size: 14px;
  }
  .composer-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .composer-row select {
    min-width: 0; max-width: 38%; background: rgba(126,157,240,0.08); color: var(--ink-2);
    border: 1px solid var(--line); border-radius: 8px; padding: 3px 6px; font-size: 12px;
  }
  .composer-spacer { flex: 1; }
  .attach-btn, .stop-btn, .send-btn { flex: none; border-radius: 8px; padding: 4px 12px; font-size: 13px; }
  .attach-btn { border: 1px solid var(--line); background: transparent; color: var(--muted); }
  .stop-btn { background: transparent; color: var(--err); border: 1px solid var(--err); }
  .stop-btn[hidden] { display: none; }
  .send-btn { border: none; background: var(--accent); color: #0d1424; font-weight: 600; }
  .send-btn:disabled { opacity: 0.45; }
  .composer-attachments { max-width: 860px; margin: 0 auto 6px; display: flex; flex-wrap: wrap; gap: 8px; }
  .composer-attachments[hidden] { display: none; }
  .attach-chip { position: relative; width: 52px; height: 52px; flex: none; border-radius: 8px; overflow: hidden; border: 1px solid var(--line-strong); background: var(--panel); }
  .attach-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .attach-chip.is-uploading img { opacity: 0.4; }
  .attach-remove { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; padding: 0; border: none; border-radius: 50%; background: rgba(0,0,0,0.7); color: #fff; font-size: 12px; line-height: 18px; }
  /* 转录格式对齐电脑端：助手正文不套气泡、按 Markdown 渲染，只有用户消息是右对齐的浅色气泡。 */
  .msg { margin-bottom: 8px; white-space: normal; word-break: break-word; overflow-wrap: anywhere; color: var(--text); font-size: 14px; line-height: 1.55; }
  .msg p { margin: 0 0 8px; }
  .msg p:last-child { margin-bottom: 0; }
  .msg .md-h { margin: 12px 0 5px; font-weight: 600; color: var(--text); line-height: 1.35; }
  .msg .md-h1 { font-size: 17px; }
  .msg .md-h2 { font-size: 16px; }
  .msg .md-h3, .msg .md-h4, .msg .md-h5, .msg .md-h6 { font-size: 15px; }
  .msg ul, .msg ol { margin: 0 0 8px; padding-left: 1.35em; }
  .msg li { margin: 2px 0; }
  .msg pre { overflow-x: auto; background: #0a0d12; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; margin: 0 0 8px; }
  .msg pre code { background: transparent; padding: 0; white-space: pre; font-size: 12px; line-height: 1.5; }
  .msg code { font-family: ui-monospace, Consolas, monospace; background: rgba(126,157,240,0.1); border-radius: 4px; padding: 1px 4px; font-size: 12.5px; }
  .msg a { color: var(--accent); }
  .md-img-note { color: var(--ink-4); font-size: 12.5px; }
  .msg table { border-collapse: collapse; margin: 0 0 8px; font-size: 12.5px; }
  .msg th, .msg td { border: 1px solid var(--line); padding: 4px 8px; text-align: left; vertical-align: top; }
  .msg.user {
    width: max-content; max-width: 86%; margin-left: auto; padding: 7px 11px; white-space: pre-wrap;
    border-radius: 12px 12px 4px 12px; background: rgba(126,157,240,0.12); border: 1px solid var(--line-strong);
  }
  .msg.sys { color: var(--muted); font-size: 13px; white-space: pre-wrap; }
  .msg.pending { opacity: 0.6; }
  .history-loading { color: var(--muted); font-size: 13px; text-align: center; padding: 12px 0; }
  /* 工具组对齐电脑端：一条低对比度的摘要行（文字在前、箭头贴右、不显示条数），不套卡片。 */
  details.tool-group { border: none; background: transparent; margin-bottom: 2px; }
  details.tool-group > summary { list-style: none; cursor: pointer; padding: 4px 2px; font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  details.tool-group > summary::-webkit-details-marker { display: none; }
  .tool-group-title { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tool-group-chevron { flex: none; margin-left: auto; font-size: 9px; color: var(--ink-4); transition: transform .15s; }
  details.tool-group[open] > summary .tool-group-chevron { transform: rotate(90deg); }
  .tool-group-body { padding: 0 0 6px 10px; border-left: 1px solid var(--line); margin-left: 3px; }
  .tool-group-body .act { margin-bottom: 4px; }
  /* 活动行同样走紧凑低对比度样式；改动卡才保留卡片底。 */
  .act { padding: 2px 2px; margin-bottom: 6px; font-size: 12.5px; color: var(--muted); word-break: break-word; }
  .act.edits { background: var(--panel-soft); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
  .act.edits .changes-head, .act.edits > div:first-child { margin-bottom: 2px; color: var(--text); }
  .act.ask { color: var(--text); }
  .act.command .cmd-label, .act.tool .cmd-label { font-weight: 600; color: var(--ink-2); margin-right: 6px; }
  .act.command .cmd-text { font-family: ui-monospace, Consolas, monospace; color: var(--ink-3); white-space: pre-wrap; word-break: break-all; }
  .act.reasoning > summary { list-style: none; cursor: pointer; display: flex; align-items: baseline; gap: 6px; min-width: 0; }
  .act.reasoning > summary::-webkit-details-marker { display: none; }
  .reasoning-label { flex: none; color: var(--ink-4); font-size: 11px; }
  .reasoning-preview { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-4); font-size: 12px; }
  .reasoning-body { white-space: pre-wrap; color: var(--ink-3); font-size: 12.5px; padding: 6px 0 2px; }
  .ask-question { margin: 2px 0 6px; }
  .ask-options { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
  .ask-option {
    display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; text-align: left;
    min-height: 40px; padding: 8px 12px; border-radius: 8px;
    border: 1px solid var(--line-strong); background: var(--panel); color: var(--text);
  }
  .ask-option:not(:disabled):hover, .ask-option:not(:disabled):active { border-color: var(--accent-line); background: var(--accent-soft); }
  .ask-option.is-selected { border-color: var(--accent); background: var(--accent-soft); }
  .ask-option:disabled { cursor: default; }
  .ask-option:disabled:not(.is-selected) { opacity: 0.5; }
  .ask-option-label { font-weight: 600; }
  .ask-option-desc { font-size: 12px; color: var(--muted); }
  .ask-submit { border: none; border-radius: 8px; padding: 6px 14px; background: var(--accent); color: #0d1424; font-weight: 600; }
  .ask-submit:disabled { opacity: 0.45; cursor: default; }
  .act-line { padding: 1px 0; }
  .tool-input { font-family: ui-monospace, Consolas, monospace; font-size: 12px; padding: 1px 0; word-break: break-all; }
  .edit-file { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
  .edit-path { flex: 1; word-break: break-all; color: var(--text); }
  .lines-add { color: var(--ok); flex: none; }
  .lines-del { color: var(--err); flex: none; }
  details.patch { margin-top: 4px; }
  details.patch summary { color: var(--accent); font-size: 12px; cursor: pointer; }
  details.patch pre { overflow-x: auto; font-size: 11px; line-height: 1.45; background: #0a0d12; border-radius: 6px; padding: 8px; margin-top: 6px; }
  .empty { color: var(--muted); text-align: center; padding: 48px 16px; display: flex; flex-direction: column; align-items: center; gap: 14px; }
  .empty-add {
    border: 1px solid var(--accent-line); background: var(--accent-soft); color: var(--accent);
    border-radius: 999px; padding: 6px 16px; font-size: 13px;
  }
  .msg-images { display: flex; flex-wrap: wrap; gap: 6px; }
  .msg-text + .msg-images { margin-top: 8px; }
  .msg-images img {
    display: block; max-width: 220px; max-height: 160px; border-radius: 8px;
    border: 1px solid var(--line-strong); cursor: zoom-in; background: #0a0d12;
  }
  .notice { position: fixed; left: 50%; bottom: 96px; transform: translateX(-50%); background: var(--panel); border: 1px solid var(--ok); color: var(--text); border-radius: 10px; padding: 10px 16px; font-size: 14px; box-shadow: 0 8px 24px rgba(0,0,0,0.5); opacity: 0; pointer-events: none; transition: opacity .25s; max-width: 90vw; z-index: 30; }
  .notice.show { opacity: 1; }
  .notice.is-error { border-color: var(--err); }
  .lightbox {
    position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.88); cursor: zoom-out;
  }
  .lightbox[hidden] { display: none; }
  .lightbox img { max-width: 94vw; max-height: 94vh; }
  .revoked {
    position: fixed; inset: 0; z-index: 50;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    background: var(--page); color: var(--text); text-align: center; padding: 24px;
  }
  .revoked[hidden] { display: none; }
  .revoked-title { font-size: 18px; font-weight: 600; }
  .revoked-body { color: var(--muted); font-size: 14px; }
</style>
</head>
<body>
<header>
  <span class="conn-dot" id="connDot"></span>
  <h1 id="headerTitle">Chill Vibe 监工</h1>
  <select class="header-select" id="workspaceSelect" aria-label="工作区" hidden></select>
  <button class="sound-btn" id="soundBtn" type="button">🔕 提醒</button>
</header>
<main class="workspace" id="workspace"><div class="empty">加载中…</div></main>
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
  var workspaceEl = document.getElementById('workspace')
  var headerTitle = document.getElementById('headerTitle')
  var workspaceSelect = document.getElementById('workspaceSelect')
  var connDot = document.getElementById('connDot')
  var noticeEl = document.getElementById('notice')
  var soundBtn = document.getElementById('soundBtn')
  var revokedView = document.getElementById('revokedView')
  var lightbox = document.getElementById('lightbox')
  var lightboxImg = document.getElementById('lightboxImg')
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
    headerTitle.textContent = baseHeader
    baseTitle = scope.projectName + ' · Chill Vibe'
    if (doneCount === 0) { document.title = baseTitle }
  }

  // 主机作废了链接：停掉自动重连，整页换成说明，不让人对着一个不会再动的页面干等。
  function markRevoked() {
    if (revoked) { return }
    revoked = true
    revokedView.hidden = false
    connDot.classList.remove('is-on')
    if (eventSource) { eventSource.close() }
  }

  // streamId -> { cardId, items, texts, acts, state }
  var streams = new Map()
  // cardId -> [streamId...]（按首次出现顺序，对话区串联渲染多轮）
  var cardStreams = new Map()
  // cardId -> { entries, loading, fetching, fetchedAt, revision }
  // 落库历史转录；实时流按 itemId / 文本内容与它去重。
  var historyByCard = new Map()
  var cardsById = new Map()
  var columns = []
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
        // 会话已被主机关掉：拉一次快照，由 loadSnapshot 统一收掉 tab 并说明。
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
      entry = { cardId: cardId, items: [], texts: new Map(), acts: new Map(), state: 'streaming', endedAt: 0 }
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

  // 2026-12-17：断网重挂会再次收到同一批文字。全流共用一个临时串还会让 A 的
  // 终态抹掉 B。按气泡的绝对位置消费回放，不能按相同文字去重（真实的「哈哈」）。
  function applyStreamText(entry, data, delta) {
    var key = data.segmentId ? 'segment:' + data.segmentId : data.itemId ? 'item:' + data.itemId : ''
    var item = entry.texts.get(key)
    var text = data.content || ''
    if (!delta && !text) {
      if (item) { entry.items.splice(entry.items.indexOf(item), 1) }
      // 已撤回的无编号段仍须挡住主机中途保存的半截历史。
      entry.texts.set(key, null)
      return
    }
    if (!delta && !item && !data.segmentId && entry.texts.has('')) {
      item = entry.texts.get('')
      entry.texts.delete('')
    }
    if (!item) {
      item = { type: 'text', spans: [], end: 0 }
      entry.items.push(item)
    }
    entry.texts.set(key, item)
    item.live = delta
    if (!delta) {
      item.spans = [{ start: 0, content: text }]
      item.end = text.length
      return
    }
    var start = typeof data.replayOffset === 'number' ? data.replayOffset : item.end
    var span = item.spans[item.spans.length - 1]
    if (!span || start > item.end) {
      span = { start: start, leading: data.replayLeading || 0, content: '' }
      item.spans.push(span)
    }
    span.content += text.slice(Math.max(0, item.end - start))
    item.end = Math.max(item.end, start + text.length)
  }

  // 2026-12-17：重连只剩「丁」时整轮遮掉历史，原来的「甲乙丙丁」只剩「甲丁」。
  // 正常出流始终只有一段。只在回放出现缺口时按原位置借用历史，不能拿旧正文覆盖终态。
  function joinedStreamText(item, saved) {
    var spans = item.spans
    if (spans.length === 1 && spans[0].start === 0) { return spans[0].content }
    var result = ''
    var end = 0
    spans.forEach(function (span) {
      if (saved && span.start > end) {
        var gap = saved.streamGap || (saved.content.trimStart() === saved.content ? span.leading || 0 : 0)
        result += saved.content.slice(Math.max(0, end - gap), Math.max(0, span.start - gap))
      }
      result += span.content
      end = span.start + span.content.length
    })
    return result
  }

  function handleStreamEvent(payload) {
    var entry = getStream(payload.streamId, payload.cardId, payload.origin)
    // 自动压缩回合是 App 替用户跑的，紧接着就是用户真正那条消息：跟电脑端一样不响铃、
    // 不震动、不弹「跑完了」（被停也不提醒），否则一条消息要响两次。
    var silent = entry.origin === 'auto-compact'
    var kind = payload.event
    var data = payload.data || {}

    if (kind === 'delta' || kind === 'assistant_message') {
      applyStreamText(entry, data, kind === 'delta')
    } else if (kind === 'user_message') {
      // ChatManager 只在建流时广播开场消息；另一轮即便同文也必须保留。
      if (!entry.items.some(function (item) { return item.type === 'user' })) {
        entry.items.unshift({ type: 'user', content: data.content || '' })
      }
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

    if (entry.cardId) { refreshCard(entry.cardId) }
    // 工作区下拉里的「N 个运行中」跟着变。
    if (kind === 'done' || kind === 'error') { renderWorkspaceSelect() }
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

  // ── 布局：每个工作区一棵切分树（和电脑端同一种「tab + 任意切分」） ─────────────
  // 节点：{ type: 'pane', id, tabs: [cardId], active } | { type: 'split', id, dir: 'row' | 'column', ratio, a, b }
  // 树只存在本机 localStorage，不回写主机：对方怎么摆跟主机自己的布局互不影响。
  // 窄屏（手机）不切分，只画一个分栏，tab 栏里是全部会话；宽屏下的切分原样留着，转回宽屏还在。
  var NARROW_MAX_WIDTH = 760
  var layouts = new Map()
  var currentColumnId = null
  // paneId -> 分栏的 DOM 和状态。分栏 DOM 跨重绘复用：输入框不能因为来了一条事件就被换掉（会丢焦点 / 打断输入法）。
  var paneViews = new Map()
  // 派发链接新建的会话：cardId -> 点了「+」的那个分栏。
  var pendingOpen = new Map()
  // 手机监工新建会话时服务端不回卡 id：下一张新出现的卡就是它。
  var pendingNewSession = null
  // cardId -> { text, attachments }：每个会话各自的草稿，切 tab 不丢。
  var drafts = new Map()
  // 上一份快照里有的卡：主机关掉其中哪张，要说出来。
  var knownCardIds = new Set()
  var dragState = null
  var idSeq = 0
  var lastNarrow = null
  var renderedShape = null
  // 和电脑端一样：回车发送，Shift+回车换行。手机软键盘的回车留给换行。
  var enterSends = Boolean(window.matchMedia && window.matchMedia('(pointer: fine)').matches)

  function storageGet(key) {
    try { return window.localStorage ? window.localStorage.getItem(key) : null } catch (e) { return null }
  }

  function storageSet(key, value) {
    try { if (window.localStorage) { window.localStorage.setItem(key, value) } } catch (e) { return }
  }

  // 2026-12-04：新会话默认用这台设备上次用过的模型/档位。发消息、切模型、调档位都记一笔，
  // 只存在本机，随 add-tab 带给主机（服务端校验，不合法的回退主机默认）。
  var LAST_PICK_KEY = 'chill-vibe-remote-last-model'

  function rememberPick(provider, model, effort) {
    if (!provider) { return }
    var pick = { provider: provider, model: model || '' }
    if (effort) { pick.reasoningEffort = effort }
    storageSet(LAST_PICK_KEY, JSON.stringify(pick))
  }

  function lastPick() {
    try {
      var pick = JSON.parse(storageGet(LAST_PICK_KEY) || 'null')
      if (!pick || typeof pick.provider !== 'string' || typeof pick.model !== 'string') { return null }
      return pick
    } catch (e) { return null }
  }

  function isNarrow() { return (window.innerWidth || 1024) <= NARROW_MAX_WIDTH }

  function nextId(prefix) {
    idSeq += 1
    return prefix + Date.now().toString(36) + idSeq
  }

  function el(tag, className, text) {
    var node = document.createElement(tag)
    if (className) { node.className = className }
    if (text !== undefined) { node.textContent = text }
    return node
  }

  // 电脑端命令卡的类别标签（"Git 命令" / "读取文件" / "终端命令"），服务端编译范围不含 src，
  // 这里照搬 src/components/chat-card-rendering.tsx 的 summarizeCommandDisplay：
  // 先剥 PowerShell 的编码前导（[Console]::OutputEncoding = ...;），再取首个 token 的 basename 归类。
  // 之前只做 basename 且按空白/斜杠乱切，/usr/bin/git status 变成「终端命令」、前导变成 50 条同款标签。
  var SHELL_PREAMBLE_RE = /^\\s*(?:\\[console\\]::(?:output|input)encoding\\s*=|\\$outputencoding\\s*=|chcp\\s+\\d+)[^;\\n]*(?:;|\\n|&&|$)\\s*/i
  function stripShellPreamble(command) {
    var rest = String(command || '').trim()
    for (var i = 0; i < 6; i += 1) {
      var next = rest.replace(SHELL_PREAMBLE_RE, '')
      if (next === rest) { break }
      rest = next
    }
    return rest
  }
  function readLeadingCommandToken(command) {
    var match = String(command || '').trim().match(/^"([^"]+)"|'([^']+)'|([^\\s]+)/)
    if (!match) { return '' }
    return match[1] || match[2] || match[3] || ''
  }
  function normalizeCommandToken(token) {
    var base = token.split(/[\\\\/]/).pop() || ''
    return base.replace(/\\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
  }
  function formatCommandName(token) {
    return token.replace(/(^|[-_])([a-z])/g, function (m, boundary, letter) { return boundary + letter.toUpperCase() })
  }
  function hasCommandInvocation(command, tokenPattern) {
    var boundary = '(?:^|[\\\\s;|&(){}\\\\[\\\\]=])'
    return new RegExp(boundary + '(?:' + tokenPattern + ')(?=$|[\\\\s;|&(){}\\\\[\\\\]=])', 'i').test(command)
  }
  function commandKindLabel(command) {
    var cleaned = stripShellPreamble(String(command || ''))
    var isRipgrepFileSearch = /(?:^|\\s)--files(?:\\s|$)/.test(cleaned)
    if (hasCommandInvocation(cleaned, 'git(?:\\.exe)?')) { return 'Git 命令' }
    if (hasCommandInvocation(cleaned, 'get-content|cat|type')) { return '读取文件' }
    if (hasCommandInvocation(cleaned, 'get-childitem|ls|dir')) { return '查看文件列表' }
    if (hasCommandInvocation(cleaned, 'grep|findstr|select-string')) { return '搜索文本' }
    if (hasCommandInvocation(cleaned, 'rg(?:\\.exe)?')) { return isRipgrepFileSearch ? '搜索文件' : '搜索文本' }
    if (hasCommandInvocation(cleaned, 'pnpm|npm|yarn|bun')) { return '包管理命令' }
    var base = normalizeCommandToken(readLeadingCommandToken(cleaned))
    if (!base) { return '终端命令' }
    return formatCommandName(base) + ' 命令'
  }

  // 思考块的折叠摘要：与电脑端一致只露一行，展开才看全文。
  function reasoningPreview(text) {
    return String(text || '')
      .replace(/^#{1,6}\\s+/gm, '')
      .replace(/^[^\\S\\r\\n\\u2028\\u2029]*[-*+]\\s+/gm, '')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '$1')
      .replace(/\\r?\\n+/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim()
  }

  var BACKTICK = String.fromCharCode(96)
  var FENCE = BACKTICK + BACKTICK + BACKTICK
  var INLINE_CODE_RE = new RegExp(BACKTICK + '([^' + BACKTICK + ']+)' + BACKTICK, 'g')

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  // 2026-12-18：低于 20 万字上限的残缺链接也会卡住监工。先取到下一个 ]，
  // 网址遇到空白就记下失败范围，不从每个内层 [ 或 ]( 起反复查找同一个结尾。
  function replaceInlineLinks(text, image) {
    var labels = image ? /!\\[([^\\]]*)/g : /\\[([^\\]]+)/g
    var end = /[)\\s]/g
    var result = ''
    var cursor = 0
    var invalidUntil = 0
    var label
    while ((label = labels.exec(text))) {
      var start = labels.lastIndex + 2
      if (text.slice(labels.lastIndex, start) !== '](' || start < invalidUntil) { continue }
      var external = /^https?:\\/\\//.test(text.slice(start, start + 8))
      if (!image && !external) { continue }
      end.lastIndex = start
      var close = end.exec(text)
      if (!close) { break }
      if (close[0] !== ')') { invalidUntil = close.index; continue }
      if (close.index === start) { continue }
      var url = text.slice(start, close.index)
      if (!image && (url === 'http://' || url === 'https://')) { continue }
      result += text.slice(cursor, label.index)
      if (!image) {
        result += '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label[1] + '</a>'
      } else if (external || url.indexOf('data:image/') === 0) {
        result += '<img src="' + url + '" alt="' + label[1] + '" />'
      } else {
        result += '<span class="md-img-note">图片 · ' + (label[1] || url) + '</span>'
      }
      cursor = labels.lastIndex = end.lastIndex
    }
    return result + text.slice(cursor)
  }

  // 与电脑端一样按 Markdown 渲染助手正文（先转义再拼安全的少量标签）。
  function inlineMarkdown(text) {
    var escaped = escapeHtml(text)
      .replace(INLINE_CODE_RE, function (_, code) { return '<code>' + code + '</code>' })
    var images = replaceInlineLinks(escaped, true)
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
    return replaceInlineLinks(images, false)
      .replace(/(^|[^*])\\*([^*\\n]+)\\*/g, '$1<em>$2</em>')
  }

  function isTableRow(line) {
    return /^\\s*\\|/.test(line)
  }

  function isTableSeparator(line) {
    return /^\\s*\\|[\\s:|-]+$/.test(line)
  }

  // 单条超长正文（中转站把整页网页塞进一条消息时可达几十万字）不再逐段跑 Markdown 正则：
  // 流式期间每个增量都全量重建，正则成本会随长度线性放大，手机端持续掉帧。
  var MARKDOWN_RENDER_MAX = 200000
  function renderMarkdown(node, text) {
    var raw = String(text || '')
    if (raw.length > MARKDOWN_RENDER_MAX) {
      var plainPre = document.createElement('pre')
      var plainCode = document.createElement('code')
      plainCode.textContent = raw
      plainPre.appendChild(plainCode)
      node.appendChild(plainPre)
      return
    }
    var lines = raw.replace(/\\r\\n?/g, '\\n').split('\\n')
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      if (line.slice(0, FENCE.length) === FENCE) {
        var buf = []
        i += 1
        while (i < lines.length && lines[i].slice(0, FENCE.length) !== FENCE) {
          buf.push(lines[i])
          i += 1
        }
        i += 1
        var pre = document.createElement('pre')
        var code = document.createElement('code')
        code.textContent = buf.join('\\n')
        pre.appendChild(code)
        node.appendChild(pre)
        continue
      }
      if (!line.trim()) { i += 1; continue }
      var heading = /^(#{1,6})\\s+(.*)$/.exec(line)
      if (heading) {
        var head = document.createElement('div')
        head.className = 'md-h md-h' + heading[1].length
        head.innerHTML = inlineMarkdown(heading[2])
        node.appendChild(head)
        i += 1
        continue
      }
      if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        var rows = []
        while (i < lines.length && isTableRow(lines[i])) { rows.push(lines[i]); i += 1 }
        var table = document.createElement('table')
        rows.forEach(function (rowText, rowIndex) {
          if (rowIndex === 1) { return }
          var tr = document.createElement('tr')
          var cells = rowText.trim().replace(/^\\|/, '').replace(/\\|$/, '').split('|')
          cells.forEach(function (cell) {
            var cellNode = document.createElement(rowIndex === 0 ? 'th' : 'td')
            cellNode.innerHTML = inlineMarkdown(cell.trim())
            tr.appendChild(cellNode)
          })
          table.appendChild(tr)
        })
        node.appendChild(table)
        continue
      }
      var listMatch = /^\\s*([-*+]|\\d+\\.)\\s+/.exec(line)
      if (listMatch) {
        var ordered = /\\d+\\./.test(listMatch[1])
        var list = document.createElement(ordered ? 'ol' : 'ul')
        while (i < lines.length && /^\\s*([-*+]|\\d+\\.)\\s+/.test(lines[i])) {
          var li = document.createElement('li')
          li.innerHTML = inlineMarkdown(lines[i].replace(/^\\s*([-*+]|\\d+\\.)\\s+/, ''))
          list.appendChild(li)
          i += 1
        }
        node.appendChild(list)
        continue
      }
      var para = [line]
      i += 1
      while (
        i < lines.length && lines[i].trim() &&
        lines[i].slice(0, FENCE.length) !== FENCE &&
        !/^(#{1,6})\\s+/.test(lines[i]) &&
        !/^\\s*([-*+]|\\d+\\.)\\s+/.test(lines[i]) &&
        !isTableRow(lines[i])
      ) {
        para.push(lines[i])
        i += 1
      }
      var p = document.createElement('p')
      p.innerHTML = inlineMarkdown(para.join('\\n'))
      node.appendChild(p)
    }
  }

  function makePane(tabs, active) {
    return { type: 'pane', id: nextId('p'), tabs: tabs, active: active || tabs[0] || null }
  }

  function eachPane(node, visit) {
    if (!node) { return }
    if (node.type === 'pane') { visit(node); return }
    eachPane(node.a, visit)
    eachPane(node.b, visit)
  }

  function listPanes(node) {
    var out = []
    eachPane(node, function (pane) { out.push(pane) })
    return out
  }

  function findPane(layout, paneId) {
    var hit = null
    eachPane(layout.root, function (pane) { if (pane.id === paneId) { hit = pane } })
    return hit
  }

  function paneOfCard(layout, cardId) {
    var hit = null
    eachPane(layout.root, function (pane) { if (pane.tabs.indexOf(cardId) >= 0) { hit = pane } })
    return hit
  }

  function replaceNode(node, target, replacement) {
    if (node === target) { return replacement }
    if (node.type === 'split') {
      node.a = replaceNode(node.a, target, replacement)
      node.b = replaceNode(node.b, target, replacement)
    }
    return node
  }

  // 空分栏收掉，切分只剩一边时由那一边顶上（和电脑端关掉分栏最后一个 tab 一样）。
  function pruneEmpty(node) {
    if (node.type === 'pane') { return node.tabs.length ? node : null }
    var a = pruneEmpty(node.a)
    var b = pruneEmpty(node.b)
    if (a && b) { node.a = a; node.b = b; return node }
    return a || b
  }

  function isValidNode(node) {
    if (!node || typeof node !== 'object') { return false }
    if (node.type === 'pane') { return typeof node.id === 'string' && Array.isArray(node.tabs) }
    return node.type === 'split' && (node.dir === 'row' || node.dir === 'column') && isValidNode(node.a) && isValidNode(node.b)
  }

  function fixActive(pane) {
    if (!pane.active || pane.tabs.indexOf(pane.active) < 0) { pane.active = pane.tabs[0] || null }
  }

  function normalizeLayout(layout) {
    layout.root = pruneEmpty(layout.root) || makePane([], null)
    eachPane(layout.root, fixActive)
    if (!findPane(layout, layout.focused)) { layout.focused = listPanes(layout.root)[0].id }
  }

  function layoutKey(columnId) { return 'chill-vibe-remote-layout:' + columnId }

  function getLayout(columnId) {
    var layout = layouts.get(columnId)
    if (layout) { return layout }
    var saved = storageGet(layoutKey(columnId))
    if (saved) {
      try {
        var parsed = JSON.parse(saved)
        if (parsed && isValidNode(parsed.root)) { layout = { root: parsed.root, focused: parsed.focused } }
      } catch (e) { layout = null }
    }
    if (!layout) { layout = { root: makePane([], null), focused: null } }
    normalizeLayout(layout)
    layouts.set(columnId, layout)
    return layout
  }

  function saveLayout(columnId) {
    var layout = layouts.get(columnId)
    if (layout) { storageSet(layoutKey(columnId), JSON.stringify({ root: layout.root, focused: layout.focused })) }
  }

  // 快照来了：已经没了的会话从 tab 里拿掉，新会话补进聚焦的分栏（或者点了「+」的那个分栏）。
  function reconcileLayout(column) {
    var layout = getLayout(column.id)
    var present = new Set(column.cards.map(function (card) { return card.id }))
    var placed = new Set()
    eachPane(layout.root, function (pane) {
      pane.tabs = pane.tabs.filter(function (id) {
        if (!present.has(id) || placed.has(id)) { return false }
        placed.add(id)
        return true
      })
    })
    normalizeLayout(layout)
    column.cards.forEach(function (card) {
      if (placed.has(card.id)) { return }
      var wantedId = pendingOpen.get(card.id) || null
      if (!wantedId && pendingNewSession && pendingNewSession.columnId === column.id && Date.now() < pendingNewSession.until) {
        wantedId = pendingNewSession.paneId
        pendingNewSession = null
      }
      var wanted = wantedId ? findPane(layout, wantedId) || findPane(layout, layout.focused) : null
      var target = wanted || findPane(layout, layout.focused) || listPanes(layout.root)[0]
      target.tabs.push(card.id)
      placed.add(card.id)
      if (!target.active || wanted) { target.active = card.id }
      if (wanted) { layout.focused = target.id }
    })
    eachPane(layout.root, fixActive)
    saveLayout(column.id)
  }

  function currentColumn() {
    for (var index = 0; index < columns.length; index += 1) {
      if (columns[index].id === currentColumnId) { return columns[index] }
    }
    return null
  }

  function pickCurrentColumn() {
    if (currentColumn()) { return }
    var saved = storageGet('chill-vibe-remote-column')
    var preferred = columns.filter(function (column) { return column.id === saved })[0] ||
      columns.filter(function (column) { return column.cards.length > 0 })[0] ||
      columns[0]
    currentColumnId = preferred ? preferred.id : null
  }

  function renderWorkspaceSelect() {
    workspaceSelect.hidden = columns.length <= 1
    document.body.classList.toggle('has-workspaces', columns.length > 1)
    workspaceSelect.textContent = ''
    columns.forEach(function (column) {
      var running = column.cards.filter(function (card) { return isCardRunning(card) }).length
      var option = el('option', '', column.title + '（' + column.cards.length + '）' + (running ? ' · ' + running + ' 运行中' : ''))
      option.value = column.id
      workspaceSelect.appendChild(option)
    })
    if (currentColumnId) { workspaceSelect.value = currentColumnId }
  }

  workspaceSelect.addEventListener('change', function () {
    currentColumnId = workspaceSelect.value
    storageSet('chill-vibe-remote-column', currentColumnId)
    renderWorkspace()
  })

  function statusLabel(status) {
    return status === 'streaming' ? '运行中' : status === 'error' ? '出错' : status === 'done' ? '已完成' : '空闲'
  }

  // 手机监工是主机本人，什么会话都能关；派发链接只能关自己开的。
  function canClose(card) { return !scope || Boolean(card.closable) }

  function draftOf(cardId) {
    var draft = drafts.get(cardId)
    if (!draft) {
      draft = { text: '', attachments: [] }
      drafts.set(cardId, draft)
    }
    return draft
  }

  function activeCardOf(view) {
    return view.model && view.model.active ? cardsById.get(view.model.active) || null : null
  }

  // ── 渲染 ─────────────────────────────────────────────────────────
  function shapeOf(node) {
    return node.type === 'pane' ? node.id : '(' + node.dir + ':' + shapeOf(node.a) + ',' + shapeOf(node.b) + ')'
  }

  function narrowModel(layout) {
    var all = []
    eachPane(layout.root, function (pane) { all = all.concat(pane.tabs) })
    var focused = findPane(layout, layout.focused)
    return { id: '__narrow', virtual: true, tabs: all, active: (focused && focused.active) || all[0] || null }
  }

  // 结构没变（同一工作区、同样的切分）就只更新各分栏的内容，不动 DOM 结构：
  // 快照 / 事件来得很密，每次重搭都会把正在打字的输入框挪走、焦点和输入法一起丢。
  function renderWorkspace() {
    var narrow = isNarrow()
    lastNarrow = narrow
    renderWorkspaceSelect()
    var column = currentColumn()
    var layout = column ? getLayout(column.id) : null
    var shape = !column ? 'none:' + columns.length : narrow ? 'narrow:' + column.id : column.id + ':' + shapeOf(layout.root)
    if (shape === renderedShape && column) {
      if (narrow) {
        updatePane(paneViews.get('__narrow'), narrowModel(layout), true)
      } else {
        eachPane(layout.root, function (pane) { updatePane(paneViews.get(pane.id), pane, pane.id === layout.focused) })
      }
      return
    }
    renderedShape = shape
    workspaceEl.textContent = ''
    var used = new Set()
    if (!column) {
      paneViews.clear()
      workspaceEl.appendChild(el('div', 'empty', scope ? '这个项目已经不在了' : '还没有会话卡片'))
      return
    }
    if (narrow) {
      workspaceEl.appendChild(mountPane(narrowModel(layout), used, true))
    } else {
      workspaceEl.appendChild(buildNode(layout.root, layout, used))
    }
    paneViews.forEach(function (view, id) { if (!used.has(id)) { paneViews.delete(id) } })
  }

  function buildNode(node, layout, used) {
    if (node.type === 'pane') { return mountPane(node, used, node.id === layout.focused) }
    var box = el('div', 'split ' + (node.dir === 'row' ? 'is-row' : 'is-column'))
    var first = buildNode(node.a, layout, used)
    var second = buildNode(node.b, layout, used)
    var handle = el('div', 'split-handle')
    applyRatio(node, first, second)
    handle.addEventListener('pointerdown', function (event) { startResize(event, node, box, first, second, handle) })
    handle.addEventListener('dblclick', function () {
      node.ratio = 0.5
      applyRatio(node, first, second)
      saveLayout(currentColumnId)
    })
    box.appendChild(first)
    box.appendChild(handle)
    box.appendChild(second)
    return box
  }

  function clampRatio(value) {
    return Math.min(0.85, Math.max(0.15, typeof value === 'number' && value === value ? value : 0.5))
  }

  function applyRatio(node, first, second) {
    node.ratio = clampRatio(node.ratio)
    first.style.flex = node.ratio + ' 1 0px'
    second.style.flex = (1 - node.ratio) + ' 1 0px'
  }

  function startResize(event, node, box, first, second, handle) {
    event.preventDefault()
    handle.classList.add('is-dragging')
    var move = function (moveEvent) {
      var rect = box.getBoundingClientRect()
      node.ratio = node.dir === 'row'
        ? (moveEvent.clientX - rect.left) / (rect.width || 1)
        : (moveEvent.clientY - rect.top) / (rect.height || 1)
      applyRatio(node, first, second)
    }
    var up = function () {
      handle.classList.remove('is-dragging')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      saveLayout(currentColumnId)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  function mountPane(model, used, focused) {
    var view = paneViews.get(model.id) || createPaneView(model.id)
    used.add(model.id)
    view.el.style.flex = ''
    view.bodyCardId = undefined
    updatePane(view, model, focused)
    return view.el
  }

  function updatePane(view, model, focused) {
    if (!view) { return }
    view.model = model
    view.el.classList.toggle('is-focused', Boolean(focused))
    var card = activeCardOf(view)
    if (card && !historyByCard.has(card.id)) { loadCardHistory(card.id) }
    renderStrip(view)
    renderComposer(view)
    if (view.bodyCardId !== model.active) {
      renderBody(view)
      scrollToBottom(view)
    }
  }

  function createPaneView(paneId) {
    var view = { id: paneId, model: null, draftCardId: null, bodyCardId: undefined, sending: false, pickerKey: '', shownActive: null }
    view.el = el('section', 'pane')
    view.el.dataset.paneId = paneId
    view.strip = el('div', 'tab-strip')
    view.tabList = el('div', 'tab-list')
    view.tabList.setAttribute('role', 'tablist')
    view.addBtn = el('button', 'tab-add', '+')
    view.addBtn.type = 'button'
    view.addBtn.setAttribute('title', '新建会话')
    view.addBtn.setAttribute('aria-label', '新建会话')
    view.strip.appendChild(view.tabList)
    view.strip.appendChild(view.addBtn)
    view.main = el('div', 'pane-main')
    view.body = el('div', 'pane-body')
    view.jump = el('button', 'jump-bottom', '↓ 回到底部')
    view.jump.type = 'button'
    view.jump.hidden = true
    view.hint = el('div', 'drop-hint')
    view.hint.hidden = true
    view.main.appendChild(view.body)
    view.main.appendChild(view.jump)
    view.main.appendChild(view.hint)
    view.composer = el('div', 'pane-composer')
    view.attachRow = el('div', 'composer-attachments')
    view.attachRow.hidden = true
    var box = el('div', 'composer-box')
    view.input = el('textarea', 'prompt-input')
    view.input.rows = 1
    view.input.placeholder = '输入需求，可以直接粘贴图片…'
    var row = el('div', 'composer-row')
    view.modelSelect = el('select', 'model-select')
    view.modelSelect.setAttribute('aria-label', '模型')
    view.effortSelect = el('select', 'effort-select')
    view.effortSelect.setAttribute('aria-label', '推理档位')
    view.attachBtn = el('button', 'attach-btn', '图片')
    view.attachBtn.type = 'button'
    view.attachBtn.setAttribute('title', '添加图片')
    view.fileInput = el('input')
    view.fileInput.type = 'file'
    view.fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif'
    view.fileInput.multiple = true
    view.fileInput.hidden = true
    view.stopBtn = el('button', 'stop-btn', '停止')
    view.stopBtn.type = 'button'
    view.stopBtn.hidden = true
    view.sendBtn = el('button', 'send-btn', '发送')
    view.sendBtn.type = 'button'
    row.appendChild(view.modelSelect)
    row.appendChild(view.effortSelect)
    row.appendChild(el('span', 'composer-spacer'))
    row.appendChild(view.attachBtn)
    row.appendChild(view.fileInput)
    row.appendChild(view.stopBtn)
    row.appendChild(view.sendBtn)
    box.appendChild(view.input)
    box.appendChild(row)
    view.composer.appendChild(view.attachRow)
    view.composer.appendChild(box)
    view.el.appendChild(view.strip)
    view.el.appendChild(view.main)
    view.el.appendChild(view.composer)
    bindPaneView(view)
    paneViews.set(paneId, view)
    return view
  }

  function bindPaneView(view) {
    view.el.addEventListener('pointerdown', function () { focusPane(view) })
    view.el.addEventListener('focusin', function () { focusPane(view) })
    view.addBtn.addEventListener('click', function () { createSession(view) })
    view.body.addEventListener('scroll', function () { updateJump(view) }, { passive: true })
    view.jump.addEventListener('click', function () { scrollToBottom(view) })
    view.modelSelect.addEventListener('change', function () {
      var card = activeCardOf(view)
      var option = view.modelSelect.options[view.modelSelect.selectedIndex]
      if (!card || !option) { return }
      rememberPick(option.dataset.provider, option.dataset.model || '', card.reasoningEffort)
      postAction(
        { type: 'set-card-model', cardId: card.id, provider: option.dataset.provider, model: option.dataset.model || '' },
        '模型已切换',
      )
    })
    view.effortSelect.addEventListener('change', function () {
      var card = activeCardOf(view)
      if (!card || !view.effortSelect.value) { return }
      rememberPick(card.provider, card.model, view.effortSelect.value)
      postAction(
        { type: 'set-card-reasoning-effort', cardId: card.id, reasoningEffort: view.effortSelect.value },
        '推理档位已调整',
      )
    })
    view.attachBtn.addEventListener('click', function () { view.fileInput.click() })
    view.fileInput.addEventListener('change', function () {
      addFiles(view, view.fileInput.files || [])
      view.fileInput.value = ''
    })
    view.input.addEventListener('input', function () {
      autosize(view)
      if (view.draftCardId) { draftOf(view.draftCardId).text = view.input.value }
    })
    // 粘贴走的是 paste 事件自带的剪贴板数据，局域网 HTTP 下也能用（受限的是异步剪贴板 API）。
    view.input.addEventListener('paste', function (event) {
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
        addFiles(view, files)
      }
    })
    view.input.addEventListener('keydown', function (event) {
      if (!enterSends || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) { return }
      event.preventDefault()
      sendPrompt(view)
    })
    view.stopBtn.addEventListener('click', function () {
      var card = activeCardOf(view)
      if (card) { postAction({ type: 'stop-stream', cardId: card.id }, '已请求停止') }
    })
    view.sendBtn.addEventListener('click', function () { sendPrompt(view) })
    // 往输入框拖图片；拖的是 tab 时不归这里管。
    view.composer.addEventListener('dragover', function (event) {
      if (dragState) { return }
      event.preventDefault()
      view.composer.classList.add('is-dragover')
    })
    view.composer.addEventListener('dragleave', function () { view.composer.classList.remove('is-dragover') })
    view.composer.addEventListener('drop', function (event) {
      if (dragState) { return }
      event.preventDefault()
      view.composer.classList.remove('is-dragover')
      if (event.dataTransfer && event.dataTransfer.files) { addFiles(view, event.dataTransfer.files) }
    })
    // 拖 tab：落在对话区边缘 = 往那边切出一个新分栏，落在中间 = 并进这个分栏。
    view.main.addEventListener('dragover', function (event) {
      if (!dragState || isNarrow()) { return }
      event.preventDefault()
      showDropHint(view, dropZone(view, event))
    })
    view.main.addEventListener('dragleave', function (event) {
      if (event.relatedTarget && view.main.contains(event.relatedTarget)) { return }
      view.hint.hidden = true
    })
    view.main.addEventListener('drop', function (event) {
      if (!dragState) { return }
      event.preventDefault()
      var zone = dropZone(view, event)
      view.hint.hidden = true
      dropTab(dragState.cardId, view, zone, -1)
    })
    // 落在 tab 栏 = 并进这个分栏，插在指着的那个 tab 前面。
    view.strip.addEventListener('dragover', function (event) {
      if (!dragState || isNarrow()) { return }
      event.preventDefault()
      view.strip.classList.add('is-drop-target')
    })
    view.strip.addEventListener('dragleave', function (event) {
      if (event.relatedTarget && view.strip.contains(event.relatedTarget)) { return }
      view.strip.classList.remove('is-drop-target')
      clearDropBefore(view)
    })
    view.strip.addEventListener('drop', function (event) {
      if (!dragState) { return }
      event.preventDefault()
      var tab = event.target && event.target.closest ? event.target.closest('.tab') : null
      var index = tab && view.model ? view.model.tabs.indexOf(tab.dataset.cardId) : -1
      dropTab(dragState.cardId, view, 'center', index)
    })
  }

  function focusPane(view) {
    var column = currentColumn()
    if (!column || !view.model || view.model.virtual) { return }
    var layout = getLayout(column.id)
    if (layout.focused === view.model.id) { return }
    layout.focused = view.model.id
    saveLayout(column.id)
    paneViews.forEach(function (other) { other.el.classList.toggle('is-focused', other === view) })
  }

  function renderStrip(view) {
    view.tabList.textContent = ''
    var draggable = !isNarrow()
    var activeTab = null
    view.model.tabs.forEach(function (cardId) {
      var card = cardsById.get(cardId)
      if (!card) { return }
      var status = statusOfCard(card)
      var tab = el('div', 'tab' + (cardId === view.model.active ? ' is-active' : ''))
      tab.dataset.cardId = cardId
      tab.setAttribute('role', 'tab')
      tab.setAttribute('title', card.title + ' · ' + card.provider + (card.model ? ' · ' + card.model : ''))
      tab.draggable = draggable
      var dot = el('span', 'tab-dot is-' + status)
      dot.setAttribute('title', statusLabel(status))
      var close = el('button', 'tab-close', '×')
      close.type = 'button'
      close.setAttribute('title', '关闭会话')
      close.setAttribute('aria-label', '关闭会话')
      close.hidden = !canClose(card)
      close.addEventListener('click', function (event) {
        event.stopPropagation()
        requestCloseCard(card)
      })
      tab.addEventListener('click', function () { activateCard(cardId) })
      // 和电脑端一样：中键点 tab 也是关。
      tab.addEventListener('auxclick', function (event) {
        if (event.button !== 1) { return }
        event.preventDefault()
        requestCloseCard(card)
      })
      tab.addEventListener('dragstart', function (event) {
        dragState = { cardId: cardId }
        document.body.classList.add('is-dragging-tab')
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', card.title)
        }
      })
      tab.addEventListener('dragend', endDrag)
      tab.addEventListener('dragover', function () {
        if (!dragState) { return }
        clearDropBefore(view)
        tab.classList.add('is-drop-before')
      })
      tab.appendChild(dot)
      tab.appendChild(el('span', 'tab-title', card.title))
      tab.appendChild(close)
      view.tabList.appendChild(tab)
      if (cardId === view.model.active) { activeTab = tab }
    })
    // 窄屏 tab 多了要横向滚：切到的 tab 滚进视野。
    if (activeTab && view.shownActive !== view.model.active && activeTab.scrollIntoView) {
      activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    view.shownActive = view.model.active
  }

  function clearDropBefore(view) {
    Array.prototype.forEach.call(view.tabList.querySelectorAll('.is-drop-before'), function (node) {
      node.classList.remove('is-drop-before')
    })
  }

  function endDrag() {
    dragState = null
    document.body.classList.remove('is-dragging-tab')
    paneViews.forEach(function (view) {
      view.hint.hidden = true
      view.strip.classList.remove('is-drop-target')
      clearDropBefore(view)
    })
  }

  function dropZone(view, event) {
    var rect = view.main.getBoundingClientRect()
    if (!rect.width || !rect.height) { return 'center' }
    var x = (event.clientX - rect.left) / rect.width
    var y = (event.clientY - rect.top) / rect.height
    var best = null
    ;[['left', x], ['right', 1 - x], ['top', y], ['bottom', 1 - y]].forEach(function (entry) {
      if (entry[1] < 0.25 && (!best || entry[1] < best[1])) { best = entry }
    })
    return best ? best[0] : 'center'
  }

  function showDropHint(view, zone) {
    var style = view.hint.style
    style.left = zone === 'right' ? '50%' : '0'
    style.top = zone === 'bottom' ? '50%' : '0'
    style.width = zone === 'left' || zone === 'right' ? '50%' : '100%'
    style.height = zone === 'top' || zone === 'bottom' ? '50%' : '100%'
    view.hint.hidden = false
  }

  function dropTab(cardId, targetView, zone, index) {
    var column = currentColumn()
    if (!column || !targetView.model || targetView.model.virtual) { endDrag(); return }
    var layout = getLayout(column.id)
    var from = paneOfCard(layout, cardId)
    var target = findPane(layout, targetView.model.id)
    if (!from || !target) { endDrag(); return }
    if (zone === 'center') {
      var oldIndex = from.tabs.indexOf(cardId)
      from.tabs.splice(oldIndex, 1)
      var insertAt = index < 0 ? target.tabs.length : index
      if (from === target && oldIndex < insertAt) { insertAt -= 1 }
      target.tabs.splice(Math.min(Math.max(insertAt, 0), target.tabs.length), 0, cardId)
      target.active = cardId
      layout.focused = target.id
    } else {
      // 分栏里只有这一个 tab 时拖到自己边上：切出来另一边是空的，等于没动。
      if (from === target && from.tabs.length === 1) { endDrag(); return }
      from.tabs.splice(from.tabs.indexOf(cardId), 1)
      var pane = makePane([cardId], cardId)
      var first = zone === 'left' || zone === 'top'
      var split = {
        type: 'split',
        id: nextId('s'),
        dir: zone === 'left' || zone === 'right' ? 'row' : 'column',
        ratio: 0.5,
        a: first ? pane : target,
        b: first ? target : pane,
      }
      layout.root = replaceNode(layout.root, target, split)
      layout.focused = pane.id
    }
    fixActive(from)
    normalizeLayout(layout)
    saveLayout(column.id)
    endDrag()
    renderWorkspace()
  }

  function activateCard(cardId) {
    var column = currentColumn()
    if (!column) { return }
    var layout = getLayout(column.id)
    var pane = paneOfCard(layout, cardId)
    if (!pane) { return }
    pane.active = cardId
    layout.focused = pane.id
    saveLayout(column.id)
    renderWorkspace()
    // 用户点过来看：已经有一份历史的话后台补拉一次，切走期间主机落的盘不用等下一次推送。
    if (historyByCard.has(cardId)) { loadCardHistory(cardId, true) }
  }

  function createSession(view) {
    var column = currentColumn()
    if (!column) { return }
    var layout = getLayout(column.id)
    var paneId = view.model && !view.model.virtual ? view.model.id : layout.focused
    var command = { type: 'add-tab', columnId: column.id }
    var pick = lastPick()
    if (pick) {
      command.provider = pick.provider
      command.model = pick.model
      if (pick.reasoningEffort) { command.reasoningEffort = pick.reasoningEffort }
    }
    postAction(command, '已创建新会话', function (payload) {
      if (payload && payload.cardId) {
        pendingOpen.set(payload.cardId, paneId)
        awaitNewCard(payload.cardId, 0)
      } else {
        pendingNewSession = { columnId: column.id, paneId: paneId, until: Date.now() + 20000 }
      }
    })
  }

  // 派发链接新建会话：服务端回了新卡的 id，但快照读的是电脑端落盘后的状态，会晚一小会儿。
  // 轮询到它出现就直接切过去，光标放进输入框。
  function awaitNewCard(cardId, attempt) {
    loadSnapshot().then(function () {
      if (revoked) { return }
      if (cardsById.has(cardId)) {
        pendingOpen.delete(cardId)
        activateCard(cardId)
        paneViews.forEach(function (view) {
          if (view.model && view.model.active === cardId && view.input.focus) { view.input.focus() }
        })
        return
      }
      if (attempt < 20) { setTimeout(function () { awaitNewCard(cardId, attempt + 1) }, 500) }
      else { pendingOpen.delete(cardId) }
    })
  }

  function requestCloseCard(card) {
    if (!canClose(card)) { return }
    var question = scope
      ? '关闭「' + card.title + '」？主机那边也会一起关掉，正在跑的任务会停止。'
      : '关闭「' + card.title + '」？电脑端的这个会话也会关掉（能在会话历史里找回），正在跑的任务会停止。'
    if (!window.confirm(question)) { return }
    postAction({ type: 'close-tab', cardId: card.id }, '会话已关闭').then(function (ok) {
      if (!ok) { return }
      forgetCard(card.id)
      renderWorkspace()
    })
  }

  function forgetCard(cardId) {
    echoesByCard.delete(cardId)
    drafts.delete(cardId)
    cardsById.delete(cardId)
    knownCardIds.delete(cardId)
    columns.forEach(function (column) {
      column.cards = column.cards.filter(function (entry) { return entry.id !== cardId })
    })
    layouts.forEach(function (layout, columnId) {
      eachPane(layout.root, function (pane) {
        pane.tabs = pane.tabs.filter(function (id) { return id !== cardId })
      })
      normalizeLayout(layout)
      saveLayout(columnId)
    })
  }

  function renderPickers(view, card) {
    var key = JSON.stringify([card.provider, card.model, card.reasoningEffort, card.modelOptions, card.reasoningOptions])
    if (key === view.pickerKey) { return }
    view.pickerKey = key
    view.modelSelect.textContent = ''
    ;(card.modelOptions || []).forEach(function (option) {
      var node = el('option', '', option.label)
      node.value = option.provider + ':' + option.model
      node.dataset.provider = option.provider
      node.dataset.model = option.model
      view.modelSelect.appendChild(node)
    })
    view.modelSelect.value = card.provider + ':' + (card.model || '')
    view.effortSelect.textContent = ''
    ;(card.reasoningOptions || []).forEach(function (option) {
      var node = el('option', '', option.label)
      node.value = option.value
      view.effortSelect.appendChild(node)
    })
    view.effortSelect.hidden = !(card.reasoningOptions || []).length
    if (card.reasoningEffort) { view.effortSelect.value = card.reasoningEffort }
  }

  function autosize(view) {
    view.input.style.height = ''
    if (view.input.scrollHeight) { view.input.style.height = Math.min(view.input.scrollHeight, 160) + 'px' }
  }

  function renderComposer(view) {
    var card = activeCardOf(view)
    view.composer.hidden = !card
    if (!card) { view.draftCardId = null; return }
    if (view.draftCardId !== card.id) {
      view.draftCardId = card.id
      view.input.value = draftOf(card.id).text
      autosize(view)
    }
    renderPickers(view, card)
    view.stopBtn.hidden = !isCardRunning(card)
    view.sendBtn.disabled = view.sending
    renderAttachRow(view)
  }

  function isNearBottom(view) {
    return view.body.scrollTop + view.body.clientHeight >= view.body.scrollHeight - 160
  }

  function updateJump(view) {
    view.jump.hidden = !activeCardOf(view) || isNearBottom(view)
  }

  function scrollToBottom(view) {
    view.body.scrollTop = view.body.scrollHeight
    updateJump(view)
  }

  function renderEmptyPane(view) {
    var column = currentColumn()
    var box = el('div', 'empty')
    var closedBefore = scope && (scope.closedCardIds || []).length > 0
    box.appendChild(el('div', '', closedBefore
      ? '之前的会话已被主机关闭，点「＋ 新会话」重新开始'
      : '还没有会话，点「＋ 新会话」开始'))
    if (column) {
      var add = el('button', 'empty-add', '＋ 新会话')
      add.type = 'button'
      add.addEventListener('click', function () { createSession(view) })
      box.appendChild(add)
    }
    view.body.appendChild(box)
  }

  function renderBody(view) {
    var nearBottom = isNearBottom(view)
    view.body.textContent = ''
    var card = activeCardOf(view)
    view.bodyCardId = view.model ? view.model.active : null
    if (!card) {
      renderEmptyPane(view)
      updateJump(view)
      return
    }
    var history = historyByCard.get(card.id)
    var hasHistory = history && (history.entries.length > 0 || history.loading)
    var known = streamIdsForCard(card).filter(function (id) { return streams.has(id) })
    var echoes = pendingEchoes(card.id)
    if (known.length === 0 && !hasHistory && echoes.length === 0) {
      view.body.appendChild(el('div', 'empty', '这个会话还没有任何输出，输入需求即可开始'))
      updateJump(view)
      return
    }
    var lastStream = known.length ? streams.get(known[known.length - 1]) : null
    var streamingActive = Boolean(lastStream && lastStream.state === 'streaming')
    renderBlocks(view.body, buildDetailBlocks(history || null, known, echoes), streamingActive, card)
    if (nearBottom) { view.body.scrollTop = view.body.scrollHeight }
    updateJump(view)
  }

  // 一个会话的内容变了：所有含它的分栏更新 tab 状态，正显示它的分栏重画对话区。
  function refreshCard(cardId, scrollBottom) {
    paneViews.forEach(function (view) {
      if (!view.model || view.model.tabs.indexOf(cardId) < 0) { return }
      renderStrip(view)
      if (view.model.active !== cardId) { return }
      renderComposer(view)
      renderBody(view)
      if (scrollBottom) { scrollToBottom(view) }
    })
  }

  window.addEventListener('resize', function () {
    if (isNarrow() !== lastNarrow) { renderWorkspace() }
  })

  // 落库历史是对话区的底稿。silent = 已经有一份在显示，后台换新的，不闪「正在加载」也不动滚动位置。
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
        var unchanged = false
        if (payload && payload.messages) {
          // 后台补拉回来的和手上这份一样：不重画，免得正在看 / 正在选的内容被整块换掉。
          // 上次拉取之后有回合结束的不算：那一轮要从实时流交接给历史（见 buildDetailBlocks 的 fetchedAt 判断）。
          var previousFetch = record.fetchedAt
          var handover = (cardStreams.get(cardId) || []).some(function (id) {
            var entry = streams.get(id)
            return Boolean(entry && entry.endedAt && entry.endedAt >= previousFetch)
          })
          unchanged = silent && previousFetch > 0 && !handover &&
            JSON.stringify(payload.messages) === JSON.stringify(record.entries)
          record.entries = payload.messages
          record.fetchedAt = startedAt
          record.revision = revision
        }
        if (!unchanged) { refreshCard(cardId, !silent) }
      })
      .catch(function () {
        record.loading = false
        record.fetching = false
        refreshCard(cardId, false)
      })
  }

  // 快照里会话的转录指纹变了（主机落盘了新内容）→ 后台重拉正显示着的会话的历史。
  // 症状：2026-12-01 用户——对方发完消息页面上什么都没有、也看不到历史对话。
  // 根因：历史只在点开会话那一刻拉一次；而会话正在跑时发的消息是插进当前回合 / 排队的，
  //   主机不会新开一轮，页面一条事件都收不到。
  // 不做定时轮询历史：每次都要主机整份读盘，只在「确实变了」时拉。
  function refreshHistoryIfStale() {
    paneViews.forEach(function (view) {
      var card = activeCardOf(view)
      if (!card) { return }
      var record = historyByCard.get(card.id)
      if (!record || record.fetching || card.revision === undefined) { return }
      if (card.revision !== record.revision) { loadCardHistory(card.id, true) }
    })
  }

  function renderAttachRow(view) {
    var items = view.draftCardId ? draftOf(view.draftCardId).attachments : []
    var cardId = view.draftCardId
    view.attachRow.textContent = ''
    items.forEach(function (item) {
      var chip = el('div', item.uploading ? 'attach-chip is-uploading' : 'attach-chip')
      if (item.previewUrl) {
        var img = el('img')
        img.src = item.previewUrl
        img.alt = ''
        chip.appendChild(img)
      }
      var removeBtn = el('button', 'attach-remove', '×')
      removeBtn.type = 'button'
      removeBtn.setAttribute('aria-label', '移除图片')
      removeBtn.addEventListener('click', function () { removeAttachment(cardId, item) })
      chip.appendChild(removeBtn)
      view.attachRow.appendChild(chip)
    })
    view.attachRow.hidden = items.length === 0
  }

  function refreshAttachments(cardId) {
    paneViews.forEach(function (view) { if (view.draftCardId === cardId) { renderAttachRow(view) } })
  }

  function removeAttachment(cardId, item) {
    item.removed = true
    var draft = draftOf(cardId)
    draft.attachments = draft.attachments.filter(function (entry) { return entry !== item })
    refreshAttachments(cardId)
  }

  function addFiles(view, files) {
    var cardId = view.draftCardId
    if (!cardId) { return }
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
      draftOf(cardId).attachments.push(item)
      refreshAttachments(cardId)
      var reader = new FileReader()
      reader.onerror = function () {
        removeAttachment(cardId, item)
        showNotice('图片读取失败', true)
      }
      reader.onload = function () {
        var dataUrl = String(reader.result || '')
        item.previewUrl = dataUrl
        refreshAttachments(cardId)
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
          refreshAttachments(cardId)
        }).catch(function () {
          removeAttachment(cardId, item)
          showNotice('图片上传失败', true)
        })
      }
      reader.readAsDataURL(file)
    })
  }

  function sendPrompt(view) {
    var card = activeCardOf(view)
    if (!card || view.sending) { return }
    var draft = draftOf(card.id)
    var prompt = view.input.value.trim()
    if (draft.attachments.some(function (item) { return item.uploading })) {
      showNotice('图片还在上传，稍等一下', true)
      return
    }
    var ready = draft.attachments.slice()
    if (!prompt && !ready.length) { return }
    view.sending = true
    view.sendBtn.disabled = true
    postMessage(card, prompt, ready).then(function (ok) {
      view.sending = false
      view.sendBtn.disabled = false
      if (!ok) { return }
      draft.text = ''
      draft.attachments = []
      paneViews.forEach(function (other) {
        if (other.draftCardId !== card.id) { return }
        other.input.value = ''
        autosize(other)
        renderAttachRow(other)
      })
    })
  }

  // 发一条消息并本地回显。输入框发送和点提问卡选项共用：两边走同一个 send-message 写命令，
  // 主机那边就是电脑端的 sendMessage（计划审批卡退出计划模式等规矩也在那里）。
  function postMessage(card, prompt, ready) {
    rememberPick(card.provider, card.model, card.reasoningEffort)
    var command = { type: 'send-message', cardId: card.id, prompt: prompt }
    if (ready.length) { command.attachments = ready.map(function (item) { return item.attachment }) }
    var echo = {
      content: prompt,
      images: ready.map(function (item) { return item.previewUrl }),
      baseCount: userMessageCount(card.id, prompt),
    }
    return postAction(command, '已发送').then(function (ok) {
      if (!ok) { return false }
      // 不等主机回显：自己发的话立刻出现在对话里。
      var list = echoesByCard.get(card.id) || []
      list.push(echo)
      echoesByCard.set(card.id, list)
      refreshCard(card.id, true)
      return true
    })
  }

  // ── 提问卡（AI 的 AskUserQuestion / 计划审批）────────────────────────────
  // A6（2026-12-03 用户确认）：手机上直接点选项回答，不用手打。行为对齐桌面
  // AskUserQuestionCard（src/components/StructuredBlocks.tsx）：单题点一下就发；多题逐题点选、
  // 选完「提交回答」，格式「[n] 问题 → 选项」一行一题。回复的文字格式必须与桌面逐字一致：
  // 主机靠它认出「这题已答」（src/components/ask-user-answer-state.ts matchesAskUserOption）。
  // 桌面的「其他」不搬过来：页面底部的输入框就是「其他」。
  var askPicks = new Map()
  var askAnswers = new Map()
  var askSending = new Set()

  // 与 src/components/ask-user-follow-up.ts 一致：以 - 或 / 开头的选项包一层，免得被当成命令。
  function formatAskChoice(label) {
    var trimmed = String(label || '').trim()
    return /^\\s*[-/]/.test(trimmed) ? '我选择：' + trimmed : trimmed
  }

  // 已发出的回复 → 每题选了哪个（标出答案用）。
  function parseAskAnswer(answer, questionCount) {
    var text = String(answer || '').trim()
    if (questionCount <= 1) {
      return [text.replace(/^(我选择：|My choice: )/, '').trim()]
    }
    return text.split('\\n').map(function (line) {
      var normalized = line.replace(/->/g, '→')
      var arrow = normalized.lastIndexOf('→')
      return arrow >= 0 ? normalized.slice(arrow + 1).trim() : ''
    })
  }

  function answerAsk(card, key, prompt) {
    if (askSending.has(key) || askAnswers.has(key)) { return }
    askSending.add(key)
    refreshCard(card.id)
    postMessage(card, prompt, []).then(function (ok) {
      askSending.delete(key)
      if (ok) { askAnswers.set(key, prompt) }
      refreshCard(card.id)
    })
  }

  function renderAskUser(box, act, ctx) {
    box.classList.add('ask')
    var questionList = act.questions && act.questions.length ? act.questions : [act]
    var multi = questionList.length > 1
    var card = ctx && ctx.card
    var key = card ? card.id + ':' + (act.itemId || '') : ''
    var answer = ctx && ctx.answer !== null && ctx.answer !== undefined ? ctx.answer : (askAnswers.get(key) || null)
    var locked = !card || !ctx.answerable || answer !== null || askSending.has(key)
    var chosen = answer !== null ? parseAskAnswer(answer, questionList.length) : (askPicks.get(key) || [])
    questionList.forEach(function (questionEntry, questionIndex) {
      box.appendChild(el('div', 'ask-question', '❓ ' + (questionEntry.question || '等待你的输入')))
      var optionsRow = el('div', 'ask-options')
      ;(questionEntry.options || []).forEach(function (option) {
        var button = el('button', 'ask-option')
        button.type = 'button'
        button.disabled = locked
        if (chosen[questionIndex] === option.label) { button.classList.add('is-selected') }
        button.appendChild(el('span', 'ask-option-label', option.label))
        if (option.description) { button.appendChild(el('span', 'ask-option-desc', option.description)) }
        button.addEventListener('click', function () {
          if (button.disabled) { return }
          if (!multi) {
            answerAsk(card, key, formatAskChoice(option.label))
            return
          }
          var picks = (askPicks.get(key) || []).slice()
          picks[questionIndex] = option.label
          askPicks.set(key, picks)
          refreshCard(card.id)
        })
        optionsRow.appendChild(button)
      })
      box.appendChild(optionsRow)
    })
    if (multi) {
      var allPicked = questionList.every(function (_, index) { return Boolean(chosen[index]) })
      var submit = el('button', 'ask-submit', answer !== null ? '已提交' : '提交回答')
      submit.type = 'button'
      submit.disabled = locked || !allPicked
      submit.addEventListener('click', function () {
        if (submit.disabled) { return }
        var combined = questionList.map(function (questionEntry, index) {
          return '[' + (index + 1) + '] ' + questionEntry.question + ' → ' + chosen[index]
        }).join('\\n')
        answerAsk(card, key, combined)
      })
      box.appendChild(submit)
    }
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !lightbox.hidden) { lightbox.hidden = true }
  })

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

  function openLightbox(src) {
    lightboxImg.src = src
    lightbox.hidden = false
  }
  lightbox.addEventListener('click', function () { lightbox.hidden = true })

  function renderActivity(container, act, ctx) {
    var box = document.createElement('div')
    // changes-summary 的 activity 直接是文件数组（电脑端的「共变更 N 个文件」卡片）。
    if (Array.isArray(act)) {
      box.className = 'act edits'
      var files = act
      var added = 0
      var removed = 0
      files.forEach(function (file) { added += file.addedLines || 0; removed += file.removedLines || 0 })
      var omitted = files.filter(function (file) { return file.patchOmittedReason }).length
      box.appendChild(el('div', 'changes-head', omitted > 0
        ? '共变更 ' + files.length + ' 个文件 · ' + omitted + ' 个未生成差异详情'
        : '共变更 ' + files.length + ' 个文件，' + added + ' 行插入(+)，' + removed + ' 行删除(-)'))
      files.forEach(function (file) {
        var rowEl = document.createElement('div')
        rowEl.className = 'edit-file'
        rowEl.appendChild(el('span', 'edit-path', file.path))
        rowEl.appendChild(el('span', 'lines-add', '+' + (file.addedLines || 0)))
        rowEl.appendChild(el('span', 'lines-del', '-' + (file.removedLines || 0)))
        box.appendChild(rowEl)
      })
      container.appendChild(box)
      return
    }
    box.className = 'act' + (act.kind ? ' ' + act.kind : '')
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
      // 与电脑端一致：加粗的命令类别 + 真实命令首行，不露 emoji 图标。
      var rawCommand = String(act.command || '')
      var firstLine = rawCommand.split(/\\r?\\n/)[0] || ''
      var cmdLabel = el('span', 'cmd-label', commandKindLabel(rawCommand))
      var cmdText = el('span', 'cmd-text', firstLine)
      box.appendChild(cmdLabel)
      box.appendChild(cmdText)
      if (act.status === 'in_progress') { box.appendChild(el('span', 'cmd-status', ' · 运行中')) }
    } else if (act.kind === 'reasoning') {
      var reasoningText = act.text || act.content || act.summary || ''
      if (reasoningText) {
        var detR = document.createElement('details')
        detR.className = 'act reasoning'
        var sumR = document.createElement('summary')
        sumR.appendChild(el('span', 'reasoning-label', '思考中'))
        sumR.appendChild(el('span', 'reasoning-preview', reasoningPreview(reasoningText)))
        detR.appendChild(sumR)
        detR.appendChild(el('div', 'reasoning-body', reasoningText))
        container.appendChild(detR)
      }
      return
    } else if (act.kind === 'tool') {
      box.appendChild(el('span', 'cmd-label', act.toolName || '工具'))
      box.appendChild(el('span', 'cmd-text', act.summary || '工具调用'))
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
      var agentStatusLabels = {
        pendingInit: '待启动',
        running: '运行中',
        reconnecting: '断线续传',
        interrupted: '已中断',
        completed: '已完成',
        errored: '错误',
        shutdown: '已关闭',
        notFound: '未找到',
      }
      ;(act.agents || []).forEach(function (agentEntry) {
        var rowA = document.createElement('div')
        rowA.className = 'act-line'
        var statusText = agentStatusLabels[agentEntry.status] || agentEntry.status || ''
        rowA.textContent = (agentEntry.path || agentEntry.nickname || agentEntry.role || agentEntry.threadId) + ' · ' + statusText
        box.appendChild(rowA)
        ;(agentEntry.activity || []).slice(-3).forEach(function (activityLine) {
          var activityRow = document.createElement('div')
          activityRow.className = 'act-line'
          activityRow.textContent = '  ' + activityLine
          box.appendChild(activityRow)
        })
      })
    } else if (act.kind === 'ask-user') {
      renderAskUser(box, act, ctx)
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
    if (files) { parts.push('已变更 ' + files + ' 个文件') }
    if (tools) { parts.push('使用了 ' + tools + ' 个工具') }
    return parts.join('，') || '工具活动'
  }

  // 用户手动展开的组跨重渲染记住（renderBody 每次全量重建 DOM）。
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
    var text = document.createElement('span')
    text.className = 'tool-group-title'
    text.textContent = toolGroupSummary(acts)
    var chevron = document.createElement('span')
    chevron.className = 'tool-group-chevron'
    chevron.textContent = '▶'
    // 电脑端的组头只有摘要文字 + 右端箭头，不显示条数徽章。
    sum.appendChild(text); sum.appendChild(chevron)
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
    return typeof entry.id === 'string' && (entry.id.indexOf(':' + streamId + ':') >= 0 ||
      streams.get(streamId).texts.has('segment:' + entry.id))
  }

  function historyTextKey(row, streamId) {
    var segment = 'segment:' + row.id
    if (streams.get(streamId).texts.has(segment)) { return segment }
    var marker = ':' + streamId + ':item:'
    var pos = row.id.indexOf(marker)
    return 'item:' + (pos < 0 ? row.itemId : row.id.slice(pos + marker.length))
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
      if (entry.handedOver) { return false }
      // 第一份结束后取到的历史仍可能只是上一次节流写盘的结果。
      var confirmed = new Set()
      var stale = entries.some(function (row) {
        if (!entryBelongsToStream(row, id)) { return false }
        if (row.activity) {
          var act = entry.acts.get(row.itemId || row.activity.itemId)
          if (!act) { return false }
          confirmed.add(act)
          return row.activity.status === 'in_progress' && act.status && act.status !== 'in_progress'
        }
        var item = entry.texts.get(historyTextKey(row, id))
        if (item === null) { return true }
        if (!item) { return false }
        confirmed.add(item)
        return joinedStreamText(item, row).trim() !== row.content.trim()
      })
      if (stale || entry.items.some(function (item) {
        return item.type !== 'user' && !confirmed.has(item.type === 'act' ? entry.acts.get(item.id) : item)
      })) { return true }
      var hasOutput = entry.items.some(function (item) { return item.type !== 'user' })
      if (hasOutput) {
        entry.handedOver = entries.some(function (historyEntry) { return entryBelongsToStream(historyEntry, id) })
        return !entry.handedOver
      }
      // 只有一句用户消息、没有任何输出的回合：历史里有这句话才算交接完。
      return entry.items.some(function (item) {
        return !entries.some(function (historyEntry) {
          return historyEntry.role === 'user' && (historyEntry.content || '').trim() === (item.content || '').trim()
        })
      })
    })

    // 2026-12-17：补发甲的尾段时，先删历史再追加会把「甲、乙、插话」变成「乙、插话、甲」。
    // 用历史位置承接回放的现值，只追加没存过的项。撤回是删除，不是缺失。
    var shown = new Set()
    var started = new Set()
    var tailUsers = []
    function beginTurn(id) {
      if (started.has(id)) { return }
      started.add(id)
      var first = streams.get(id).items[0]
      if (!first || first.type !== 'user') { return }
      var seenAt = tailUsers.indexOf((first.content || '').trim())
      if (seenAt >= 0) { tailUsers.splice(seenAt, 1); return }
      blocks.push({ type: 'msg', role: 'user', content: first.content })
    }
    function showText(entry, item, saved) {
      var content = joinedStreamText(item, saved)
      blocks.push(item.live && entry.state === 'streaming'
        ? { type: 'live', text: content }
        : { type: 'msg', role: 'assistant', content: content })
    }
    entries.forEach(function (row) {
      var id = liveIds.find(function (key) { return entryBelongsToStream(row, key) })
      var entry = id && streams.get(id)
      if (entry) { beginTurn(id) }
      if (row.role === 'user') { tailUsers.push((row.content || '').trim()) }
      else if (row.role === 'assistant' || row.activity) { tailUsers = [] }
      if (row.activity) {
        var key = row.itemId || row.activity.itemId
        var act = entry && entry.acts.get(key)
        if (act) { shown.add(act) }
        blocks.push({ type: 'act', act: act || row.activity, key: act ? id + ':' + key : row.itemId || row.id })
        return
      }
      var item = entry ? entry.texts.get(historyTextKey(row, id)) : undefined
      if (item === null) { return }
      if (item) {
        shown.add(item)
        showText(entry, item, row)
      } else {
        blocks.push({ type: 'msg', role: row.role, content: row.content, images: attachmentUrls(row.attachments) })
      }
    })
    if (history && history.loading) { blocks.push({ type: 'loading' }) }

    liveIds.forEach(function (id) {
      var entry = streams.get(id)
      beginTurn(id)
      entry.items.forEach(function (item) {
        if (item.type === 'text' && !shown.has(item)) {
          showText(entry, item)
        } else if (item.type === 'act' && !shown.has(entry.acts.get(item.id))) {
          blocks.push({ type: 'act', act: entry.acts.get(item.id) || {}, key: id + ':' + item.id })
        }
      })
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

  // 提问卡的作答状态：后面跟着的第一句用户消息（含本地回显）就是它的回答；
  // 只有最后一张、后面还没有用户消息的提问能点，答过的、被新消息越过的都锁住。
  function askContexts(blocks, card) {
    var contexts = new Map()
    var lastUserIndex = -1
    blocks.forEach(function (block, index) {
      if (block.type === 'msg' && block.role === 'user') { lastUserIndex = index }
    })
    var lastAskIndex = -1
    blocks.forEach(function (block, index) {
      if (block.type === 'act' && block.act && block.act.kind === 'ask-user') { lastAskIndex = index }
    })
    blocks.forEach(function (block, index) {
      if (block.type !== 'act' || !block.act || block.act.kind !== 'ask-user') { return }
      var answer = null
      for (var next = index + 1; next < blocks.length; next += 1) {
        var later = blocks[next]
        if (later.type === 'act' && later.act && later.act.kind === 'ask-user') { break }
        if (later.type === 'msg' && later.role === 'user' && (later.content || '').trim()) {
          answer = later.content.trim()
          break
        }
      }
      contexts.set(index, {
        card: card,
        answer: answer,
        answerable: index === lastAskIndex && lastUserIndex < index,
      })
    })
    return contexts
  }

  function renderBlocks(container, blocks, streamingActive, card) {
    var asks = askContexts(blocks, card)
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
        renderActivity(container, block.act, asks.get(i))
      } else if (block.type === 'msg') {
        var msg = document.createElement('div')
        msg.className = (block.role === 'user' ? 'msg user' : block.role === 'system' ? 'msg sys' : 'msg') +
          (block.pending ? ' pending' : '')
        if (block.images && block.images.length) {
          if (block.content) {
            if (block.role === 'assistant') {
              renderMarkdown(msg, block.content)
            } else {
              var msgText = document.createElement('div')
              msgText.className = 'msg-text'
              msgText.textContent = block.content
              msg.appendChild(msgText)
            }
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
        } else if (block.role === 'assistant') {
          renderMarkdown(msg, block.content)
        } else {
          msg.textContent = block.content
        }
        container.appendChild(msg)
      } else if (block.type === 'live') {
        var live = document.createElement('div')
        live.className = 'msg live'
        renderMarkdown(live, block.text)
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
        cardsById.clear()
        columns.forEach(function (column) {
          column.cards.forEach(function (card) { cardsById.set(card.id, card) })
        })
        // 主机关掉了这边开着的会话：要说出来，不让 tab 凭空消失；权限被收回的照旧只是不见了。
        if (scope) {
          var closedNow = (scope.closedCardIds || []).filter(function (id) { return knownCardIds.has(id) })
          if (closedNow.length) {
            showNotice(closedNow.length > 1 ? '有 ' + closedNow.length + ' 个会话已被主机关闭' : '这个会话已被主机关闭', true)
          }
          closedNow.forEach(function (id) {
            echoesByCard.delete(id)
            drafts.delete(id)
          })
        }
        knownCardIds = new Set(cardsById.keys())
        pickCurrentColumn()
        columns.forEach(reconcileLayout)
        renderWorkspace()
        refreshHistoryIfStale()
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
      if (source !== eventSource) { return }
      connDot.classList.remove('is-on')
      // 断线可能是链接被作废而没收到通知（比如刚好掉线）：拉一次快照，401 就落到失效页。
      if (scope) { scheduleSnapshot() }
      // 浏览器放弃自动重连（CLOSED）时自己隔几秒再连。
      if (source.readyState === 2 && !revoked && !reconnectTimer) {
        reconnectTimer = setTimeout(function () {
          reconnectTimer = null
          reconnectIfClosed()
        }, 3000)
      }
    }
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

  loadSnapshot()
  connect()
})()
</script>
</body>
</html>
`
