import { describe, it, expect } from 'vitest'
import { buildAssistPrompt, buildStandupPrompt, extractJson } from './planner-ai-pure'
import type { WeekPlan } from './planner'

describe('extractJson', () => {
  it('reads a bare object', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 })
  })

  it('reads inside a ```json fence, and a plain ``` fence', () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```\nDone.')).toEqual({ a: 1 })
    expect(extractJson('```\n{"b":[1,2]}\n```')).toEqual({ b: [1, 2] })
  })

  it('takes the span from the first { to the last } out of prose', () => {
    expect(extractJson('Sure! {"a":{"b":2}} Hope that helps.')).toEqual({ a: { b: 2 } })
  })

  it('trims surrounding whitespace', () => {
    expect(extractJson('  \n {"a":true}\n ')).toEqual({ a: true })
  })

  it('throws when there is no JSON to read', () => {
    expect(() => extractJson('no json here')).toThrow()
    expect(() => extractJson('{not json}')).toThrow()
  })
})

const WEEK: WeekPlan = {
  weekStart: '2026-12-07',
  intention: 'Ship it',
  priorities: [{ id: 'p1', title: 'Release' }],
  tasks: [
    { id: 't1', title: 'Write notes', day: 0, done: true, timeOfDay: '09:00', endTime: '10:00', effort: 'deep', priorityId: 'p1' },
    { id: 't2', title: 'Someday', day: null, done: false }
  ]
} as unknown as WeekPlan

describe('buildAssistPrompt', () => {
  it('carries the week, the notes and the mode', () => {
    const p = buildAssistPrompt('review', WEEK, '  focus on Friday  ')
    expect(p).toContain('Week of 2026-12-07 (Monday).')
    expect(p).toContain('Intention for the week: Ship it')
    expect(p).toContain('  - [p1] Release')
    expect(p).toContain('  - [t1] [done] Write notes (09:00–10:00, deep, priority:"Release")')
    expect(p).toContain('Unscheduled backlog:\n  - [t2] Someday')
    expect(p).toContain("User's notes / goals for this request:\nfocus on Friday")
    expect(p).toContain('Critique this plan.')
  })

  it('leaves the notes out when there are none', () => {
    expect(buildAssistPrompt('reflect', WEEK)).not.toContain("User's notes")
  })
})

describe('buildStandupPrompt', () => {
  it('lists the commits and the board', () => {
    const p = buildStandupPrompt('2026-12-09', [{ date: '2026-12-08', subject: 'fix x' }], ' board ')
    expect(p).toContain('daily standup for 2026-12-09')
    expect(p).toContain('  - 2026-12-08: fix x')
    expect(p).toContain('Sprint board (supplementary context only):\nboard')
  })

  it('says so when there are no commits', () => {
    expect(buildStandupPrompt('2026-12-09', [])).toContain('(no recent commits found)')
  })
})
