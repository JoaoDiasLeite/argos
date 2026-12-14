import { describe, expect, it } from 'vitest'
import { StatCache } from './transcript-cache-pure'

describe('StatCache', () => {
  it('hits only on the same mtime and size', () => {
    const c = new StatCache<string>(10)
    c.set('a', 1, 10, 'v')
    expect(c.get('a', 1, 10)).toBe('v')
    expect(c.get('a', 2, 10)).toBeUndefined()
    // the stale entry is gone after a mismatch
    expect(c.get('a', 1, 10)).toBeUndefined()
  })
  it('a rewrite replaces the entry', () => {
    const c = new StatCache<string>(10)
    c.set('a', 1, 10, 'old')
    c.set('a', 2, 12, 'new')
    expect(c.get('a', 2, 12)).toBe('new')
    expect(c.size).toBe(1)
  })
  it('evicts the least recently used past the bound', () => {
    const c = new StatCache<number>(2)
    c.set('a', 1, 1, 1)
    c.set('b', 1, 1, 2)
    c.get('a', 1, 1)
    c.set('c', 1, 1, 3)
    expect(c.size).toBe(2)
    expect(c.get('b', 1, 1)).toBeUndefined()
    expect(c.get('a', 1, 1)).toBe(1)
  })
  it('delete removes an entry', () => {
    const c = new StatCache<number>(2)
    c.set('a', 1, 1, 1)
    c.delete('a')
    expect(c.get('a', 1, 1)).toBeUndefined()
  })
  it('lists its entries least recently used first', () => {
    const c = new StatCache<number>(5)
    c.set('a', 1, 10, 1)
    c.set('b', 2, 20, 2)
    c.get('a', 1, 10)
    expect(c.entries()).toEqual([
      ['b', 2, 20, 2],
      ['a', 1, 10, 1]
    ])
  })
  it('takes saved entries back as older than its own, and keeps its own on a clash', () => {
    const c = new StatCache<string>(3)
    c.set('a', 5, 5, 'now')
    c.hydrate([
      ['a', 1, 1, 'saved'],
      ['b', 1, 1, 'b'],
      ['c', 1, 1, 'c'],
      ['d', 1, 1, 'd']
    ])
    expect(c.get('a', 5, 5)).toBe('now')
    // Over the bound, the oldest saved entry is the one to go.
    expect(c.get('b', 1, 1)).toBeUndefined()
    expect(c.get('c', 1, 1)).toBe('c')
  })
  it('prunes the files said to be gone', () => {
    const c = new StatCache<number>(5)
    c.set('a', 1, 1, 1)
    c.set('b', 1, 1, 2)
    c.prune((f) => f === 'a')
    expect(c.entries().map((e) => e[0])).toEqual(['b'])
  })
  it('says when it changed, and only then', () => {
    let changes = 0
    const c = new StatCache<number>(5, () => changes++)
    c.hydrate([['a', 1, 1, 1]])
    expect(changes).toBe(0)
    c.get('a', 1, 1)
    c.delete('missing')
    c.prune(() => false)
    expect(changes).toBe(0)
    c.set('b', 1, 1, 2)
    expect(changes).toBe(1)
    c.get('b', 2, 1)
    expect(changes).toBe(2)
    c.prune((f) => f === 'a')
    expect(changes).toBe(3)
    c.clear()
    expect(changes).toBe(3)
    c.set('c', 1, 1, 3)
    c.clear()
    expect(changes).toBe(5)
  })
})
