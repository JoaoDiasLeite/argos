import { describe, expect, it } from 'vitest'
import { InFlight, isUsageCacheFresh } from './usage-pure'

describe('isUsageCacheFresh', () => {
  const ttl = 1000
  it('accepts a current-version report inside the TTL', () => {
    expect(isUsageCacheFresh({ report: {}, at: 500, v: 3 }, 1000, ttl, 3)).toBe(true)
  })
  it('rejects a missing, expired or older-version report', () => {
    expect(isUsageCacheFresh(null, 1000, ttl, 3)).toBe(false)
    expect(isUsageCacheFresh({ report: {}, at: 0, v: 3 }, 1000, ttl, 3)).toBe(false)
    expect(isUsageCacheFresh({ report: {}, at: 900, v: 2 }, 1000, ttl, 3)).toBe(false)
    expect(isUsageCacheFresh({ report: {}, at: 900 }, 1000, ttl, 3)).toBe(false)
  })
})

describe('InFlight', () => {
  it('shares one run between concurrent callers', async () => {
    const f = new InFlight<number>()
    let runs = 0
    let release!: (n: number) => void
    const job = (): Promise<number> => {
      runs++
      return new Promise((r) => (release = r))
    }
    const a = f.run(job)
    const b = f.run(job)
    await Promise.resolve()
    release(7)
    expect(await a).toBe(7)
    expect(await b).toBe(7)
    expect(runs).toBe(1)
  })

  it('starts a new run after the previous one settled, also after a failure', async () => {
    const f = new InFlight<number>()
    let runs = 0
    await expect(f.run(async () => { runs++; throw new Error('x') })).rejects.toThrow('x')
    expect(await f.run(async () => { runs++; return 2 })).toBe(2)
    expect(await f.run(async () => { runs++; return 3 })).toBe(3)
    expect(runs).toBe(3)
  })

  it('after invalidate, a new caller does not join the run in progress', async () => {
    const f = new InFlight<number>()
    let runs = 0
    const releases: ((n: number) => void)[] = []
    const job = (): Promise<number> => {
      runs++
      return new Promise((r) => releases.push(r))
    }
    const a = f.run(job)
    await Promise.resolve()
    f.invalidate()
    const b = f.run(job)
    await Promise.resolve()
    expect(runs).toBe(2)
    // The older run settling must not free the newer run's slot.
    releases[0](1)
    expect(await a).toBe(1)
    expect(f.run(job)).toBe(b)
    expect(runs).toBe(2)
    releases[1](2)
    expect(await b).toBe(2)
  })
})
