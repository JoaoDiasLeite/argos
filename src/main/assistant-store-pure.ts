// What Argos, the assistant (labs), keeps on this computer: the conversations, the facts
// the user chose to keep, and its own tally of questions and cost. Pure: the shapes, the
// sanitizers that read a file back, and the decisions (what to prune, whether the day's
// budget is spent). assistant-store.ts does the disk.
//
// Everything is under userData/assistant/:
//   conversations/YYYY-MM-DD.json  { v: 1, day, turns: SavedTurn[] }   kept retentionDays
//   facts.json                     { v: 1, facts: SavedFact[] }        at most 50
//   usage.json                     { v: 1, days: { [day]: UsageDay } } kept 400 days
//
// A day is the local calendar day, "YYYY-MM-DD", as main's clock sees it.

import { clip, stamp } from './assistant-pure'

export const STORE_VERSION = 1
export const TURN_QUESTION_MAX = 1000
export const TURN_ANSWER_MAX = 8000
export const FACTS_MAX = 50
export const FACT_TEXT_MAX = 200
export const USAGE_DAYS_KEPT = 400
/** How much of a conversation's first question the history list shows. */
export const HISTORY_FIRST_MAX = 120
const MODEL_MAX = 120
const LOOKUPS_MAX = 20
const LOOKUP_MAX = 64
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** One question and its answer, as saved. Nothing beyond these fields is ever written. */
export interface SavedTurn {
  id: string
  conversationId: string
  /** When the answer came, ms. */
  at: number
  question: string
  answer: string
  /** The model id that answered. */
  model: string
  /** The lookups the run made, by short name. */
  lookups: string[]
  /** The run's estimated cost, USD. */
  costUsd: number
}

export interface ConversationDayFile {
  v: 1
  day: string
  turns: SavedTurn[]
}

export interface SavedFact {
  id: string
  /** One line, at most 200 characters, in the user's own words. */
  text: string
  at: number
}

export interface FactsFile {
  v: 1
  facts: SavedFact[]
}

export interface UsageTally {
  questions: number
  costUsd: number
}

export interface UsageDay extends UsageTally {
  byModel: Record<string, UsageTally>
}

export interface UsageFile {
  v: 1
  days: Record<string, UsageDay>
}

/** One conversation in the history list. */
export interface HistoryConversation {
  id: string
  /** When its latest turn came, ms. */
  at: number
  /** Its first question, one line, clipped. */
  first: string
  turns: number
}

/** The history list: days newest first, each day's conversations newest first. A
 *  conversation continued across midnight is listed once, under the day of its latest
 *  turn, with every turn counted. */
export interface HistoryList {
  days: { day: string; conversations: HistoryConversation[] }[]
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** An id main minted (or one the renderer echoes back): letters, digits, _ and -, at most 64. */
export const isStoreId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v)

/** The local day of `ms`. */
export const dayOf = (ms: number): string => stamp(ms, true)

/** A real calendar day in "YYYY-MM-DD". */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = DAY_RE.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(y, mo - 1, d)
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d
}

/** The local day `n` calendar days before the day of `now` (DST-safe: date arithmetic, not ms). */
export function dayBefore(now: number, n: number): string {
  const d = new Date(now)
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - n).getTime())
}

/** The name of a day's conversation file. */
export const dayFileName = (day: string): string => `${day}.json`

/** The day a conversation file is for, or null for anything else in the folder (a temp file,
 *  a corrupt copy kept aside, something left by hand). */
export function dayOfFileName(name: string): string | null {
  if (!name.endsWith('.json')) return null
  const day = name.slice(0, -'.json'.length)
  return isDay(day) ? day : null
}

/** The day a file in the conversations folder belongs to, by its leading "YYYY-MM-DD",
 *  whatever follows (a corrupt copy, a stale temp file): what pruning goes by. */
export function leadingDay(name: string): string | null {
  const day = name.slice(0, 10)
  return isDay(day) ? day : null
}

/**
 * The files of the conversations folder that are past retention: those whose day is
 * before `retentionDays` calendar days ago. With 30, a conversation of the 1st is kept
 * through the 31st and deleted on the 1st of the next month; with 1, yesterday's is kept
 * today and gone tomorrow. Corrupt copies and stale temp files of an expired day go too:
 * they hold the same text.
 */
export function expiredFiles(names: readonly string[], now: number, retentionDays: number): string[] {
  const days = finite(retentionDays) ? Math.max(1, Math.round(retentionDays)) : 1
  const oldestKept = dayBefore(now, days)
  return names.filter((n) => {
    const day = leadingDay(n)
    return day !== null && day < oldestKept
  })
}

// ─── Sanitizers: a file read back keeps only what is well formed ─────────────

/** A one-line, clipped string field, or undefined. */
const line = (v: unknown, max: number): string | undefined => clip(v, max)

/** A turn read back or about to be written: the listed fields, cut to size; null when it is
 *  not a turn. The answer keeps its newlines (it is shown again as written). */
export function cleanTurn(raw: unknown): SavedTurn | null {
  if (!isRecord(raw)) return null
  const { id, conversationId, at, question, answer, model, lookups, costUsd } = raw
  if (!isStoreId(id) || !isStoreId(conversationId) || !finite(at) || at <= 0) return null
  const q = typeof question === 'string' ? question.trim().slice(0, TURN_QUESTION_MAX) : ''
  const a = typeof answer === 'string' ? answer.trim().slice(0, TURN_ANSWER_MAX) : ''
  if (!q || !a) return null
  return {
    id,
    conversationId,
    at,
    question: q,
    answer: a,
    model: line(model, MODEL_MAX) ?? 'unknown',
    lookups: Array.isArray(lookups) ? lookups.flatMap((l) => line(l, LOOKUP_MAX) ?? []).slice(0, LOOKUPS_MAX) : [],
    costUsd: finite(costUsd) && costUsd > 0 ? costUsd : 0
  }
}

/** The shape loadJsonFileGuarded accepts for a day file: anything else is corrupt and kept aside. */
export const isConversationDayFile = (v: unknown): v is ConversationDayFile =>
  isRecord(v) && v.v === STORE_VERSION && isDay(v.day) && Array.isArray(v.turns)

/** A day file's turns, well formed only, oldest first. */
export function cleanConversationDay(file: ConversationDayFile): SavedTurn[] {
  return file.turns.flatMap((t) => cleanTurn(t) ?? []).sort((a, b) => a.at - b.at)
}

/** A fact's text as kept: one line, trimmed, at most 200 characters; null when empty. */
export function cleanFactText(raw: unknown): string | null {
  return line(raw, FACT_TEXT_MAX) ?? null
}

export const isFactsFile = (v: unknown): v is FactsFile => isRecord(v) && v.v === STORE_VERSION && Array.isArray(v.facts)

/** The facts of a file (or a hand edit, or an import): well formed, ids unique, the first 50. */
export function cleanFacts(raw: readonly unknown[]): SavedFact[] {
  const seen = new Set<string>()
  const out: SavedFact[] = []
  for (const item of raw) {
    if (!isRecord(item) || !isStoreId(item.id) || seen.has(item.id)) continue
    const text = cleanFactText(item.text)
    if (!text) continue
    seen.add(item.id)
    out.push({ id: item.id, text, at: finite(item.at) && item.at > 0 ? item.at : 0 })
    if (out.length >= FACTS_MAX) break
  }
  return out
}

export type AddFactResult = { ok: true; fact: SavedFact; facts: SavedFact[] } | { ok: false; reason: 'empty' | 'full' }

/**
 * `text` added to `facts`. The same text again (case and spacing aside) is not a second
 * fact: the one kept is answered. At 50 it is refused, never one dropped to make room.
 */
export function addFactTo(facts: readonly SavedFact[], rawText: unknown, id: string, at: number): AddFactResult {
  const text = cleanFactText(rawText)
  if (!text) return { ok: false, reason: 'empty' }
  const key = text.toLowerCase()
  const same = facts.find((f) => f.text.toLowerCase() === key)
  if (same) return { ok: true, fact: same, facts: [...facts] }
  if (facts.length >= FACTS_MAX) return { ok: false, reason: 'full' }
  const fact = { id, text, at }
  return { ok: true, fact, facts: [...facts, fact] }
}

// ─── Usage ───────────────────────────────────────────────────────────────────

export const isUsageFile = (v: unknown): v is UsageFile => isRecord(v) && v.v === STORE_VERSION && isRecord(v.days)

const cleanTally = (v: unknown): UsageTally | null => {
  if (!isRecord(v)) return null
  const questions = finite(v.questions) && v.questions >= 0 ? Math.round(v.questions) : 0
  const costUsd = finite(v.costUsd) && v.costUsd >= 0 ? v.costUsd : 0
  return { questions, costUsd }
}

/** A usage file's days, well formed only. */
export function cleanUsage(file: UsageFile): UsageFile {
  const days: Record<string, UsageDay> = {}
  for (const [day, raw] of Object.entries(file.days)) {
    if (!isDay(day)) continue
    const tally = cleanTally(raw)
    if (!tally) continue
    const byModel: Record<string, UsageTally> = {}
    const models = isRecord(raw) && isRecord(raw.byModel) ? raw.byModel : {}
    for (const [model, m] of Object.entries(models)) {
      const name = line(model, MODEL_MAX)
      const t = cleanTally(m)
      if (name && t) byModel[name] = t
    }
    days[day] = { ...tally, byModel }
  }
  return { v: STORE_VERSION, days }
}

/** One question's cost added to its day and its model; days older than 400 are dropped. */
export function addUsageTo(usage: UsageFile, day: string, model: string, costUsd: number, now: number): UsageFile {
  const cost = finite(costUsd) && costUsd > 0 ? costUsd : 0
  const name = line(model, MODEL_MAX) ?? 'unknown'
  const prev = usage.days[day] ?? { questions: 0, costUsd: 0, byModel: {} }
  const prevModel = prev.byModel[name] ?? { questions: 0, costUsd: 0 }
  const days: Record<string, UsageDay> = {
    ...usage.days,
    [day]: {
      questions: prev.questions + 1,
      costUsd: prev.costUsd + cost,
      byModel: { ...prev.byModel, [name]: { questions: prevModel.questions + 1, costUsd: prevModel.costUsd + cost } }
    }
  }
  return pruneUsage({ v: STORE_VERSION, days }, now)
}

/** Days kept: the last 400 calendar days, today included. */
export function pruneUsage(usage: UsageFile, now: number): UsageFile {
  const oldestKept = dayBefore(now, USAGE_DAYS_KEPT - 1)
  const days: Record<string, UsageDay> = {}
  for (const [day, u] of Object.entries(usage.days)) if (day >= oldestKept) days[day] = u
  return { v: STORE_VERSION, days }
}

/** The tally from `fromDay` on (all of it without one), newest day first. */
export function usageSince(usage: UsageFile, fromDay?: string): ({ day: string } & UsageDay)[] {
  return Object.entries(usage.days)
    .filter(([day]) => !fromDay || day >= fromDay)
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([day, u]) => ({ day, ...u }))
}

/**
 * Whether today's estimated cost has reached the daily budget. A budget of 0 is none.
 * Estimated: it is what the runs reported, which is what the app shows.
 */
export function budgetSpent(usage: UsageFile, today: string, dailyBudgetUsd: number): { spent: boolean; costUsd: number } {
  const costUsd = usage.days[today]?.costUsd ?? 0
  const spent = finite(dailyBudgetUsd) && dailyBudgetUsd > 0 && costUsd >= dailyBudgetUsd
  return { spent, costUsd }
}

// ─── History ─────────────────────────────────────────────────────────────────

/** The history list from every saved turn (any order). */
export function historyOf(turns: readonly SavedTurn[]): HistoryList {
  const byConversation = new Map<string, SavedTurn[]>()
  for (const t of turns) {
    const list = byConversation.get(t.conversationId)
    if (list) list.push(t)
    else byConversation.set(t.conversationId, [t])
  }
  const byDay = new Map<string, HistoryConversation[]>()
  for (const [id, list] of byConversation) {
    list.sort((a, b) => a.at - b.at)
    const last = list[list.length - 1]
    const day = dayOf(last.at)
    const item: HistoryConversation = {
      id,
      at: last.at,
      first: clip(list[0].question, HISTORY_FIRST_MAX) ?? '',
      turns: list.length
    }
    const dayList = byDay.get(day)
    if (dayList) dayList.push(item)
    else byDay.set(day, [item])
  }
  return {
    days: [...byDay.entries()]
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .map(([day, conversations]) => ({ day, conversations: conversations.sort((a, b) => b.at - a.at) }))
  }
}
