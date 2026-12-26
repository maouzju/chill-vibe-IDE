import { cliCompatNeedsPrompt, type CliCompatEntry } from '../shared/cli-compat'

export const reminderKey = (entry: CliCompatEntry) =>
  ['cli-reminder', entry.provider, entry.activeVersion ?? entry.systemVersion,
    entry.minCompatibleVersion ?? entry.compatibleVersion, entry.compatibleVersion].join(':')

export const shouldRemind = (entry: CliCompatEntry, decision: string | null, now: number) =>
  entry.provider !== 'pi' && Boolean((entry.activeVersion ?? entry.systemVersion)?.match(/\d+\.\d+/)) &&
  entry.task?.status !== 'running' && cliCompatNeedsPrompt(entry) &&
  decision !== 'confirmed' && !(Number(decision) > now)
