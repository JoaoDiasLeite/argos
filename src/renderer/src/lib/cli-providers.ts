import { useSyncExternalStore } from 'react'
import { DEFAULT_ENABLED_PROVIDERS, type EnabledProviders } from '../../../shared/providers'
import type { ProviderId } from '../types'

/** The CLIs a terminal chat can run, in the order every picker shows them. */
export const CLI_PROVIDERS: { id: ProviderId; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini', label: 'Antigravity' }
]

/** The tools by the name of whose limits and use they show, not of the CLI. */
export const TOOL_NAME: Record<ProviderId, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Antigravity' }

// Which of them are switched on (Settings → General → Agent CLIs). Held here rather than
// passed down as a prop because the pickers that read it sit at every depth of the tree.
// App fills it from the config at launch and again after each change; until then it holds
// the defaults, which is what a config that predates the setting resolves to anyway.
let enabled: EnabledProviders = DEFAULT_ENABLED_PROVIDERS
const listeners = new Set<() => void>()

export function setEnabledProviders(next: EnabledProviders): void {
  enabled = next
  for (const l of listeners) l()
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The switches as they stand, re-rendering the caller when one changes. */
export function useEnabledProviders(): EnabledProviders {
  return useSyncExternalStore(subscribe, () => enabled)
}

/** The CLIs a new chat can start on. CLI_PROVIDERS stays complete so an existing chat on
 *  a CLI that was switched off still shows its label. */
export function useVisibleCliProviders(): { id: ProviderId; label: string }[] {
  const on = useEnabledProviders()
  return CLI_PROVIDERS.filter((p) => on[p.id])
}
