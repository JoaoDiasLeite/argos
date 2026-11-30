import { describe, expect, it } from 'vitest'
import { localDayStamp, summonState, todaysLatest } from './summon-pure'

describe('summonState', () => {
  const idle = { state: 'idle' as const, unseen: 0, needsYou: false }

  it('is idle before the main window has said anything', () => {
    expect(summonState(null, 'idle')).toBe('idle')
  })

  it('thinks while its own question is in flight, and speaks while the answer streams', () => {
    expect(summonState(idle, 'asking')).toBe('think')
    expect(summonState(idle, 'answering')).toBe('speak')
  })

  it('shows the main window\'s state otherwise', () => {
    expect(summonState({ ...idle, state: 'think' }, 'done')).toBe('think')
    expect(summonState({ ...idle, state: 'speak' }, 'error')).toBe('speak')
  })

  it('never hides "waiting for you" behind its own question', () => {
    expect(summonState({ ...idle, state: 'listen' }, 'asking')).toBe('listen')
    expect(summonState({ ...idle, state: 'listen' }, 'answering')).toBe('listen')
  })
})

describe('todaysLatest', () => {
  const list = {
    days: [
      {
        day: '2026-11-30',
        conversations: [
          { id: 'conv_b', at: 200, first: 'b', turns: 1 },
          { id: 'conv_c', at: 300, first: 'c', turns: 2 },
          { id: 'conv_a', at: 100, first: 'a', turns: 1 }
        ]
      },
      { day: '2026-11-29', conversations: [{ id: 'conv_old', at: 999, first: 'old', turns: 1 }] }
    ]
  }

  it('picks today\'s conversation with the latest turn, whatever the order', () => {
    expect(todaysLatest(list, '2026-11-30')).toBe('conv_c')
  })

  it('never continues a conversation from another day', () => {
    expect(todaysLatest(list, '2026-12-01')).toBeNull()
    expect(todaysLatest({ days: [list.days[1]] }, '2026-11-30')).toBeNull()
  })

  it('is null with nothing kept', () => {
    expect(todaysLatest(null, '2026-11-30')).toBeNull()
    expect(todaysLatest({ days: [] }, '2026-11-30')).toBeNull()
    expect(todaysLatest({ days: [{ day: '2026-11-30', conversations: [] }] }, '2026-11-30')).toBeNull()
  })
})

describe('localDayStamp', () => {
  it('is the local calendar day, zero-padded', () => {
    expect(localDayStamp(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05')
    expect(localDayStamp(new Date(2026, 10, 30, 0, 0).getTime())).toBe('2026-11-30')
  })
})
