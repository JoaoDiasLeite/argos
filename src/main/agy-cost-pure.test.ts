import { describe, expect, it } from 'vitest'
import { agyConversation, agyPrice, priceTokens, projectOfUri, type AgyRows } from './agy-cost-pure'

// ── A tiny protobuf writer, enough to build the records as agy stores them ──
const varint = (n: number): number[] => {
  const out: number[] = []
  while (n >= 128) {
    out.push((n % 128) + 128)
    n = Math.floor(n / 128)
  }
  return [...out, n]
}
const int = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)]
const bytes = (field: number, v: number[] | string): number[] => {
  const body = typeof v === 'string' ? [...new TextEncoder().encode(v)] : v
  return [...varint(field * 8 + 2), ...varint(body.length), ...body]
}
const buf = (v: number[]): Uint8Array => Uint8Array.from(v)

const usage = (input: number, cached: number, thinking: number, answer: number, id: string): number[] => [
  ...int(1, 1532),
  ...int(2, input),
  ...int(3, thinking + answer),
  ...(cached ? int(5, cached) : []),
  ...int(9, thinking),
  ...int(10, answer),
  ...bytes(11, id)
]
const gen = (u: number[], model = 'gemini-4-neon'): Uint8Array =>
  buf([...bytes(2, [1]), ...bytes(1, [...bytes(4, u), ...bytes(19, model), ...bytes(21, 'Gemini 4 Neon (High)')])])
const step = (u: number[] | null, seconds: number): Uint8Array =>
  buf([...bytes(1, [...int(1, seconds), ...int(2, 5)]), ...(u ? bytes(9, u) : [])])
const rows = (r: Partial<AgyRows>): AgyRows => ({ responses: [], steps: [], meta: null, ...r })
const at = (y: number, m: number, d: number): number => new Date(y, m - 1, d, 12).getTime() / 1000

describe('agyConversation', () => {
  it('dates each response by the step that carries the same usage', () => {
    const a = usage(100, 0, 20, 30, 'a')
    const b = usage(40, 100, 0, 5, 'b')
    const c = agyConversation(
      rows({ responses: [gen(a), gen(b)], steps: [step(null, at(2026, 12, 1)), step(a, at(2026, 12, 2)), step(b, at(2026, 12, 3))] })
    )
    expect(c?.responses).toEqual([
      { day: '2026-12-02', model: 'gemini-4-neon', inputTokens: 100, outputTokens: 50, cacheTokens: 0 },
      { day: '2026-12-03', model: 'gemini-4-neon', inputTokens: 40, outputTokens: 5, cacheTokens: 100 }
    ])
  })

  it('gives a response with no step the day of the one before it, or of the conversation', () => {
    const a = usage(1, 0, 0, 1, 'a')
    const b = usage(2, 0, 0, 1, 'b')
    const meta = buf(bytes(2, int(1, at(2026, 11, 9))))
    expect(agyConversation(rows({ responses: [gen(a), gen(b)], meta }))?.responses.map((r) => r.day)).toEqual(['2026-11-09', '2026-11-09'])
    expect(
      agyConversation(rows({ responses: [gen(a), gen(b)], steps: [step(a, at(2026, 11, 20))], meta }))?.responses.map((r) => r.day)
    ).toEqual(['2026-11-20', '2026-11-20'])
  })

  it('names the project folder and the conversation it was started from', () => {
    const own = agyConversation(rows({ meta: buf(bytes(7, 'file:///c%3A/Users/me/my%20app')) }))
    expect(own).toMatchObject({ project: 'my app', parent: null })
    const child = agyConversation(rows({ meta: buf([...bytes(5, 'parent-id'), ...bytes(18, 'outside-of-project')]) }))
    expect(child).toMatchObject({ project: null, parent: 'parent-id' })
  })

  it('is unreadable when the counts do not add up or there are none, as after a format change', () => {
    const odd = [...int(2, 10), ...int(3, 99), ...int(9, 1), ...int(10, 1)]
    expect(agyConversation(rows({ responses: [gen(odd)] }))).toBeNull()
    expect(agyConversation(rows({ responses: [buf(bytes(3, [8, 1]))] }))).toBeNull()
    expect(agyConversation(rows({ responses: [buf([0x0a, 0x7f, 1])] }))).toBeNull()
  })

  it('leaves out a response that failed before using any token', () => {
    const failed = gen([...int(1, 1532), ...bytes(11, 'x')], '')
    const c = agyConversation(rows({ responses: [failed], meta: buf(bytes(2, int(1, at(2026, 11, 9)))) }))
    expect(c?.responses).toEqual([])
  })

  it('reads a conversation with no response yet as empty', () => {
    expect(agyConversation(rows({}))?.responses).toEqual([])
  })
})

describe('agyPrice', () => {
  it('prices a model whatever its effort', () => {
    expect(agyPrice('gemini-4-carbon', [])).toEqual({ input: 4, output: 20, cacheRead: 0.2 })
    expect(agyPrice('gemini-4-hydrogen-tiered-high', [])).toEqual({ input: 1.5, output: 7.5, cacheRead: 0.075 })
  })

  it('has no price for a model it does not know, close as the name may be', () => {
    expect(agyPrice('gemini-4-argon-trial', [])).toBeNull()
    expect(agyPrice('gemini-4-carbon-lite', [])).toBeNull()
  })

  it("takes the catalogue's price first, but not one that was only discovered", () => {
    const cat = [
      { id: 'claude-opus-5-5', inputPrice: 4, outputPrice: 20 },
      { id: 'gemini-4-argon', inputPrice: 0, outputPrice: 0, discovered: true }
    ]
    expect(agyPrice('claude-opus-5-5-low', cat)).toEqual({ input: 4, output: 20, cacheRead: 0.4 })
    expect(agyPrice('gemini-4-argon', cat)).toBeNull()
  })

  it('works out the cost, and leaves an unknown one unknown', () => {
    const r = { day: 'd', inputTokens: 1e6, outputTokens: 1e6, cacheTokens: 1e6 }
    expect(priceTokens({ ...r, model: 'gemini-4-neon' }, [])).toBeCloseTo(18.15)
    expect(priceTokens({ ...r, model: 'gemini-4-argon-trial' }, [])).toBeNull()
  })
})

describe('projectOfUri', () => {
  it('takes the last folder', () => {
    expect(projectOfUri('file:///C:/Users/me/argos')).toBe('argos')
    expect(projectOfUri('file:///home/me/argos/')).toBe('argos')
    expect(projectOfUri('file:///C:/100%')).toBe('100%')
    expect(projectOfUri('')).toBeNull()
  })
})
