import {listStickyNotes,loadStickyNote,saveStickyNote} from '../server/sticky-note-store.ts'
import {STICKYNOTE_TOOL_MODEL} from '../shared/models.ts'
import { expect, test, type Page } from '@playwright/test'

import { createAutomationBoardCard, createCard, createDefaultState, createPane, createSplit } from '../shared/default-state.ts'
import { installMockElectronBridge } from './electron-bridge.ts'
import { createPlaywrightState } from './playwright-state.ts'
import { appUrl } from './playwright-app-url.ts'

const createDraftState = (...titles: string[]) => {
  const state = createDefaultState('d:\\Git\\chill-vibe', 'zh-CN')
  const column = state.columns[0]!
  const cards = titles.map((title, index) => ({
    ...createCard(title, 560, 'codex', 'gpt-5.5', 'medium'),
    id: `card-${index + 1}`,
  }))
  state.columns = [{
    ...column,
    id: 'col-1',
    model: 'gpt-5.5',
    layout: createPane(cards.map(card => card.id), cards[0]!.id, 'col-1-pane'),
    cards: Object.fromEntries(cards.map(card => [card.id, card])),
  }]
  return createPlaywrightState(state)
}

const installMockApis = async (page: Page, initialState?: ReturnType<typeof createPlaywrightState>) => {
  await installMockElectronBridge(page)

  let saveStateRequests = 0
  let snapshotRequests = 0
  let state = initialState ?? createDraftState('Feature Chat')

  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'sendBeacon', {
      configurable: true,
      value: () => false,
    })
  })

  await page.route('**/api/state', async (route) => {
    const request = route.request()

    if (request.method() === 'GET') {
      await route.fulfill({ json: state })
      return
    }

    if (request.method() === 'PUT') {
      saveStateRequests += 1
      state = JSON.parse(request.postData() ?? '{}')
      await route.fulfill({ json: state })
      return
    }

    await route.fallback()
  })

  await page.route('**/api/state/snapshot', async (route) => {
    snapshotRequests += 1
    state = JSON.parse(route.request().postData() ?? '{}')
    await route.fulfill({ status: 204, body: '' })
  })

  await page.route('**/api/providers', async (route) => {
    await route.fulfill({
      json: [
        { provider: 'codex', available: true, command: 'codex' },
        { provider: 'claude', available: true, command: 'claude' },
      ],
    })
  })

  await page.route('**/api/setup/status', async (route) => {
    await route.fulfill({
      json: {
        state: 'idle',
        logs: [],
      },
    })
  })

  await page.route('**/api/slash-commands', async (route) => {
    await route.fulfill({ json: [] })
  })

  return {
    readState: () => state,
    readSaveStateRequests: () => saveStateRequests,
    readSnapshotRequests: () => snapshotRequests,
  }
}

test('closing a focused board with Ctrl+W archives the confirmed draft before unmount', async ({ page }) => {
  const state = createDraftState('Draft', 'Other')
  const col = state.columns[0]!
  col.cards['card-1'] = { ...createAutomationBoardCard(), id: 'card-1' }
  const mock = await installMockApis(page, state)
  await page.goto(appUrl)
  const input = page.locator('.automation-board-lane-compose textarea')
  await input.fill('保留最后一句')
  await input.dispatchEvent('compositionstart', { bubbles: true })
  await input.fill('保留最后一句lin')
  await input.press('Control+w')
  await expect(input).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect.poll(() => mock.readState().columns[0]!.cards['card-1']).toBeUndefined()
  expect(mock.readState().automationBoards[col.workspacePath]?.board?.draft).toBe('保留最后一句')
})

test('closing the workspace collects a focused draft even if neither button took focus', async ({ page }) => {
  await installMockApis(page)
  await page.route('**/api/closed-workspace', route => route.fulfill({ json: route.request().postDataJSON() }))
  await page.goto(appUrl)
  const input = page.locator('.composer textarea')
  await input.fill('未到空闲时间的草稿')
  await page.locator('.column-close-button').evaluate(button => (button as HTMLElement).click())
  const confirm = page.locator('.close-workspace-dialog .settings-danger-button-confirm')
  await confirm.waitFor()
  await expect(input).toBeFocused()
  const request = page.waitForRequest('**/api/closed-workspace')
  await confirm.evaluate(button => (button as HTMLElement).click())
  expect((await request).postDataJSON().column.cards['card-1'].draft).toBe('未到空闲时间的草稿')
})

test('a lifecycle flush includes the focused draft synchronously, including clearing it', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  const input = page.locator('.pane-tab-panel.is-active .composer textarea').first()
  await input.waitFor()
  const snapshotDrafts = (eventName: string) => page.evaluate((name) => {
    const api = window.electronAPI!
    const original = api.queueStateSave
    const drafts: string[] = []
    api.queueStateSave = state => {
      drafts.push(state.columns[0]!.cards['card-1']!.draft ?? '')
    }
    try {
      window.dispatchEvent(new Event(name))
    } finally {
      api.queueStateSave = original
    }
    return drafts
  }, eventName)
  await input.fill('未失焦的中文草稿')
  expect(await snapshotDrafts('chill-vibe:flush-state-before-quit')).toEqual(['未失焦的中文草稿'])
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  expect(await snapshotDrafts('beforeunload')).toEqual([])
  await input.fill('下一段')
  expect(await snapshotDrafts('beforeunload')).toEqual(['下一段'])
  await input.fill('')
  expect(await snapshotDrafts('pagehide')).toEqual([''])
})

for (const board of [false, true]) {
  test(`${board ? 'board' : 'chat'} saves the confirmed prefix during IME and the final word in the compositionend tick`, async ({ page }) => {
    const state = createDraftState('Draft')
    if (board) state.columns[0]!.cards['card-1'] = { ...createAutomationBoardCard(), id: 'card-1' }
    await installMockApis(page, state)
    await page.goto(appUrl)
    const input = page.locator(board ? '.automation-board-lane-compose textarea' : '.composer textarea')
    await input.fill('已经确认')
    const result = await input.evaluate((node, isBoard) => {
      const field = node as HTMLTextAreaElement
      const values: string[] = []
      const api = window.electronAPI!
      const original = api.queueStateSave
      api.queueStateSave = snapshot => {
        const card = snapshot.columns[0]!.cards['card-1']!
        values.push((isBoard ? card.automationBoard?.draft : card.draft) ?? '')
      }
      const type = (value: string) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
      }
      try {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        type('已经确认ni')
        window.dispatchEvent(new Event('pagehide'))
        const interim = field.value
        type('已经确认你')
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }))
        field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', code: 'Enter' }))
        window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
        window.dispatchEvent(new Event('beforeunload'))
        return { values, interim, focused: document.activeElement === field }
      } finally {
        api.queueStateSave = original
      }
    }, board)
    expect(result).toEqual({ values: ['已经确认', '已经确认你'], interim: '已经确认ni', focused: true })
    await expect(input).toHaveValue('已经确认你')
  })
}

for (const board of [false, true]) {
  test(`${board ? 'board' : 'chat'} keeps a late IME commit across focus loss`, async ({ page }) => {
    const state = createDraftState('Draft')
    if (board) state.columns[0]!.cards['card-1'] = { ...createAutomationBoardCard(), id: 'card-1' }
    await installMockApis(page, state)
    await page.goto(appUrl)
    const input = page.locator(board ? '.automation-board-lane-compose textarea' : '.composer textarea')
    await input.fill('前后')
    const result = await input.evaluate((node, isBoard) => {
      const field = node as HTMLTextAreaElement
      const values: string[] = []
      const api = window.electronAPI!
      const original = api.queueStateSave
      api.queueStateSave = snapshot => {
        const card = snapshot.columns[0]!.cards['card-1']!
        values.push((isBoard ? card.automationBoard?.draft : card.draft) ?? '')
      }
      try {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        field.setRangeText('zhong', 1, 1, 'end')
        field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
        field.blur()
        window.dispatchEvent(new Event('pagehide'))
        const interim = [field.value, field.selectionStart]
        // A final composing input can arrive after blur, before compositionend.
        field.setRangeText('中间', 1, 6, 'end')
        field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
        window.dispatchEvent(new Event('pagehide'))
        const beforeEnd = values.slice()
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中间' }))
        window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
        return { interim, values, beforeEnd }
      } finally {
        api.queueStateSave = original
      }
    }, board)
    expect(result).toEqual({ interim: ['前zhong后', 6], beforeEnd: ['前后'], values: ['前后', '前中间后'] })
    await expect(input).toHaveValue('前中间后')
    // No compositionend at all, two focus changes, then a new IME session.
    await input.focus()
    await input.dispatchEvent('compositionstart')
    await input.fill('前中间后pin')
    await input.blur()
    await input.focus()
    await input.blur()
    await expect(input).toHaveValue('前中间后pin')
    await input.focus()
    await input.dispatchEvent('compositionstart')
    await input.fill('前中间后pin音')
    await input.dispatchEvent('compositionend')
    await input.blur()
    await expect(input).toHaveValue('前中间后pin音')
  })
}

test('an abandoned composition does not lock input across blur/refocus', async ({ page }) => {
  await installMockApis(page)
  await page.goto(appUrl)
  const input = page.locator('.composer textarea')
  await input.fill('前文')
  await input.dispatchEvent('compositionstart', { bubbles: true })
  await input.fill('前文lin')
  await input.blur()
  await expect(input).toHaveValue('前文lin')
  await input.fill('前文继续输入')
  const saved = await page.evaluate(() => {
    const drafts: string[] = []
    window.electronAPI!.queueStateSave = state => {
      drafts.push(state.columns[0]!.cards['card-1']!.draft ?? '')
    }
    window.dispatchEvent(new Event('pagehide'))
    return drafts
  })
  expect(saved).toEqual(['前文继续输入'])
})

test('chat IME confirmation cannot accept a highlighted slash command', async ({ page }) => {
  await installMockApis(page)
  await page.route('**/api/slash-commands', route => route.fulfill({
    json: [{ name: 'review', description: 'Review', source: 'app' }],
  }))
  await page.goto(appUrl)
  const input = page.locator('.composer textarea')
  await input.fill('/re')
  await expect(page.locator('.slash-command-menu')).toBeVisible()
  await input.dispatchEvent('compositionstart', { bubbles: true })
  await input.press('Enter')
  await expect(input).toHaveValue('/re')
})

test('board IME confirmation does not submit the requirement or persist unconfirmed text on blur', async ({ page }) => {
  const state = createDraftState('Draft')
  state.columns[0]!.cards['card-1'] = { ...createAutomationBoardCard(), id: 'card-1' }
  await installMockApis(page, state)
  await page.goto(appUrl)
  const input = page.locator('.automation-board-lane-compose textarea')
  await input.fill('保留')
  await input.dispatchEvent('compositionstart', { bubbles: true })
  await input.fill('保留pin')
  await input.press('Enter')
  await expect(input).toHaveValue('保留pin')
  const saved = page.waitForRequest(request => request.url().endsWith('/api/state') && request.method() === 'PUT')
  await input.blur()
  expect((await saved).postDataJSON().columns[0].cards['card-1'].automationBoard.draft).toBe('保留')
  await expect(input).toHaveValue('保留pin')
  await input.fill('恢复正常输入')
  await input.press('Enter')
  await expect(input).toHaveValue('')
})

test('chat drafts survive a reload only after a durable save', async ({ page }) => {
  const counters = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = page.locator('.textarea').first()
  const draftText = '这段草稿需要立刻持久化保存'

  await textarea.waitFor()
  await textarea.fill(draftText)
  await expect(textarea).toHaveValue(draftText)

  await page.waitForTimeout(400)
  expect(counters.readSnapshotRequests()).toBe(0)

  await page.locator('.card-shell').first().click()
  await expect.poll(() => counters.readSnapshotRequests()).toBeGreaterThan(0)

  await page.reload()
  await textarea.waitFor()
  await expect(textarea).toHaveValue(draftText)
})

test('rapid draft bursts coalesce into one durable save and keep the latest text', async ({ page }) => {
  const counters = await installMockApis(page)
  await page.goto(appUrl)

  const textarea = page.locator('.textarea').first()
  const bursts = [
    'Rapid draft pressure test: ',
    'users keep changing their mind mid-sentence, ',
    'the composer should stay responsive, ',
    'the debounce should avoid writing on every burst, ',
    'and the final text still needs to survive a reload.',
  ]

  await textarea.waitFor()
  await textarea.click()

  const saveBaseline = counters.readSnapshotRequests()
  let expectedDraft = ''

  for (const burst of bursts) {
    await page.keyboard.type(burst)
    expectedDraft += burst
    await expect(textarea).toHaveValue(expectedDraft)
    await page.waitForTimeout(120)
    expect(counters.readSnapshotRequests()).toBe(
      saveBaseline,
    )
  }

  await page.waitForTimeout(3_200)
  await expect.poll(() => counters.readSnapshotRequests() - saveBaseline).toBe(1)

  await page.reload()
  await textarea.waitFor()
  await expect(textarea).toHaveValue(expectedDraft)
})

test('drafts persist for chat panes created from the real default-state helpers', async ({ page }) => {
  const state = createDefaultState('d:\\Git\\chill-vibe', 'en')
  state.settings.theme = 'dark'
  state.columns = [state.columns[0]!]

  const firstColumn = state.columns[0]!
  const firstCardId = Object.keys(firstColumn.cards)[0]!
  const secondCard = createCard('Review Chat', 420, firstColumn.provider, firstColumn.model, 'medium', 'en')

  firstColumn.cards = {
    ...firstColumn.cards,
    [secondCard.id]: secondCard,
  }
  firstColumn.layout = createSplit(
    'horizontal',
    [
      createPane([firstCardId], firstCardId, 'pane-left'),
      createPane([secondCard.id], secondCard.id, 'pane-right'),
    ],
    [0.62, 0.38],
    'split-root',
  )

  const counters = await installMockApis(page, createPlaywrightState(state))

  await page.goto(appUrl)

  const textarea = page.locator('.pane-view').first().locator('.textarea')
  const draftText = 'pane draft should survive reload'

  await textarea.waitFor()
  await textarea.click()
  await page.keyboard.type(draftText)
  await expect(textarea).toHaveValue(draftText)

  await page.waitForTimeout(3_200)
  await expect.poll(() => counters.readSnapshotRequests()).toBeGreaterThan(0)

  await page.reload()
  await textarea.waitFor()
  await expect(textarea).toHaveValue(draftText)
})

test('same-pane tab switches keep the latest draft when inactive chat bodies unload', async ({ page }) => {
  const initialState = createDraftState('Draft Chat', 'Reference Chat')

  const counters = await installMockApis(page, initialState)
  await page.goto(appUrl)

  const activePane = page.locator('.pane-tab-panel.is-active')
  const textarea = activePane.locator('.textarea')
  const draftText = 'pane tab draft should survive tab switches'

  await textarea.waitFor()
  await textarea.fill(draftText)
  await expect(textarea).toHaveValue(draftText)

  await page.locator('.pane-tab').filter({ hasText: 'Reference Chat' }).first().click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Reference Chat')
  await expect.poll(() => counters.readSnapshotRequests()).toBeGreaterThan(0)

  await page.locator('.pane-tab').filter({ hasText: 'Draft Chat' }).first().click()
  await expect(page.locator('.pane-tab.is-active .pane-tab-label')).toHaveText('Draft Chat')
  await expect(page.locator('.pane-tab-panel.is-active .textarea')).toHaveValue(draftText)

  await page.reload()
  await page.locator('.pane-tab').filter({ hasText: 'Draft Chat' }).first().click()
  await expect(page.locator('.pane-tab-panel.is-active .textarea')).toHaveValue(draftText)
})

test('schedule waits for durable save and retries after failed reservation', async ({page}) => {
  const state = createDraftState('Idle')
  state.settings.projectSchedules = [{id:'job',path:state.columns[0]!.workspacePath,enabled:true,idle:true,
    launch:false,time:'09:00',days:[0,1,2,3,4,5,6],prompt:'scheduled job',next:1}]
  await installMockApis(page,state)
  let blocked = true
  let failures = 0
  const attempts: boolean[] = []
  await page.route('**/api/state{,/snapshot}',route=>{
    if (!blocked || route.request().method()==='GET') return route.fallback()
    if (route.request().postDataJSON().settings.projectSchedules?.[0]?.next > 1) failures++
    return route.fulfill({status:507,body:''})
  })
  await page.route('**/api/chat/message',route=>{
    attempts.push(blocked)
    return route.fulfill({json:{streamId:route.request().postDataJSON().streamId}})
  })
  await page.goto(appUrl)
  await expect.poll(()=>failures,{timeout:15000}).toBeGreaterThan(0)
  await page.waitForTimeout(450)
  expect(attempts).toEqual([])
  blocked = false
  await expect.poll(()=>attempts,{timeout:12000}).toEqual([false])
})

for (const mode of ['slow','quit','two','overlimit','quit-while-loading','switch','blur-failure','blur-typing','blur-restore','blur-checkpoint']) test('note retains changes: ' + mode, async ({page}, testInfo) => {
  test.setTimeout(100000)
  const dataDir = testInfo.outputPath('note-data')
  const slow = mode === 'slow' || mode === 'quit-while-loading'
  const state = createDraftState(...(mode === 'two' ? ['A','B'] : ['A']))
  const col = state.columns[0]!
  const req = {workspacePath: col.workspacePath, noteId:'shared'}
  for (const c of Object.values(col.cards)) Object.assign(c,{model:STICKYNOTE_TOOL_MODEL,stickyNoteId:req.noteId,stickyNote:'ORIGINAL'})
  if (mode === 'two') col.layout = createSplit('horizontal',[createPane(['card-1'],'card-1','p1'),createPane(['card-2'],'card-2','p2')],[0.5,0.5],'s')
  const attachments = [{id:'keep.png',fileName:'keep.png',mimeType:'image/png' as const,sizeBytes:1}]
  await saveStickyNote({...req,title:'A',content:'ORIGINAL',attachments,checkpoint:true},{dataDir})
  const other = {...req, noteId:'other'}
  if (mode === 'switch' || mode.startsWith('blur-')) await saveStickyNote({...other,title:'B',content:'OTHER'}, {dataDir})
  const disk = () => loadStickyNote(req,{dataDir})
  await page.route('**/api/**',r=>r.fulfill({json:[]}))
  await installMockApis(page,state)
  const writes: string[] = []
  let loads=0,finished=0
  let release!:()=>void
  const wait=new Promise<void>(r=>{release=r})
  await page.route('**/note-audit/*',async r=>{
    const op=r.request().url().split('/').at(-1)!
    const data=r.request().postDataJSON()
    if(op==='saveStickyNote') writes.push(data.content)
    if(op==='loadStickyNote'){
      const doc=await loadStickyNote(data,{dataDir})
      loads++
      if(slow || (mode === 'switch' && data.noteId === 'other')) await wait
      await r.fulfill({json:doc})
      finished++
      return
    }
    await r.fulfill({json:op==='saveStickyNote' ? await saveStickyNote(data,{dataDir}) : await listStickyNotes(data,{dataDir})})
  })
  await page.addInitScript(()=>{
    const api = window.electronAPI!
    const send = (op:string,data:unknown) => fetch('/note-audit/'+op,{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json'}}).then(r=>r.json())
    api.listStickyNotes = data=>send('listStickyNotes',data)
    api.searchStickyNotes = data=>send('listStickyNotes',data)
    api.loadStickyNote = data=>send('loadStickyNote',data)
    api.saveStickyNote = data=>send('saveStickyNote',data)
  })
  await page.goto(appUrl)
  const input=page.locator('.sticky-note-textarea').first()
  await expect(input).toBeVisible()
  await expect.poll(()=>loads).toBeGreaterThan(0)
  if(!slow) await expect.poll(()=>finished).toBe(mode==='two'?2:1)
  if(mode==='two') await expect(page.locator('.sticky-note-image-item')).toHaveCount(2)
  const value = mode==='overlimit' ? 'x'.repeat(64000)+'Z' : 'NEW_TEXT'
  if (mode.startsWith('blur-')) {
    await expect(page.locator('.sticky-note-image-item')).toHaveCount(1)
    const restore = mode === 'blur-restore'
    if (restore) await page.locator('.sticky-note-history-button').click()
    else await page.locator('.sticky-note-search-input').fill('OTHER')
    const target = restore ? page.locator('.sticky-note-history-entry button').first()
      : page.locator('.sticky-note-existing-entry').filter({hasText:'OTHER'})
    await expect(target).toBeVisible()
    await page.evaluate((checkpointOnly) => {
      const api = window.electronAPI!
      const original = api.saveStickyNote!
      const load = api.loadStickyNote!
      api.loadStickyNote = data => {
        document.body.dataset.loadStarted = 'yes'
        return load(data)
      }
      api.saveStickyNote = async data => {
        if (checkpointOnly && !data.checkpoint) return original(data)
        api.saveStickyNote = original
        await new Promise<void>((resolve, reject) => {
          window.addEventListener('test:finish-note', () => resolve(), {once:true})
          window.addEventListener('test:fail-note', () => reject(new Error('disk unavailable')), {once:true})
        })
        return original(data)
      }
      api.restoreStickyNoteVersion = () => {
        document.body.dataset.restoreCalled = 'yes'
        return Promise.reject(new Error('unexpected restore'))
      }
    }, mode === 'blur-checkpoint')
    await input.fill(value)
    if (mode === 'blur-checkpoint') await expect.poll(async () => (await disk()).content).toBe(value)
    await target.click()
    if (mode === 'blur-failure') await target.click()
    if (mode === 'blur-typing') {
      await input.fill('STILL EDITING')
      await page.evaluate(() => window.dispatchEvent(new Event('test:finish-note')))
      await expect.poll(async () => (await disk()).content).toBe('STILL EDITING')
      expect(loads).toBe(1)
      return
    }
    await page.evaluate(() => window.dispatchEvent(new Event('test:fail-note')))
    await expect(page.locator('.sticky-note-error')).toContainText('disk unavailable')
    await expect(input).toHaveValue(value)
    expect(loads).toBe(restore ? 2 : 1)
    expect(await page.locator('body').getAttribute('data-restore-called')).toBeNull()
    if (mode === 'blur-checkpoint') {
      await page.evaluate(() => {
        const api = window.electronAPI!
        const original = api.saveStickyNote!
        api.saveStickyNote = async () => {
          api.saveStickyNote = original
          throw new Error('checkpoint failed again')
        }
      })
      await target.click()
      await expect(page.locator('.sticky-note-error')).toContainText('checkpoint failed again')
      await expect(input).toHaveValue(value)
    }
    expect(await page.locator('body').getAttribute('data-load-started')).toBeNull()
    if (!restore) {
      await target.click()
      await expect(input).toHaveValue('OTHER')
      expect((await disk()).content).toBe(value)
    }
    return
  }
  if (mode === 'switch') {
    await page.locator('.sticky-note-search-input').fill('OTHER')
    await page.locator('.sticky-note-existing-entry').filter({hasText:'OTHER'}).click()
    await expect.poll(()=>loads).toBeGreaterThan(1)
  }
  await input.fill(value)
  if (mode === 'switch') {
    release()
    await expect.poll(()=>finished).toBeGreaterThan(1)
    await page.waitForTimeout(900)
    expect((await loadStickyNote(other,{dataDir})).content).toBe('OTHER')
  }
  if(mode==='slow'){await page.waitForTimeout(800);release()}
  if(mode.startsWith('quit')){
    const collected = await page.evaluate(() => {
      const api = window.electronAPI!
      const save = api.saveStickyNote!
      let captured = false
      api.saveStickyNote = data => {
        captured = true
        return save(data)
      }
      window.dispatchEvent(new Event('chill-vibe:flush-state-before-quit'))
      return captured
    })
    release()
    expect(collected).toBe(true)
  }
  if(mode==='two'){
    await expect.poll(async()=> (await disk()).content).toBe(value)
    await page.locator('.sticky-note-textarea').nth(1).focus()
    await input.focus()
    await page.waitForTimeout(700)
    expect(writes.slice(writes.indexOf(value))).not.toContain('ORIGINAL')
  }
  await expect.poll(async()=> (await disk()).content === value).toBe(true)
  await expect.poll(()=>finished).toBeGreaterThan(0)
  expect((await disk()).attachments).toEqual(attachments)
  expect(await input.inputValue() === value).toBe(true)
})
test('close and reopen sent with draft and queue',async({page})=>{
 test.setTimeout(150000)
 const state=createDraftState('DraftCase','Other')
 const card=state.columns[0]!.cards['card-1']!
 card.messages=[{id:'m1',role:'user',content:'SENT_MESSAGE',createdAt:new Date().toISOString()}]
 card.queuedSends=[{id:'q',prompt:'LATER_PAYLOAD',attachments:[]}]
 const mock=await installMockApis(page,state)
 await page.route('**/api/session-history/*',async r=>r.fulfill({json:{entry:mock.readState().sessionHistory[0]}}))
 await page.goto(appUrl)
 const input=page.locator('.pane-tab-panel.is-active .composer textarea').first()
 await input.fill('UNSENT_PAYLOAD')
 await expect.poll(()=>mock.readState().columns[0]?.cards['card-1']?.draft,{timeout:15000}).toBe('UNSENT_PAYLOAD')
 await input.fill('FINAL_PAYLOAD')
 await input.press('Control+w')
 await expect.poll(()=>mock.readState().sessionHistory.length,{timeout:12000}).toBe(1)
 await page.locator('.column-actions-main .icon-button').last().click()
 await page.locator('.session-history-item').first().dblclick({timeout:12000})
 await expect(page.locator('.pane-tab-panel.is-active')).toContainText('SENT_MESSAGE')
 await expect(input).toHaveValue('FINAL_PAYLOAD\n\nLATER_PAYLOAD')
 await expect(page.locator('.composer-queued-send')).toHaveCount(0)
})
