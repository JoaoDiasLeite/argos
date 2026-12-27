import { describe, it, expect } from 'vitest'
import { formatBytes, formatCompact, formatFixed, moneyIn } from './number-format-pure'

// Intl separates a number from its currency sign with a no-break space; compare on plain spaces.
const plain = (s: string): string => s.replace(/[\u00a0\u202f]/g, ' ')

describe('formatFixed', () => {
  it('keeps the trailing zeros and follows the language', () => {
    expect(formatFixed(3.2, undefined, 2)).toBe('3.20')
    expect(formatFixed(3.2, 'pt-PT', 2)).toBe('3,20')
  })
})

describe('formatCompact', () => {
  it('abbreviates large counts with the language decimal mark', () => {
    expect(formatCompact(2_100_000, undefined)).toBe('2.1 M')
    expect(formatCompact(2_100_000, 'pt-PT')).toBe('2,1 M')
    expect(formatCompact(8_400, 'pt-PT')).toBe('8,4 k')
    expect(formatCompact(412_000, undefined)).toBe('412 k')
    expect(formatCompact(3_200_000_000, 'pt-PT')).toBe('3,2 B')
  })

  it('leaves small counts whole', () => {
    expect(formatCompact(310.4, undefined)).toBe('310')
    expect(formatCompact(0, 'pt-PT')).toBe('0')
  })
})

describe('formatBytes', () => {
  it('walks up the units, one decimal below ten', () => {
    expect(formatBytes(512, undefined)).toBe('512 B')
    expect(formatBytes(1536, undefined)).toBe('1.5 KB')
    expect(formatBytes(12 * 1024 * 1024, undefined)).toBe('12 MB')
  })

  it('uses the language decimal mark', () => {
    expect(formatBytes(1536, 'pt-PT')).toBe('1,5 KB')
  })
})

describe('moneyIn', () => {
  const rate = { usdPerEur: 1.25, date: '2026-12-24' }

  it('shows dollars as they are, and euros at the rate', () => {
    expect(moneyIn('usd', rate, undefined).format(1234.5)).toBe('$1,234.50')
    expect(plain(moneyIn('usd', rate, 'pt-PT').format(3.14159, 3))).toBe('3,142 US$')
    expect(moneyIn('eur', rate, undefined).format(10)).toBe('€8.00')
    expect(plain(moneyIn('eur', rate, 'pt-PT').format(10, 3))).toBe('8,000 €')
  })

  it('stays in dollars, and says so, while there is no rate', () => {
    const m = moneyIn('eur', null, undefined)
    expect(m.format(10)).toBe('$10.00')
    expect(m.shown).toBe('usd')
  })

  it('writes an axis label whole from ten up, counted in the currency shown', () => {
    expect(moneyIn('usd', null, undefined).axis(10.4)).toBe('$10')
    expect(moneyIn('eur', rate, undefined).axis(10.4)).toBe('€8.32')
    expect(moneyIn('eur', rate, undefined).axis(0)).toBe('€0')
  })

  it('writes a price with only the decimals it has', () => {
    expect(moneyIn('usd', null, undefined).price(10)).toBe('$10')
    expect(moneyIn('usd', null, undefined).price(0.125)).toBe('$0.125')
  })
})
