import type { AssistantHistoryList } from '../types'

// The history list under the line to ask: days folded into today, yesterday and earlier.

export type HistoryGroupKey = 'today' | 'yesterday' | 'earlier'
export type HistoryConversation = AssistantHistoryList['days'][number]['conversations'][number]

/** "YYYY-MM-DD" in local time, as main names its day files. */
export function localDay(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function groupKey(day: string, now: number): HistoryGroupKey {
  if (day === localDay(now)) return 'today'
  const d = new Date(now)
  d.setDate(d.getDate() - 1)
  return day === localDay(d.getTime()) ? 'yesterday' : 'earlier'
}

/** The list's days folded into at most three groups, in order, empty ones left out; each
 *  group keeps main's order (newest first). */
export function groupHistory(list: AssistantHistoryList, now: number): { key: HistoryGroupKey; conversations: HistoryConversation[] }[] {
  const groups: Record<HistoryGroupKey, HistoryConversation[]> = { today: [], yesterday: [], earlier: [] }
  for (const d of list.days) groups[groupKey(d.day, now)].push(...d.conversations)
  return (['today', 'yesterday', 'earlier'] as const).filter((k) => groups[k].length).map((key) => ({ key, conversations: groups[key] }))
}
