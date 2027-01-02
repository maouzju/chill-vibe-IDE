import { localLightText } from '../../shared/i18n.js'
import type { LocalModelEntry } from '../../shared/schema'
import { localModelHarnessSchema } from '../../shared/schema'

type Draft = Omit<LocalModelEntry, 'id'>

export function LocalDriverFields({ entry, update, english, label }: {
  entry: Draft
  update: (patch: Partial<Draft>) => void
  english: boolean
  label: string
}) {
  const copy = localLightText[english ? 'en' : 'zh']
  return <>
    <label className="settings-field">
      <span>{label}</span>
      <select className="control settings-input" value={entry.harness}
        onChange={event => update({ harness: localModelHarnessSchema.parse(event.target.value) })}>
        <option value="light">{copy.driver}</option>
        <option value="claude">Claude CLI</option>
        <option value="codex">Codex CLI</option>
      </select>
    </label>
    {entry.harness === 'light' && <>
      <label className="settings-field">
        <span>{copy.budget}</span>
        <select className="control settings-input" value={entry.contextSize ?? 'auto'}
          onChange={event => update({ contextSize: event.target.value === 'auto' ? undefined : Number(event.target.value) })}>
          <option value="auto">{copy.auto}</option>
          {[...new Set([2048, 4096, 8192, 16384, 32768, 65536, 131072, ...(entry.contextSize ? [entry.contextSize] : [])])]
            .sort((a,b) => a-b).map(size => <option key={size} value={size}>{size.toLocaleString('en-US')}</option>)}
        </select>
      </label>
      <label className="settings-field">
        <span>{copy.full}</span>
        <select className="control settings-input" value={entry.contextMode ?? 'summary'}
          onChange={event => update({ contextMode: event.target.value === 'trim' ? 'trim' : 'summary' })}>
          <option value="summary">{copy.summary}</option>
          <option value="trim">{copy.trim}</option>
        </select>
      </label>
      <p className="settings-note">{copy.info}</p>
      <label>
        <input type="checkbox" checked={entry.webEnabled ?? false}
          onChange={event => update({ webEnabled: event.target.checked })} />
        {copy.network}
      </label>
      {entry.webEnabled && <p className="settings-note">{copy.privacy}</p>}
    </>}
  </>
}
