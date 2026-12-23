import { describe, expect, it } from 'vitest'
import { ModelRuns } from './model-runs-pure'

function runs(): ModelRuns {
  let n = 0
  return new ModelRuns(() => `run-${++n}`)
}

describe('ModelRuns', () => {
  it('uses the answer of a run nobody stopped', () => {
    const r = runs()
    const id = r.begin()
    expect(r.settle(id)).toBe(true)
  })

  it('drops the answer of a run the user stopped, even one main still sends', () => {
    const r = runs()
    const id = r.begin()
    expect(r.cancel(id)).toBe(true)
    expect(r.settle(id)).toBe(false)
  })

  it('does nothing for a stop that comes after the answer', () => {
    const r = runs()
    const id = r.begin()
    expect(r.settle(id)).toBe(true)
    expect(r.cancel(id)).toBe(false)
  })

  it('stops a run once: a second stop is a no-op', () => {
    const r = runs()
    const id = r.begin()
    expect(r.cancel(id)).toBe(true)
    expect(r.cancel(id)).toBe(false)
  })

  it('stopping one run leaves another in flight alone', () => {
    const r = runs()
    const first = r.begin()
    const second = r.begin()
    expect(first).not.toBe(second)
    r.cancel(first)
    expect(r.settle(second)).toBe(true)
    expect(r.settle(first)).toBe(false)
  })

  it('stops every run in flight when the view goes away, and their answers are dropped', () => {
    const r = runs()
    const done = r.begin()
    r.settle(done)
    const a = r.begin()
    const b = r.begin()
    expect(r.cancelAll()).toEqual([a, b])
    expect(r.settle(a)).toBe(false)
    expect(r.settle(b)).toBe(false)
    expect(r.cancelAll()).toEqual([])
  })

  it('a stop with no run in flight does nothing', () => {
    const r = runs()
    expect(r.cancel(null)).toBe(false)
    expect(r.cancel('unknown')).toBe(false)
  })
})
