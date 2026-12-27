import { describe, expect, it } from 'vitest'
import { nextPrices, summary } from './price-list-pure.mjs'

const lite = (input, output, cache, more = {}) => ({ input_cost_per_token: input / 1e6, output_cost_per_token: output / 1e6, cache_read_input_token_cost: cache / 1e6, ...more })
const dev = (provider, id, input, output, cache_read, more = {}) => ({ [provider]: { models: { [id]: { name: `Name of ${id}`, release_date: '2027-01-05', limit: { context: 1000000 }, cost: { input, output, cache_read }, ...more } } } })
const old = { provider: 'claude', name: 'Claude Opus 5', input: 5, output: 25, cacheRead: 0.5 }

describe('nextPrices', () => {
  it('adds a new model both lists agree on, and offers a Claude one', () => {
    const { models, report } = nextPrices({}, { 'claude-opus-6': lite(4, 20, 0.2) }, dev('anthropic', 'claude-opus-6', 4, 20, 0.2))
    expect(models['claude-opus-6']).toEqual({ provider: 'claude', name: 'Name of claude-opus-6', context: 1000000, released: '2027-01-05', offer: true, input: 4, output: 20, cacheRead: 0.2 })
    expect(report.added.map((m) => m.id)).toEqual(['claude-opus-6'])
  })

  it('does not offer a model only one list has, and says so', () => {
    const { models, report } = nextPrices({}, { 'claude-opus-6': lite(4, 20, 0.2) }, {})
    expect(models['claude-opus-6'].offer).toBeUndefined()
    expect(report.oneSource).toEqual(['claude-opus-6'])
  })

  it('changes a price, and keeps what a person set', () => {
    const { models, report } = nextPrices({ 'claude-opus-5': { ...old, offer: true } }, { 'claude-opus-5': lite(4, 20, 0.2) }, {})
    expect(models['claude-opus-5']).toMatchObject({ name: 'Claude Opus 5', offer: true, input: 4, cacheRead: 0.2 })
    expect(report.changed).toHaveLength(1)
  })

  it('keeps the current price where the lists disagree, and leaves out a new model', () => {
    const { models, report } = nextPrices(
      { 'claude-opus-5': old },
      { 'claude-opus-5': lite(4, 20, 0.2), 'gemini/gemini-5-x': lite(1, 2, 0.1) },
      { ...dev('anthropic', 'claude-opus-5', 6, 20, 0.2), ...dev('google', 'gemini-5-x', 1, 3, 0.1) }
    )
    expect(models).toEqual({ 'claude-opus-5': old })
    expect(report.disputed.map((d) => [d.id, d.known])).toEqual([['claude-opus-5', true], ['gemini-5-x', false]])
  })

  it('keeps a model both lists dropped: old sessions still need its price', () => {
    expect(nextPrices({ 'claude-opus-5': old }, {}, {}).models).toEqual({ 'claude-opus-5': old })
  })

  it('reads the price of a long request from either list', () => {
    const tier = { input_cost_per_token_above_100k_tokens: 0.5e-6, output_cost_per_token_above_100k_tokens: 2.5e-6 }
    const a = nextPrices({}, { 'claude-haiku-6': lite(0.1, 0.5, 0.01, tier) }, {}).models['claude-haiku-6']
    expect(a.long).toEqual({ over: 100000, input: 0.5, output: 2.5 })
    const cost = { input: 1, output: 2, tiers: [{ input: 2, output: 3, cache_read: 0.2, tier: { type: 'context', size: 272000 } }] }
    expect(nextPrices({}, {}, dev('openai', 'gpt-7', 1, 2, 0.1, { cost })).models['gpt-7'].long).toEqual({ over: 272000, input: 2, output: 3, cacheRead: 0.2 })
  })

  it('takes no other kind of model, no dated copy, no free or absurd price and no odd name', () => {
    const ok = lite(1, 2, 0.1)
    const ids = ['gpt-5-image', 'gpt-6-realtime', 'claude-opus-5-20260724', 'gpt-4o', 'gpt-7<b>', 'gpt-7 x', 'openai/gpt-7']
    expect(nextPrices({}, { ...Object.fromEntries(ids.map((i) => [i, ok])), 'gpt-7': lite(0, 0, 0), 'gpt-8': lite(5000, 2, 1) }, {}).models).toEqual({})
    const named = dev('openai', 'gpt-7', 1, 2, 0.1, { name: 'GPT [x](http://y) @someone' })
    expect(nextPrices({}, {}, named).models['gpt-7'].name).toBe('gpt-7')
  })
})

describe('summary', () => {
  it('shows a price before and after, and what a person must decide', () => {
    const { report } = nextPrices({ 'claude-opus-5': old }, { 'claude-opus-5': lite(4, 20, 0.2), 'gpt-7': lite(1, 2, 0.1) }, dev('openai', 'gpt-7', 1, 3, 0.1))
    const text = summary(report)
    expect(text).toContain('| `claude-opus-5` | input 5 → 4, output 25 → 20, cacheRead 0.5 → 0.2 |')
    expect(text).toContain('`gpt-7` (left out): output 2 / 3')
  })
})
