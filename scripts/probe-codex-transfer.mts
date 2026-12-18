// node --import tsx scripts/probe-codex-transfer.mts [directory containing codex.exe]
// Real CLI, synthetic Claude JSONL, loopback Responses endpoint. No account or project data.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDefaultSettings } from '../shared/default-state.ts'
import { chatRequestSchema } from '../shared/schema.ts'
import { resolveChatRequestPayloadForCard } from '../src/chat-request-seeding.ts'
import { launchProviderRun, resolveCommand, setProviderRuntimeSettingsOverride } from '../server/providers.ts'

const root = await mkdtemp(path.join(tmpdir(), 'cv-transfer-cli-'))
const workspacePath = path.join(root, 'work')
const sourceSessionId = crypto.randomUUID()
const itemId = 'toolu_' + crypto.randomUUID()
const model = 'gpt-6.3-astra'
const evidence = 'A'.repeat(165_000) + 'REAL-ORIGINAL-MIDDLE' + 'B'.repeat(164_000)
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const directory = path.join(root, '.claude', 'projects', 'example')
await mkdir(workspacePath)
await mkdir(directory, {recursive:true})
await writeFile(path.join(directory, sourceSessionId + '.jsonl'), JSON.stringify({
  type:'user', sessionId:sourceSessionId, cwd:workspacePath,
  message:{role:'user',content:[{type:'tool_result',tool_use_id:itemId,content:[
    { type:'text',text:evidence }, { type:'image', source:{ type:'base64', media_type:'image/png', data:png } },
    { type:'thinking', text:'NEVER-IMPORT' },
  ]}]},
}))
const bodies: string[] = []
const server = createServer(async (request,response) => {
  if (!request.url?.endsWith('/responses')) return response.writeHead(404).end()
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part)
  const { input } = JSON.parse(Buffer.concat(parts).toString('utf8'))
  bodies.push(JSON.stringify(input))
  const id = 'resp_' + bodies.length
  const item = {id:'msg_' + bodies.length,type:'message',role:'assistant',status:'completed',
    content:[{type:'output_text',text:'OK',annotations:[]}]}
  response.writeHead(200,{'Content-Type':'text/event-stream'})
  for (const event of [
    {type:'response.created',response:{id,status:'in_progress',output:[]}},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:50000,output_tokens:1,total_tokens:50001}}},
  ]) response.write('data: ' + JSON.stringify(event) + '\n\n')
  response.end()
})
await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
const address = server.address()
assert.ok(address && typeof address !== 'string')
Object.assign(process.env, {
  CODEX_HOME:root, HOME:root, USERPROFILE:root, CHILL_VIBE_DATA_DIR:path.join(root,'app'),
  CHILL_VIBE_EXTERNAL_HISTORY_HOME:root, CLAUDE_CONFIG_DIR:path.join(root,'.claude'),
  OPENAI_API_KEY:'', CODEX_API_KEY:'', OPENAI_BASE_URL:'http://127.0.0.1:' + address.port + '/v1',
})
if (process.argv[2]) process.env.PATH = process.argv[2] + path.delimiter + process.env.PATH
await writeFile(path.join(root, 'config.toml'), [
  'model_context_window = 1000000', 'model_provider = "probe"', '[model_providers.probe]',
  'name = "probe"', 'base_url = "' + process.env.OPENAI_BASE_URL + '"',
  'wire_api = "responses"', 'requires_openai_auth = false',
].join('\n'))
await writeFile(path.join(root, 'models_cache.json'), JSON.stringify({ models:[
  {slug:model,context_window:272000,max_context_window:872000,effective_context_window_percent:95},
]}))
setProviderRuntimeSettingsOverride({...createDefaultSettings(),cliRoutingEnabled:false})
const createdAt = new Date().toISOString()
const card = {
  provider:'codex' as const, status:'idle' as const, providerSessions:{},
  contextTransfer:{sourceProvider:'claude' as const,sourceModel:'example',sourceSessionId},
  messages:[
    {id:'goal',createdAt,role:'user' as const,content:'GOAL-SENT-ONCE'},
    {id:'t',createdAt,role:'assistant' as const,content:'',meta:{
      itemId, provider:'claude',kind:'command', structuredData:JSON.stringify({
        kind:'command',itemId,status:'completed',command:'run-example',exitCode:0,output:'SHORT-PREVIEW',
      }),
    }},
  ],
}
let sessionId: string | undefined
let child: Awaited<ReturnType<typeof launchProviderRun>> = null
const turn = (prompt: string) => new Promise<void>((resolve,reject) => {
  const payload = resolveChatRequestPayloadForCard({
    card, model, language:'en', prompt, resumeSessionId:sessionId,attachments:[],
  })
  const request = chatRequestSchema.parse({
    ...payload, provider:'codex', cardId:'probe', workspacePath, sessionId, language:'en', model,
    readOnly:true, disableSubagents:true, crossProviderSkillReuseEnabled:false,
  })
  void launchProviderRun(request,{
    onSession:id => {sessionId=id}, onDelta:()=>{}, onLog:()=>{},onAssistantMessage:()=>{},onActivity:()=>{},
    onDone:()=>resolve(), onError:message=>reject(new Error(message)),
  }).then(value=>{child=value}).catch(reject)
})
let timer
try {
  console.log('CLI:', await resolveCommand('codex'))
  const probe = async () => {
    await turn('FIRST-QUESTION')
    assert.ok(sessionId && bodies.length === 1)
    assert.ok(bodies[0].includes(evidence), 'first wire request should contain original result')
    assert.ok(bodies[0].includes(png) && bodies[0].includes('FIRST-QUESTION'), 'image and latest text')
    assert.ok(!/NEVER-IMPORT|SHORT-PREVIEW/.test(bodies[0]))
    const firstId = sessionId
    await turn('FOLLOW-UP')
    assert.equal(firstId,sessionId)
    assert.ok(bodies[1].includes('FOLLOW-UP'))
    assert.equal(bodies[1].split('REAL-ORIGINAL-MIDDLE').length, 2)
    console.log('OK: first request',evidence.length,'original characters + image; resume without replay.')
  }
  await Promise.race([probe(), new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('Probe timed out')),45000)
  })])
} finally {
  clearTimeout(timer)
  const active = child as Awaited<ReturnType<typeof launchProviderRun>>
  if (active && active.exitCode === null && active.signalCode === null) {
    const closed = once(active, 'close')
    active.kill()
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 8000).unref())])
  }
  server.close()
  server.closeAllConnections()
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300})
}
