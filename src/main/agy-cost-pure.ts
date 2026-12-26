import { CACHE_READ } from './providers/cost-pure'

/**
 * What Antigravity used, read from its conversations. Pure: the databases are opened in
 * agy-cost.ts.
 *
 * Each conversation is a SQLite file whose rows hold protobuf messages with no published
 * schema. The field numbers below were read from real conversations (agy 1.6): a response
 * in `gen_metadata` carries its model and token counts, and the step in `steps` that shows
 * it carries the same usage message, byte for byte, with the time. As the format may change
 * in any update, a conversation whose numbers do not add up is unreadable, never a guess.
 */

export interface AgyRows {
  /** `gen_metadata.data`, in order. */
  responses: Uint8Array[]
  /** `steps.metadata`. */
  steps: Uint8Array[]
  /** `trajectory_metadata_blob.data`. */
  meta: Uint8Array | null
}

export interface AgyResponse {
  /** YYYY-MM-DD, this machine's time. */
  day: string
  model: string
  /** Not counting what came from the cache. */
  inputTokens: number
  /** Thinking included: it is billed as output. */
  outputTokens: number
  cacheTokens: number
}

export interface AgyConversation {
  project: string | null
  /** The conversation that started this one (a subagent's), whose project it shares. */
  parent: string | null
  responses: AgyResponse[]
}

// ── Protobuf, only as much as is needed ──

type Fields = Map<number, number | Uint8Array>

function readVarint(d: Uint8Array, start: number): [number, number] {
  let n = 0
  let scale = 1
  let i = start
  for (; i < d.length && i < start + 10; i++) {
    n += (d[i] & 127) * scale
    if (d[i] < 128) return [n, i + 1]
    scale *= 128
  }
  throw new Error('bad varint')
}

/** The message's fields; of a repeated one, the last. Throws on anything malformed. */
function readFields(d: Uint8Array): Fields {
  const out: Fields = new Map()
  let i = 0
  while (i < d.length) {
    const [key, next] = readVarint(d, i)
    i = next
    const wire = key % 8
    const field = Math.floor(key / 8)
    if (wire === 0) {
      const [n, after] = readVarint(d, i)
      out.set(field, n)
      i = after
      continue
    }
    let size: number
    if (wire === 1) size = 8
    else if (wire === 5) size = 4
    else if (wire === 2) [size, i] = readVarint(d, i)
    else throw new Error('bad wire type')
    if (i + size > d.length) throw new Error('truncated')
    out.set(field, d.subarray(i, i + size))
    i += size
  }
  return out
}

const num = (f: Fields, n: number): number => {
  const v = f.get(n)
  return typeof v === 'number' ? v : 0
}
const message = (f: Fields, n: number): Uint8Array | null => {
  const v = f.get(n)
  return v instanceof Uint8Array ? v : null
}
const text = (f: Fields, n: number): string => {
  const v = message(f, n)
  return v ? new TextDecoder().decode(v) : ''
}

const RESPONSE = { info: 1, usage: 4, model: 19, label: 21 }
const USAGE = { input: 2, output: 3, cached: 5, thinking: 9, answer: 10 }
const STEP = { time: 1, usage: 9 }
const META = { created: 2, parent: 5, folder: 7 }

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** The day of a timestamp message (UNIX seconds in its first field). */
function dayOf(timestamp: Uint8Array | null): string | null {
  const seconds = timestamp ? num(readFields(timestamp), 1) : 0
  if (!seconds) return null
  const d = new Date(seconds * 1000)
  return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function projectOfUri(uri: string): string | null {
  const last = uri.split(/[\\/]/).filter(Boolean).pop()
  if (!last || last === 'file:') return null
  try {
    return decodeURIComponent(last)
  } catch {
    return last // a bare % in the name
  }
}

/** Null when the conversation cannot be read as the format is known. */
export function agyConversation(rows: AgyRows): AgyConversation | null {
  try {
    const meta: Fields = rows.meta ? readFields(rows.meta) : new Map()

    const dayByUsage = new Map<string, string>()
    for (const raw of rows.steps) {
      const step = readFields(raw)
      const usage = message(step, STEP.usage)
      const day = usage && dayOf(message(step, STEP.time))
      if (usage && day) dayByUsage.set(usage.join(), day)
    }

    let day = dayOf(message(meta, META.created))
    const responses: AgyResponse[] = []
    let known = 0
    for (const raw of rows.responses) {
      const info = message(readFields(raw), RESPONSE.info)
      const infoFields = info && readFields(info)
      const usage = infoFields && message(infoFields, RESPONSE.usage)
      if (!infoFields || !usage) continue // stopped before it answered
      const u = readFields(usage)
      const outputTokens = num(u, USAGE.output)
      if (outputTokens !== num(u, USAGE.thinking) + num(u, USAGE.answer)) return null
      known++
      const inputTokens = num(u, USAGE.input)
      const cacheTokens = num(u, USAGE.cached)
      if (inputTokens + outputTokens + cacheTokens === 0) continue // failed before using any
      day = dayByUsage.get(usage.join()) ?? day
      if (!day) return null
      responses.push({
        day,
        model: text(infoFields, RESPONSE.model) || text(infoFields, RESPONSE.label) || 'unknown',
        inputTokens,
        outputTokens,
        cacheTokens
      })
    }
    if (rows.responses.length > 0 && known === 0) return null
    return { project: projectOfUri(text(meta, META.folder)), parent: text(meta, META.parent) || null, responses }
  } catch {
    return null
  }
}

// ── Prices ──

/** USD per 1M tokens. */
export interface AgyPrice {
  input: number
  output: number
  cacheRead: number
}

// Google's paid tier, from its own pricing page (2026-12-26). Kept out of the model
// catalogue, which feeds the pickers: these are names agy runs, not ones a chat can ask for.
const GEMINI: Record<string, AgyPrice> = {
  'gemini-4-carbon': { input: 4, output: 20, cacheRead: 0.2 },
  'gemini-4-neon': { input: 3, output: 15, cacheRead: 0.15 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5, cacheRead: 0.075 }
}

interface CatalogPrice {
  id: string
  inputPrice: number
  outputPrice: number
  discovered?: boolean
}

/**
 * The price of the exact model, whatever its effort, or null. Never the nearest name: a
 * "lite" or a trial of a known model has a price of its own. The catalogue comes first, so
 * a price the user wrote in models.json wins.
 */
export function agyPrice(model: string, catalog: CatalogPrice[]): AgyPrice | null {
  const base = model.replace(/(-tiered)?-(minimal|low|medium|high)$/, '')
  const known = catalog.find((m) => (m.id === model || m.id === base) && !m.discovered && m.inputPrice > 0)
  if (known) return { input: known.inputPrice, output: known.outputPrice, cacheRead: known.inputPrice * CACHE_READ }
  return Object.hasOwn(GEMINI, base) ? GEMINI[base] : null
}

/** What a response would cost at list price, or null when its model has no known price. */
export function priceTokens(r: AgyResponse, catalog: CatalogPrice[]): number | null {
  const p = agyPrice(r.model, catalog)
  if (!p) return null
  return (r.inputTokens * p.input + r.outputTokens * p.output + r.cacheTokens * p.cacheRead) / 1e6
}
