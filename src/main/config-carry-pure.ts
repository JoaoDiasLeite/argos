/**
 * Settings a newer build wrote that this one does not know, kept in config.json across a
 * downgrade.
 *
 * On load, main rebuilds a few sections of the config from the keys it knows, checking each
 * value (cleanOpsPrefs, cleanCompanionPrefs, the ui migration…), and the next save wrote the
 * rebuilt object over the file. A newer build's key, or a value only a newer build allows (a
 * language this one does not have), was erased that way after a downgrade, and was gone when
 * the newer build came back. Now what a section had on disk and its rebuilt form left out is
 * carried: written back on every save, under what this build holds, and never read here.
 *
 * What it does not cover: a section whose cleaner always writes every key it knows (companion,
 * assistantPrefs, providers, limits) replaces a value it does not accept with its own, so only
 * keys this build does not know at all survive there. ui does the same for the settings every
 * config has (density, fontSize, theme…) and leaves any other refused value out, so that one
 * survives; ops leaves every refused value out.
 */

/** The sections rebuilt from known keys on load. The other ones keep unknown keys already. */
export const CARRIED_SECTIONS = ['ui', 'ops', 'companion', 'providers', 'assistantPrefs', 'limits'] as const
export type CarriedSection = (typeof CARRIED_SECTIONS)[number]

/** Keys a section drops on purpose, whose value means nothing any more: not carried. */
const RETIRED: Partial<Record<CarriedSection, readonly string[]>> = {
  ui: ['workMode', 'defaultChatView']
}

export type Carried = Partial<Record<CarriedSection, Record<string, unknown>>>

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What each section of the file (`raw`) had that its loaded form (`loaded`) does not. */
export function carriedKeys(raw: Record<string, unknown>, loaded: Record<string, unknown>): Carried {
  const out: Carried = {}
  for (const section of CARRIED_SECTIONS) {
    const onDisk = raw[section]
    if (!isObject(onDisk)) continue
    const kept = isObject(loaded[section]) ? loaded[section] : {}
    const retired = RETIRED[section] ?? []
    const left: Record<string, unknown> = {}
    for (const key of Object.keys(onDisk)) {
      if (!Object.prototype.hasOwnProperty.call(kept, key) && !retired.includes(key)) left[key] = onDisk[key]
    }
    if (Object.keys(left).length) out[section] = left
  }
  return out
}

/** The config as it is written: each section with its carried keys under what this build holds. */
export function withCarried<T extends Record<string, unknown>>(config: T, carried: Carried): T {
  const out: Record<string, unknown> = { ...config }
  for (const section of CARRIED_SECTIONS) {
    const extra = carried[section]
    if (extra && isObject(config[section])) out[section] = { ...extra, ...(config[section] as Record<string, unknown>) }
  }
  return out as T
}

/** The user set or cleared these keys in this build: what they chose wins over a carried value. */
export function forgetCarried(carried: Carried, section: CarriedSection, keys: readonly string[]): Carried {
  const extra = carried[section]
  if (!extra || !keys.some((k) => k in extra)) return carried
  const left = { ...extra }
  for (const k of keys) delete left[k]
  return { ...carried, [section]: left }
}
