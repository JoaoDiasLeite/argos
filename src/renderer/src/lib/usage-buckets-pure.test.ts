import { describe, expect, it } from 'vitest'
import { bucketsFor, inRange } from './usage-buckets-pure'

const today = new Date(2026, 11, 26, 15)

describe('bucketsFor', () => {
  it('fills the empty days, from the first active one', () => {
    const c = bucketsFor(new Map([['2026-12-24', 2], ['2026-12-26', 1]]), 7, today)
    expect(c.weekly).toBe(false)
    expect(c.buckets.map((b) => [b.key, b.value])).toEqual([['2026-12-24', 2], ['2026-12-25', 0], ['2026-12-26', 1]])
    expect(c.max).toBe(2)
  })

  it('goes by week, from Monday, past 92 days', () => {
    const c = bucketsFor(new Map([['2026-08-05', 1], ['2026-08-09', 2]]), null, today)
    expect(c.weekly).toBe(true)
    expect(c.buckets[0]).toMatchObject({ from: '2026-08-03', to: '2026-08-09', value: 3 })
  })

  it('shows only today when there is nothing', () => {
    expect(bucketsFor(new Map(), null, today).buckets.map((b) => b.key)).toEqual(['2026-12-26'])
  })
})

describe('inRange', () => {
  it('counts today as one of the days', () => {
    expect(inRange('2026-12-25', 2, today)).toBe(true)
    expect(inRange('2026-12-24', 2, today)).toBe(false)
    expect(inRange('2020-01-01', null, today)).toBe(true)
  })
})
