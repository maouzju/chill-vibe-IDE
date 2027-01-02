import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { chatRequestSchema, type ChatMessage } from '../shared/schema.ts'
import { resolveChatRequestPayloadForCard } from '../src/chat-request-seeding.ts'
import { createArchiveRecallRuntimeOverrides, launchWithTransferArchive } from '../server/archive-recall.ts'
import { callArchiveRecallTool } from '../server/archive-recall-mcp.js'
import { prepareModelTransfer, readCodexWindow } from '../server/model-transfer.ts'
import { persistCompactedCardHistories } from '../server/compacted-card-history.ts'

const createdAt = '2026-12-17T06:37:24.512Z'
const session = '12345678-1234-4321-8234-123456789012'
const tmp = await mkdtemp(path.join(os.tmpdir(), 'cv-transfer-'))
const workspacePath = path.join(tmp, 'project')
const projects = path.join(tmp, '.claude', 'projects', 'workspace')
const env = { CHILL_VIBE_EXTERNAL_HISTORY_HOME: tmp, CODEX_HOME: tmp }
const original = process.env.CHILL_VIBE_DATA_DIR
process.env.CHILL_VIBE_DATA_DIR = tmp
await mkdir(projects, { recursive: true })
after(async () => {
  if (original === undefined) delete process.env.CHILL_VIBE_DATA_DIR
  else process.env.CHILL_VIBE_DATA_DIR = original
  await rm(tmp, { recursive: true, force: true })
})

const message = (id: string, role: ChatMessage['role'], content: string, meta?: ChatMessage['meta']): ChatMessage =>
  ({ id, role, content, createdAt, meta })
const command = (id: string, output: string) => message(id, 'assistant', '', {
  kind: 'command', provider: 'claude', itemId: id,
  structuredData: JSON.stringify({ itemId: id, kind: 'command', command: 'check ' + id, output, exitCode: 0, status: 'completed' }),
})
const goal = message('opening', 'user', 'OPENING-GOAL')
const answer = message('decision', 'assistant', 'DECIDED-TO-KEEP')
const requestFor = (messages: ChatMessage[], opts: { resumeSessionId?: string; prompt?: string; sourceId?: string } = {}) => {
  const payload = resolveChatRequestPayloadForCard({
    card: {
      provider: 'codex', status: 'idle', providerSessions: {}, messages,
      contextTransfer: { sourceProvider: 'claude', sourceModel: 'claude-fable-5-2', sourceSessionId: opts.sourceId ?? session },
    },
    model: 'gpt-6.3-astra', resumeSessionId: opts.resumeSessionId, language: 'en',
    prompt: opts.prompt ?? 'LATEST-REQUEST', attachments: [],
  })
  return chatRequestSchema.parse({
    ...payload, workspacePath, cardId: 'this-card', provider: 'codex', model: 'gpt-6.3-astra',
    language: 'en', sessionId: opts.resumeSessionId,
  })
}

test('a new Codex transfer keeps long tool evidence across the real request schema, but not on native resume', () => {
  const mid = 'MID-OF-FILE'
  const messages = [goal, command('first', 'a'.repeat(34_000) + mid + 'b'.repeat(34_000)),
    message('private', 'assistant', 'NOT-TRANSFERABLE', {kind:'reasoning'}), answer]
  const req = requestFor(messages)
  assert.ok(req.modelTransfer, 'the old 60k digest is the only copy sent to the backend')
  assert.ok(JSON.stringify(req.modelTransfer).includes(mid))
  assert.ok(!JSON.stringify(req.modelTransfer).includes('NOT-TRANSFERABLE'))
  assert.ok(!req.prompt.includes('NOT-TRANSFERABLE'))
  assert.equal(requestFor(messages, {resumeSessionId:'already-started'}).modelTransfer, undefined)
})

test('Claude transfer uses inferred or configured windows without assuming every model is 200k', async () => {
  const req = requestFor([goal, message('large','assistant','x'.repeat(240000)+'TAIL')])
  const sent = async (model: string, config = {}) =>
    (await prepareModelTransfer({...req, provider:'claude',model}, {...env,...config}))?.prompt.includes('TAIL')
  for (const model of ['claude-opus-5-6','claude-sonnet-5-6','claude-opus-6','custom[1m]', 'custom-512k']) {
    assert.equal(await sent(model),true,model)
  }
  assert.equal(await sent('opaque',{CLAUDE_CODE_MAX_CONTEXT_TOKENS:'400000'}),true)
  assert.equal(await sent('claude-opus-6',{CLAUDE_CODE_DISABLE_1M_CONTEXT:'1'}),false)
  assert.equal(await sent('tiny-64k'),false)
  assert.equal(await sent('opaque'),false)
  assert.equal(await sent('gpt-125m'),false)
  assert.equal(await sent('claude-opus-6',{CLAUDE_CODE_MAX_CONTEXT_TOKENS:'64000'}),false)
})

test('archive reads can reach the middle and end of an oversized result without CLI truncation', async () => {
  const snapshot = {hiddenReason:'compact',hiddenMessageCount:1,messages:[command('file', 'A'.repeat(16_000) + 'MID-POINT' + 'B'.repeat(35_000) + 'LAST-BYTE')]}
  let content = ''
  let offset = 0
  for (let page = 0; page < 20; page++) {
    const result = await callArchiveRecallTool('read_compacted_history', {itemId:'file',offset}, snapshot)
    const part = result.content[0]!
    assert.equal(part.type, 'text')
    const text = part.text
    assert.ok(text.length < 14_000, 'a giant one-shot read is silently clipped by Codex')
    content += text.split('\nnextOffset:')[0]
    const next = /nextOffset: (\d+)/.exec(text)
    if (!next) break
    assert.ok(Number(next[1]) > offset)
    offset = Number(next[1])
  }
  assert.ok(content.includes('MID-POINT') && content.includes('LAST-BYTE'))
})

test('rehydrates only the matching main thread tools in chronological order, once, and never imports hidden blocks', async () => {
  const file = path.join(projects, session + '.jsonl')
  const result = (tool_use_id: string, content: unknown, extra = {}) => JSON.stringify({
    sessionId: session, type:'user', cwd: workspacePath, ...extra,
    message: { role:'user', content:[{type:'tool_result', tool_use_id, content}] },
  })
  const body = 'start' + 'x'.repeat(50_000) + 'UNIQUE-MIDDLE' + 'y'.repeat(50_000) + 'finish'
  const rows = [
    result('other', 'DO-NOT-COPY'),
    result('tool-b', [{type:'text', text:'READ-RESULT'}, {type:'thinking', text:'DO-NOT-COPY'}]),
    result('tool-a', body, {cwd:path.join(workspacePath,'src')}),
    result('tool-a', body),
    result('tool-a', 'DO-NOT-COPY', {isSidechain:true}),
    result('tool-a', 'DO-NOT-COPY', {sessionId:crypto.randomUUID()}),
    result('tool-a', 'DO-NOT-COPY', {cwd:workspacePath+'-other'}),
    result('tool-a', 'DO-NOT-COPY', {type:'system'}),
    '{bad tail',
  ].join('\n')
  await writeFile(file, rows)
  const messages = [goal,command('tool-a','OLD-PREVIEW'),message('tool-b','assistant','',{
    kind:'tool', provider:'claude', itemId:'tool-b', structuredData:JSON.stringify({toolName:'Read',summary:'read file'}),
  }),answer]
  const request = requestFor(messages, {prompt:'/persistent LATEST-REQUEST'})
  const prepared = await prepareModelTransfer(request, env)
  assert.ok(prepared)
  assert.equal(prepared.overflow.length, 0)
  assert.ok(prepared.prompt.startsWith('/persistent '))
  assert.ok(prepared.prompt.includes(body))
  assert.equal(prepared.prompt.split('UNIQUE-MIDDLE').length,2)
  assert.ok(!/DO-NOT-COPY|OLD-PREVIEW/.test(prepared.prompt))
  const order = ['OPENING-GOAL','UNIQUE-MIDDLE','READ-RESULT','DECIDED-TO-KEEP','LATEST-REQUEST']
    .map(token=>prepared.prompt.indexOf(token))
  assert.ok(order.every((n,i)=> n >= 0 && (!i || n > order[i-1]!)))
  assert.equal(await readFile(file,'utf8'), rows)
  assert.equal(await prepareModelTransfer({...request,sessionId:'resume'}, env), undefined)
  const noFile = await prepareModelTransfer(requestFor(messages,{sourceId:'../'+session}), env)
  assert.ok(noFile?.prompt.includes('OLD-PREVIEW') && !noFile.prompt.includes('UNIQUE-MIDDLE'))
})

test('overflow keeps goal, dialogue and recent command, reopens only for its Codex thread and workspace', async () => {
  const request = requestFor([goal,command('old','x'.repeat(1_100_000)+'END-OF-OLD-RESULT'),answer,command('recent','FRESH')])
  const prepared = await prepareModelTransfer(request, env)
  assert.ok(prepared)
  assert.ok(prepared.prompt.length <= 1_048_576 && !prepared.prompt.includes('END-OF-OLD-RESULT'))
  for (const text of ['OPENING-GOAL','DECIDED-TO-KEEP','FRESH','LATEST-REQUEST','read_compacted_history']) {
    assert.ok(prepared.prompt.includes(text),text)
  }
  const runtime = await createArchiveRecallRuntimeOverrides(request, prepared.overflow)
  assert.ok(runtime?.bindTransfer)
  const threadId = crypto.randomUUID()
  await runtime.bindTransfer(threadId)
  await runtime.cleanup()
  const resumed = requestFor([goal], {resumeSessionId:threadId})
  const recall = await createArchiveRecallRuntimeOverrides(resumed)
  assert.ok(recall)
  const snapshot = JSON.parse(await readFile(recall.contextFilePath, 'utf8'))
  const found = await callArchiveRecallTool('search_compacted_history', {query:'END-OF-OLD-RESULT'}, snapshot)
  assert.ok(found.content.some(part => part.type === 'text' && part.text.includes('itemId: old')))
  await recall.cleanup()
  assert.equal(await createArchiveRecallRuntimeOverrides({...resumed,sessionId:crypto.randomUUID()}), null)
  assert.equal(await createArchiveRecallRuntimeOverrides({...resumed,workspacePath:tmp}), null)
})

test('recovers trimmed opening and compacted prefix once, prioritizing live evidence and ignoring private blocks', async () => {
  const cardId = 'trimmed'
  const prior = message('prior','assistant','PRIOR-DECISION')
  await persistCompactedCardHistories({columns:[{cards:{[cardId]:{messages:[goal,prior,answer]}}}]},tmp,1)
  const prepared = await prepareModelTransfer({
    ...requestFor([answer], {prompt:''}), cardId,
    archiveRecall:{hiddenReason:'compact',hiddenMessageCount:3,messages:[
      prior, message('r','assistant','EXCLUDED',{kind:'reasoning'}), command('early','BEFORE-COMPACT'),
    ]},
  },env)
  assert.ok(prepared)
  assert.ok(!prepared.prompt.includes('EXCLUDED'))
  assert.equal(prepared.prompt.split('PRIOR-DECISION').length,2)
  assert.ok(prepared.prompt.includes('OPENING-GOAL') && prepared.prompt.includes('BEFORE-COMPACT'))
  assert.ok(prepared.prompt.includes('Please continue.'))
})

test('window config is capped by the model; large and small windows preserve the same evidence', async () => {
  const req = requestFor([goal, command('file','C'.repeat(300_000)+'TAIL'), answer])
  const setLimit = async (max: number) => {
    await writeFile(path.join(tmp,'models_cache.json'), JSON.stringify({models:[{
      slug:req.model, context_window:100_000, max_context_window:max, effective_context_window_percent:95,
    }]}))
  }
  await writeFile(path.join(tmp,'config.toml'),'model_context_window = 1_000_000\n')
  await setLimit(872_000)
  const large = await prepareModelTransfer(req, env)
  assert.ok(large?.prompt.includes('TAIL') && !large.overflow.length)
  const pi = await prepareModelTransfer({ ...req, agentEngine: 'pi' }, env, 828400)
  assert.ok(pi?.prompt.includes('TAIL') && !pi.overflow.length)
  await setLimit(100_000)
  const small = await prepareModelTransfer(req, env)
  assert.ok(small && !small.prompt.includes('TAIL') && small.overflow[0]?.content.includes('TAIL'))
  assert.ok(small.prompt.includes('OPENING-GOAL') && small.prompt.includes('LATEST-REQUEST'))
})

test('native Codex transfer respects a known maximum when the base window is absent', async () => {
  const home = await mkdtemp(path.join(tmp, 'partial-window-'))
  const request = requestFor([goal, command('large', 'x'.repeat(32_000) + 'TAIL'), answer])
  const runtimeEnv = { ...env, CODEX_HOME: home }
  await writeFile(path.join(home, 'models_cache.json'), JSON.stringify({
    models: [{ slug: request.model, max_context_window: 16_000 }],
  }))

  assert.equal(await readCodexWindow(request.model, runtimeEnv), undefined)
  const prepared = await prepareModelTransfer(request, runtimeEnv)
  assert.ok(prepared)
  assert.ok(!prepared.prompt.includes('TAIL'))
  assert.ok(prepared.overflow.some(entry => entry.content.includes('TAIL')))

  const medium = requestFor([goal, command('medium', 'x'.repeat(9_000) + 'MEDIUM-END'), answer])
  assert.ok((await prepareModelTransfer(medium, runtimeEnv))?.prompt.includes('MEDIUM-END'))
  await writeFile(path.join(home, 'config.toml'), 'model_context_window = 8_000\n')
  const configured = await prepareModelTransfer(medium, runtimeEnv)
  assert.ok(configured)
  assert.ok(!configured.prompt.includes('MEDIUM-END'))
  assert.ok(configured.overflow.some(entry => entry.content.includes('MEDIUM-END')))
})

test('tool screenshots stay discoverable next to uploaded pictures when the original result overflows', async () => {
  const data = 'iVBORw0KGgo='
  await writeFile(path.join(projects, session + '.jsonl'), JSON.stringify({
    sessionId: session, type: 'user', cwd: workspacePath,
    message: { role: 'user', content: [{
      type: 'tool_result', tool_use_id: 'large',
      content: [
        { type: 'text', text: 'x'.repeat(1_100_000) },
        { type: 'image', source: {type: 'base64', media_type: 'image/png', data} },
      ],
    }] },
  }))
  const prepared = await prepareModelTransfer(requestFor([goal,command('large','preview')]),env)
  assert.ok(prepared && !prepared.prompt.includes(data))
  const upload = message('upload', 'user', 'screenshot', {
    imageAttachments: JSON.stringify([{id:'a.png',fileName:'a.png',mimeType:'image/png',sizeBytes:1}]),
  })
  const messages = [upload, ...prepared.overflow]
  const snapshot = {hiddenReason:'compact',hiddenMessageCount:messages.length,messages}
  const results = await callArchiveRecallTool('search_compacted_history',{query:'screenshot'},snapshot)
  const tool = messages.find(m => m.meta?.kind === 'tool-image')
  assert.ok(tool && results.content.some(c => c.type === 'text' && c.text.includes(tool.id)))
  const read = await callArchiveRecallTool('read_compacted_history',{itemId:tool.id},snapshot)
  assert.ok(read.content.some(c => c.type === 'image' && c.data === data))
})

const models = {codex:'gpt-6.3-astra',claude:'claude-sonnet-5-5',gemini:'gemini-3.8-flash'}

test('catch-up trusts the renderer suffix even for equal timestamps, and budgets against the returning thread only',async () => {
  const targetId = crypto.randomUUID()
  const at = message('cursor','system','',{kind:'run-duration',contextUsageProvider:'claude',
    contextUsageSessionId:targetId,contextUsageUsed:'190000',contextUsageSize:'200000'})
  const payload = resolveChatRequestPayloadForCard({
    card:{provider:'claude',status:'idle',providerSessions:{'claude@sync-after':'cursor','claude@sync-after-at':createdAt},
      contextTransfer:{sourceProvider:'gemini',sourceModel:models.gemini},
      messages:[goal,at,answer,command('big','q'.repeat(75_000)+'BIG-LOG')]},
    language:'en',prompt:'new request',attachments:[],resumeSessionId:targetId,
  })
  const req = chatRequestSchema.parse({...payload,workspacePath,provider:'claude',language:'en',sessionId:targetId})
  const prepared = await prepareModelTransfer(req,env)
  assert.ok(prepared && prepared.prompt.includes('new request'))
  assert.ok(!prepared.prompt.includes('START-ONLY') && !prepared.prompt.includes('OPENING-GOAL'))
  assert.ok(prepared.overflow.some(m=>m.content.includes('BIG-LOG')))
  assert.ok(prepared.prompt.includes('DECIDED-TO-KEEP') || prepared.overflow.some(m=>m.content.includes('DECIDED-TO-KEEP')))
  const pi = { ...req, provider: 'codex' as const, agentEngine: 'pi' as const, model: models.codex }
  assert.ok((await prepareModelTransfer(pi, env, 828400))?.prompt.includes('BIG-LOG'))
  assert.ok(!(await prepareModelTransfer(pi, env, 200000))?.prompt.includes('BIG-LOG'))
  const resumed = {...req, model:'claude-opus-6', modelTransfer:{
    ...req.modelTransfer!, priorUsage:{size:1000000,used:190000},
  }}
  assert.ok((await prepareModelTransfer(resumed,env))?.prompt.includes('BIG-LOG'))
  assert.ok(!(await prepareModelTransfer(resumed,{...env,CLAUDE_CODE_DISABLE_1M_CONTEXT:'1'}))?.prompt.includes('BIG-LOG'))
})

test('a trimmed user upload stays readable when its caption still fits', async () => {
  const cardId = 'trimmed-picture'
  const picture = { id: 'shot.png', fileName: 'shot.png', mimeType: 'image/png' as const, sizeBytes: 8 }
  const upload = message('opening-shot', 'user', 'compare this', { imageAttachments: JSON.stringify([picture]) })
  await persistCompactedCardHistories({columns:[{cards:{[cardId]:{messages:[upload,answer]}}}]},tmp,1)
  const data = 'iVBORw0KGgo='
  await writeFile(path.join(tmp, picture.id), Buffer.from(data, 'base64'))
  for (const provider of ['claude', 'gemini'] as const) {
    const request = { ...requestFor([answer]), cardId, provider, model: models[provider] }
    const prepared = await prepareModelTransfer(request, env)
    assert.ok(prepared?.prompt.includes('compare this'))
    const runtime = await createArchiveRecallRuntimeOverrides(request, prepared?.overflow)
    assert.ok(runtime)
    try {
      const snapshot = JSON.parse(await readFile(runtime.contextFilePath, 'utf8'))
      const result = await callArchiveRecallTool('read_compacted_history', {itemId: upload.id}, snapshot, {attachmentsDir: tmp})
      assert.ok(result.content.some(part => part.type === 'image' && part.data === data))
    } finally {
      await runtime.cleanup()
    }
    const sent = await prepareModelTransfer({...request, attachments: [picture]}, env)
    assert.equal(sent?.overflow.length, 0)
  }
})

test('native screenshots have a real archive reference on non-Codex targets, even when the text fits',async () => {
  const sid = crypto.randomUUID()
  const data = 'iVBORw0KGgo='
  await writeFile(path.join(projects,sid+'.jsonl'),JSON.stringify({
    sessionId:sid,cwd:workspacePath,type:'user',message:{role:'user',content:[
      {type:'tool_result',tool_use_id:'image',content:[{type:'image',source:{type:'base64',media_type:'image/png',data}}]},
    ]},
  }))
  const req = requestFor([goal,command('image','')],{sourceId:sid})
  const prepared = await prepareModelTransfer({...req,provider:'gemini',model:models.gemini},env)
  const image = prepared?.overflow.find(m=>m.meta?.kind==='tool-image')
  assert.ok(image && prepared && prepared.prompt.includes(image.id))
  assert.equal(image.meta?.transferImage,'data:image/png;base64,'+data)
  assert.ok(!prepared.prompt.includes(data))
})
const providers = Object.keys(models) as (keyof typeof models)[]
test('a native Codex fork copies only transfer history and leaves the source thread recallable', async () => {
  const oldThread = crypto.randomUUID()
  const newThread = crypto.randomUUID()
  const request = { ...requestFor([goal]), cardId: 'fork-source' }
  const overflow = command('fork-overflow', 'TRANSFER-ONLY')
  const initial = await createArchiveRecallRuntimeOverrides(request, [overflow])
  assert.ok(initial?.bindTransfer)
  assert.equal(initial.bindForkTransfer, undefined)
  await initial.bindTransfer(oldThread)
  await initial.cleanup()

  const resumed = { ...request, sessionId: oldThread, modelTransfer: undefined }
  const cardArchive = { hiddenReason: 'compact' as const, hiddenMessageCount: 1, messages: [goal] }
  const cardOnly = await createArchiveRecallRuntimeOverrides({
    ...resumed, sessionId: crypto.randomUUID(), archiveRecall: cardArchive,
  })
  assert.ok(cardOnly)
  assert.equal(cardOnly.bindForkTransfer, undefined)
  await cardOnly.cleanup()

  const fork = await createArchiveRecallRuntimeOverrides({ ...resumed, archiveRecall: cardArchive })
  assert.ok(fork?.bindForkTransfer, 'a resumed Codex transfer must be bindable after a successful native fork')
  assert.deepEqual(
    JSON.parse(await readFile(fork.contextFilePath, 'utf8')).messages.map((m: ChatMessage) => m.id),
    [overflow.id, goal.id],
  )
  const nextRequest = { ...resumed, cardId: 'fork-next-turn', sessionId: newThread }
  assert.equal(await createArchiveRecallRuntimeOverrides(nextRequest), null)
  await fork.bindForkTransfer(newThread)
  await fork.cleanup()

  for (const sessionId of [oldThread, newThread]) {
    const recall = await createArchiveRecallRuntimeOverrides({ ...nextRequest, sessionId })
    assert.ok(recall, sessionId)
    const snapshot = JSON.parse(await readFile(recall.contextFilePath, 'utf8'))
    assert.deepEqual(snapshot.messages.map((m: ChatMessage) => m.id), [overflow.id])
    const found = await callArchiveRecallTool('search_compacted_history', { query: 'TRANSFER-ONLY' }, snapshot)
    assert.ok(found.content.some(part => part.type === 'text' && part.text.includes('itemId: fork-overflow')))
    await recall.cleanup()
  }
})

test('isolated USERPROFILE must not hide source tool results; explicit CLI homes remain authoritative',async () => {
  for (const source of ['gemini','codex'] as const) {
    const sid = crypto.randomUUID()
    const tool = await setupSource(source,sid)
    const payload = resolveChatRequestPayloadForCard({
      card:{provider:'claude',status:'idle',messages:[goal,tool],providerSessions:{},
        contextTransfer:{sourceProvider:source,sourceModel:models[source],sourceSessionId:sid}},
      language:'en',prompt:'next',attachments:[],resumeSessionId:undefined,
    })
    const req = chatRequestSchema.parse({...payload,provider:'claude',workspacePath,model:models.claude,language:'en'})
    const isolated = path.join(tmp,'empty-profile')
    const homes = {HOME:tmp,USERPROFILE:isolated}
    if (source === 'codex') {
      await mkdir(path.join(tmp,'.codex','sessions','2026','12','17'),{recursive:true})
      const name = 'rollout-2026-12-17T10-00-00-'+sid+'.jsonl'
      await writeFile(path.join(tmp,'.codex','sessions','2026','12','17',name),
        await readFile(path.join(tmp,'sessions','2026','12','17',name)))
    }
    const matched = await prepareModelTransfer(req,homes)
    assert.ok(matched?.prompt.includes('HIDDEN-MIDDLE'),source)
    const overridden = await prepareModelTransfer(req,{...homes,CODEX_HOME:isolated,GEMINI_CLI_HOME:isolated})
    assert.ok(overridden?.prompt.includes('PREVIEW-ONLY') && !overridden.prompt.includes('HIDDEN-MIDDLE'))
  }
})
test('transfer archive binding joins pending usage without delaying the terminal signal', async () => {
  const archive = await createArchiveRecallRuntimeOverrides({...requestFor([goal]),provider:'gemini'},[goal])
  assert.ok(archive)
  let saved = false
  let done = false
  let usage = false
  let pending: Promise<void> | undefined
  archive.bindTransfer = async () => {
    await new Promise(resolve => setTimeout(resolve,20))
    saved = true
  }
  await launchWithTransferArchive(archive,{
    onSession(){}, onActivity(){}, onDelta(){}, onAssistantMessage(){}, onLog(){}, onError(){},
    onDone(_payload, wait){done = true;pending = wait},
  },async sink => {
    sink.onSession('session')
    sink.onDone(undefined, Promise.resolve().then(()=>{usage=true}))
    assert.ok(done && !saved, 'chat-manager must see done before stop can win')
    return null
  })
  await pending
  assert.ok(usage && saved)
})

test('a real return uses only the unseen suffix, restores multiple providers, and never replays the prefix', async () => {
  const c = crypto.randomUUID(), g = crypto.randomUUID()
  const first = await setupSource('codex',c)
  const second = await setupSource('gemini',g)
  const cursor = message('left-claude','assistant','KNOWN-PREFIX')
  const payload = resolveChatRequestPayloadForCard({
    card:{provider:'claude',status:'idle',providerSessions:{'claude@sync-after':cursor.id,'claude@sync-after-at':createdAt,
      codex:c,'codex#model':models.codex},contextTransfer:{sourceProvider:'gemini',sourceModel:models.gemini,sourceSessionId:g},
      messages:[goal,cursor,first,second,answer]},
    language:'en',prompt:'next question',attachments:[],resumeSessionId:'original',
  })
  const req = chatRequestSchema.parse({...payload,workspacePath,provider:'claude',language:'en',sessionId:'original'})
  const prepared = await prepareModelTransfer(req,{...env,GEMINI_CLI_HOME:tmp})
  assert.ok(prepared && !prepared.prompt.includes('KNOWN-PREFIX') && !prepared.prompt.includes(goal.content))
  assert.ok(prepared.prompt.includes('next question') && !prepared.prompt.includes('PREVIEW-ONLY'))
  assert.equal(prepared.prompt.split('HIDDEN-MIDDLE').length,3)
})
const full = 'output\n' + 'a'.repeat(35_000) + 'HIDDEN-MIDDLE' + 'b'.repeat(35_000)
const setupSource = async (source: keyof typeof models, sid: string) => {
  const id = 'tool-' + source
  const codexDir = path.join(tmp,'sessions','2026','12','17')
  const geminiDir = path.join(tmp,'.gemini','tmp','project','chats')
  await mkdir(codexDir, {recursive:true})
  await mkdir(geminiDir, {recursive:true})
  await writeFile(path.join(geminiDir,'..','.project_root'),workspacePath)
  const write = (file: string, data: unknown[]) => writeFile(file,data.map(obj=>JSON.stringify(obj)).join('\n') + '\n')
  switch (source) {
    case 'claude':
      await write(path.join(projects, sid+'.jsonl'), [{
        type:'user', sessionId:sid, cwd:workspacePath, message:{role:'user',content:[
          {type:'tool_result', tool_use_id:id, content: full},
        ]},
      }])
      break
    case 'codex': {
      const item = {type:'CommandExecution', id, aggregated_output:full, exit_code:0}
      await write(path.join(codexDir,'rollout-2026-12-17T10-00-00-'+sid+'.jsonl'),[
        {type:'session_meta',payload:{id:sid,cwd:workspacePath}},
        {type:'response_item',payload:{type:'reasoning',id,raw_content:'MUST-NOT-TRANSFER'}},
        {type:'event_msg',payload:{type:'item_completed',thread_id:sid,item}},
        {type:'event_msg',payload:{type:'item_completed',thread_id:'other',item:{...item,aggregated_output:'MUST-NOT-TRANSFER'}}},
      ])
      break
    }
    case 'gemini': {
      const step = (output:string) => ({type:'gemini',thoughts:['MUST-NOT-TRANSFER'],id:'answer',toolCalls:[
        {id, name:'run_shell_command',args:{command:'inspect'},result:[{functionResponse:{response:{output}}}]},
      ]})
      await write(path.join(geminiDir,'session-sample-'+sid.slice(0,8)+'.jsonl'),[
        {sessionId:sid,projectHash:'project'},step('MUST-NOT-TRANSFER'),{$rewindTo:'answer'},step(full),
      ])
    }
  }
  return {...command(id,'PREVIEW-ONLY'),meta:{...command(id,'PREVIEW-ONLY').meta,provider:source}}
}

for (const source of providers) for (const target of providers) {
  if (source === target) continue
  test('original native evidence: ' + source + ' to ' + target + ' and paged overflow on resume',async () => {
    const sid = crypto.randomUUID()
    const tool = await setupSource(source,sid)
    const messages = [goal,tool,answer]
    const payload = resolveChatRequestPayloadForCard({
      card:{provider:target,status:'idle',messages,providerSessions:{},contextTransfer:{
        sourceProvider:source, sourceModel:models[source], sourceSessionId:sid,
      }},
      model:models[target],resumeSessionId:undefined,language:'en',prompt:'NEW-REQUEST',attachments:[],
    })
    const req = chatRequestSchema.parse({...payload, language:'en',workspacePath,provider:target,model:models[target]})
    assert.ok(req.modelTransfer, 'missing ' + target + ' transfer envelope')
    const settings = {...env, GEMINI_CLI_HOME:tmp, USERPROFILE:tmp, HOME:tmp}
    const prepared = await prepareModelTransfer(req, settings)
    assert.ok(prepared && prepared.prompt.includes(full), 'native tool output was shortened')
    assert.ok(!/MUST-NOT-TRANSFER|PREVIEW-ONLY/.test(prepared.prompt))
    assert.equal(prepared.prompt.split('NEW-REQUEST').length,2)
    const runtime = await createArchiveRecallRuntimeOverrides(req, [tool])
    assert.ok(runtime?.bindTransfer)
    if (target !== 'codex') assert.ok(runtime.claudeMcpConfig.mcpServers.chill_vibe_archive)
    const thread = crypto.randomUUID()
    await runtime.bindTransfer(thread)
    await runtime.cleanup()
    const resumed = {...req,modelTransfer:undefined,sessionId:thread}
    const next = await createArchiveRecallRuntimeOverrides(resumed,[goal])
    assert.ok(next)
    if (target !== 'codex') assert.equal(next.bindForkTransfer, undefined)
    assert.deepEqual(JSON.parse(await readFile(next.contextFilePath,'utf8')).messages.map((m:ChatMessage)=>m.id),[tool.id,goal.id])
    await next.bindTransfer?.(thread)
    await next.cleanup()
    const again = await createArchiveRecallRuntimeOverrides(resumed)
    assert.ok(again)
    assert.equal(JSON.parse(await readFile(again.contextFilePath,'utf8')).messages.length,2)
    await again.cleanup()
    assert.equal(await createArchiveRecallRuntimeOverrides({...resumed,provider:source}),null)
  })
}

test('Pi window resolution ignores lookalikes, scoped settings and malformed catalogs', async () => {
  const home = await mkdtemp(path.join(tmp, 'window-'))
  const read = () => readCodexWindow('example', { CODEX_HOME: home })
  const cache = path.join(home, 'models_cache.json')
  const config = path.join(home, 'config.toml')
  assert.equal(await read(), undefined)
  await writeFile(cache, '{')
  assert.equal(await read(), undefined)
  const model = { context_window: 200000, max_context_window: 500000, effective_context_window_percent: 90 }
  await writeFile(cache, JSON.stringify({ models: [{ ...model, slug: 'example-alt' }] }))
  assert.equal(await read(), undefined)
  await writeFile(cache, JSON.stringify({ models: [{ ...model, slug: 'example' }] }))
  await writeFile(config, '[profiles.other]\nmodel_context_window = 500000\n')
  assert.equal(await read(), 450000)
  assert.equal(await readCodexWindow('example', { CODEX_HOME: home, OPENAI_BASE_URL: 'https://custom.invalid' }), 180000)
  await writeFile(config, 'model_context_window = 100_000 # reduced\n')
  assert.equal(await read(), 90000)
  await writeFile(config, 'model_context_window = 999999\n')
  assert.equal(await read(), 450000)
})

test('handoff reads only the parked Claude account when a local session id collides', async () => {
  const sourceAccountId = 'claude-account-'+crypto.randomUUID()
  const folder = path.join(tmp,'claude-accounts',sourceAccountId,'projects','workspace')
  await mkdir(folder,{recursive:true})
  for (const dir of [folder,projects]) await writeFile(path.join(dir,session+'.jsonl'),JSON.stringify({
    type:'user',sessionId:session,cwd:workspacePath,message:{role:'user',content:[
      {type:'tool_result',tool_use_id:'account-test',content:dir===projects?'WRONG-ACCOUNT':'CORRECT-ACCOUNT'},
    ]},
  }))
  const req = requestFor([goal,command('account-test','preview')])
  const bound = chatRequestSchema.parse({...req,modelTransfer:{...req.modelTransfer,
    source:{...req.modelTransfer!.source,sourceAccountId}}})
  const prepared = await prepareModelTransfer(bound,env)
  assert.ok(prepared?.prompt.includes('CORRECT-ACCOUNT'))
  assert.ok(!prepared?.prompt.includes('WRONG-ACCOUNT'))
})


test('native local transfers use the destination window and archive excess evidence even without a cloud catalog', async () => {
  const request = requestFor([goal, command('large', 'x'.repeat(32_000) + 'LOCAL-TAIL'), answer])
  for (const provider of ['codex', 'claude'] as const) {
    const local = { ...request, provider, model: 'local-small' }
    const prepared = await prepareModelTransfer(local, env, 8192)
    assert.ok(prepared?.prompt.includes('OPENING-GOAL'))
    assert.ok(prepared?.prompt.includes('LATEST-REQUEST'))
    assert.ok(!prepared?.prompt.includes('LOCAL-TAIL'))
    assert.ok(prepared?.overflow.some(item => item.content.includes('LOCAL-TAIL')))
    assert.ok((await prepareModelTransfer(local, env, 65536))?.prompt.includes('LOCAL-TAIL'))
  }
})
