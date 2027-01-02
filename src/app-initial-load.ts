import { usesLightCli } from '../shared/models'
import type { AppState, AppStateLoadResponse, AppStateRecovery, ChatCard, LocalModelEntry, ProviderStatus } from '../shared/schema'

type StartInitialAppLoadOptions = {
  fetchState: () => Promise<AppStateLoadResponse>
  fetchProviders: () => Promise<ProviderStatus[]>
}

type InitialAppLoad = {
  state: AppState
  recovery: AppStateRecovery
  providersPromise: Promise<ProviderStatus[] | null>
}

// Light cards share the Codex picker slot but never require a Codex installation.
// Focus and send must resolve the same driver or the installer covers a working chat.
export const resolveCardProviderStatus = (
  card: Pick<ChatCard, 'provider' | 'model' | 'agentEngine'>,
  entries: LocalModelEntry[] = [],
  status?: ProviderStatus,
): ProviderStatus | undefined => {
  if (usesLightCli(card.model, entries)) return { provider: card.provider, available: true, command: 'Chill Vibe' }
  return card.agentEngine ? undefined : status
}

export const isProviderStatusExplicitlyUnavailable = (
  status: ProviderStatus | undefined,
) => status?.available === false

export const startInitialAppLoad = async ({
  fetchState,
  fetchProviders,
}: StartInitialAppLoadOptions): Promise<InitialAppLoad> => {
  const providersPromise = fetchProviders().catch(() => null)
  const response = await fetchState()

  return {
    state: response.state,
    recovery: response.recovery,
    providersPromise,
  }
}
