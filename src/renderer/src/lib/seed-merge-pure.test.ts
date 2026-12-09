import { describe, it, expect } from 'vitest'
import { seedIdSet, seedQueue, seedValue } from './seed-merge-pure'

describe('seedIdSet', () => {
  it('takes the seed when no event has spoken yet', () => {
    expect([...seedIdSet(new Set(), ['a', 'b'], new Set())].sort()).toEqual(['a', 'b'])
  })

  it('does not let an older seed resurrect an id an event cleared', () => {
    // Event: b went idle (touched, absent). Seed was read before that and still lists b.
    expect([...seedIdSet(new Set(), ['a', 'b'], new Set(['b']))]).toEqual(['a'])
  })

  it('does not let a seed that predates an event drop what the event added', () => {
    // Event: c went busy. The seed was read earlier and does not list it.
    expect([...seedIdSet(new Set(['c']), ['a'], new Set(['c']))].sort()).toEqual(['a', 'c'])
  })

  it('returns the same set when nothing changes', () => {
    const cur = new Set(['a'])
    expect(seedIdSet(cur, ['a'], new Set())).toBe(cur)
  })
})

describe('seedQueue', () => {
  const key = (r: { id: string }) => r.id
  it('adds what is pending and keeps what is queued', () => {
    const q = seedQueue([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }], key, () => false)
    expect(q.map(key)).toEqual(['a', 'b'])
  })

  it('leaves out a request resolved after the subscription', () => {
    const q = seedQueue([], [{ id: 'a' }, { id: 'b' }], key, (r) => r.id === 'a')
    expect(q.map(key)).toEqual(['b'])
  })

  it('returns the queue itself when everything seeded was resolved', () => {
    const cur = [{ id: 'x' }]
    expect(seedQueue(cur, [{ id: 'a' }], key, () => true)).toBe(cur)
  })
})

describe('seedValue', () => {
  it('keeps a pushed value over the seed', () => {
    expect(seedValue('pushed', 'seed', true)).toBe('pushed')
  })
  it('takes the seed when nothing was pushed', () => {
    expect(seedValue(null as string | null, 'seed', false)).toBe('seed')
  })
})
