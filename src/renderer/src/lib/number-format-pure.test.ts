import { describe, it, expect } from 'vitest'
import { formatBytes, formatCompact, formatFixed, formatUsd, formatUsdWhole } from './number-format-pure'

// Intl separates a number from its currency sign with a no-break space; compare on plain spaces.
const plain = (s: string): string => s.replace(/[\u00a0\u202f]/g, ' ')

describe('formatUsd', () => {
  it('uses a point and a leading sign in English, including when no locale is given', () => {
    expect(formatUsd(0.42, undefined)).toBe('$0.42')
    expect(formatUsd(1234.5, 'en-US')).toBe('$1,234.50')
  })

  it('uses a comma and a trailing sign in pt-PT', () => {
    expect(plain(formatUsd(0.42, 'pt-PT'))).toBe('0,42 US$')
    expect(plain(formatUsd(3.14159, 'pt-PT', 3))).toBe('3,142 US$')
  })

  it('rounds to the asked number of places', () => {
    expect(formatUsd(2.005, undefined, 0)).toBe('$2')
    expect(formatUsdWhole(9.6, undefined)).toBe('$10')
  })
})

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
