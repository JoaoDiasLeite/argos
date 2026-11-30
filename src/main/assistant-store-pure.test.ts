import { describe, it, expect } from 'vitest'
import {
  FACTS_MAX,
  FACT_TEXT_MAX,
  HISTORY_FIRST_MAX,
  TURN_ANSWER_MAX,
  TURN_QUESTION_MAX,
  USAGE_DAYS_KEPT,
  addFactTo,
  addUsageTo,
  budgetSpent,
  cleanFacts,
  cleanTurn,
  cleanUsage,
  dayBefore,
  dayOf,
  dayOfFileName,
  expiredFiles,
  historyOf,
  isConversationDayFile,
  isDay,
  pruneUsage,
  usageSince,
  type SavedFact,
  type SavedTurn,
  type UsageFile
} from './assistant-store-pure'

const NOW = new Date(2026, 10, 30, 10, 0).getTime()

const turn = (over: Partial<SavedTurn> = {}): SavedTurn => ({
  id: 'turn_a',
  conversationId: 'conv_a',
  at: NOW,
  question: 'What is running?',
  answer: 'Nothing is running.',
  model: 'claude-sonnet-5-5',
  lookups: [],
  costUsd: 0.01,
  ...over
})

describe('days', () => {
  it('names the local day and checks real dates', () => {
    expect(dayOf(NOW)).toBe('2026-11-30')
    expect(dayOf(new Date(2026, 10, 30, 23, 59).getTime())).toBe('2026-11-30')
    expect(dayOf(new Date(2026, 11, 1, 0, 0).getTime())).toBe('2026-12-01')
    expect(isDay('2026-02-29')).toBe(false)
    expect(isDay('2028-02-29')).toBe(true)
    expect(isDay('2026-1-01')).toBe(false)
    expect(dayOfFileName('2026-11-30.json')).toBe('2026-11-30')
    expect(dayOfFileName('2026-11-30.json.123.tmp')).toBeNull()
    expect(dayOfFileName('2026-11-30.json.corrupt-1')).toBeNull()
  })

  it('counts days back by the calendar, across a DST change', () => {
    // Europe's clocks go back on the last Sunday of October: date arithmetic, not ms.
    expect(dayBefore(new Date(2026, 10, 1, 0, 30).getTime(), 7)).toBe('2026-10-25')
    expect(dayBefore(NOW, 0)).toBe('2026-11-30')
    expect(dayBefore(new Date(2026, 0, 1, 1).getTime(), 1)).toBe('2025-12-31')
  })
})

describe('retention', () => {
  const names = ['2026-10-30.json', '2026-10-31.json', '2026-11-29.json', '2026-11-30.json']

  it('keeps a day for retentionDays and deletes it the day after', () => {
    // 30 days: the 31st of October is kept through the 30th of November.
    expect(expiredFiles(names, NOW, 30)).toEqual(['2026-10-30.json'])
    expect(expiredFiles(names, new Date(2026, 11, 1, 0, 1).getTime(), 30)).toEqual(['2026-10-30.json', '2026-10-31.json'])
  })

  it('with one day keeps yesterday today', () => {
    expect(expiredFiles(names, NOW, 1)).toEqual(['2026-10-30.json', '2026-10-31.json'])
  })

  it('takes the corrupt copies and temp files of an expired day with it, and nothing else', () => {
    const all = ['2026-10-01.json.corrupt-123', '2026-10-01.json.999.tmp', 'notes.txt', '2026-11-30.json.corrupt-5']
    expect(expiredFiles(all, NOW, 30)).toEqual(['2026-10-01.json.corrupt-123', '2026-10-01.json.999.tmp'])
  })

  it('treats a bad retention as one day, never as keep-nothing', () => {
    expect(expiredFiles(names, NOW, Number.NaN)).toEqual(['2026-10-30.json', '2026-10-31.json'])
    expect(expiredFiles(names, NOW, 0)).toEqual(['2026-10-30.json', '2026-10-31.json'])
  })
})

describe('cleanTurn', () => {
  it('writes the listed fields only', () => {
    const t = cleanTurn({ ...turn(), extra: 'x', prompt: 'the whole prompt' })
    expect(Object.keys(t ?? {}).sort()).toEqual(['answer', 'at', 'conversationId', 'costUsd', 'id', 'lookups', 'model', 'question'])
  })

  it('cuts the question and the answer', () => {
    const t = cleanTurn(turn({ question: 'q'.repeat(5000), answer: 'a'.repeat(20000) }))
    expect(t?.question.length).toBe(TURN_QUESTION_MAX)
    expect(t?.answer.length).toBe(TURN_ANSWER_MAX)
  })

  it('rejects what is not a turn', () => {
    expect(cleanTurn(null)).toBeNull()
    expect(cleanTurn(turn({ id: '../x' }))).toBeNull()
    expect(cleanTurn(turn({ conversationId: '' }))).toBeNull()
    expect(cleanTurn(turn({ at: Number.NaN }))).toBeNull()
    expect(cleanTurn(turn({ answer: '  ' }))).toBeNull()
  })

  it('cleans lookups and cost', () => {
    const t = cleanTurn({ ...turn(), lookups: ['sprints', 3, ''], costUsd: -1 })
    expect(t?.lookups).toEqual(['sprints'])
    expect(t?.costUsd).toBe(0)
  })

  it('accepts a day file by its shape only', () => {
    expect(isConversationDayFile({ v: 1, day: '2026-11-30', turns: [] })).toBe(true)
    expect(isConversationDayFile({ v: 2, day: '2026-11-30', turns: [] })).toBe(false)
    expect(isConversationDayFile({ v: 1, day: 'today', turns: [] })).toBe(false)
    expect(isConversationDayFile([])).toBe(false)
  })
})

describe('facts', () => {
  const facts = (n: number): SavedFact[] => Array.from({ length: n }, (_, i) => ({ id: `fact_${i}`, text: `fact ${i}`, at: NOW }))

  it('keeps one line, clipped to 200', () => {
    const r = addFactTo([], 'Nexus is\nthe client\'s   staging', 'fact_x', NOW)
    expect(r.ok && r.fact.text).toBe("Nexus is the client's staging")
    const long = addFactTo([], 'x'.repeat(500), 'fact_y', NOW)
    expect(long.ok && long.fact.text.length).toBe(FACT_TEXT_MAX)
  })

  it('refuses an empty one and the 51st', () => {
    expect(addFactTo([], '   ', 'fact_x', NOW)).toEqual({ ok: false, reason: 'empty' })
    expect(addFactTo(facts(FACTS_MAX), 'one more', 'fact_x', NOW)).toEqual({ ok: false, reason: 'full' })
    const r = addFactTo(facts(FACTS_MAX - 1), 'the last one', 'fact_x', NOW)
    expect(r.ok && r.facts.length).toBe(FACTS_MAX)
  })

  it('answers the same text with the fact already kept', () => {
    const r = addFactTo(facts(2), '  FACT 1 ', 'fact_new', NOW)
    expect(r.ok && r.fact.id).toBe('fact_1')
    expect(r.ok && r.facts.length).toBe(2)
  })

  it('reads a file back well formed, unique and capped', () => {
    const raw = [
      { id: 'fact_a', text: 'one', at: 1 },
      { id: 'fact_a', text: 'dupe id', at: 2 },
      { id: 'bad id!', text: 'x', at: 3 },
      { id: 'fact_b', text: '', at: 4 },
      { id: 'fact_c', text: 'two\nlines', extra: true },
      ...facts(60)
    ]
    const out = cleanFacts(raw)
    expect(out.length).toBe(FACTS_MAX)
    expect(out[0]).toEqual({ id: 'fact_a', text: 'one', at: 1 })
    expect(out[1]).toEqual({ id: 'fact_c', text: 'two lines', at: 0 })
  })
})

describe('usage', () => {
  const empty: UsageFile = { v: 1, days: {} }

  it('tallies questions and cost by day and model', () => {
    let u = addUsageTo(empty, '2026-11-30', 'sonnet', 0.02, NOW)
    u = addUsageTo(u, '2026-11-30', 'sonnet', 0.03, NOW)
    u = addUsageTo(u, '2026-11-30', 'haiku', 0, NOW)
    u = addUsageTo(u, '2026-11-29', 'sonnet', Number.NaN, NOW)
    expect(u.days['2026-11-30'].questions).toBe(3)
    expect(u.days['2026-11-30'].costUsd).toBeCloseTo(0.05)
    expect(u.days['2026-11-30'].byModel.sonnet).toEqual({ questions: 2, costUsd: expect.closeTo(0.05) })
    expect(u.days['2026-11-30'].byModel.haiku).toEqual({ questions: 1, costUsd: 0 })
    expect(u.days['2026-11-29']).toEqual({ questions: 1, costUsd: 0, byModel: { sonnet: { questions: 1, costUsd: 0 } } })
  })

  it('keeps 400 days, today included', () => {
    const oldest = dayBefore(NOW, USAGE_DAYS_KEPT - 1)
    const gone = dayBefore(NOW, USAGE_DAYS_KEPT)
    const u = pruneUsage(
      { v: 1, days: { [oldest]: { questions: 1, costUsd: 0, byModel: {} }, [gone]: { questions: 1, costUsd: 0, byModel: {} } } },
      NOW
    )
    expect(Object.keys(u.days)).toEqual([oldest])
  })

  it('reads a file back well formed', () => {
    const u = cleanUsage({
      v: 1,
      days: {
        '2026-11-30': { questions: 2, costUsd: 0.1, byModel: { sonnet: { questions: 2, costUsd: 0.1 }, bad: 'x' }, extra: 1 },
        yesterday: { questions: 1, costUsd: 1 },
        '2026-11-29': 'nope'
      } as unknown as UsageFile['days']
    })
    expect(u).toEqual({ v: 1, days: { '2026-11-30': { questions: 2, costUsd: 0.1, byModel: { sonnet: { questions: 2, costUsd: 0.1 } } } } })
  })

  it('lists from a day on, newest first', () => {
    let u = addUsageTo(empty, '2026-11-28', 'm', 0.1, NOW)
    u = addUsageTo(u, '2026-11-30', 'm', 0.1, NOW)
    u = addUsageTo(u, '2026-11-29', 'm', 0.1, NOW)
    expect(usageSince(u).map((d) => d.day)).toEqual(['2026-11-30', '2026-11-29', '2026-11-28'])
    expect(usageSince(u, '2026-11-29').map((d) => d.day)).toEqual(['2026-11-30', '2026-11-29'])
  })
})

describe('budgetSpent', () => {
  const u = addUsageTo({ v: 1, days: {} }, '2026-11-30', 'm', 1, NOW)

  it('is spent at or over the budget, today only', () => {
    expect(budgetSpent(u, '2026-11-30', 1)).toEqual({ spent: true, costUsd: 1 })
    expect(budgetSpent(u, '2026-11-30', 1.5).spent).toBe(false)
    // Yesterday's spending does not count against today.
    expect(budgetSpent(u, '2026-12-01', 1)).toEqual({ spent: false, costUsd: 0 })
  })

  it('a budget of 0 is none', () => {
    expect(budgetSpent(u, '2026-11-30', 0).spent).toBe(false)
  })
})

describe('historyOf', () => {
  it('groups by conversation under the day of its latest turn, newest first', () => {
    const eve = new Date(2026, 10, 29, 23, 50).getTime()
    const after = new Date(2026, 10, 30, 0, 10).getTime()
    const list = historyOf([
      turn({ id: 't1', conversationId: 'c_mid', at: eve, question: 'Started before\nmidnight' }),
      turn({ id: 't2', conversationId: 'c_mid', at: after, question: 'and went on' }),
      turn({ id: 't3', conversationId: 'c_old', at: eve - 3600_000 }),
      turn({ id: 't4', conversationId: 'c_new', at: NOW, question: 'q'.repeat(400) })
    ])
    expect(list.days.map((d) => d.day)).toEqual(['2026-11-30', '2026-11-29'])
    expect(list.days[0].conversations.map((c) => c.id)).toEqual(['c_new', 'c_mid'])
    // Listed once, with both turns, its first question as the title.
    expect(list.days[0].conversations[1]).toEqual({ id: 'c_mid', at: after, first: 'Started before midnight', turns: 2 })
    expect(list.days[1].conversations.map((c) => c.id)).toEqual(['c_old'])
    expect(list.days[0].conversations[0].first.length).toBe(HISTORY_FIRST_MAX)
  })
})
