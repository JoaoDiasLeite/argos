/**
 * The checks on two settings a window sends as they are: the personal spending limits and
 * the default model. Kept free of Electron (config.ts imports it) so they are tested.
 * The appearance settings have theirs in ui-prefs-pure.ts.
 */

export const LIMIT_KEYS = ['hourUsd', 'sessionUsd', 'weekUsd'] as const
export type LimitKey = (typeof LIMIT_KEYS)[number]

/** A limit in USD: a finite amount, zero or more (zero means no limit set). */
function isLimit(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * What a window sent to `config:set-limits`, cut to the three limits, each a valid amount.
 * Anything else is dropped key by key, so the saved value of that limit stays.
 */
export function cleanLimitsPatch(raw: unknown): Partial<Record<LimitKey, number>> {
  const out: Partial<Record<LimitKey, number>> = {}
  if (!isPlainObject(raw)) return out
  for (const key of LIMIT_KEYS) if (isLimit(raw[key])) out[key] = raw[key]
  return out
}

/** The limits as read from config.json: each one that is not a valid amount takes its default. */
export function loadLimits(raw: unknown, defaults: Record<LimitKey, number>): Record<LimitKey, number> {
  return { ...defaults, ...cleanLimitsPatch(raw) }
}

/**
 * A model id as the app stores it: a non-empty line of text, no control characters, no
 * space at either end, of a bounded length. Which models exist is not decided here: the
 * catalog is discovered at run time and the user's models.json may add any id, so only the
 * shape is checked, so a later read never gets an object or a blob.
 */
export function isModelId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 200 && v.trim() === v && /^[^\x00-\x1f\x7f]+$/.test(v)
}
