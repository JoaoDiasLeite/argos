import { describe, expect, it } from 'vitest'
import { listPrice, priceTokens, priceUsage } from './list-prices-pure'

const M = 1e6
const own = { id: 'claude-opus-5-5', inputPrice: 8, outputPrice: 40, own: true }

describe('listPrice', () => {
  it('knows what each model charges to read its cache', () => {
    // From Anthropic's own page: 0.025x, 0.05x and 0.1x of the input price.
    expect(listPrice('claude-fable-5-2', [])).toMatchObject({ input: 8, output: 40, cacheRead: 0.2 })
    expect(listPrice('claude-opus-5-6', [])).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 })
    expect(listPrice('claude-opus-5', [])).toMatchObject({ input: 5, output: 25, cacheRead: 0.5 })
  })

  it('takes a model whatever its effort, date or window', () => {
    expect(listPrice('gemini-4-hydrogen-tiered-high', [])).toMatchObject({ input: 1.5, output: 7.5, cacheRead: 0.075 })
    expect(listPrice('claude-haiku-4-5-20251001', [])).toMatchObject({ input: 1 })
    expect(listPrice('claude-opus-4-8[1m]', [])).toMatchObject({ input: 5 })
  })

  it('has no price for a model it does not know, close as the name may be', () => {
    for (const m of ['claude-opus-5-9', 'gemini-4-carbon-lite', 'gpt-5.2-codex-nano', 'constructor']) expect(listPrice(m, [])).toBeNull()
  })

  it("lets a price from the user's models.json win, with the model's own cache rate", () => {
    expect(listPrice('claude-opus-5-5', [own])).toMatchObject({ input: 8, output: 40, cacheRead: 0.4 })
    expect(listPrice('mine', [{ ...own, id: 'mine' }])).toMatchObject({ input: 8, cacheRead: 0.8, cacheWrite: 10 })
    expect(listPrice('claude-opus-5-5', [{ ...own, own: undefined }])).toMatchObject({ input: 4 })
  })
})

describe('priceTokens', () => {
  const r = { inputTokens: 1000, outputTokens: 1000, cacheTokens: 1000 }

  it('works out the cost, and leaves an unknown one unknown', () => {
    expect(priceTokens({ ...r, model: 'gemini-4-neon' }, [])).toBeCloseTo(0.01815)
    expect(priceTokens({ ...r, writeTokens: 1000, model: 'gpt-5.6-terra' }, [])).toBeCloseTo(0.0167)
    expect(priceTokens({ ...r, model: 'gemini-4-trial' }, [])).toBeNull()
  })

  it('costs nothing when nothing was used, priced or not', () => {
    expect(priceTokens({ model: '<synthetic>', inputTokens: 0, outputTokens: 0, cacheTokens: 0 }, [])).toBe(0)
  })

  it('charges a long request the higher price, cache included in its length', () => {
    const long = { model: 'claude-haiku-5-5', inputTokens: 1000, outputTokens: 1000, cacheTokens: 100_000 }
    expect(priceTokens(long, [])).toBeCloseTo((1000 * 0.5 + 1000 * 2.5 + 100_000 * 0.05) / M)
    expect(priceTokens({ ...long, cacheTokens: 99_000 }, [])).toBeCloseTo((1000 * 0.1 + 1000 * 0.5 + 99_000 * 0.01) / M)
  })

  it('does not take the sum of several requests for a long one', () => {
    const turn = { model: 'claude-haiku-5-5', inputTokens: 0, outputTokens: 0, cacheTokens: 1e6 }
    expect(priceTokens(turn, [], { summed: true })).toBeCloseTo(0.01)
  })
})

describe('priceUsage', () => {
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 1000 } }

  it('prices cache writes by how long they last', () => {
    expect(priceUsage('claude-opus-5-6', usage, [])).toBeCloseTo(0.013)
  })

  it('doubles what fast mode ran', () => {
    expect(priceUsage('claude-opus-5-6', { ...usage, speed: 'fast' }, [])).toBeCloseTo(0.026)
  })
})
