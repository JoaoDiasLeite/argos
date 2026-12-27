import { describe, expect, it } from 'vitest'
import { listPrice, priceTokens } from './list-prices-pure'

describe('listPrice', () => {
  it('prices a model whatever its effort', () => {
    expect(listPrice('gemini-4-carbon', [])).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4 })
    expect(listPrice('gemini-4-hydrogen-tiered-high', [])).toMatchObject({ input: 1.5, output: 7.5, cacheRead: 0.075 })
    expect(listPrice('gpt-5.2-codex', [])).toMatchObject({ input: 1.75, output: 14, cacheRead: 0.175 })
  })

  it('has no price for a model it does not know, close as the name may be', () => {
    for (const m of ['gemini-4-argon-trial', 'gemini-4-carbon-lite', 'gpt-5.2-codex-nano', 'constructor']) expect(listPrice(m, [])).toBeNull()
  })

  it("takes the catalogue's price first, but not one that was only discovered", () => {
    const cat = [
      { id: 'claude-opus-5-5', inputPrice: 4, outputPrice: 20 },
      { id: 'gemini-4-argon', inputPrice: 0, outputPrice: 0, discovered: true }
    ]
    expect(listPrice('claude-opus-5-5-low', cat)).toEqual({ input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 })
    expect(listPrice('gemini-4-argon', cat)).toBeNull()
  })

  it('works out the cost, and leaves an unknown one unknown', () => {
    const r = { inputTokens: 1e6, outputTokens: 1e6, cacheTokens: 1e6 }
    expect(priceTokens({ ...r, model: 'gemini-4-neon' }, [])).toBeCloseTo(18.15)
    expect(priceTokens({ ...r, writeTokens: 1e6, model: 'x' }, [{ id: 'x', inputPrice: 2, outputPrice: 10 }])).toBeCloseTo(14.7)
    expect(priceTokens({ ...r, model: 'gemini-4-argon-trial' }, [])).toBeNull()
  })
})
