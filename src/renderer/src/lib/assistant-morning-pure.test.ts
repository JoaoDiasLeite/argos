import { describe, it, expect } from 'vitest'
import { greetingKey, morningDue, morningLine } from './assistant-morning-pure'

describe('morningLine', () => {
  it('omits the zero counts', () => {
    expect(morningLine({ waiting: 0, endedOvernight: 2, dueToday: 0 }, 8)).toEqual([
      { key: 'app.assistant.morning.hello' },
      { key: 'app.assistant.morning.ended', n: 2 }
    ])
  })

  it('lists waiting, ended and due in that order', () => {
    expect(morningLine({ waiting: 1, endedOvernight: 1, dueToday: 3 }, 8).map((p) => p.key)).toEqual([
      'app.assistant.morning.hello',
      'app.assistant.morning.waiting',
      'app.assistant.morning.ended',
      'app.assistant.morning.due'
    ])
  })

  it('says nothing waits when every count is zero', () => {
    expect(morningLine({ waiting: 0, endedOvernight: 0, dueToday: 0 }, 8)).toEqual([
      { key: 'app.assistant.morning.hello' },
      { key: 'app.assistant.morning.nothing' }
    ])
  })
})

describe('morningDue', () => {
  it('is due on a new day and not twice on the same one', () => {
    expect(morningDue('2026-11-30', null)).toBe(true)
    expect(morningDue('2026-11-30', '2026-11-29')).toBe(true)
    expect(morningDue('2026-11-30', '2026-11-30')).toBe(false)
  })

  it('is never due for a day that is not one', () => {
    expect(morningDue('', null)).toBe(false)
    expect(morningDue('today', null)).toBe(false)
  })
})

describe('greetingKey', () => {
  it('follows the local hour', () => {
    expect(greetingKey(8)).toBe('app.assistant.morning.hello')
    expect(greetingKey(12)).toBe('app.assistant.morning.helloAfternoon')
    expect(greetingKey(18)).toBe('app.assistant.morning.helloAfternoon')
    expect(greetingKey(19)).toBe('app.assistant.morning.helloEvening')
    expect(morningLine({ waiting: 0, endedOvernight: 0, dueToday: 0 }, 21)[0].key).toBe('app.assistant.morning.helloEvening')
  })
})
