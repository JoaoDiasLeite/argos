import { describe, expect, it } from 'vitest'
import { isEurRate, parseEcbRates } from './eur-rate-pure'

const xml = (rate: string, date = '2026-12-24') =>
  `<?xml version="1.0"?><Cube><Cube time='${date}'><Cube currency='USD' rate='${rate}'/><Cube currency='JPY' rate='173.21'/></Cube></Cube>`

describe('parseEcbRates', () => {
  it("reads the dollar and the day from the bank's file, whatever its quotes", () => {
    expect(parseEcbRates(xml('1.0695'))).toEqual({ usdPerEur: 1.0695, date: '2026-12-24' })
    expect(parseEcbRates(xml('1.0695').replace(/'/g, '"'))).toEqual({ usdPerEur: 1.0695, date: '2026-12-24' })
  })

  it('has no rate in a page that is not that file, or with a rate that cannot be', () => {
    for (const text of ['', '<html>Sorry</html>', xml(''), xml('0'), xml('173.21'), xml('1.07', 'today')]) expect(parseEcbRates(text)).toBeNull()
  })
})

describe('isEurRate', () => {
  it('checks what was kept on disk the same way', () => {
    expect(isEurRate({ usdPerEur: 1.07, date: '2026-12-24' })).toBe(true)
    for (const v of [null, {}, { usdPerEur: '1.07', date: '2026-12-24' }, { usdPerEur: 1.07 }]) expect(isEurRate(v)).toBe(false)
  })
})
