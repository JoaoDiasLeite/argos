// Which agent CLIs the app offers (Settings → General → Agent CLIs).
//
// Shared because both ends need the rules: main cleans what config.json holds and filters
// the model catalog by it (config.ts, models-catalog.ts), and the renderer draws the
// switches and every picker from the same answer (lib/cli-providers.ts).
//
// Turning a CLI off hides it wherever a new chat is set up: the Home start box, the
// account pickers, Accounts and the model list. Nothing is deleted, its logins stay, and
// a chat already on it still opens.
export const PROVIDER_IDS = ['claude', 'codex', 'gemini'] as const

export type ProviderId = (typeof PROVIDER_IDS)[number]

export type EnabledProviders = Record<ProviderId, boolean>

/** Claude Code and Codex are on, as they always were. Antigravity (the `gemini` id,
 *  launched with `agy`) is opt-in. */
export const DEFAULT_ENABLED_PROVIDERS: EnabledProviders = { claude: true, codex: true, gemini: false }

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value)
}

/**
 * What a stored value stands for: each known id's boolean, the default for one that is
 * missing or not a boolean. The app needs a CLI to start a chat on, so a value that turns
 * all of them off gets Claude Code back.
 */
export function cleanEnabledProviders(value: unknown): EnabledProviders {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const out = { ...DEFAULT_ENABLED_PROVIDERS }
  for (const id of PROVIDER_IDS) if (typeof v[id] === 'boolean') out[id] = v[id]
  if (!PROVIDER_IDS.some((id) => out[id])) out.claude = true
  return out
}

/** `current` with one CLI switched. Turning the last one off changes nothing. */
export function withProviderEnabled(current: EnabledProviders, id: ProviderId, on: boolean): EnabledProviders {
  const next = { ...current, [id]: on }
  return PROVIDER_IDS.some((p) => next[p]) ? next : current
}

/** True when `id` is the only CLI still on, the one whose switch cannot be turned off. */
export function isLastEnabledProvider(current: EnabledProviders, id: ProviderId): boolean {
  return current[id] && PROVIDER_IDS.every((p) => p === id || !current[p])
}

/**
 * The default model to use under `enabled`: `current` while its CLI is still on,
 * otherwise the first model in `models` whose CLI is. `current` comes back unchanged when
 * the catalog has nothing to offer, so a default is never traded for an empty one.
 */
export function defaultModelFor(
  current: string,
  currentProvider: ProviderId,
  enabled: EnabledProviders,
  models: readonly { id: string; provider: ProviderId }[]
): string {
  if (enabled[currentProvider]) return current
  return models.find((m) => enabled[m.provider])?.id ?? current
}
