import { describe, expect, it } from 'vitest'
import type { ToolUsageEntry } from '../types'
import { sumToolUsage } from './tool-usage-pure'

const entry = (e: Partial<ToolUsageEntry>): ToolUsageEntry => ({
  day: '2026-12-01', model: 'a', project: 'p', inputTokens: 10, outputTokens: 5, cacheTokens: 100, costUsd: 1, ...e
})

describe('sumToolUsage', () => {
  it('adds up tokens and cost, dearest first', () => {
    const s = sumToolUsage([entry({}), entry({ model: 'b', costUsd: 3 }), entry({ project: null })])
    expect(s).toMatchObject({ cost: 5, inTok: 30, outTok: 15, cacheTok: 300, unpricedTokens: 0 })
    expect(s.byModel.map((m) => [m.model, m.costUsd])).toEqual([['b', 3], ['a', 2]])
    expect(s.byProject.map((p) => [p.project, p.costUsd, p.tokens])).toEqual([['p', 4, 30], [null, 1, 15]])
  })

  it('never gives a model with no price a cost', () => {
    const s = sumToolUsage([entry({}), entry({ model: 'x', project: 'q', costUsd: null })])
    expect(s.cost).toBe(1)
    expect(s.unpricedTokens).toBe(115)
    expect(s.byModel.find((m) => m.model === 'x')?.costUsd).toBeNull()
    expect(s.byProject.find((p) => p.project === 'q')?.costUsd).toBeNull()
  })

  it('has no total when nothing has a price', () => {
    expect(sumToolUsage([entry({ costUsd: null })]).cost).toBeNull()
    expect(sumToolUsage([]).cost).toBe(0)
  })
})
