import { describe, expect, it } from 'vitest'
import { codexSteps, countOnce } from './codex-cost-pure'

const at = (d: number, h = 12): string => new Date(2026, 1, d, h).toISOString()
const meta = (cwd: string) => ({ type: 'session_meta', timestamp: at(12), payload: { cwd } })
const turn = (model: string) => ({ type: 'turn_context', timestamp: at(12), payload: { model } })
const counts = (input: number, cached: number, output: number, write = 0) => ({
  input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output, total_tokens: input + output
})
const count = (day: number, total: object, last: object = total) => ({
  type: 'event_msg', timestamp: at(day), payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } }
})

describe('codexSteps', () => {
  it('splits what each step added by day and model, cache apart from input', () => {
    const s = codexSteps([
      meta('/home/me/shop'), turn('gpt-5.1-codex-max'), count(12, counts(100, 60, 10)),
      turn('gpt-5.2-codex'), count(13, counts(300, 200, 25, 20))
    ])
    expect(s.project).toBe('shop')
    expect(s.steps).toMatchObject([
      { day: '2026-02-12', model: 'gpt-5.1-codex-max', inputTokens: 40, cacheTokens: 60, writeTokens: 0, outputTokens: 10 },
      { day: '2026-02-13', model: 'gpt-5.2-codex', inputTokens: 40, cacheTokens: 140, writeTokens: 20, outputTokens: 15 }
    ])
  })

  it('counts a repeated total once', () => {
    const c = count(12, counts(100, 60, 10))
    expect(codexSteps([turn('m'), c, c]).steps).toHaveLength(1)
  })

  it('takes the last step when the total starts over, or starts from another session', () => {
    const s = codexSteps([turn('m'), count(12, counts(1000, 0, 100), counts(50, 0, 5)), count(12, counts(30, 0, 3), counts(30, 0, 3))])
    expect(s.steps.map((x) => x.inputTokens)).toEqual([50, 30])
  })

  it('has nothing for a conversation imported from another tool, which has a total and no split', () => {
    expect(codexSteps([meta('C:\\p\\x'), count(12, { ...counts(0, 0, 0), total_tokens: 23164 })]).steps).toEqual([])
  })

  it('passes over lines it does not know', () => {
    expect(codexSteps([null, 3, {}, { type: 'event_msg', payload: { type: 'token_count', info: null } }])).toEqual({ project: null, steps: [] })
  })
})

describe('countOnce', () => {
  it('leaves out the steps a fork copied from its parent', () => {
    const parent = codexSteps([meta('/a'), turn('m'), count(12, counts(100, 0, 10))])
    const fork = codexSteps([meta('/a'), turn('m'), count(14, counts(100, 0, 10)), count(14, counts(150, 0, 12))])
    expect(countOnce([parent, fork]).flatMap((s) => s.steps.map((x) => x.inputTokens))).toEqual([100, 50])
  })
})
