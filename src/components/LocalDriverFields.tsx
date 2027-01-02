import type { LocalModelEntry } from '../../shared/schema'
import { localModelHarnessSchema } from '../../shared/schema'

type Draft = Omit<LocalModelEntry, 'id'>

export function LocalDriverFields({ entry, update, english, label }: {
  entry: Draft
  update: (patch: Partial<Draft>) => void
  english: boolean
  label: string
}) {
  return <>
    <label className="settings-field">
      <span>{label}</span>
      <select className="control settings-input" value={entry.harness}
        onChange={event => update({ harness: localModelHarnessSchema.parse(event.target.value) })}>
        <option value="light">{english ? 'Chill Vibe · Lightweight' : 'Chill Vibe 轻量驱动'}</option>
        <option value="claude">Claude CLI</option>
        <option value="codex">Codex CLI</option>
      </select>
    </label>
    {entry.harness === 'light' && <>
      <label className="settings-field">
        <span>{english ? 'Context budget (tokens)' : '上下文预算（token）'}</span>
        <select className="control settings-input" value={entry.contextSize ?? 'auto'}
          onChange={event => update({ contextSize: event.target.value === 'auto' ? undefined : Number(event.target.value) })}>
          <option value="auto">{english ? 'Auto · Follow model' : '自动跟随模型'}</option>
          {[...new Set([2048, 4096, 8192, 16384, 32768, 65536, 131072, ...(entry.contextSize ? [entry.contextSize] : [])])]
            .sort((a,b) => a-b).map(size => <option key={size} value={size}>{size.toLocaleString('en-US')}</option>)}
        </select>
      </label>
      <label className="settings-field">
        <span>{english ? 'When context fills up' : '上下文快满时'}</span>
        <select className="control settings-input" value={entry.contextMode ?? 'summary'}
          onChange={event => update({ contextMode: event.target.value === 'trim' ? 'trim' : 'summary' })}>
          <option value="summary">{english ? 'Summarize older messages and continue' : '让模型总结旧消息后继续'}</option>
          <option value="trim">{english ? 'Drop older messages first' : '优先裁掉旧消息'}</option>
        </select>
      </label>
      <p className="settings-note">{english
        ? 'Auto uses the loaded model’s window first. The model can drop individual messages. Your chat stays intact. Supports text and read-only project files.'
        : '自动模式优先使用模型实际加载的窗口。模型也能主动裁剪单条消息，聊天记录会保留。支持文字对话和只读查阅项目文件。'}</p>
      <label>
        <input type="checkbox" checked={entry.webEnabled ?? false}
          onChange={event => update({ webEnabled: event.target.checked })} />
        {english ? ' Allow Bing searches and public HTTPS pages' : ' 允许用必应搜索和读取公开 HTTPS 网页'}
      </label>
      {entry.webEnabled && <p className="settings-note">{english
        ? 'Search terms go to Bing. If a proxy returns a synthetic IP, Google Public DNS resolves the domain.'
        : '搜索词会发给必应。代理返回虚拟地址时，会通过 Google 公共 DNS 查询域名。'}</p>}
    </>}
  </>
}
