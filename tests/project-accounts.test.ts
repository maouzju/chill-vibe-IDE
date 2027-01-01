import { GIT_TOOL_MODEL } from '../shared/models.ts'
import { readCodexQuota } from '../server/codex-quota.ts'
import { inspectProviderLogin } from '../server/provider-login.ts'
import { projectChatSettings, buildCodexChatRequestOverrides } from '../shared/codex-chat-settings.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDefaultState, getFirstPane, normalizeAppSettings } from '../shared/default-state.ts'
import { appSettingsSchema } from '../shared/schema.ts'
import { ideReducer } from '../src/state.ts'
import { resolveCardFailoverTarget } from '../shared/provider-failover.ts'
import { resolveCommand, resolveProviderRuntime, setProviderRuntimeSettingsOverride } from '../server/providers.ts'
import { ProviderLoginManager } from '../server/provider-login.ts'

const a = 'codex-account-' + crypto.randomUUID()
const b = 'codex-account-' + crypto.randomUUID()
const create = () => {
  const state = createDefaultState('D:/Git/A')
  state.settings.providerProfiles.codex = {activeProfileId:'default', profiles:[
    {id:'default', name:'global', apiKey:'key',baseUrl:''},
    ...[a,b].map(id => ({ id, name:id, apiKey:'', baseUrl:'', authMode:'cli-login' as const })),
  ]}
  return state
}
test('project choice survives restart, applies to empty cards, new tabs and spawned tasks without moving existing chats', () => {
  let state = create()
  const col = state.columns[0]!
  const pane = getFirstPane(col.layout)
  const cardId = pane.activeTabId!
  const add = (id:string, parentCardId?:string) => {
    state = ideReducer(state,{type:'addTab',columnId:col.id,paneId:pane.id,provider:'codex',title:'new',cardId:id,parentCardId})
  }
  const select = (id:string) => {
    state = ideReducer(state,{type:'updateSettings',patch:{projectProfiles:[{path:'d:/git/a/',provider:'codex',profileId:id}]}})
  }
  select(a)
  assert.equal(normalizeAppSettings(appSettingsSchema.parse(state.settings)).projectProfiles?.[0]?.profileId,a)
  assert.equal(state.columns[0]!.cards[cardId]!.profileId,a)
  state = ideReducer(state,{type:'appendMessages',columnId:col.id,cardId,messages:[
    {id:'u',role:'user',content:'old',createdAt:new Date().toISOString()},
  ]})
  select(b)
  add('scheduled')
  add('child',cardId)
  const cards = state.columns[0]!.cards
  assert.equal(cards[cardId]!.profileId,a)
  assert.equal(cards.scheduled!.profileId,b)
  assert.equal(cards.child!.profileId,a)
  assert.equal(state.settings.providerProfiles.codex.activeProfileId,'default')
})
test('isolated memberships cannot silently fail over or claim another login attempt', async () => {
  const {settings} = create()
  settings.providerFailoverEnabled = true
  settings.providerProfiles.codex.profiles[1]!.failover = true
  assert.equal(resolveCardFailoverTarget(settings,{provider:'codex',profileId:a}),null)
  const manager = new ProviderLoginManager(async () => null)
  await manager.start('codex',a)
  assert.equal(manager.getRun('codex',b).state,'idle')
  assert.equal(manager.getRun('codex').state,'idle')
  manager.dispose()
})
test('parallel official runtimes use their own home even with routing off, and reject missing or deleted accounts', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'cv-account-'))
  const previous = process.env.CHILL_VIBE_DATA_DIR
  const homeBefore = process.env.CODEX_HOME
  process.env.CHILL_VIBE_DATA_DIR = dir
  const {settings} = create()
  settings.cliRoutingEnabled = false
  setProviderRuntimeSettingsOverride(settings)
  const run = (profileId:string) => resolveProviderRuntime('codex',{profileId})
  try {
    await assert.rejects(run(a))
    for (const id of [a,b]) {
      const home = path.join(dir,'codex-accounts',id)
      await mkdir(home,{recursive:true})
      await writeFile(path.join(home,'auth.json'),JSON.stringify({tokens:{access_token:'fake'}}))
    }
    const [one,two] = await Promise.all([run(a),run(b)])
    for (const [runtime,id] of [[one,a],[two,b]] as const) {
      assert.equal(runtime.env.CODEX_HOME,path.join(dir,'codex-accounts',id))
      assert.equal(runtime.env.OPENAI_API_KEY,undefined)
      assert.match(runtime.args.join(' '),/cli_auth_credentials_store/)
    }
    assert.equal(process.env.CODEX_HOME,homeBefore)
    await assert.rejects(run('codex-account-../bad'))
    await assert.rejects(run('codex-account-'+crypto.randomUUID()))
  } finally {
    setProviderRuntimeSettingsOverride(null)
    if (previous === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = previous
    await rm(dir,{recursive:true,force:true})
  }
})

test('explicit project off survives global on and restart, per-chat on wins, sibling path unaffected', () => {
  const {settings} = create()
  const saved = normalizeAppSettings(appSettingsSchema.parse({...settings,codexFastMode:true, projectPreferences:[
    {path:'D:/GIT/a/',codexFastMode:false,replySuggestions:false},
  ]}))
  const local = projectChatSettings(saved,'d:/git/a')
  assert.equal(buildCodexChatRequestOverrides('codex',local).serviceTier,undefined)
  assert.equal(buildCodexChatRequestOverrides('codex',local,true).serviceTier,'priority')
  assert.equal(local.replySuggestions,false)
  assert.equal(projectChatSettings(saved,'d:/git/aa').codexFastMode,true)
})

test('alternating quotas reuse only their own reads and return a masked hint', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'cv-quota-'))
  try {
    for (const id of [a,b]) {
      await mkdir(path.join(dir,id))
      const payload = Buffer.from(JSON.stringify({ email:'example@local.test' })).toString('base64url')
      await writeFile(path.join(dir,id,'auth.json'),JSON.stringify({tokens:{id_token:'test.'+payload+'.test'}}))
    }
    let calls = 0
    const read = (id:string) => readCodexQuota(path.join(dir,id), async () => {
      calls++
      return { rateLimits:{primary:{usedPercent:id===a?10:80,windowDurationMins:300}} }
    })
    assert.equal((await read(a))[0]?.remaining,90)
    assert.equal((await read(b))[0]?.remaining,20)
    assert.equal((await read(a))[0]?.remaining,90)
    assert.equal(calls,2)
    const login = await inspectProviderLogin('codex',{codexHome:path.join(dir,a)})
    assert.equal(login.accountHint,'ex***@local.test')
    assert.doesNotMatch(JSON.stringify(login),/example|id_token/)
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('switching an existing Claude conversation into Codex uses the project account', () => {
  let state = create()
  const column = state.columns[0]!
  const cardId = getFirstPane(column.layout).activeTabId!
  const target = {columnId:column.id,cardId}
  state = ideReducer(state,{type:'selectCardModel',...target,provider:'claude',model:'claude-opus-4-7'})
  state = ideReducer(state,{type:'appendMessages',...target,messages:[
    {id:'question',role:'user',content:'old',createdAt:new Date().toISOString()},
  ]})
  state = ideReducer(state,{type:'updateSettings',patch:{projectProfiles:[{path:column.workspacePath,provider:'codex',profileId:a}]}})
  state = ideReducer(state,{type:'selectCardModel',...target,provider:'codex',model:'gpt-5.5'})
  assert.equal(state.columns[0]!.cards[cardId]!.profileId,a)
})

test('official login and quota subprocesses use the matching folder end to end', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'cv-cli-'))
  const env = { ...process.env }
  const manager = new ProviderLoginManager()
  try {
    process.env.CHILL_VIBE_DATA_DIR = dir
    process.env.CODEX_HOME = path.join(dir,'host')
    process.env.OPENAI_API_KEY = 'unrelated'
    process.env.PATH = [dir,path.dirname(process.execPath),(env.SystemRoot || '/') + '/System32'].join(path.delimiter)
    const win = process.platform === 'win32'
    const executable = path.join(dir,win?'codex.cmd':'codex')
    const script = win ? path.join(dir,'cli.cjs') : executable
    if (win) await writeFile(executable, '@node "%dp0%\\cli.cjs" %*')
    await writeFile(script, `#!/usr/bin/env node
      const path = require('node:path')
      const fs = require('node:fs')
      const home = process.env.CODEX_HOME
      if (process.env.OPENAI_API_KEY || path.dirname(home) !== path.join(process.env.CHILL_VIBE_DATA_DIR,'codex-accounts') ||
          !process.argv.includes('cli_auth_credentials_store="file"')) process.exit(7)
      const auth = path.join(home,'auth.json')
      if (process.argv.includes('login')) {
        fs.writeFileSync(auth,JSON.stringify({tokens:{access_token:path.basename(home)}}))
        process.exit(0)
      }
      require('node:readline').createInterface({input:process.stdin}).on('line',line => {
        const {id,method} = JSON.parse(line)
        if (method === 'initialize') console.log(JSON.stringify({id,result:{}}))
        if (method === 'account/rateLimits/read') {
          const usedPercent = JSON.parse(fs.readFileSync(auth)).tokens.access_token === '${a}' ? 6 : 82
          console.log(JSON.stringify({id,result:{rateLimits:{primary:{usedPercent,windowDurationMins:300}}}}))
        }
      })
    `,{mode:0o700})
    // Never invoke a real login in a test, even on a machine with a bundled CLI.
    assert.equal(await resolveCommand('codex'), executable)
    for (const id of [a,b]) {
      const attempt = await manager.start('codex',id)
      assert.equal(attempt.state,'running')
      assert.equal(manager.getRun('codex').state,'idle')
      for (let i=0; i<100 && manager.getRun('codex',id).state==='running'; i++)
        await new Promise(resolve => setTimeout(resolve,50))
      assert.equal(manager.getRun('codex',id).state,'success')
    }
    const windows = await Promise.all([a,b].map(id => readCodexQuota(path.join(dir,'codex-accounts',id))))
    assert.deepEqual(windows.map(v => v[0]?.remaining),[94,18])
    assert.equal((await inspectProviderLogin('codex')).loggedIn,false)
  } finally {
    manager.dispose()
    for (const key of ['CHILL_VIBE_DATA_DIR','CODEX_HOME','OPENAI_API_KEY','PATH']) {
      const old = key === 'PATH' ? env.PATH ?? env.Path : env[key]
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    }
    await rm(dir,{recursive:true,force:true})
  }
})

test('the same two projects can run side by side without changing each other, including a second column for A', () => {
  let state = create()
  const second = createDefaultState('D:/Git/AB').columns[0]!
  const otherA = createDefaultState('d:/git/a/').columns[0]!
  state.columns = [state.columns[0]!, second, otherA]
  state = ideReducer(state,{type:'updateSettings',patch:{projectProfiles:[
    {path:'D:/Git/A',provider:'codex',profileId:a},
    {path:'D:/Git/AB',provider:'codex',profileId:b},
  ]}})
  const ids = () => state.columns.map(col => col.cards[getFirstPane(col.layout).activeTabId!]!.profileId)
  assert.deepEqual(ids(),[a,b,a])
  const cardId = getFirstPane(second.layout).activeTabId!
  state = ideReducer(state,{type:'setCardProviderProfile',columnId:second.id,cardId,profileId:''})
  state = ideReducer(state,{type:'updateSettings',patch:{projectProfiles:[
    {path:'D:/Git/A',provider:'codex',profileId:b},
    {path:'D:/Git/AB',provider:'codex',profileId:b},
  ]}})
  assert.deepEqual(ids(),[b,undefined,b])
})

test('a newly linked membership does not change the active account, and is recoverable after loss', async () => {
  let state = createDefaultState('D:/src')
  state = ideReducer(state,{type:'upsertProviderProfile',provider:'codex',
    profile:{id:a,name:'Work',authMode:'cli-login',apiKey:'',baseUrl:''}})
  assert.equal(state.settings.providerProfiles.codex.activeProfileId,'')
  const manager = new ProviderLoginManager(async () => ({
    command:process.execPath,args:['-e','setInterval(()=>{}, 1000)'],
  }))
  try {
    const run = await manager.start('codex',a)
    assert.equal((await manager.start('codex',b)).state,'error')
    manager.cancel('codex',run.startedAt!,b)
    assert.equal(manager.getRun('codex',a).state,'running')
    manager.cancel('codex',run.startedAt!,a)
    assert.equal(manager.getRun('codex',a).state,'idle')
  } finally { manager.dispose() }
})

test('a blank tool opened as a chat adopts the project account and retains an explicit chat pin', () => {
  let state = create()
  const column = state.columns[0]!
  const target = { columnId: column.id, cardId: 'tool', provider: 'codex' as const }
  state = ideReducer(state, { type: 'updateSettings', patch: {
    projectProfiles: [{ path: column.workspacePath, provider: 'codex', profileId: a }],
  } })
  state = ideReducer(state, { type: 'addTab', ...target, paneId: getFirstPane(column.layout).id,
    title: 'Git', model: GIT_TOOL_MODEL })
  const select = (model: string) => {
    state = ideReducer(state, { type: 'selectCardModel', ...target, model })
  }
  select('gpt-5.5')
  assert.equal(state.columns[0]!.cards.tool!.profileId, a)
  state = ideReducer(state, { type: 'setCardProviderProfile', ...target, profileId: b })
  select(GIT_TOOL_MODEL)
  select('gpt-5.5')
  assert.equal(state.columns[0]!.cards.tool!.profileId, b)
})
