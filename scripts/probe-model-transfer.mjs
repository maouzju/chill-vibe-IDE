// node --import tsx scripts/probe-model-transfer.mjs [provider]
// Synthetic transfers only. Model traffic terminates at the loopback server.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const root = await mkdtemp(path.join(tmpdir(), 'cv-switch-'))
const workspacePath = path.join(root, 'workspace')
Object.assign(process.env, {
  HOME: root, USERPROFILE: root, CHILL_VIBE_DATA_DIR: path.join(root, 'data'),
  CLAUDE_CONFIG_DIR: path.join(root, '.claude'), CODEX_HOME: path.join(root, '.codex'),
  GEMINI_CLI_HOME: root, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
})
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY',
  'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'CLAUDECODE', 'GOOGLE_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN', 'GOOGLE_CLOUD_PROJECT']) delete process.env[key]
await Promise.all([workspacePath, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].map(p => mkdir(p)))
const { createDefaultSettings } = await import('../shared/default-state.ts')
const { chatRequestSchema } = await import('../shared/schema.ts')
const { resolveChatRequestPayloadForCard } = await import('../src/chat-request-seeding.ts')
const { launchProviderRun, setProviderRuntimeSettingsOverride, resolveCommand } = await import('../server/providers.ts')
const { ClaudeSessionPool } = await import('../server/claude-session-pool.ts')
const { geminiSseProxyPool } = await import('../server/gemini-sse-proxy.ts')
const pool = new ClaudeSessionPool({ onProcessAcquired() {}, onUnsolicited() {} })
const models = {claude:'claude-sonnet-5-5',codex:'gpt-6.3-astra',gemini:'gemini-3.8-flash'}
const providers = Object.keys(models)
const seen = []
const sse = (res, type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
const server = createServer(async (req,res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  const gemini = req.url.includes('streamGenerateContent')
  const codex = req.url.endsWith('/responses')
  const claude = req.url.startsWith('/v1/messages') && !req.url.includes('count_tokens')
  if (!claude && !codex && !gemini) return res.writeHead(404).end()
  seen.push(raw)
  const text = 'probe reply'
  res.writeHead(200, {'content-type':'text/event-stream'})
  if (gemini) return res.end('data: ' + JSON.stringify({
    candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],
    usageMetadata:{promptTokenCount:5,candidatesTokenCount:2,totalTokenCount:7},
  }) + '\n\n')
  if (codex) {
    const item = {type:'message',role:'assistant',id:'msg_'+randomUUID(),status:'completed',content:[{type:'output_text',text}]}
    const id = 'resp_' + randomUUID()
    sse(res, 'response.created', { response: { id, status:'in_progress',output:[] } })
    sse(res, 'response.output_item.done', {output_index:0,item})
    sse(res, 'response.completed', {response:{id,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:1,total_tokens:11}}})
  } else {
    sse(res,'message_start',{message:{id:'msg_'+randomUUID(),role:'assistant',type:'message',model:JSON.parse(raw).model,
      content:[],usage:{input_tokens:10,output_tokens:0}}})
    sse(res,'content_block_start',{index:0,content_block:{type:'text',text:''}})
    sse(res,'content_block_delta',{index:0,delta:{type:'text_delta',text}})
    sse(res,'content_block_stop',{index:0})
    sse(res,'message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:10}})
    sse(res,'message_stop',{})
  }
  res.end()
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const url = 'http://127.0.0.1:' + server.address().port
const settings = createDefaultSettings()
for (const provider of providers) settings.providerProfiles[provider] = {
  activeProfileId:provider, profiles:[{id:provider,name:provider,apiKey:'mock',baseUrl:provider === 'codex' ? url + '/v1' : url}],
}
setProviderRuntimeSettingsOverride(settings)
const run = async (source,provider) => {
  const createdAt = new Date().toISOString()
  const marker = randomUUID()
  const cardId = randomUUID()
  const command = (id, output) => ({id,role:'assistant',content:'',createdAt,meta:{provider:source,itemId:id,kind:'command',
    structuredData:JSON.stringify({kind:'command',itemId:id,status:'completed',command:'inspect',exitCode:0,output})}})
  const card = {provider,status:'idle',providerSessions:{},contextTransfer:{sourceProvider:source,sourceModel:models[source]},
    messages:[{id:'u',role:'user',content:'goal '+marker,createdAt},command('archive','H'.repeat(1_100_000)+'ARCHIVED'),
      command('middle','a'.repeat(32000)+'EVIDENCE-'+marker+'b'.repeat(32000))]}
  let sessionId
  for (const turn of [1,2]) {
    const model = provider === 'gemini' && turn === 2 ? 'gemini-4-carbon' : models[provider]
    const prompt = marker + '-turn-' + turn
    const payload = resolveChatRequestPayloadForCard({card,model,prompt,attachments:[],language:'en',resumeSessionId:sessionId})
    const request = chatRequestSchema.parse({...payload,provider,workspacePath,model,language:'en',sessionId,cardId,
      systemPrompt:'Probe.',crossProviderSkillReuseEnabled:false})
    let child, timer
    const prior = sessionId
    try {
      await new Promise((resolve,reject)=>{
        timer = setTimeout(()=>{child?.kill();reject(new Error('CLI timeout'))},65000)
        launchProviderRun(request,{
          onSession:id=>{sessionId=id},onDelta(){},onActivity(){},onAssistantMessage(){},onLog(){},
          onDone:resolve,onError:message=>reject(new Error(message.slice(0,180))),
        },{claudeSessionPool:pool}).then(c=>{child=c},reject)
      })
    } finally {clearTimeout(timer)}
    const body = seen.findLast(raw=>raw.includes(prompt))
    assert.ok(body,provider+' missing question')
    console.log(source,'->',provider,'turn',turn,'evidence',body.includes('EVIDENCE-'+marker),
      'archive',body.includes('read_compacted_history'),'native resume',Boolean(prior && sessionId===prior))
    assert.equal(body.split('EVIDENCE-'+marker).length,2)
    assert.ok(!body.includes('ARCHIVED'))
    assert.ok(body.includes('read_compacted_history'))
    assert.ok(sessionId && (!prior || sessionId===prior))
  }
}
try {
  for (const target of process.argv[2] ? [process.argv[2]] : providers) {
    console.log(target,await resolveCommand(target))
    for (const source of providers) if (source!==target) await run(source,target)
  }
} finally {
  pool.dispose()
  server.close()
  server.closeAllConnections()
  await geminiSseProxyPool.dispose()
  setProviderRuntimeSettingsOverride(null)
  await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:300})
}
