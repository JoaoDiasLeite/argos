import { afterEach, describe, expect, it } from 'vitest'
import bundled from '../../prices/models.json'
import { cleanPriceList, isNewer } from './price-list-pure'
import { listPrice, priceListDate, setPriceList } from './list-prices-pure'

const model = { provider: 'claude', name: 'Claude Opus 9', input: 1, output: 2 }
const list = (models: unknown, updated: unknown = '2027-01-04') => ({ updated, models })

describe('cleanPriceList', () => {
  it('accepts the list the app ships with, whole', () => {
    expect(cleanPriceList(JSON.parse(JSON.stringify(bundled)))).toEqual(bundled)
  })

  it('drops an entry that is not a price, and keeps the rest', () => {
    const bad = { a: null, b: { ...model, input: '1' }, c: { ...model, output: -2 }, d: { ...model, provider: 'x' }, e: { ...model, cacheRead: NaN }, f: { ...model, long: { over: 1 } } }
    expect(cleanPriceList(list({ ...bad, 'claude-opus-9': model }))).toEqual(list({ 'claude-opus-9': model }))
  })

  it('refuses what is not a list, or has no date or no model left', () => {
    for (const raw of [null, 'x', [], {}, list({}), list({ a: null }), list({ m: model }, 'soon'), list({ m: model }, 5)]) expect(cleanPriceList(raw)).toBeNull()
  })
})

describe('isNewer', () => {
  it('goes by the date, so an old download never replaces what a new version ships', () => {
    expect(isNewer('2027-01-04', '2026-12-27')).toBe(true)
    expect(isNewer('2026-12-27', '2026-12-27')).toBe(false)
    expect(isNewer('2026-12-20', '2026-12-27')).toBe(false)
  })
})

describe('setPriceList', () => {
  afterEach(() => setPriceList(bundled))

  it('prices with the new list, and keeps a model it dropped', () => {
    setPriceList({ updated: '2027-01-04', models: { 'claude-opus-9': model } })
    expect(listPrice('claude-opus-9', [])).toMatchObject({ input: 1 })
    expect(listPrice('claude-opus-5', [])).toMatchObject({ input: 5 })
    expect(priceListDate()).toBe('2027-01-04')
  })
})
