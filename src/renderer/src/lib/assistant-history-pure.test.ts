import { describe, expect, it } from 'vitest'
import { groupHistory, groupKey, localDay } from './assistant-history-pure'

const now = new Date(2026, 10, 30, 12, 0).getTime()
const c = (id: string) => ({ id, at: 0, first: id, turns: 1 })

describe('groupKey', () => {
  it('names today, yesterday and earlier, across a month edge', () => {
    expect(groupKey('2026-11-30', now)).toBe('today')
    expect(groupKey('2026-11-29', now)).toBe('yesterday')
    expect(groupKey('2026-11-28', now)).toBe('earlier')
    const first = new Date(2026, 11, 1, 9).getTime()
    expect(groupKey('2026-11-30', first)).toBe('yesterday')
  })
  it('formats a local day', () => {
    expect(localDay(new Date(2026, 0, 5).getTime())).toBe('2026-01-05')
  })
})

describe('groupHistory', () => {
  it('folds days into ordered groups and drops empty ones', () => {
    const g = groupHistory(
      { days: [{ day: '2026-11-29', conversations: [c('a')] }, { day: '2026-11-20', conversations: [c('b')] }, { day: '2026-11-10', conversations: [c('d')] }] },
      now
    )
    expect(g.map((x) => x.key)).toEqual(['yesterday', 'earlier'])
    expect(g[1].conversations.map((x) => x.id)).toEqual(['b', 'd'])
    expect(groupHistory({ days: [] }, now)).toEqual([])
  })
})
