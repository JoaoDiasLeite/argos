import { describe, it, expect } from 'vitest'
import { formatContext, mergeCatalog, singleFlight } from './models-catalog-pure'
import { ModelInfo } from './config'

const bundled: ModelInfo[] = [
  { id: 'claude-opus-5', label: 'Opus 5', inputPrice: 5, outputPrice: 25, context: '1M', provider: 'claude' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5', inputPrice: 1, outputPrice: 5, context: '200K', provider: 'claude' }
]

describe('formatContext', () => {
  it('renders millions and thousands the way the bundled catalog does', () => {
    expect(formatContext(1_000_000)).toBe('1M')
    expect(formatContext(200_000)).toBe('200K')
    expect(formatContext(272_000)).toBe('272K')
  })

  it('keeps one decimal for sizes that are not round', () => {
    expect(formatContext(1_500_000)).toBe('1.5M')
    expect(formatContext(128_500)).toBe('128.5K')
  })

  it('renders unknown or nonsensical sizes as ?', () => {
    expect(formatContext(undefined)).toBe('?')
    expect(formatContext(0)).toBe('?')
    expect(formatContext(-1)).toBe('?')
    expect(formatContext(NaN)).toBe('?')
  })
})

describe('mergeCatalog', () => {
  /** With no model offered by the price list, whose own cases are below. */
  const merge = (...sources: [ModelInfo[], ModelInfo[], Parameters<typeof mergeCatalog>[2]]) => mergeCatalog(...sources, [])

  it('adds a model released since the build that the price list offers', () => {
    const merged = mergeCatalog(bundled, [], [], [['claude-opus-9', { provider: 'claude', name: 'Claude Opus 9', context: 1_000_000, input: 4, output: 20 }]])
    expect(merged.at(-1)).toEqual({ id: 'claude-opus-9', label: 'Opus 9', inputPrice: 4, outputPrice: 20, context: '1M', provider: 'claude' })
    expect(merged).toHaveLength(3)
  })

  it('gives a discovered model its listed price', () => {
    expect(merge(bundled, [], [{ id: 'gpt-6.2-sol', provider: 'codex' }]).at(-1)).toMatchObject({ inputPrice: 2, outputPrice: 10, discovered: true })
  })

  it('returns the bundled catalog when there is nothing to merge', () => {
    expect(merge(bundled, [], [])).toEqual(bundled)
  })

  it('lets a user override replace a bundled entry by id', () => {
    const override: ModelInfo = { ...bundled[0], label: 'My Opus', inputPrice: 4 }
    const merged = merge(bundled, [override], [])
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ id: 'claude-opus-5', label: 'My Opus', inputPrice: 4 })
  })

  it('adds an unknown override id as a new catalogued entry', () => {
    const extra: ModelInfo = {
      id: 'claude-future-9',
      label: 'Future 9',
      inputPrice: 7,
      outputPrice: 35,
      context: '2M',
      provider: 'claude'
    }
    const merged = merge(bundled, [extra], [])
    expect(merged).toHaveLength(3)
    expect(merged.find((m) => m.id === 'claude-future-9')).toMatchObject({ inputPrice: 7 })
    expect(merged.find((m) => m.id === 'claude-future-9')?.discovered).toBeUndefined()
  })

  it('adds a discovered model with no pricing, flagged for the picker', () => {
    const merged = merge(bundled, [], [
      { id: 'claude-opus-6', provider: 'claude', label: 'Claude Opus 6', maxInputTokens: 1_000_000 }
    ])
    expect(merged.find((m) => m.id === 'claude-opus-6')).toEqual({
      id: 'claude-opus-6',
      label: 'Claude Opus 6',
      inputPrice: 0,
      outputPrice: 0,
      context: '1M',
      provider: 'claude',
      discovered: true
    })
  })

  it('never lets discovery overwrite curated pricing for a known id', () => {
    const merged = merge(bundled, [], [
      { id: 'claude-opus-5', provider: 'claude', label: 'Claude Opus 5', maxInputTokens: 1_000_000 }
    ])
    expect(merged).toHaveLength(2)
    expect(merged[0]).toEqual(bundled[0])
  })

  it('falls back to the id as label and ? as context when the source is sparse', () => {
    const merged = merge([], [], [{ id: 'gpt-9', provider: 'codex', label: '  ' }])
    expect(merged[0]).toMatchObject({ id: 'gpt-9', label: 'gpt-9', context: '?', provider: 'codex' })
  })

  it('ignores entries with no id and keeps the first sighting of a duplicate', () => {
    const merged = merge([], [], [
      { id: '', provider: 'claude' },
      { id: 'dup', provider: 'claude', label: 'First' },
      { id: 'dup', provider: 'claude', label: 'Second' }
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].label).toBe('First')
  })
})

describe('singleFlight', () => {
  const deferred = () => {
    let resolve!: (v: number) => void
    let reject!: (e: unknown) => void
    const promise = new Promise<number>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('a read while a pass runs shares it instead of starting another', async () => {
    const flight = singleFlight<number>()
    const d = deferred()
    let starts = 0
    const start = () => {
      starts++
      return d.promise
    }
    const a = flight.run(start)
    const b = flight.run(start)
    d.resolve(7)
    expect(await a).toBe(7)
    expect(await b).toBe(7)
    expect(starts).toBe(1)
  })

  it('starts a new pass once the last one has settled, failed ones included', async () => {
    const flight = singleFlight<number>()
    let starts = 0
    await expect(flight.run(() => (starts++, Promise.reject(new Error('offline'))))).rejects.toThrow('offline')
    expect(await flight.run(() => (starts++, Promise.resolve(2)))).toBe(2)
    expect(await flight.run(() => (starts++, Promise.resolve(3)))).toBe(3)
    expect(starts).toBe(3)
  })

  it('after a drop the next read starts afresh, and a late end of the old pass does not clear the new one', async () => {
    const flight = singleFlight<number>()
    const old = deferred()
    const fresh = deferred()
    let starts = 0
    const first = flight.run(() => (starts++, old.promise))
    flight.drop()
    const second = flight.run(() => (starts++, fresh.promise))
    old.resolve(1)
    expect(await first).toBe(1)
    // Still running: a third read joins it rather than starting a third pass.
    const third = flight.run(() => (starts++, Promise.resolve(99)))
    fresh.resolve(2)
    expect(await second).toBe(2)
    expect(await third).toBe(2)
    expect(starts).toBe(2)
  })
})
