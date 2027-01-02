import { BRAINSTORM_TOOL_MODEL, GIT_TOOL_MODEL } from '../shared/models.ts'
import { readAccountQuota } from '../server/account-quota.ts'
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
    const manager = new ProviderLoginManager()
    assert.equal(await manager.clearAccount('codex',a,async () => {
      await assert.rejects(run(a))
      assert.equal((await run(b)).accountId,b)
      return false
    }),'busy')
    const [one,two] = await Promise.all([run(a),run(b)])
    for (const [runtime,id] of [[one,a],[two,b]] as const) {
      assert.equal(runtime.env.CODEX_HOME,path.join(dir,'codex-accounts',id))
      assert.equal(runtime.env.TEMP,path.join(runtime.env.CODEX_HOME!,'runtime-tmp'))
      assert.equal(runtime.env.XDG_CACHE_HOME,path.join(runtime.env.CODEX_HOME!,'runtime-cache'))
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
    await rm(dir,{recursive:true,force:true,maxRetries:5})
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
    const read = (id:string) => readAccountQuota('codex', path.join(dir,id), async () => {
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
  } finally { await rm(dir,{recursive:true,force:true,maxRetries:5}) }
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
    // 复制出的 env 对象大小写敏感，Windows 上键名可能是 SYSTEMROOT，必须直接读 process.env。
    process.env.PATH = [dir,path.dirname(process.execPath),(process.env.SystemRoot || '/') + '/System32'].join(path.delimiter)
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
    const windows = await Promise.all([a,b].map(id => readAccountQuota('codex', path.join(dir,'codex-accounts',id))))
    assert.deepEqual(windows.map(v => v[0]?.remaining),[94,18])
    assert.equal((await inspectProviderLogin('codex')).loggedIn,false)
  } finally {
    manager.dispose()
    for (const key of ['CHILL_VIBE_DATA_DIR','CODEX_HOME','OPENAI_API_KEY','PATH']) {
      const old = key === 'PATH' ? env.PATH ?? env.Path : env[key]
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    }
    await rm(dir,{recursive:true,force:true,maxRetries:5})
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
    assert.equal(await manager.clearAccount('codex',a,()=>true),'busy')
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

for (const provider of ['claude','gemini'] as const) {
  test(provider + ' linked accounts isolate status, session homes and failover even when global routing is off', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(),'cv-membership-'))
    const prev = process.env.CHILL_VIBE_DATA_DIR
    process.env.CHILL_VIBE_DATA_DIR = dir
    const ids = [0,1].map(() => provider + '-account-' + crypto.randomUUID())
    const homeKey = provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'GEMINI_CLI_HOME'
    const original = process.env[homeKey]
    let state = createDefaultState('D:/src')
    try {
      for (const id of ids) state = ideReducer(state,{type:'upsertProviderProfile',provider,
        profile:{id,name:id,authMode:'cli-login',baseUrl:'',apiKey:'',failover:true}})
      const settings = normalizeAppSettings(appSettingsSchema.parse(state.settings))
      assert.equal(settings.providerProfiles[provider].activeProfileId,'')
      settings.cliRoutingEnabled = false
      settings.providerFailoverEnabled = true
      setProviderRuntimeSettingsOverride(settings)
      const run = (profileId:string) => resolveProviderRuntime(provider,{profileId})
      await assert.rejects(run(ids[0]!))
      const homes = ids.map(id => path.join(dir,provider+'-accounts',id))
      for (const [index,home] of homes.entries()) {
        const base = provider === 'claude' ? home : path.join(home,'.gemini')
        await mkdir(base,{recursive:true})
        const email = 'u'+index+'ser@example.org'
        if (provider === 'claude') {
          await writeFile(path.join(base,'.credentials.json'), JSON.stringify({claudeAiOauth:{accessToken:'fake'}}))
          await writeFile(path.join(base,'.claude.json'), JSON.stringify({oauthAccount:{emailAddress:email}}))
        } else {
          await writeFile(path.join(base,'oauth_creds.json'), JSON.stringify({access_token:'fake'}))
          await writeFile(path.join(base,'google_accounts.json'), JSON.stringify({active:email}))
        }
      }
      const runtimes = await Promise.all(ids.map(run))
      for (const [index,runtime] of runtimes.entries()) {
        assert.equal(runtime.env[homeKey],homes[index])
        assert.equal(runtime.env.TEMP,path.join(homes[index]!,'runtime-tmp'))
        assert.equal(runtime.env.XDG_CACHE_HOME,path.join(homes[index]!,'runtime-cache'))
        assert.equal(runtime.env[provider === 'claude' ? 'ANTHROPIC_API_KEY' : 'GEMINI_API_KEY'],undefined)
        const status = await inspectProviderLogin(provider,{accountId:ids[index]})
        assert.equal(status.accountHint,'u'+index+'***@example.org')
        assert.equal(resolveCardFailoverTarget(settings,{provider,profileId:ids[index]}),null)
      }
      assert.equal(process.env[homeKey],original)
      await assert.rejects(run(provider+'-account-../bad'))
      await assert.rejects(run(a))
      await assert.rejects(inspectProviderLogin(provider,{accountId:a}))
      await rm(homes[0]!,{recursive:true,force:true})
      await assert.rejects(run(ids[0]!))
      assert.equal((await run(ids[1]!)).env[homeKey],homes[1])
    } finally {
      setProviderRuntimeSettingsOverride(null)
      if (prev === undefined) delete process.env.CHILL_VIBE_DATA_DIR
      else process.env.CHILL_VIBE_DATA_DIR = prev
      await rm(dir,{recursive:true,force:true,maxRetries:5})
    }
  })
}

test('simultaneous Claude and Gemini authorization processes write only to their own accounts', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(),'cv-two-clis-'))
  const prev = { ...process.env }
  const manager = new ProviderLoginManager()
  try {
    process.env.CHILL_VIBE_DATA_DIR = dir
    process.env.PATH = [dir,path.dirname(process.execPath),(process.env.SystemRoot || '/') + '/System32'].join(path.delimiter)
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'unrelated'
    process.env.GOOGLE_CLOUD_ACCESS_TOKEN = 'unrelated'
    const providers = ['claude','gemini'] as const
    const win = process.platform === 'win32'
    for (const provider of providers) {
      const executable = path.join(dir,provider+(win?'.cmd':''))
      const script = win ? path.join(dir,provider+'.cjs') : executable
      if (win) await writeFile(executable,'@node "%dp0%\\'+provider+'.cjs" %*')
      await writeFile(script,`#!/usr/bin/env node
        const path = require('node:path')
        const fs = require('node:fs')
        if(process.argv.includes('--version')) {console.log(process.env.CV_TEST_GEMINI_VERSION || '0.72.0');process.exit(0)}
        const env = process.env
        if (process.argv.includes('--claudeai')) {
          if(env.CLAUDE_CODE_OAUTH_TOKEN || path.dirname(env.CLAUDE_CONFIG_DIR)!==path.join(env.CHILL_VIBE_DATA_DIR,'claude-accounts')) process.exit(8)
          fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR,'.credentials.json'),JSON.stringify({claudeAiOauth:{accessToken:'fake'}}))
          process.exit(0)
        }
        if(env.GOOGLE_CLOUD_ACCESS_TOKEN || !process.argv.includes('--acp') || env.GEMINI_CLI_AUTH_OVERRIDE ||
           path.dirname(env.GEMINI_CLI_HOME)!==path.join(env.CHILL_VIBE_DATA_DIR,'gemini-accounts')) process.exit(9)
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
          const {id,method} = JSON.parse(line)
          if(method==='authenticate') {
            const root = path.join(env.GEMINI_CLI_HOME,'.gemini')
            fs.mkdirSync(root,{recursive:true})
            fs.writeFileSync(path.join(root,'oauth_creds.json'),JSON.stringify({access_token:'fake'}))
          }
          console.log(JSON.stringify({jsonrpc:'2.0',id,result:{authMethods:[{id:'oauth-personal'}]}}))
        })
      `,{mode:0o700})
      assert.equal(await resolveCommand(provider),executable)
    }
    process.env.CV_TEST_GEMINI_VERSION = '0.24.0'
    const incompatible = await manager.start('gemini','gemini-account-'+crypto.randomUUID())
    assert.equal(incompatible.reason,'unsupported')
    process.env.CV_TEST_GEMINI_VERSION = '0.72.0'
    const shim = path.join(dir,win?'gemini.cmd':'gemini')
    await writeFile(shim,'\n',{flag:'a'})
    await Promise.all(providers.map(async provider => {
      const id = provider+'-account-'+crypto.randomUUID()
      await manager.start(provider,id)
      for(let i=0;i<100 && manager.getRun(provider,id).state==='running';i++) await new Promise(resolve=>setTimeout(resolve,50))
      assert.equal(manager.getRun(provider,id).state,'success',provider)
      assert.equal((await inspectProviderLogin(provider,{accountId:id})).loggedIn,true)
      assert.equal((await inspectProviderLogin(provider,{accountId:provider+'-account-'+crypto.randomUUID()})).loggedIn,false)
    }))
  } finally {
    manager.dispose()
    for (const key of ['CHILL_VIBE_DATA_DIR','CV_TEST_GEMINI_VERSION','CLAUDE_CODE_OAUTH_TOKEN','GOOGLE_CLOUD_ACCESS_TOKEN','PATH']) {
      const old = key === 'PATH' ? prev.PATH ?? prev.Path : prev[key]
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    }
    await rm(dir,{recursive:true,force:true,maxRetries:5})
  }
})

for (const provider of ['claude','gemini'] as const) {
  test('switching away preserves the source account for ' + provider + ' native history', () => {
    let state = createDefaultState('D:/example')
    const column = state.columns[0]!
    const cardId = getFirstPane(column.layout).activeTabId!
    const target = {columnId:column.id,cardId}
    const id = provider+'-account-'+crypto.randomUUID()
    state = ideReducer(state,{type:'upsertProviderProfile',provider,
      profile:{id,name:'work',authMode:'cli-login',apiKey:'',baseUrl:''}})
    const model = provider === 'claude' ? 'claude-opus-4-7' : 'gemini-3.8-flash'
    state = ideReducer(state,{type:'selectCardModel',...target,provider,model})
    state = ideReducer(state,{type:'setCardProviderProfile',...target,profileId:id})
    const card = state.columns[0]!.cards[cardId]!
    card.sessionId = crypto.randomUUID()
    card.sessionModel = model
    card.messages = [{id:'q',role:'user',content:'old',createdAt:new Date().toISOString()}]
    state = ideReducer(state,{type:'selectCardModel',...target,provider:'codex',model:'gpt-5.5'})
    assert.equal(state.columns[0]!.cards[cardId]!.contextTransfer?.sourceAccountId,id)
    state = ideReducer(state,{type:'selectCardModel',...target,provider,model})
    assert.equal(state.columns[0]!.cards[cardId]!.profileId,id)
  })
}

test('a broken global membership never falls back to the machine account', async () => {
  const {settings} = create()
  settings.cliRoutingEnabled = true
  setProviderRuntimeSettingsOverride(settings)
  try {
    for (const provider of ['claude','gemini','codex'] as const) {
      const id = provider+'-account-invalid'
      settings.providerProfiles[provider] = {activeProfileId:id,profiles:[
        {id,name:'broken',authMode:'cli-login',apiKey:'',baseUrl:''},
      ]}
      await assert.rejects(resolveProviderRuntime(provider))
    }
  } finally { setProviderRuntimeSettingsOverride(null) }
})

test('disabling global account routing parks its native session but leaves pinned accounts alone', () => {
  let state = createDefaultState('D:/account-switch')
  const col = state.columns[0]!
  const pane = getFirstPane(col.layout)
  const id = 'claude-account-'+crypto.randomUUID()
  const provider = 'claude'
  const target = {columnId:col.id,cardId:pane.activeTabId!}
  state = ideReducer(state,{type:'selectCardModel',...target,provider,model:'claude-opus-4-7'})
  state = ideReducer(state,{type:'updateSettings',patch:{cliRoutingEnabled:true,cliRoutingDisabledProviders:[]}})
  state = ideReducer(state,{type:'upsertProviderProfile',provider,profile:{id,name:'Work',authMode:'cli-login',apiKey:'',baseUrl:''}})
  state = ideReducer(state,{type:'setActiveProviderProfile',provider,profileId:id})
  state = ideReducer(state,{type:'addTab',columnId:col.id,paneId:pane.id,provider,title:'pinned',cardId:'pinned'})
  state = ideReducer(state,{type:'setCardProviderProfile',columnId:col.id,cardId:'pinned',profileId:id})
  const cards = () => state.columns[0]!.cards
  for (const key of [target.cardId,'pinned']) {
    const card = cards()[key]!
    card.sessionId = key
    card.sessionModel = card.model
    card.messages = [{id:'q',role:'user',content:'old',createdAt:new Date().toISOString()}]
  }
  state = ideReducer(state,{type:'updateSettings',patch:{cliRoutingDisabledProviders:[provider]}})
  assert.equal(cards()[target.cardId]!.sessionId,undefined)
  assert.equal(cards().pinned!.sessionId,'pinned')
  state = ideReducer(state,{type:'updateSettings',patch:{cliRoutingDisabledProviders:[]}})
  assert.equal(cards()[target.cardId]!.sessionId,target.cardId)
})

test('a tool transition cannot carry a pin to another provider or lose the original choice on return', () => {
  let state = create()
  const column = state.columns[0]!
  const target = { columnId: column.id, cardId: getFirstPane(column.layout).activeTabId! }
  const id = 'claude-account-' + crypto.randomUUID()
  state = ideReducer(state, { type: 'upsertProviderProfile', provider: 'claude',
    profile: { id, name: 'work', authMode: 'cli-login', apiKey: '', baseUrl: '' } })
  state = ideReducer(state, { type: 'updateSettings', patch: { projectProfiles: [
    { path: column.workspacePath, provider: 'codex', profileId: a },
    { path: column.workspacePath, provider: 'claude', profileId: id },
  ] } })
  state = ideReducer(state, { type: 'setCardProviderProfile', ...target, profileId: b })
  const select = (provider: 'codex' | 'claude', model: string) => {
    state = ideReducer(state, { type: 'selectCardModel', ...target, provider, model })
    return state.columns[0]!.cards[target.cardId]!.profileId
  }
  select('codex', BRAINSTORM_TOOL_MODEL)
  assert.equal(select('claude', 'claude-opus-4-7'), id)
  select('codex', BRAINSTORM_TOOL_MODEL)
  assert.equal(select('codex', 'gpt-5.5'), b)
})

test('clear only the selected independent account, preserving sessions and caches, without following links', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'account-clean-'))
  const old = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = root
  t.after(async () => {
    if (old === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = old
    await rm(root, { recursive:true, force:true })
  })
  const { symlink, readFile, stat } = await import('node:fs/promises')
  const manager = new ProviderLoginManager()
  const other = path.join(root, 'codex-accounts', b)
  await mkdir(other, { recursive:true })
  const sentinel = path.join(other, 'auth.json')
  await writeFile(sentinel, 'keep')
  for (const provider of ['claude','codex','gemini'] as const) {
    const id = provider+'-account-'+crypto.randomUUID()
    const dir = path.join(root, provider+'-accounts',id)
    await mkdir(path.join(dir,'cache'), {recursive:true})
    const base = provider === 'gemini' ? path.join(dir,'.gemini') : dir
    await mkdir(path.join(base,'sessions'),{recursive:true})
    const history = path.join(base,'sessions','history.jsonl')
    await writeFile(history,'retain')
    const files = provider === 'codex' ? ['auth.json','installation_id'] :
      provider === 'gemini' ? ['oauth_creds.json','google_accounts.json','installation_id'] : ['.credentials.json']
    const overlay = path.join(dir,'gemini-home-overlay','abcd1234abcd1234','.gemini')
    if (provider === 'gemini') await mkdir(overlay,{recursive:true})
    for (const file of files) {
      await writeFile(path.join(base,file),JSON.stringify({claudeAiOauth:{accessToken:'fake'}}))
      if (provider === 'gemini') await writeFile(path.join(overlay,file),'fake')
    }
    if (provider === 'claude') await writeFile(path.join(dir,'.claude.json'),JSON.stringify({userID:'id',oauthAccount:{},projects:{keep:true}}))
    await symlink(other,path.join(dir,'link'),'junction')
    assert.equal(await manager.clearAccount(provider,id,()=>false),'busy')
    assert.ok(await stat(dir))
    const clearing = manager.clearAccount(provider,id,()=>true)
    assert.equal(await manager.clearAccount(provider,id,()=>true),'busy')
    assert.equal((await manager.start(provider,id)).state,'error')
    assert.equal(await clearing,'cleared')
    assert.equal(await readFile(history,'utf8'),'retain')
    for (const file of files) {
      await assert.rejects(stat(path.join(base,file)),{code:'ENOENT'})
      if (provider === 'gemini') await assert.rejects(stat(path.join(overlay,file)),{code:'ENOENT'})
    }
    if (provider === 'claude') assert.deepEqual(JSON.parse(await readFile(path.join(dir,'.claude.json'),'utf8')), {projects:{keep:true}})
    assert.equal(await manager.clearAccount(provider,id,()=>true),'cleared')
    await rm(dir,{recursive:true})
    await symlink(other,dir,'junction')
    assert.equal(await manager.clearAccount(provider,id,()=>true),'failed')
    assert.equal(await readFile(sentinel,'utf8'),'keep')
  }
  // A nested junction must be rejected before touching any of the other login files.
  const linkedId = 'gemini-account-'+crypto.randomUUID()
  const slot = path.join(root,'gemini-accounts',linkedId)
  await mkdir(slot,{recursive:true})
  await writeFile(path.join(other,'oauth_creds.json'),'unrelated')
  await symlink(other,path.join(slot,'.gemini'),'junction')
  assert.equal(await manager.clearAccount('gemini',linkedId,()=>true),'failed')
  assert.equal(await readFile(path.join(other,'oauth_creds.json'),'utf8'),'unrelated')
  const claudeId = 'claude-account-'+crypto.randomUUID()
  const claudeHome = path.join(root,'claude-accounts',claudeId)
  await mkdir(claudeHome,{recursive:true})
  const creds = path.join(claudeHome,'.credentials.json')
  await writeFile(creds,JSON.stringify({claudeAiOauth:{accessToken:'fake'},mcpOAuth:{keep:true}}))
  assert.equal(await manager.clearAccount('claude',claudeId,()=>true),'cleared')
  assert.deepEqual(JSON.parse(await readFile(creds,'utf8')),{mcpOAuth:{keep:true}})
  const nested = path.join(root, 'nested')
  await mkdir(nested)
  await symlink(path.dirname(other),path.join(nested,'codex-accounts'),'junction')
  process.env.CHILL_VIBE_DATA_DIR = nested
  assert.equal(await manager.clearAccount('codex',b,()=>true),'failed')
  assert.equal(await readFile(sentinel,'utf8'),'keep')
  for (const id of ['', '../', 'default', 'codex-account-..', b, undefined]) {
    assert.equal(await manager.clearAccount('claude', id!,()=>true),'failed')
  }
})

test('Codex logout keeps native history discoverable on re-login and never substitutes another global login', async t => {
  const { readFile } = await import('node:fs/promises')
  const { findCodexRolloutFile } = await import('../server/session-fork.ts')
  const root = await mkdtemp(path.join(os.tmpdir(),'cv-relogin-'))
  const old = process.env.CHILL_VIBE_DATA_DIR
  process.env.CHILL_VIBE_DATA_DIR = root
  t.after(async () => {
    setProviderRuntimeSettingsOverride(null)
    if (old === undefined) delete process.env.CHILL_VIBE_DATA_DIR
    else process.env.CHILL_VIBE_DATA_DIR = old
    await rm(root,{recursive:true,force:true})
  })
  const { settings } = create()
  settings.cliRoutingEnabled = true
  settings.providerProfiles.codex.activeProfileId = a
  setProviderRuntimeSettingsOverride(settings)
  const home = (id:string) => path.join(root,'codex-accounts',id)
  const login = (id:string) => writeFile(path.join(home(id),'auth.json'),JSON.stringify({tokens:{access_token:'fake'}}))
  for (const id of [a,b]) {
    await mkdir(home(id),{recursive:true})
    await login(id)
    await writeFile(path.join(home(id),'installation_id'),id)
  }
  const session = crypto.randomUUID()
  const dir = path.join(home(a),'sessions','2027','01','02')
  await mkdir(dir,{recursive:true})
  const history = path.join(dir,'rollout-test-'+session+'.jsonl')
  await writeFile(history,'original conversation')
  const keep = ['config.toml','state_5.sqlite','auth.json.lock','unrelated.txt']
  for (const file of keep) await writeFile(path.join(home(a),file),file)
  assert.equal(await new ProviderLoginManager().clearAccount('codex',a,()=>true),'cleared')
  await assert.rejects(resolveProviderRuntime('codex'))
  assert.equal((await resolveProviderRuntime('codex',{profileId:b})).accountId,b)
  assert.equal(await readFile(path.join(home(b),'installation_id'),'utf8'),b)
  await login(a)
  const runtime = await resolveProviderRuntime('codex')
  assert.equal(findCodexRolloutFile(session,runtime.env.CODEX_HOME),history)
  assert.equal(await readFile(history,'utf8'),'original conversation')
  for (const file of keep) assert.equal(await readFile(path.join(home(a),file),'utf8'),file)
  // A bad private cache must never silently switch this account to the machine login.
  await rm(path.join(home(a),'runtime-cache'),{recursive:true})
  await writeFile(path.join(home(a),'runtime-cache'),'collision')
  await assert.rejects(resolveProviderRuntime('codex'))
})
