import { describe, it, expect } from 'vitest'
import { fitChips, selectPending, transcriptGrowth, withoutIds, type PendingSets } from './pending-bar-pure'

const none = new Set<string>()
const sets = (over: Partial<PendingSets> = {}): PendingSets => ({
  seen: none,
  running: none,
  attention: none,
  hidden: none,
  finished: none,
  ...over
})

describe('selectPending', () => {
  it('orders attention, then working, then done, keeping session order within each', () => {
    const sessions = [
      { id: 'd1', unread: true },
      { id: 'w1' },
      { id: 'a1' },
      { id: 'w2' },
      { id: 'd2', unread: true },
      { id: 'a2' }
    ]
    const out = selectPending(
      sessions,
      sets({
        running: new Set(['w1', 'w2', 'a1']),
        attention: new Set(['a1', 'a2']),
        finished: new Set(['d1', 'd2'])
      })
    )
    expect(out).toEqual([
      { id: 'a1', kind: 'attention' },
      { id: 'a2', kind: 'attention' },
      { id: 'w1', kind: 'working' },
      { id: 'w2', kind: 'working' },
      { id: 'd1', kind: 'done' },
      { id: 'd2', kind: 'done' }
    ])
  })

  it('keeps a chat waiting on an approval even when its terminal went quiet', () => {
    const out = selectPending([{ id: 'a' }], sets({ attention: new Set(['a']) }))
    expect(out).toEqual([{ id: 'a', kind: 'attention' }])
  })

  it('does not list a persisted unread chat that did not finish during this run', () => {
    const out = selectPending([{ id: 'old', unread: true }], sets())
    expect(out).toEqual([])
  })

  it('needs unread for done, so opening the chat elsewhere takes it off', () => {
    const out = selectPending([{ id: 'x', unread: false }], sets({ finished: new Set(['x']) }))
    expect(out).toEqual([])
  })

  it('leaves out what is on screen, and what was hidden while live', () => {
    const out = selectPending(
      [{ id: 'seen' }, { id: 'hidA' }, { id: 'hidW' }, { id: 'hidD', unread: true }],
      sets({
        seen: new Set(['seen']),
        running: new Set(['seen', 'hidW']),
        attention: new Set(['hidA']),
        hidden: new Set(['hidA', 'hidW', 'hidD']),
        finished: new Set(['hidD'])
      })
    )
    // Hiding only applies to live chips; a finished one is dealt with by marking it read.
    expect(out).toEqual([{ id: 'hidD', kind: 'done' }])
  })

  it('shows a running chat as working, not done, even if it finished earlier this run', () => {
    const out = selectPending(
      [{ id: 'x', unread: true }],
      sets({ running: new Set(['x']), finished: new Set(['x']) })
    )
    expect(out).toEqual([{ id: 'x', kind: 'working' }])
  })
})

describe('fitChips', () => {
  it('shows every chip when they fit', () => {
    expect(fitChips([100, 100, 100], 316, 8, 40)).toBe(3)
  })

  it('keeps room for the +N pill once they do not all fit', () => {
    // 100 + 8 + 100 + 8 + 40 = 256 fits in 300; a third chip would not.
    expect(fitChips([100, 100, 100], 300, 8, 40)).toBe(2)
    expect(fitChips([100, 100, 100], 255, 8, 40)).toBe(1)
  })

  it('can put everything behind +N on a very narrow track', () => {
    expect(fitChips([200, 100], 120, 8, 40)).toBe(0)
  })

  it('never stops at a wide chip to fit a narrower one after it', () => {
    // Order is the point (attention first), so it stops at the first that does not fit.
    expect(fitChips([50, 300, 20], 200, 8, 40)).toBe(1)
  })

  it('shows them all before the track has been measured', () => {
    expect(fitChips([100, 100], 0, 8, 40)).toBe(2)
    expect(fitChips([], 300, 8, 40)).toBe(0)
  })
})

describe('withoutIds', () => {
  it('returns the same set when nothing is removed', () => {
    const s = new Set(['a', 'b'])
    expect(withoutIds(s, ['c'])).toBe(s)
    expect(withoutIds(s, [])).toBe(s)
  })

  it('returns a new set without the ids, leaving the original alone', () => {
    const s = new Set(['a', 'b', 'c'])
    const out = withoutIds(s, ['a', 'c', 'z'])
    expect([...out]).toEqual(['b'])
    expect(s.size).toBe(3)
  })
})

describe('transcriptGrowth', () => {
  it('only records the length on the first read', () => {
    expect(transcriptGrowth(undefined, 40, true)).toEqual({ grew: false, mark: 40 })
  })

  it('reports genuine growth', () => {
    expect(transcriptGrowth(40, 42, true)).toEqual({ grew: true, mark: 42 })
    expect(transcriptGrowth(40, 40, true)).toEqual({ grew: false, mark: 40 })
  })

  it('ignores a failed read, so the full read after it is not growth', () => {
    let mark: number | undefined = 40
    const short = transcriptGrowth(mark, 3, false)
    expect(short).toEqual({ grew: false, mark: 40 })
    mark = short.mark
    expect(transcriptGrowth(mark, 40, true)).toEqual({ grew: false, mark: 40 })
  })

  it('does not set a mark from a failed first read', () => {
    const first = transcriptGrowth(undefined, 0, false)
    expect(first).toEqual({ grew: false, mark: undefined })
    expect(transcriptGrowth(first.mark, 40, true)).toEqual({ grew: false, mark: 40 })
  })

  it('does not lower the mark on a short read that claimed to be complete', () => {
    const short = transcriptGrowth(40, 3, true)
    expect(short).toEqual({ grew: false, mark: 40 })
    expect(transcriptGrowth(short.mark, 40, true)).toEqual({ grew: false, mark: 40 })
    expect(transcriptGrowth(short.mark, 41, true)).toEqual({ grew: true, mark: 41 })
  })
})
