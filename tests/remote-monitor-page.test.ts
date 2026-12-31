// 手机监工页（server/remote-monitor-page.ts）内联脚本的行为层测试。
//
// 这是什么：页面逻辑全在一段 ES5 风格的内联 <script> 里（IIFE + var/function），一个函数都
// 没导出，只能把整段脚本真跑起来，再看它对页面做了什么。这里从 renderRemoteMonitorPage()
// 的 HTML 里抠出脚本正文，用 node:vm 在沙箱里执行；测试扮演服务端：假 fetch 回快照 / 历史，
// 假 EventSource 由测试手动喂 stream 事件，然后断言标题、震动、提示条、徽章、详情页状态块、
// 停止按钮。重点守的是：App 在上下文快满时自己发的压缩回合（负载带 origin: 'auto-compact'）
// 结束时不打扰人，而普通回合照常提醒。
//
// 为什么要假 DOM：仓库没有 jsdom 之类的依赖，而脚本只碰一小撮 DOM API，手写够用。按页面
// <body> 的静态标记建一棵假元素树，getElementById / createElement / classList / textContent
// 等照浏览器语义实现，顺手记账：标题改过几次、提示条弹过几次、弹的是什么。setTimeout 由
// 虚拟时钟驱动，只记录不自动触发，且返回递增正整数（返回 undefined 的话 scheduleSnapshot
// 的 `if (snapshotTimer) return` 拦不住重复调度）。不给 Notification / AudioContext——页面
// 自己会判断有没有；系统通知和提示音因此观测不到，由同在 notifyFinished 里的「标题 / 震动 /
// 提示条」代表「提醒了没有」。
//
// 吞错的大坑：connect() 里是 `try { handleStreamEvent(JSON.parse(event.data)) } catch (e) {}`，
// loadSnapshot() 末尾还有 `.catch(function () {})`。假 DOM 缺个方法时，脚本抛的 TypeError 会被
// 悄悄吞掉，表现为「什么都没发生」——恰好让「不提醒」类断言假绿。所以：
//   1. 执行前把脚本副本里的空 catch 插桩成上报（只改测试里执行的那份字符串，不碰生产代码），
//      console.error / console.warn 一并收集，每条用例结尾断言一个都没有；
//   2. 装置自检：喂一帧坏 JSON、让快照解析失败，两处被吞的错都必须看得见；
//   3. 基线：普通流 done 必须真的提醒（标题 / 震动 / 提示条）、徽章变「已完成」，证明这套
//      假环境跑得通页面主路径，「没提醒」的断言才有分量。
import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { monitorMarkdown } from '../src/monitor-markdown.tsx'

;(globalThis as typeof globalThis & { React: typeof React }).React = React

import type { RemoteMonitorSnapshot } from '../server/remote-monitor.ts'
import { renderRemoteMonitorPage } from '../server/remote-monitor-page.ts'

type FakeEvent = { type: string; [key: string]: unknown }
type Listener = (event: FakeEvent) => void

const decodeEntities = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')

const toCamelCase = (name: string) =>
  name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())

const describeError = (error: unknown) => {
  if (typeof error === 'object' && error !== null && 'stack' in error && typeof error.stack === 'string') {
    return error.stack
  }
  return String(error)
}

// ---------------------------------------------------------------------------
// 假 DOM
// ---------------------------------------------------------------------------

class FakeClassList {
  private readonly owner: FakeElement

  constructor(owner: FakeElement) {
    this.owner = owner
  }

  add(...names: string[]) {
    for (const name of names) {
      if (!this.owner.classNames.includes(name)) {
        this.owner.classNames.push(name)
      }
    }
  }

  remove(...names: string[]) {
    this.owner.classNames = this.owner.classNames.filter((name) => !names.includes(name))
  }

  contains(name: string) {
    return this.owner.classNames.includes(name)
  }

  toggle(name: string, force?: boolean) {
    const next = force === undefined ? !this.contains(name) : Boolean(force)
    if (next) {
      this.add(name)
    } else {
      this.remove(name)
    }
    return next
  }
}

class FakeElement {
  readonly tagName: string
  readonly isTextNode: boolean
  readonly classList: FakeClassList
  id = ''
  classNames: string[] = []
  children: FakeElement[] = []
  parentNode: FakeElement | null = null
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  hidden = false
  disabled = false
  open = false
  value = ''
  type = ''
  scrollHeight = 0
  scrollTop = 0
  clientHeight = 0
  readonly attributes = new Map<string, string>()
  readonly listeners = new Map<string, Listener[]>()
  // 每次写 textContent 记一笔：提示条弹了几次、弹的是什么，都靠它数。
  readonly textHistory: string[] = []
  private ownText = ''

  constructor(tagName: string, isTextNode = false) {
    this.tagName = isTextNode ? '#text' : tagName.toUpperCase()
    this.isTextNode = isTextNode
    this.classList = new FakeClassList(this)
  }

  static textNode(text: string) {
    const node = new FakeElement('#text', true)
    node.ownText = text
    return node
  }

  get className() {
    return this.classNames.join(' ')
  }

  set className(value: unknown) {
    this.classNames = String(value ?? '').split(/\s+/).filter(Boolean)
  }

  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value: unknown) {
    this.detachChildren()
    this.ownText = value === null || value === undefined ? '' : String(value)
    this.textHistory.push(this.ownText)
  }

  get innerText(): string {
    return this.textContent
  }

  set innerText(value: unknown) {
    this.textContent = value
  }

  get innerHTML(): string {
    return this.textContent
  }

  // 页面约定绝不用 innerHTML 插值 agent 输出；这里只按「清空后写纯文本」处理。
  set innerHTML(value: unknown) {
    this.textContent = String(value ?? '').replace(/<[^>]*>/g, '')
  }

  get childNodes() {
    return this.children
  }

  get firstChild() {
    return this.children[0] ?? null
  }

  get lastChild() {
    return this.children[this.children.length - 1] ?? null
  }

  get firstElementChild(): FakeElement | null {
    return this.children.find((child) => !child.isTextNode) ?? null
  }

  get lastElementChild(): FakeElement | null {
    return this.children.findLast((child) => !child.isTextNode) ?? null
  }

  get childElementCount() {
    return this.children.filter((child) => !child.isTextNode).length
  }

  get parentElement() {
    return this.parentNode
  }

  // 只给静态标记建树用：不记进 textHistory。
  appendText(text: string) {
    this.ownText += text
  }

  appendChild(child: FakeElement) {
    return this.insertBefore(child, null)
  }

  insertBefore(child: FakeElement, reference: FakeElement | null) {
    child.remove()
    const index = reference ? this.children.indexOf(reference) : -1
    if (index < 0) {
      this.children.push(child)
    } else {
      this.children.splice(index, 0, child)
    }
    child.parentNode = this
    return child
  }

  append(...nodes: unknown[]) {
    for (const node of nodes) {
      this.appendChild(toNode(node))
    }
  }

  prepend(...nodes: unknown[]) {
    const first = this.children[0] ?? null
    for (const node of nodes) {
      this.insertBefore(toNode(node), first)
    }
  }

  replaceChildren(...nodes: unknown[]) {
    this.detachChildren()
    this.ownText = ''
    this.append(...nodes)
  }

  removeChild(child: FakeElement) {
    const index = this.children.indexOf(child)
    if (index < 0) {
      throw new Error('假 DOM：removeChild 传进来的不是本元素的子节点')
    }
    this.children.splice(index, 1)
    child.parentNode = null
    return child
  }

  remove() {
    this.parentNode?.removeChild(this)
  }

  contains(node: unknown) {
    return isInside(node, this)
  }

  setAttribute(name: string, value: unknown) {
    const text = String(value)
    this.attributes.set(name, text)
    if (name === 'id') {
      this.id = text
    } else if (name === 'class') {
      this.className = text
    } else if (name === 'hidden') {
      this.hidden = true
    } else if (name === 'disabled') {
      this.disabled = true
    } else if (name === 'open') {
      this.open = true
    } else if (name === 'type') {
      this.type = text
    } else if (name === 'value') {
      this.value = text
    } else if (name.startsWith('data-')) {
      this.dataset[toCamelCase(name.slice(5))] = text
    }
  }

  getAttribute(name: string) {
    if (name === 'id') {
      return this.id || null
    }
    if (name === 'class') {
      return this.className || null
    }
    if (name === 'hidden') {
      return this.hidden ? '' : null
    }
    if (name === 'disabled') {
      return this.disabled ? '' : null
    }
    if (name.startsWith('data-')) {
      return this.dataset[toCamelCase(name.slice(5))] ?? null
    }
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string) {
    return this.getAttribute(name) !== null
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
    if (name === 'class') {
      this.classNames = []
    } else if (name === 'hidden') {
      this.hidden = false
    } else if (name === 'disabled') {
      this.disabled = false
    } else if (name === 'open') {
      this.open = false
    } else if (name.startsWith('data-')) {
      delete this.dataset[toCamelCase(name.slice(5))]
    }
  }

  toggleAttribute(name: string, force?: boolean) {
    const next = force === undefined ? !this.hasAttribute(name) : Boolean(force)
    if (next) {
      this.setAttribute(name, '')
    } else {
      this.removeAttribute(name)
    }
    return next
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
  }

  dispatchEvent(event: FakeEvent) {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) {
      listener(event)
    }
    return true
  }

  // 测试专用：模拟一次用户操作。没有命中测试，调用方自己保证语义（比如别去点看不见的按钮）。
  fire(type: string) {
    this.dispatchEvent({ type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} })
  }

  click() {
    this.fire('click')
  }

  focus() {}

  blur() {}

  scrollIntoView() {}

  getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }
  }

  matches(selector: string) {
    return matchesSelector(this, selector)
  }

  closest(selector: string) {
    return closestOf(this, selector)
  }

  querySelectorAll(selector: string) {
    return descendantsOf(this).filter((element) => matchesSelector(element, selector))
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null
  }

  private detachChildren() {
    for (const child of this.children) {
      child.parentNode = null
    }
    this.children = []
  }
}

const toNode = (node: unknown) => (node instanceof FakeElement ? node : FakeElement.textNode(String(node)))

const isInside = (node: unknown, container: FakeElement) => {
  for (let cursor = node instanceof FakeElement ? node : null; cursor; cursor = cursor.parentNode) {
    if (cursor === container) {
      return true
    }
  }
  return false
}

const descendantsOf = (root: FakeElement) => {
  const found: FakeElement[] = []
  const walk = (node: FakeElement) => {
    for (const child of node.children) {
      if (!child.isTextNode) {
        found.push(child)
        walk(child)
      }
    }
  }
  walk(root)
  return found
}

// 只支持「标签 / #id / .class 的组合」加后代组合符，够脚本和测试用；碰到别的直接报错，
// 报错会被吞错插桩收集到，不会悄悄当成「没匹配到」。
const matchesCompound = (element: FakeElement, compound: string) => {
  const parsed = /^([a-zA-Z][\w-]*|\*)?((?:[#.][\w-]+)*)$/.exec(compound)
  if (!parsed) {
    throw new Error(`假 DOM 不支持这个选择器：${compound}（需要的话扩展本测试的 matchesCompound）`)
  }
  const [, tag, rest] = parsed
  if (element.isTextNode) {
    return false
  }
  if (tag && tag !== '*' && element.tagName !== tag.toUpperCase()) {
    return false
  }
  return (rest.match(/[#.][\w-]+/g) ?? []).every((part) =>
    part.startsWith('#') ? element.id === part.slice(1) : element.classList.contains(part.slice(1)),
  )
}

const matchesSelector = (element: FakeElement, selector: string): boolean =>
  selector.split(',').some((single) => {
    const parts = single.trim().split(/\s+/)
    if (!matchesCompound(element, parts[parts.length - 1])) {
      return false
    }
    let cursor = element.parentNode
    for (let index = parts.length - 2; index >= 0; index -= 1) {
      while (cursor && !matchesCompound(cursor, parts[index])) {
        cursor = cursor.parentNode
      }
      if (!cursor) {
        return false
      }
      cursor = cursor.parentNode
    }
    return true
  })

const closestOf = (element: FakeElement, selector: string) => {
  for (let cursor: FakeElement | null = element; cursor; cursor = cursor.parentNode) {
    if (matchesSelector(cursor, selector)) {
      return cursor
    }
  }
  return null
}

const VOID_TAGS = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])

// 把页面 <body> 的静态标记（去掉 <script>）建成假元素树：初始的 hidden / class / id 都照抄
// 真实标记，getElementById 找到的就是标记里那个元素，不会「凭空造一个」。
const buildStaticDom = (html: string) => {
  const bodyMatch = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)
  assert.ok(bodyMatch, '页面里找不到 <body>')
  const markup = bodyMatch[1].replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  const documentElement = new FakeElement('html')
  const body = documentElement.appendChild(new FakeElement('body'))
  const stack: FakeElement[] = [body]
  for (const token of markup.matchAll(/<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g)) {
    const [, closingTag, openingTag, rawAttributes, text] = token
    const parent = stack[stack.length - 1]
    if (closingTag) {
      const index = stack.findLastIndex((element) => element.tagName === closingTag.toUpperCase())
      if (index > 0) {
        stack.length = index
      }
    } else if (openingTag) {
      const element = parent.appendChild(new FakeElement(openingTag))
      for (const attribute of rawAttributes.matchAll(/([^\s="'/]+)(?:\s*=\s*"([^"]*)")?/g)) {
        element.setAttribute(attribute[1], decodeEntities(attribute[2] ?? ''))
      }
      const selfClosing = /\/\s*$/.test(rawAttributes)
      if (!selfClosing && !VOID_TAGS.has(openingTag.toLowerCase())) {
        stack.push(element)
      }
    } else if (text && text.trim()) {
      parent.appendText(decodeEntities(text.trim()))
    }
  }
  return { documentElement, body }
}

// ---------------------------------------------------------------------------
// 吞错插桩：把空 catch（允许里面只有注释）改成上报。只改测试里执行的那份字符串。
// ---------------------------------------------------------------------------

const EMPTY_BLOCK = String.raw`\{(?:\s|//[^\n]*|/\*[\s\S]*?\*/)*\}`
const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`
const EMPTY_PROMISE_CATCH = new RegExp(
  String.raw`\.catch\(\s*(?:function\s*\(\s*(?:${IDENTIFIER})?\s*\)|\(\s*(?:${IDENTIFIER})?\s*\)\s*=>|${IDENTIFIER}\s*=>)\s*` +
    EMPTY_BLOCK +
    String.raw`\s*\)`,
  'g',
)
const EMPTY_TRY_CATCH = new RegExp(String.raw`catch\s*(?:\(\s*(${IDENTIFIER})\s*\))?\s*` + EMPTY_BLOCK, 'g')

const instrumentSwallowedErrors = (source: string) =>
  source
    .replace(EMPTY_PROMISE_CATCH, '.catch(function (__swallowed) { __reportSwallowed(__swallowed) })')
    .replace(EMPTY_TRY_CATCH, (_match, name: string | undefined) => {
      const binding = name ?? '__swallowed'
      return `catch (${binding}) { __reportSwallowed(${binding}) }`
    })

// ---------------------------------------------------------------------------
// 跑页面的装置
// ---------------------------------------------------------------------------

type StreamPayload = {
  streamId: string
  cardId?: string
  origin?: string
  event: string
  data?: unknown
}

type PendingTimer = { id: number; due: number; every: number; callback: () => void }

const CARD_ID = 'card-1'
const CARD_TITLE = '修复登录'

const buildSnapshot = (): RemoteMonitorSnapshot => ({
  generatedAt: 1,
  columns: [
    {
      id: 'col-1',
      title: '工作区 A',
      provider: 'claude',
      cards: [
        {
          id: CARD_ID,
          title: CARD_TITLE,
          provider: 'claude',
          model: 'claude-fable-5',
          // 故意是 idle：徽章若显示「运行中 / 已完成 / 出错」，只可能来自页面自己跟踪的流状态。
          status: 'idle',
        },
      ],
    },
  ],
})

// App 在上下文快满时自己发的 /compact 压缩回合。
const autoCompactEvent = (streamId: string, event: string, data: unknown = {}): StreamPayload => ({
  streamId,
  cardId: CARD_ID,
  origin: 'auto-compact',
  event,
  data,
})

// 普通回合（用户发的需求），负载里没有 origin。
const userTurnEvent = (streamId: string, event: string, data: unknown = {}): StreamPayload => ({
  streamId,
  cardId: CARD_ID,
  event,
  data,
})

// 用测试进程真的 setImmediate 冲干净微任务（沙箱里的 setTimeout 是假的）。
const flush = async () => {
  for (let round = 0; round < 3; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

type FakeHistoryEntry = { id: string; role: string; content: string; itemId?: string; activity?: unknown }

const bootMonitorPage = async (
  options: {
    failSnapshot?: boolean
    dispatch?: boolean
    closable?: boolean
    // 宽屏才能切分（窄屏 = 手机，只有一个分栏）。默认 390 = 手机。
    width?: number
    // 第一个工作区里再加几张卡（拖 tab 切分要至少两张）。
    extraCards?: Array<{ id: string; title: string }>
    // 两次打开页面共用的 localStorage（测「刷新后布局还在」）。
    storage?: Map<string, string>
  } = {},
) => {
  // 假主机的落库状态：测试中途改它，模拟「主机把新内容写盘了」。
  const server: {
    history: FakeHistoryEntry[]
    revision: string | undefined
    actions: unknown[]
    // 主机把这张卡关了：快照里不再有它，并记进 scope.closedCardIds（只在派发链接下有意义）。
    closedByHost: boolean
    // 对方自己关的：快照里没有它，也不进 closedCardIds。
    closedBySelf: boolean
    // 这张卡是不是本链接开的（页面据此给不给「关闭会话」）。
    closable: boolean
    actionStatus: number
    snapshotFetches: number
  } = {
    history: [],
    revision: undefined,
    actions: [],
    closedByHost: false,
    closedBySelf: false,
    closable: options.closable ?? true,
    actionStatus: 202,
    snapshotFetches: 0,
  }
  const html = renderRemoteMonitorPage()
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1])
  assert.ok(scripts.length > 0, '页面里找不到内联 <script>')
  const baseTitle = decodeEntities(/<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '')
  assert.ok(baseTitle, '页面里找不到 <title>')
  const { documentElement, body } = buildStaticDom(html)

  // 被吞掉的错误 + console.error / console.warn：每条用例结尾都要求为空。
  const pageErrors: string[] = []
  const reportPageError = (error: unknown) => {
    pageErrors.push(describeError(error))
  }

  const findById = (id: string) => descendantsOf(body).find((element) => element.id === id) ?? null
  const byId = (id: string) => {
    const element = findById(id)
    assert.ok(element, `页面里找不到 #${id}`)
    return element
  }

  // 标题：每次被写都记一笔，「改了几次、改成了什么」一目了然。
  const titleHistory: string[] = []
  let title = baseTitle
  const documentListeners = new Map<string, Listener[]>()
  const fakeDocument = {
    documentElement,
    body,
    hidden: false,
    visibilityState: 'visible',
    get title() {
      return title
    },
    set title(value: string) {
      title = String(value)
      titleHistory.push(title)
    },
    createElement: (tagName: string) => new FakeElement(tagName),
    createTextNode: (text: string) => FakeElement.textNode(String(text)),
    getElementById: findById,
    querySelector: (selector: string) => documentElement.querySelector(selector),
    querySelectorAll: (selector: string) => documentElement.querySelectorAll(selector),
    addEventListener: (type: string, listener: Listener) => {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener])
    },
    removeEventListener: (type: string, listener: Listener) => {
      documentListeners.set(type, (documentListeners.get(type) ?? []).filter((item) => item !== listener))
    },
    hasFocus: () => true,
  }

  // 虚拟时钟：定时器只记录，测试用 advance() 推进时间时才按到期顺序触发。
  let clock = 0
  let nextTimerId = 0
  const timers = new Map<number, PendingTimer>()
  const schedule = (callback: unknown, delay: unknown, repeat: boolean) => {
    nextTimerId += 1
    const wait = Math.max(0, Number(delay) || 0)
    timers.set(nextTimerId, {
      id: nextTimerId,
      due: clock + wait,
      every: repeat ? Math.max(1, wait) : 0,
      callback: typeof callback === 'function' ? () => callback() : () => {},
    })
    return nextTimerId
  }
  const cancel = (id: unknown) => {
    timers.delete(Number(id))
  }
  const advance = async (ms: number) => {
    const target = clock + ms
    await flush()
    for (let guard = 0; guard < 500; guard += 1) {
      let next: PendingTimer | undefined
      for (const timer of timers.values()) {
        if (timer.due <= target && (!next || timer.due < next.due)) {
          next = timer
        }
      }
      if (!next) {
        break
      }
      clock = next.due
      if (next.every > 0) {
        next.due += next.every
      } else {
        timers.delete(next.id)
      }
      next.callback()
      await flush()
    }
    clock = target
    await flush()
  }

  // 假服务端：/api/snapshot 回快照，/api/history 回空历史，/api/actions 一律 202。
  const respond = (status: number, readBody: () => Promise<unknown>) =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: readBody,
      text: async () => JSON.stringify(await readBody()),
    })
  const fakeFetch = (input: unknown, init?: { body?: string }) => {
    const url = new URL(String(input), 'http://192.168.1.2:8791')
    if (url.pathname === '/api/snapshot') {
      server.snapshotFetches += 1
      if (options.failSnapshot) {
        return respond(200, () => Promise.reject(new Error('坏快照：JSON 解析失败')))
      }
      const snapshot = buildSnapshot()
      for (const extra of options.extraCards ?? []) {
        snapshot.columns[0].cards.push({ ...snapshot.columns[0].cards[0], id: extra.id, title: extra.title })
      }
      if (server.revision !== undefined) {
        snapshot.columns[0].cards[0].revision = server.revision
      }
      if (options.dispatch) {
        snapshot.scope = {
          kind: 'dispatch',
          projectName: '工作区 A',
          access: 'own',
          closedCardIds: server.closedByHost ? [CARD_ID] : [],
        }
        if (server.closedByHost || server.closedBySelf) {
          snapshot.columns[0].cards = []
        } else {
          ;(snapshot.columns[0].cards[0] as { closable?: boolean }).closable = server.closable
        }
      }
      return respond(200, () => Promise.resolve(snapshot))
    }
    if (url.pathname === '/api/history') {
      const messages = server.history.map((entry) => ({ ...entry }))
      return respond(200, () => Promise.resolve({ messages }))
    }
    if (url.pathname === '/api/actions') {
      const action = JSON.parse(init?.body ?? 'null') as { type?: string } | null
      server.actions.push(action)
      if (action?.type === 'close-tab' && server.actionStatus === 202) {
        server.closedBySelf = true
      }
      if (server.actionStatus !== 202) {
        return respond(server.actionStatus, () => Promise.resolve({ message: 'rejected' }))
      }
      return respond(202, () => Promise.resolve({ accepted: true }))
    }
    return respond(404, () => Promise.resolve({ message: 'Not found.' }))
  }

  const eventSources: FakeEventSource[] = []
  class FakeEventSource {
    readonly url: string
    readonly listeners = new Map<string, Listener[]>()
    readyState = 1
    onopen: Listener | null = null
    onerror: Listener | null = null
    onmessage: Listener | null = null

    constructor(url: string) {
      this.url = String(url)
      eventSources.push(this)
    }

    addEventListener(type: string, listener: Listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
    }

    removeEventListener(type: string, listener: Listener) {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener))
    }

    close() {
      this.readyState = 2
    }
  }

  const vibrations: unknown[] = []
  const windowListeners = new Map<string, Listener[]>()
  const markup: string[] = []
  const sandbox: Record<string, unknown> = {
    monitorRenderer: {
      appearance() {},
      dispose() {},
      render(node: FakeElement, ...args: Parameters<typeof monitorMarkdown>) {
        const html = renderToStaticMarkup(monitorMarkdown(...args))
        markup.push(html)
        node.innerHTML = decodeEntities(html)
      },
    },
    document: fakeDocument,
    location: {
      search: '?token=t',
      pathname: '/',
      origin: 'http://192.168.1.2:8791',
      href: 'http://192.168.1.2:8791/?token=t',
    },
    URL,
    URLSearchParams,
    navigator: {
      userAgent: 'node-test',
      vibrate: (pattern: unknown) => {
        vibrations.push(pattern)
        return true
      },
    },
    fetch: fakeFetch,
    EventSource: FakeEventSource,
    setTimeout: (callback: unknown, delay?: unknown) => schedule(callback, delay, false),
    clearTimeout: cancel,
    setInterval: (callback: unknown, delay?: unknown) => schedule(callback, delay, true),
    clearInterval: cancel,
    requestAnimationFrame: (callback: unknown) => schedule(callback, 16, false),
    cancelAnimationFrame: cancel,
    innerHeight: 800,
    innerWidth: options.width ?? 390,
    localStorage: options.storage
      ? {
          getItem: (key: string) => options.storage?.get(key) ?? null,
          setItem: (key: string, value: string) => options.storage?.set(key, String(value)),
        }
      : undefined,
    scrollY: 0,
    pageYOffset: 0,
    scrollTo: () => {},
    scrollBy: () => {},
    addEventListener: (type: string, listener: Listener) => {
      windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener])
    },
    removeEventListener: (type: string, listener: Listener) => {
      windowListeners.set(type, (windowListeners.get(type) ?? []).filter((item) => item !== listener))
    },
    console: {
      log: () => {},
      info: () => {},
      debug: () => {},
      warn: (...args: unknown[]) => reportPageError(`console.warn: ${args.map(describeError).join(' ')}`),
      error: (...args: unknown[]) => reportPageError(`console.error: ${args.map(describeError).join(' ')}`),
    },
    __reportSwallowed: reportPageError,
  }
  // 页面的二次确认走 window.confirm；测试里由用例决定点「确定」还是「取消」。
  const controls = { confirmAnswer: true }
  sandbox.confirm = () => controls.confirmAnswer
  sandbox.window = sandbox
  sandbox.self = sandbox

  runInNewContext(instrumentSwallowedErrors(scripts.join('\n;\n')), sandbox, {
    filename: 'remote-monitor-page.inline.js',
  })
  await flush() // 等首屏 /api/snapshot 回来、列表画出来

  const emitRaw = (data: string) => {
    const listeners = eventSources.flatMap((source) => source.listeners.get('stream') ?? [])
    assert.ok(listeners.length > 0, '页面没有订阅 stream 事件')
    for (const listener of listeners) {
      listener({ type: 'stream', data })
    }
  }

  // 聚焦的分栏（窄屏只有一个）。
  const focusedPane = () => {
    const panes = byId('workspace').querySelectorAll('.pane')
    assert.ok(panes.length > 0, '页面上一个分栏都没有')
    return panes.find((pane) => pane.classList.contains('is-focused')) ?? panes[0]
  }
  const paneEl = (selector: string) => {
    const found = focusedPane().querySelectorAll(selector)
    assert.ok(found.length > 0, `聚焦的分栏里找不到 ${selector}`)
    return found[0]
  }
  const tabsOf = (cardTitle: string) =>
    byId('workspace')
      .querySelectorAll('.tab')
      .filter((tab) => tab.querySelectorAll('.tab-title').some((element) => element.textContent === cardTitle))
  const tabOf = (cardTitle: string) => {
    const matches = tabsOf(cardTitle)
    assert.equal(matches.length, 1, `应恰好有一个「${cardTitle}」tab，实际 ${matches.length} 个`)
    return matches[0]
  }

  const noticeTexts = () => byId('notice').textHistory.filter((text) => text !== '')

  return {
    server, markup,
    get confirmAnswer() {
      return controls.confirmAnswer
    },
    set confirmAnswer(value: boolean) {
      controls.confirmAnswer = value
    },
    // 在输入框里写字并点发送，等 /api/actions 回来。
    sendPrompt: async (text: string) => {
      ;(paneEl('.prompt-input') as unknown as { value: string }).value = text
      paneEl('.send-btn').click()
      await flush()
    },
    // 聚焦分栏的对话区里某段文字出现了几次。
    countInDetail: (needle: string) => paneEl('.pane-body').textContent.split(needle).length - 1,
    focusedPane,
    paneEl,
    tabOf,
    tabsOf,
    panes: () => byId('workspace').querySelectorAll('.pane'),
    baseTitle,
    document: fakeDocument,
    pageErrors,
    titleHistory,
    vibrations,
    eventSourceUrls: () => eventSources.map((source) => source.url),
    byId,
    noticeTexts,
    emitRaw,
    emit: (payload: StreamPayload) => emitRaw(JSON.stringify(payload)),
    // 服务端推来的具名事件（scope / revoked）。
    // 连接断开 / 恢复、页面切后台 / 回前台，都由测试手动触发。
    eventSourceCount: () => eventSources.length,
    fireOpen: async () => {
      const source = eventSources.at(-1)
      assert.ok(source, '页面没开 EventSource')
      source.readyState = 1
      source.onopen?.({ type: 'open' })
      await flush()
    },
    fireError: async (closed: boolean) => {
      const source = eventSources.at(-1)
      assert.ok(source, '页面没开 EventSource')
      source.readyState = closed ? 2 : 0
      source.onerror?.({ type: 'error' })
      await flush()
    },
    setVisible: async (visible: boolean) => {
      fakeDocument.hidden = !visible
      fakeDocument.visibilityState = visible ? 'visible' : 'hidden'
      for (const listener of documentListeners.get('visibilitychange') ?? []) {
        listener({ type: 'visibilitychange' })
      }
      await flush()
    },
    advance,
    emitNamed: async (name: string) => {
      for (const listener of eventSources.flatMap((source) => source.listeners.get(name) ?? [])) {
        listener({ type: name, data: '{}' })
      }
      await flush()
    },
    // 过 1.5 秒：够触发 1.2 秒后的重拉快照，不够触发提示条 4 秒后的自动收起。
    settle: () => advance(1500),
    // tab 上的状态点：title 就是状态文字（运行中 / 已完成 / 出错 / 空闲）。
    badgeOf: (cardTitle: string) => {
      const dots = tabOf(cardTitle).querySelectorAll('.tab-dot')
      assert.equal(dots.length, 1, `「${cardTitle}」tab 上应恰好有一个状态点`)
      return dots[0].getAttribute('title')
    },
    openCard: async (cardTitle: string) => {
      tabOf(cardTitle).click()
      await flush() // 等 /api/history 回来、对话区重绘
      assert.ok(tabOf(cardTitle).classList.contains('is-active'), `点了「${cardTitle}」却没切过去`)
    },
    detailText: () => paneEl('.pane-body').textContent,
    assertNotNotified: (context: string) => {
      assert.deepEqual(titleHistory, [], `${context}：不该改标题，实际改成了 ${JSON.stringify(titleHistory)}`)
      assert.equal(fakeDocument.title, baseTitle)
      assert.equal(vibrations.length, 0, `${context}：不该震动，实际震了 ${vibrations.length} 次`)
      assert.deepEqual(noticeTexts(), [], `${context}：不该弹提示条`)
      assert.equal(byId('notice').classList.contains('show'), false, `${context}：提示条不该处于显示状态`)
    },
    assertNoPageErrors: () => {
      assert.equal(
        pageErrors.length,
        0,
        `页面脚本有被吞掉的错误（多半是假 DOM 缺了什么，或页面脚本本身抛错）：\n${pageErrors.join('\n---\n')}`,
      )
    },
  }
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

test('装置自检：脚本里吞错的 catch 已插桩，坏帧和坏快照抛的错都看得见', async () => {
  const page = await bootMonitorPage()
  page.assertNoPageErrors()
  assert.deepEqual(page.eventSourceUrls(), ['/api/events?token=t'])

  page.emitRaw('{坏帧')
  assert.equal(
    page.pageErrors.length,
    1,
    '坏 JSON 帧抛的 SyntaxError 没被看见：stream 监听器里吞错的 catch 没插桩上，「不提醒」类断言会假绿',
  )
  assert.match(page.pageErrors[0], /SyntaxError/)

  const brokenSnapshot = await bootMonitorPage({ failSnapshot: true })
  assert.equal(brokenSnapshot.pageErrors.length, 1, 'loadSnapshot 里被吞的错没被看见：它的空 .catch 没插桩上')
  assert.match(brokenSnapshot.pageErrors[0], /坏快照/)
})

test('基线：普通流 done → 提醒一次（标题 / 震动 / 提示条）、徽章「已完成」、详情页「✅ 本轮已完成」', async () => {
  const page = await bootMonitorPage()
  assert.equal(page.badgeOf(CARD_TITLE), '空闲')

  page.emit(userTurnEvent('s-user', 'user_message', { content: '修一下登录' }))
  page.emit(userTurnEvent('s-user', 'delta', { content: '正在修…' }))
  await page.settle()
  assert.equal(page.badgeOf(CARD_TITLE), '运行中')
  page.assertNotNotified('普通流还在跑')

  page.emit(userTurnEvent('s-user', 'assistant_message', { itemId: 'm-1', content: '登录修好了' }))
  page.emit(userTurnEvent('s-user', 'done', {}))
  assert.equal(page.document.title, `✅ 1 个跑完 · ${page.baseTitle}`)
  assert.deepEqual(page.titleHistory, [`✅ 1 个跑完 · ${page.baseTitle}`])
  assert.equal(page.vibrations.length, 1)
  assert.deepEqual(page.noticeTexts(), [`${CARD_TITLE} 跑完了`])
  assert.equal(page.byId('notice').classList.contains('show'), true)
  assert.equal(page.badgeOf(CARD_TITLE), '已完成')

  await page.settle()
  assert.equal(page.badgeOf(CARD_TITLE), '已完成')
  await page.openCard(CARD_TITLE)
  assert.match(page.detailText(), /✅ 本轮已完成/)
  assert.match(page.detailText(), /登录修好了/)
  assert.equal(page.paneEl('.stop-btn').hidden, true)
  page.assertNoPageErrors()
})

// ---------------------------------------------------------------------------
// 自动压缩回合（负载带 origin: 'auto-compact'）
// ---------------------------------------------------------------------------

type MonitorPage = Awaited<ReturnType<typeof bootMonitorPage>>

const COMPACT_STREAM_ID = 's-compact'
const USER_STREAM_ID = 's-user'

// 自动压缩回合到了手机上是这个样子：服务端不广播它的 user_message（/compact 不是用户说的话，
// 见 server/chat-manager.ts 的 buildUserMessageEnvelope），所以先到的是 session；压缩成功会有
// 一条 compaction 活动；最后是 done / error。每条事件都带 origin。
const startAutoCompact = (page: MonitorPage) =>
  page.emit(autoCompactEvent(COMPACT_STREAM_ID, 'session', { sessionId: 'session-1' }))

const emitCompactionActivity = (page: MonitorPage) =>
  page.emit(
    autoCompactEvent(COMPACT_STREAM_ID, 'activity', { itemId: 'compact-1', kind: 'compaction', status: 'completed' }),
  )

test('自动压缩流进行中：徽章「运行中」、详情页停止按钮可见、不提醒', async () => {
  const page = await bootMonitorPage()
  assert.equal(page.badgeOf(CARD_TITLE), '空闲')

  startAutoCompact(page)
  await page.settle()
  assert.equal(page.badgeOf(CARD_TITLE), '运行中')

  await page.openCard(CARD_TITLE)
  assert.equal(page.paneEl('.stop-btn').hidden, false, '自动压缩还在跑，停止按钮应该可见')
  emitCompactionActivity(page)
  assert.match(page.detailText(), /上下文已压缩/)
  assert.equal(page.paneEl('.stop-btn').hidden, false, '还没 done，停止按钮应该一直可见')
  page.assertNotNotified('自动压缩流还在跑')
  page.assertNoPageErrors()
})

test('自动压缩流 done：不提醒、徽章回退到快照状态「空闲」、详情页不落「✅ 本轮已完成」', async () => {
  const page = await bootMonitorPage()
  startAutoCompact(page)
  await page.settle()
  assert.equal(page.badgeOf(CARD_TITLE), '运行中', '前提：压缩进行中徽章是「运行中」')

  emitCompactionActivity(page)
  page.emit(autoCompactEvent(COMPACT_STREAM_ID, 'done', {}))
  page.assertNotNotified('自动压缩流 done')
  assert.equal(
    page.badgeOf(CARD_TITLE),
    '空闲',
    '已结束的自动压缩流不该把徽章变成「已完成」，应回退到快照里的 idle',
  )

  await page.settle() // done 会安排重拉快照；拉回来以后也还是快照里的状态
  assert.equal(page.badgeOf(CARD_TITLE), '空闲')
  page.assertNotNotified('自动压缩流 done 之后重拉快照')

  await page.openCard(CARD_TITLE)
  const text = page.detailText()
  assert.match(text, /上下文已压缩/, '前提：详情页确实渲染了这条自动压缩流')
  assert.doesNotMatch(text, /本轮已完成/)
  assert.equal(page.paneEl('.stop-btn').hidden, true, '压缩已结束、快照里卡是 idle，停止按钮应隐藏')
  page.assertNoPageErrors()
})

test('自动压缩流 error：不提醒、详情页不落「❌ 本轮出错结束」、停止按钮和徽章回退到快照状态', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  startAutoCompact(page)
  assert.equal(page.paneEl('.stop-btn').hidden, false, '前提：压缩进行中停止按钮可见')

  page.emit(autoCompactEvent(COMPACT_STREAM_ID, 'error', { message: 'compact failed' }))
  page.assertNotNotified('自动压缩流 error')
  assert.equal(page.paneEl('.stop-btn').hidden, true, '压缩已出错结束、快照里卡是 idle，停止按钮应隐藏')
  assert.doesNotMatch(page.detailText(), /本轮出错结束/)

  await page.settle()
  page.assertNotNotified('自动压缩流 error 之后重拉快照')
  assert.equal(page.paneEl('.stop-btn').hidden, true)
  assert.doesNotMatch(page.detailText(), /本轮出错结束/)
  assert.equal(
    page.badgeOf(CARD_TITLE),
    '空闲',
    '已结束的自动压缩流不该把徽章变成「出错」，应回退到快照里的 idle',
  )
  page.assertNoPageErrors()
})

test('自动压缩流被停（done + stopped）：详情页照常落「⏹ 已停止」，但不提醒', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  startAutoCompact(page)
  assert.equal(page.paneEl('.stop-btn').hidden, false, '前提：压缩进行中停止按钮可见')

  page.emit(autoCompactEvent(COMPACT_STREAM_ID, 'done', { stopped: true }))
  assert.match(page.detailText(), /⏹ 已停止/)
  assert.equal(page.paneEl('.stop-btn').hidden, true)
  page.assertNotNotified('自动压缩流被停')

  await page.settle()
  assert.match(page.detailText(), /⏹ 已停止/)
  page.assertNotNotified('自动压缩流被停之后重拉快照')
  page.assertNoPageErrors()
})

test('自动压缩结束后，同卡紧接着的普通流 done：照常提醒且只算这一次（「✅ 1 个跑完」）', async () => {
  const page = await bootMonitorPage()
  startAutoCompact(page)
  emitCompactionActivity(page)
  page.emit(autoCompactEvent(COMPACT_STREAM_ID, 'done', {}))
  await page.settle()
  page.assertNotNotified('自动压缩流 done')

  page.emit(userTurnEvent(USER_STREAM_ID, 'user_message', { content: '修一下登录' }))
  page.emit(userTurnEvent(USER_STREAM_ID, 'assistant_message', { itemId: 'm-1', content: '登录修好了' }))
  page.emit(userTurnEvent(USER_STREAM_ID, 'done', {}))
  assert.deepEqual(
    page.titleHistory,
    [`✅ 1 个跑完 · ${page.baseTitle}`],
    '标题只该改一次，且计数只算普通流这一次',
  )
  assert.equal(page.vibrations.length, 1)
  assert.deepEqual(page.noticeTexts(), [`${CARD_TITLE} 跑完了`])
  assert.equal(page.badgeOf(CARD_TITLE), '已完成')

  await page.settle()
  assert.equal(page.badgeOf(CARD_TITLE), '已完成')
  await page.openCard(CARD_TITLE)
  const text = page.detailText()
  assert.match(text, /上下文已压缩/)
  assert.match(text, /登录修好了/)
  assert.equal(text.match(/本轮已完成/g)?.length ?? 0, 1, '只有最后一轮（普通流）落「✅ 本轮已完成」')
  page.assertNoPageErrors()
})

// ---------------------------------------------------------------------------
// 历史对话：以落库历史为底稿，实时流只补历史里还没有的那一截
// ---------------------------------------------------------------------------

test('会话正在跑时发消息：自己发的话立刻回显；主机落盘后由历史接手，不重复', async () => {
  // 用户 2026-12-01 报的现场：会话在跑时发的消息是插进当前回合的，主机不新开一轮，
  // 页面一条事件都收不到 —— 过去的表现就是「发完什么都没有」。
  const page = await bootMonitorPage()
  page.emit(userTurnEvent('s-1', 'user_message', { content: '先做登录页' }))
  page.emit(userTurnEvent('s-1', 'delta', { content: '正在写…' }))
  await page.openCard(CARD_TITLE)

  await page.sendPrompt('顺便把注册页也做了')
  assert.deepEqual(page.server.actions, [{ type: 'send-message', cardId: CARD_ID, prompt: '顺便把注册页也做了' }])
  assert.equal(page.countInDetail('顺便把注册页也做了'), 1, '发出去的话必须立刻出现在对话里')
  assert.equal(page.paneEl('.pane-body').querySelectorAll('.pending').length, 1)
  assert.equal((page.paneEl('.prompt-input') as unknown as { value: string }).value, '')

  // 主机把这条消息落盘了（快照指纹变了）→ 页面后台重拉历史，回显交接给历史。
  page.server.history = [
    { id: 'u-1', role: 'user', content: '先做登录页' },
    { id: 'u-2', role: 'user', content: '顺便把注册页也做了' },
  ]
  page.server.revision = '2:u-2:9'
  await page.settle()

  assert.equal(page.countInDetail('顺便把注册页也做了'), 1)
  assert.equal(page.countInDetail('先做登录页'), 1, '流里的开场白和历史里的同一句不能出现两遍')
  assert.equal(page.paneEl('.pane-body').querySelectorAll('.pending').length, 0)
  assert.equal(page.countInDetail('正在写…'), 1, '还在跑的这一轮照常显示实时输出')
  assert.deepEqual(page.pageErrors, [])
})

test('回合结束、主机落盘后重拉历史：流里的内容不重复，前面说过的同一句「继续」也不被吞', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'u-1', role: 'user', content: '继续' },
    { id: 'claude:s-old:item:a1', role: 'assistant', content: '第一轮的回答', itemId: 'a1' },
  ]
  page.server.revision = '2:claude:s-old:item:a1:6'
  await page.settle()
  await page.openCard(CARD_TITLE)
  assert.equal(page.countInDetail('继续'), 1)

  // 第二轮：又发了一次「继续」。历史还没更新，新的这句必须显示出来。
  page.emit(userTurnEvent('s-2', 'user_message', { content: '继续' }))
  page.emit(userTurnEvent('s-2', 'assistant_message', { itemId: 'a2', content: '第二轮的回答' }))
  assert.equal(page.countInDetail('继续'), 2, '同文的新消息不能因为历史里有过一句就被吞掉')
  assert.equal(page.countInDetail('第二轮的回答'), 1)

  page.emit(userTurnEvent('s-2', 'done'))
  page.server.history = [
    ...page.server.history,
    { id: 'u-2', role: 'user', content: '继续' },
    { id: 'claude:s-2:item:a2', role: 'assistant', content: '第二轮的回答', itemId: 'a2' },
  ]
  page.server.revision = '4:claude:s-2:item:a2:6'
  await page.settle()

  assert.equal(page.countInDetail('继续'), 2)
  assert.equal(page.countInDetail('第一轮的回答'), 1)
  assert.equal(page.countInDetail('第二轮的回答'), 1, '历史接手后流里的回答不能再画一遍')
  assert.match(page.detailText(), /✅ 本轮已完成/)
  assert.deepEqual(page.pageErrors, [])
})

for (const [kind, content] of [
  ['残缺链接', '['.repeat(50_000) + '原文'],
  ['未闭合网址', '[x](https://'.repeat(14_000) + '原文'],
  ['表格分隔行', '|标题|\n|' + ' '.repeat(45_000) + '原文'],
  ['思考中的空行', '上文' + '\n'.repeat(45_000) + '原文'],
] as const) {
  test('监工冷显示不因' + kind + '卡住或丢字', async () => {
    const page = await bootMonitorPage()
    await page.openCard(CARD_TITLE)
    const payload = kind === '思考中的空行'
      ? userTurnEvent('s', 'activity', { kind: 'reasoning', itemId: 'r', text: content })
      : userTurnEvent('s', 'assistant_message', { itemId: 'a', content })
    const before = performance.now()
    runInNewContext('emit(payload)', { emit: page.emit, payload }, { timeout: 8_000 })
    const elapsed = performance.now() - before
    page.assertNoPageErrors()
    assert.ok(page.detailText().includes('原文'))
    assert.ok(elapsed < 500, 'cold monitor render stalled for ' + elapsed + ' ms')
  })
}

test('监工保留残缺链接，后面的链接与图片仍正常处理', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  page.emit(userTurnEvent('s', 'assistant_message', {
    itemId: 'a', content: '[未完](https://bad path [说明](https://example.test) ![图例](local.png) [原文](local.txt)',
  }))
  page.assertNoPageErrors()
  const html = page.markup.at(-1)!
  assert.match(html, /未完/)
  assert.match(html, /href="https:\/\/example.test"/)
  assert.match(html, /<img [^>]*src="\/api\/chat-resource\?[^"]*src=local.png"/)
  assert.match(html, /alt="图例"/)
  assert.doesNotMatch(html, /图片 ·|href="local.txt"/)
})

test('监工断线重挂：回放只接新字，真实重复字、交错回答和开场消息各归原位', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  await page.fireOpen()
  const emit = (event: string, data: unknown) => page.emit(userTurnEvent('s-replay', event, data))
  emit('user_message', { content: '讲个笑话' })
  emit('delta', { itemId: 'a', content: '哈哈' })
  emit('delta', { segmentId: 'b', content: '答' })
  await page.fireError(false)
  await page.fireOpen()
  emit('user_message', { content: '讲个笑话' })
  emit('delta', { itemId: 'a', content: '哈哈', replayOffset: 0 })
  emit('delta', { segmentId: 'b', content: '答复', replayOffset: 0 })
  emit('delta', { itemId: 'a', content: '哈' })
  assert.equal(page.countInDetail('讲个笑话'), 1)
  assert.match(page.detailText(), /哈哈哈答复/)
  emit('assistant_message', { itemId: 'a', content: '已修改' })
  emit('delta', { segmentId: 'b', content: '完毕' })
  assert.match(page.detailText(), /已修改答复完毕/)
  emit('assistant_message', { itemId: 'a', content: '' })
  assert.doesNotMatch(page.detailText(), /已修改|哈哈/)
  assert.equal(page.countInDetail('答复完毕'), 1)
  page.assertNoPageErrors()
})

test('监工重挂：中间断开的文字由历史补齐，未存完的历史不能抢走终态', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  const emit = (event: string, data: unknown) => page.emit(userTurnEvent('gone', event, data))
  emit('delta', { itemId: 'a', content: '甲' })
  await page.fireError(false)
  await page.fireOpen()
  emit('delta', { itemId: 'a', content: '丁', replayOffset: 3 })
  page.server.history = [{ id: 'claude:gone:item:a', role: 'assistant', itemId: 'a', content: '甲乙丙' }]
  page.server.revision = '1:claude:gone:item:a:3'
  await page.settle()
  assert.match(page.detailText(), /甲乙丙丁/)
  emit('assistant_message', { itemId: 'a', content: '最终版。' })
  emit('done', {})
  await page.settle()
  assert.match(page.detailText(), /最终版。/)
  assert.doesNotMatch(page.detailText(), /甲乙丙/)
  page.assertNoPageErrors()
})

test('监工补前缀：对齐 Claude 存档已去掉的首空白，不把首字母当空白', async () => {
  const page = await bootMonitorPage()
  page.server.history = [{ id: 'claude:late:item:a', role: 'assistant', itemId: 'a', content: 'start' }]
  page.server.revision = '1:claude:late:item:a:5'
  await page.settle()
  await page.openCard(CARD_TITLE)
  page.emit(userTurnEvent('late', 'delta', { itemId: 'a', content: 'rt!', replayOffset: 7, replayLeading: 4 }))
  assert.match(page.detailText(), /start!/)
  assert.equal(page.countInDetail('rt'), 1)
})

test('监工晚加入：只收到本轮尾段时按位置拼回历史，不遮住同轮较早的答复', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'claude:long:item:old', role: 'assistant', content: '前一步。', itemId: 'old' },
    { id: 'claude:long:item:a', role: 'assistant', content: '完整前缀尾', itemId: 'a' },
    { id: 'part', role: 'assistant', content: '哈哈' },
  ]
  page.server.revision = '3:part:2'
  await page.settle()
  await page.openCard(CARD_TITLE)
  const emit = (data: unknown) => page.emit(userTurnEvent('long', 'delta', data))
  emit({ itemId: 'a', content: '尾段', replayOffset: 4 })
  emit({ segmentId: 'part', content: '哈', replayOffset: 1 })
  emit({ segmentId: 'part', content: '哈' })
  assert.match(page.detailText(), /前一步。完整前缀尾段哈哈哈/)
  assert.equal(page.countInDetail('前一步。'), 1)
  assert.equal(page.countInDetail('哈哈'), 1)
  page.emit(userTurnEvent('long', 'assistant_message', { itemId: 'a', content: '' }))
  assert.doesNotMatch(page.detailText(), /前缀|尾段/)
  assert.match(page.detailText(), /前一步。哈哈哈/)
  page.assertNoPageErrors()
})

test('监工回放：旧轮同编号不遮新回答，无编号片段与本轮已存历史不重复', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'claude:past:item:0', role: 'assistant', content: '上一轮', itemId: '0' },
    { id: 'segment', role: 'assistant', content: '当前' },
  ]
  page.server.revision = '2:segment:2'
  await page.settle()
  await page.openCard(CARD_TITLE)
  page.emit(userTurnEvent('this-turn', 'delta', { segmentId: 'segment', content: '当前', replayOffset: 0 }))
  page.emit(userTurnEvent('this-turn', 'assistant_message', { segmentId: 'segment', itemId: '0', content: '当前答案' }))
  assert.equal(page.countInDetail('上一轮'), 1)
  assert.equal(page.countInDetail('当前答案'), 1)
  assert.equal(page.countInDetail('当前'), 1)
  page.assertNoPageErrors()
})

test('回合中途重拉到半截历史：实时流优先，同一段回答不出现两遍', async () => {
  const page = await bootMonitorPage()
  page.emit(userTurnEvent('s-1', 'user_message', { content: '写个总结' }))
  page.emit(userTurnEvent('s-1', 'assistant_message', { itemId: 'a1', content: '总结：一二三四五' }))
  // 主机中途落过一次盘，只写进了前半截。
  page.server.history = [
    { id: 'u-1', role: 'user', content: '写个总结' },
    { id: 'claude:s-1:item:a1', role: 'assistant', content: '总结：一二', itemId: 'a1' },
  ]
  page.server.revision = '2:claude:s-1:item:a1:5'
  await page.settle()
  await page.openCard(CARD_TITLE)

  assert.equal(page.countInDetail('总结：一二三四五'), 1)
  assert.equal(page.countInDetail('总结：一二'), 1, '半截历史不能和完整的实时文本同时出现')
  assert.equal(page.countInDetail('写个总结'), 1)
  assert.deepEqual(page.pageErrors, [])
})

// ---------------------------------------------------------------------------
// 会话被主机关掉
// ---------------------------------------------------------------------------

test('主机关掉了打开着的会话：tab 没了，并说明是被主机关闭的', async () => {
  // 用户 2026-12-01 现场：主机把对方开的会话当成自己的关了，对方页面毫无表示。
  const page = await bootMonitorPage({ dispatch: true })
  await page.openCard(CARD_TITLE)

  page.server.closedByHost = true
  await page.emitNamed('scope')

  assert.equal(page.tabsOf(CARD_TITLE).length, 0, '会话没了，tab 不能还留着')
  assert.deepEqual(page.noticeTexts(), ['这个会话已被主机关闭'])
  assert.equal(page.byId('notice').classList.contains('is-error'), true)
  // 提示条几秒就收起；空了以后得留一句常驻的说明，不能看着像从没开过会话。
  assert.match(page.paneEl('.pane-body').textContent, /之前的会话已被主机关闭/)
  assert.equal(page.paneEl('.pane-composer').hidden, true, '没有会话时不该留着输入框')
  page.assertNoPageErrors()
})

test('向已被主机关闭的会话发消息：不谎报「已发送」，不留回显', async () => {
  const page = await bootMonitorPage({ dispatch: true })
  await page.openCard(CARD_TITLE)

  page.server.closedByHost = true
  page.server.actionStatus = 410
  await page.sendPrompt('还在吗')

  assert.deepEqual(page.noticeTexts(), ['这个会话已被主机关闭'])
  assert.equal(page.tabsOf(CARD_TITLE).length, 0)
  page.assertNoPageErrors()
})

// 2026-12-02 用户：远程网页加个关闭会话，「加个叉叉就行」。
test('点 tab 上的 ×：确认后发 close-tab，tab 消失，不说成「被主机关闭」', async () => {
  const page = await bootMonitorPage({ dispatch: true })
  const closeBtn = page.tabOf(CARD_TITLE).querySelectorAll('.tab-close')[0]
  assert.ok(closeBtn, '自己开的会话 tab 上要有 ×')
  assert.equal(closeBtn.hidden, false)

  page.confirmAnswer = false
  closeBtn.click()
  await page.settle()
  assert.deepEqual(page.server.actions, [], '点了取消就什么都不发')
  assert.equal(page.tabsOf(CARD_TITLE).length, 1)

  page.confirmAnswer = true
  closeBtn.click()
  await page.settle()
  assert.deepEqual(page.server.actions, [{ type: 'close-tab', cardId: CARD_ID }])
  assert.equal(page.tabsOf(CARD_TITLE).length, 0)
  assert.deepEqual(page.noticeTexts(), ['会话已关闭'])
  assert.doesNotMatch(page.paneEl('.pane-body').textContent, /主机关闭/)
  page.assertNoPageErrors()
})

test('× 的范围：派发链接只能关自己开的；手机监工（主机本人）什么都能关', async () => {
  const shared = await bootMonitorPage({ dispatch: true, closable: false })
  assert.equal(shared.tabOf(CARD_TITLE).querySelectorAll('.tab-close')[0].hidden, true, '主机的会话放开了也不给关')
  shared.assertNoPageErrors()

  const owner = await bootMonitorPage()
  const ownerClose = owner.tabOf(CARD_TITLE).querySelectorAll('.tab-close')[0]
  assert.equal(ownerClose.hidden, false)
  ownerClose.click()
  await owner.settle()
  assert.deepEqual(owner.server.actions, [{ type: 'close-tab', cardId: CARD_ID }])
  owner.assertNoPageErrors()
})

// 2026-12-02 用户：远程网页的视图要和 Chill Vibe 统一，「可以随意切分分配布局的 tab」。
const dragTabTo = async (
  page: MonitorPage,
  cardTitle: string,
  targetPane: ReturnType<MonitorPage['focusedPane']>,
  where: { x: number; y: number },
) => {
  const tab = page.tabOf(cardTitle)
  assert.equal((tab as unknown as { draggable: boolean }).draggable, true, '宽屏下 tab 要能拖')
  const main = targetPane.querySelectorAll('.pane-main')[0]
  ;(main as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0,
  })
  const event = (type: string) => ({
    type,
    clientX: where.x,
    clientY: where.y,
    target: main,
    relatedTarget: null,
    dataTransfer: { effectAllowed: '', setData: () => {}, files: [] },
    preventDefault: () => {},
    stopPropagation: () => {},
  })
  tab.dispatchEvent(event('dragstart'))
  main.dispatchEvent(event('dragover'))
  main.dispatchEvent(event('drop'))
  tab.dispatchEvent(event('dragend'))
  await page.settle()
}

test('宽屏拖 tab 到对话区右边缘：切出一个新分栏，各显示各的会话；刷新后布局还在', async () => {
  const storage = new Map<string, string>()
  const extraCards = [{ id: 'card-2', title: '重构支付' }]
  const page = await bootMonitorPage({ width: 1280, extraCards, storage })
  assert.equal(page.panes().length, 1, '开始只有一个分栏')
  await dragTabTo(page, '重构支付', page.focusedPane(), { x: 980, y: 400 })

  const panes = page.panes()
  assert.equal(panes.length, 2, '拖到右边缘要切出第二个分栏')
  const titlesIn = (pane: (typeof panes)[number]) =>
    pane.querySelectorAll('.tab-title').map((element) => element.textContent)
  assert.deepEqual(titlesIn(panes[0]), [CARD_TITLE])
  assert.deepEqual(titlesIn(panes[1]), ['重构支付'], '新分栏在右边')
  assert.equal(panes[1].classList.contains('is-focused'), true, '拖过去的那个分栏聚焦')
  assert.equal(
    panes.every((pane) => !pane.querySelectorAll('.pane-composer')[0].hidden),
    true,
    '每个分栏各有输入框',
  )
  page.assertNoPageErrors()

  const reloaded = await bootMonitorPage({ width: 1280, extraCards, storage })
  assert.equal(reloaded.panes().length, 2, '布局存在本机，刷新后还在')
  reloaded.assertNoPageErrors()
})

test('宽屏拖 tab 到别的分栏中间：并进去；拖空的分栏自动收掉', async () => {
  const page = await bootMonitorPage({ width: 1280, extraCards: [{ id: 'card-2', title: '重构支付' }] })
  await dragTabTo(page, '重构支付', page.focusedPane(), { x: 500, y: 790 })
  assert.equal(page.panes().length, 2, '拖到底边 = 上下切分')
  await dragTabTo(page, '重构支付', page.panes()[0], { x: 500, y: 400 })
  assert.equal(page.panes().length, 1, '下面的分栏空了要收掉')
  assert.deepEqual(
    page.panes()[0].querySelectorAll('.tab-title').map((element) => element.textContent),
    [CARD_TITLE, '重构支付'],
  )
  page.assertNoPageErrors()
})

test('手机窄屏：只有一个分栏，tab 栏里是全部会话；tab 不能拖', async () => {
  const page = await bootMonitorPage({ extraCards: [{ id: 'card-2', title: '重构支付' }] })
  assert.equal(page.panes().length, 1)
  assert.equal((page.tabOf('重构支付') as unknown as { draggable: boolean }).draggable, false)
  await page.openCard('重构支付')
  assert.equal(page.tabOf(CARD_TITLE).classList.contains('is-active'), false)
  page.assertNoPageErrors()
})

// 症状：2026-12-02 用户——局域网远程网页更新不及时，有时要刷新才有最新状态。
// 根因：页面只在流事件时重拉快照；电脑端只落盘不起新流的改动收不到，
//   手机切后台 / 断网回来后也不补拉，连接彻底断了也不重连。
test('主机推 state：重拉快照，打开着的会话也跟着拉到新历史', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  const before = page.server.snapshotFetches
  page.server.history = [
    { id: 'u-9', role: 'user', content: '电脑端插的一句话' },
  ]
  page.server.revision = '1:u-9:8'
  await page.emitNamed('state')
  await page.settle()
  assert.ok(page.server.snapshotFetches > before, '收到 state 要重拉快照')
  assert.equal(page.countInDetail('电脑端插的一句话'), 1)
  page.assertNoPageErrors()
})

test('断线重连上：补拉一次快照（第一次连上不重复拉）', async () => {
  const page = await bootMonitorPage()
  await page.fireOpen()
  await page.settle()
  const afterFirstOpen = page.server.snapshotFetches
  assert.equal(afterFirstOpen, 1, '首次连上时首屏快照已经拉过，不该再拉')
  await page.fireError(false)
  await page.fireOpen()
  await page.settle()
  assert.ok(page.server.snapshotFetches > afterFirstOpen, '重连上要补拉快照')
  page.assertNoPageErrors()
})

test('手机切回前台：补拉快照；连接已彻底断开就重新连', async () => {
  const page = await bootMonitorPage()
  await page.fireOpen()
  await page.setVisible(false)
  await page.fireError(true)
  const fetchesWhileHidden = page.server.snapshotFetches
  const sourcesBefore = page.eventSourceCount()
  await page.setVisible(true)
  await page.settle()
  assert.ok(page.server.snapshotFetches > fetchesWhileHidden, '回前台要补拉快照')
  assert.ok(page.eventSourceCount() > sourcesBefore, '连接已关闭，回前台要重新连')
  page.assertNoPageErrors()
})

test('连接彻底断开（浏览器不再自动重连）：过几秒自己重连', async () => {
  const page = await bootMonitorPage()
  await page.fireOpen()
  const sourcesBefore = page.eventSourceCount()
  await page.fireError(true)
  await page.advance(10_000)
  assert.ok(page.eventSourceCount() > sourcesBefore, '断开后要自动重连')
  page.assertNoPageErrors()
})

// A6（2026-12-03 用户确认）：AI 问二选一 / 多选时，手机上直接点选项回答，不用手打。
// 行为对齐桌面提问卡（src/components/StructuredBlocks.tsx AskUserQuestionCard）：
// 单题点一下 = 把选项作为回复发出去；多题逐题点选、全部选完后「提交回答」，
// 发出去的格式与桌面一致（`[n] 问题 → 选项` 一行一题），主机据此认出「这题已答」。
const askActivity = (itemId: string, questions: Array<{ question: string; options: string[] }>) => ({
  itemId,
  kind: 'ask-user',
  status: 'completed',
  question: questions[0].question,
  header: '',
  multiSelect: false,
  options: questions[0].options.map((label) => ({ label, description: '' })),
  ...(questions.length > 1
    ? {
        questions: questions.map((entry) => ({
          question: entry.question,
          header: '',
          multiSelect: false,
          options: entry.options.map((label) => ({ label, description: label + ' 的说明' })),
        })),
      }
    : {}),
})

const askOptions = (page: MonitorPage) => page.paneEl('.pane-body').querySelectorAll('.ask-option')
const sentPrompts = (page: MonitorPage) =>
  (page.server.actions as Array<{ type?: string; prompt?: string }>)
    .filter((action) => action.type === 'send-message')
    .map((action) => action.prompt)

test('提问卡单题：选项是按钮，点一下就把这个选项发出去，之后整张卡锁住', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'u-1', role: 'user', content: '帮我选个方案' },
    { id: 'claude:s-1:item:q1', role: 'assistant', content: '', itemId: 'q1', activity: askActivity('q1', [{ question: '用哪种存储？', options: ['SQLite', 'JSON 文件'] }]) },
  ]
  page.server.revision = '2:q1'
  await page.settle()
  await page.openCard(CARD_TITLE)

  const options = askOptions(page)
  assert.equal(options.length, 2, '两个选项都应是可点的按钮')
  assert.equal(options[0].tagName, 'BUTTON')
  assert.equal(options[1].disabled, false)
  options[1].click()
  await flush()

  assert.deepEqual(sentPrompts(page), ['JSON 文件'])
  assert.equal(page.countInDetail('JSON 文件'), 2, '选项本身 + 自己发出去的回显各一次')
  const locked = askOptions(page)
  assert.ok(locked.every((option) => option.disabled), '答过之后选项不能再点')
  assert.ok(locked[1].classList.contains('is-selected'), '选中的那个要标出来')

  locked[0].click()
  await flush()
  assert.deepEqual(sentPrompts(page), ['JSON 文件'], '锁住后再点不能再发')
  page.assertNoPageErrors()
})

test('提问卡单题：以 - 或 / 开头的选项按桌面规矩包一层「我选择：」，免得被当成命令', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'claude:s-1:item:q1', role: 'assistant', content: '', itemId: 'q1', activity: askActivity('q1', [{ question: '下一步？', options: ['/compact', '继续'] }]) },
  ]
  page.server.revision = '1:q1'
  await page.settle()
  await page.openCard(CARD_TITLE)
  askOptions(page)[0].click()
  await flush()
  assert.deepEqual(sentPrompts(page), ['我选择：/compact'])
  page.assertNoPageErrors()
})

test('提问卡多题：逐题点选，全部选完才能提交，发出去的格式与桌面一致', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    {
      id: 'claude:s-1:item:q1',
      role: 'assistant',
      content: '',
      itemId: 'q1',
      activity: askActivity('q1', [
        { question: '用哪种存储？', options: ['SQLite', 'JSON 文件'] },
        { question: '要不要加缓存？', options: ['要', '不要'] },
      ]),
    },
  ]
  page.server.revision = '1:q1'
  await page.settle()
  await page.openCard(CARD_TITLE)

  const submit = () => page.paneEl('.ask-submit')
  assert.equal(askOptions(page).length, 4)
  assert.equal(submit().disabled, true, '没答完不能提交')

  askOptions(page)[0].click()
  await flush()
  assert.deepEqual(sentPrompts(page), [], '多题时点一个选项只是选中，不立刻发')
  assert.ok(askOptions(page)[0].classList.contains('is-selected'))
  assert.equal(submit().disabled, true)

  askOptions(page)[1].click() // 改主意
  askOptions(page)[3].click()
  await flush()
  assert.equal(askOptions(page)[0].classList.contains('is-selected'), false)
  assert.equal(submit().disabled, false)

  submit().click()
  await flush()
  assert.deepEqual(sentPrompts(page), ['[1] 用哪种存储？ → JSON 文件\n[2] 要不要加缓存？ → 不要'])
  assert.ok(askOptions(page).every((option) => option.disabled))
  page.assertNoPageErrors()
})

test('提问卡已经答过（主机或别处答的）：选项锁住并标出答案；实时流里新来的提问照样能点', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'claude:s-1:item:q1', role: 'assistant', content: '', itemId: 'q1', activity: askActivity('q1', [{ question: '用哪种存储？', options: ['SQLite', 'JSON 文件'] }]) },
    { id: 'u-2', role: 'user', content: 'SQLite' },
  ]
  page.server.revision = '2:u-2'
  await page.settle()
  await page.openCard(CARD_TITLE)

  const answered = askOptions(page)
  assert.ok(answered.every((option) => option.disabled), '后面已经有回答，不能再点')
  assert.ok(answered[0].classList.contains('is-selected'))

  page.emit(userTurnEvent('s-2', 'activity', askActivity('q2', [{ question: '要不要写测试？', options: ['要', '不要'] }])))
  await flush()
  const all = askOptions(page)
  assert.equal(all.length, 4)
  assert.equal(all[2].disabled, false, '最新一张没答过的提问要能点')
  all[2].click()
  await flush()
  assert.deepEqual(sentPrompts(page), ['要'])
  page.assertNoPageErrors()
})

// 2026-12-11：远端页命令类别标签要对齐电脑端的 summarizeCommandDisplay——先剥 PowerShell
// 编码前导、按 basename 归类，而不是把 `[Console]::OutputEncoding` 或 `/usr/bin/git` 当命令名。
test('命令活动按电脑端规则归类：Git 命令 / 读取文件 / 包管理命令，并剥掉编码前导', async () => {
  const page = await bootMonitorPage()
  const commandActivity = (itemId: string, command: string) => ({
    itemId,
    kind: 'command',
    status: 'completed',
    command,
  })
  page.server.history = [
    { id: 'claude:s-1:item:c1', role: 'assistant', content: '', itemId: 'c1', activity: commandActivity('c1', 'git status') },
    { id: 'claude:s-1:item:c2', role: 'assistant', content: '', itemId: 'c2', activity: commandActivity('c2', '[Console]::OutputEncoding = [Text.Encoding]::UTF8; cat foo') },
    { id: 'claude:s-1:item:c3', role: 'assistant', content: '', itemId: 'c3', activity: commandActivity('c3', 'pnpm test') },
    { id: 'claude:s-1:item:c4', role: 'assistant', content: '', itemId: 'c4', activity: commandActivity('c4', '/usr/bin/git log --oneline') },
  ]
  page.server.revision = '4:c4'
  await page.settle()
  await page.openCard(CARD_TITLE)

  const labels = page.paneEl('.pane-body').querySelectorAll('.cmd-label').map((element) => element.textContent)
  assert.deepEqual(labels, ['Git 命令', '读取文件', '包管理命令', 'Git 命令'])
  page.assertNoPageErrors()
})

// 中转站把整页网页塞进一条消息时，单条正文可达几十万字；逐段 Markdown 正则会让流式
// 每个增量都重跑全文。超长正文退化成单个 <pre>，内容不丢。
test('超长助手正文退化为单个代码块渲染，内容不丢', async () => {
  const page = await bootMonitorPage()
  const longText = 'x'.repeat(200_001)
  page.server.history = [{ id: 'a1', role: 'assistant', content: longText, itemId: 'a1' }]
  page.server.revision = '1:a1'
  await page.settle()
  await page.openCard(CARD_TITLE)

  assert.equal(page.countInDetail(longText), 1)
  assert.ok(page.paneEl('.pane-body').querySelectorAll('pre').length >= 1, '超长正文应退化成 <pre>')
  page.assertNoPageErrors()
})

// 2026-12-04 用户：「局域网那个远程，模型和思考度应该默认上次用过的那个」。
test('新建会话默认用这台设备上次用过的模型和档位；刷新页面后还记得', async () => {
  const storage = new Map<string, string>()
  const fresh = await bootMonitorPage({ storage })
  fresh.paneEl('.tab-add').click()
  await fresh.settle()
  assert.deepEqual(fresh.server.actions, [{ type: 'add-tab', columnId: 'col-1' }], '从没用过：不带，交给主机默认')

  await fresh.openCard(CARD_TITLE)
  await fresh.sendPrompt('开工')
  fresh.paneEl('.tab-add').click()
  await fresh.settle()
  assert.deepEqual(fresh.server.actions.at(-1), {
    type: 'add-tab',
    columnId: 'col-1',
    provider: 'claude',
    model: 'claude-fable-5',
  })
  fresh.assertNoPageErrors()

  const reloaded = await bootMonitorPage({ storage })
  reloaded.paneEl('.tab-add').click()
  await reloaded.settle()
  assert.deepEqual(reloaded.server.actions, [
    { type: 'add-tab', columnId: 'col-1', provider: 'claude', model: 'claude-fable-5' },
  ])
  reloaded.assertNoPageErrors()
})

test('监工晚加入：补写较早回复不改变它和后面已存回答的顺序', async () => {
  const page = await bootMonitorPage()
  page.server.history = [
    { id: 'claude:late:item:first', role: 'assistant', content: '步骤甲', itemId: 'first' },
    { id: 'claude:late:item:second', role: 'assistant', content: '步骤乙', itemId: 'second' },
    { id: 'u', role: 'user', content: '随后插话' },
  ]
  page.server.revision = '3:u'
  await page.settle()
  await page.openCard(CARD_TITLE)
  const emit = (event: string, data: unknown) => page.emit(userTurnEvent('late', event, data))
  emit('delta', { itemId: 'first', content: '补', replayOffset: 3 })
  assert.match(page.detailText(), /步骤甲补[\s\S]*步骤乙[\s\S]*随后插话/)
  emit('assistant_message', { itemId: 'second', content: '乙完成' })
  emit('delta', { itemId: 'third', content: '步骤丙' })
  assert.match(page.detailText(), /步骤甲补[\s\S]*乙完成[\s\S]*随后插话[\s\S]*步骤丙/)
  assert.equal(page.countInDetail('步骤甲'), 1)
  emit('assistant_message', { itemId: 'first', content: '' })
  assert.doesNotMatch(page.detailText(), /步骤甲/)
  page.assertNoPageErrors()
})

test('监工收到完成后不能拿尚未落盘的命令状态替换已完成的命令', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  const activity = { kind: 'command', itemId: 'tool', command: 'git status', status: 'completed' }
  page.emit(userTurnEvent('work', 'activity', activity))
  page.emit(userTurnEvent('work', 'done'))
  // 定时器是虚拟时间，历史的 fetchedAt 用真实时钟。必须真的跨过结束时刻。
  await new Promise(resolve => setTimeout(resolve, 10))
  page.server.history = [
    { id: 'opening', role: 'user', content: '查一下' },
    { id: 'claude:work:item:tool', role: 'assistant', content: '', itemId: 'tool', activity: { ...activity, status: 'in_progress' } },
  ]
  page.server.revision = '2:work'
  await page.settle()
  assert.equal(page.countInDetail('查一下'), 1)
  assert.equal(page.countInDetail('git status'), 1)
  assert.equal(page.paneEl('.pane-body').querySelectorAll('.cmd-status').length, 0)
  page.assertNoPageErrors()
})

test('监工结束后已存前言不代表之后的工具已经落盘', async () => {
  const page = await bootMonitorPage()
  await page.openCard(CARD_TITLE)
  page.emit(userTurnEvent('late-act', 'assistant_message', { itemId: 'a', content: '正在核对。' }))
  page.emit(userTurnEvent('late-act', 'activity', {
    kind: 'command', itemId: 'tool', command: 'git diff', status: 'completed',
  }))
  page.emit(userTurnEvent('late-act', 'done'))
  await new Promise(resolve => setTimeout(resolve, 10))
  page.server.history = [
    { id: 'u', role: 'user', content: '检查改动' },
    { id: 'claude:late-act:item:a', role: 'assistant', content: '正在核对。', itemId: 'a' },
  ]
  page.server.revision = '2:late-act'
  await page.settle()
  assert.equal(page.countInDetail('检查改动'), 1)
  assert.equal(page.countInDetail('正在核对。'), 1)
  assert.equal(page.countInDetail('git diff'), 1)
  page.assertNoPageErrors()
})

test('monitor keeps surrounding text and valid attachments after broken references', () => {
  const address = { token: 'demo', cardId: 'c', messageId: 'm', streamId: '', key: 'k' }
  const html = renderToStaticMarkup(monitorMarkdown(
    'before ![bad](chill-vibe-attachment://local:abc/id) [empty](chill-vibe-attachment://local/) after [ok](chill-vibe-attachment://local/good)',
    address, false,
  ))
  assert.match(html, /before.*empty.*after/s)
  assert.deepEqual(html.match(/\/api\/attachment[^"]*/g), ['/api/attachment?token=demo&amp;id=good'])
})
