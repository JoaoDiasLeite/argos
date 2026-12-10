import { describe, it, expect } from 'vitest'
import { formatKb, formatUptime, loadTone, percentOf, usageTone } from './status-format-pure'

describe('formatKb', () => {
  it('uses whole numbers below a GiB', () => {
    expect(formatKb(512)).toBe('512 KiB')
    expect(formatKb(1536)).toBe('2 MiB')
    expect(formatKb(300 * 1024)).toBe('300 MiB')
  })
  it('uses one decimal from a GiB up', () => {
    expect(formatKb(1024 * 1024)).toBe('1.0 GiB')
    expect(formatKb(Math.round(5.2 * 1024 * 1024))).toBe('5.2 GiB')
    expect(formatKb(2 * 1024 * 1024 * 1024)).toBe('2.0 TiB')
  })
  it('survives nonsense', () => {
    expect(formatKb(-1)).toBe('0 KiB')
    expect(formatKb(NaN)).toBe('0 KiB')
  })
})

describe('formatUptime', () => {
  it('formats days, hours and minutes', () => {
    expect(formatUptime(12 * 86400 + 4 * 3600 + 120)).toBe('12 d 4 h')
    expect(formatUptime(4 * 3600 + 12 * 60)).toBe('4 h 12 min')
    expect(formatUptime(8 * 60 + 30)).toBe('8 min')
  })
  it('handles under a minute and bad input', () => {
    expect(formatUptime(10)).toBe('< 1 min')
    expect(formatUptime(NaN)).toBe('< 1 min')
  })
})

describe('loadTone', () => {
  it('compares per CPU', () => {
    expect(loadTone(0.5, 4)).toBe('')
    expect(loadTone(2.8, 4)).toBe('warn')
    expect(loadTone(4, 4)).toBe('alert')
  })
  it('has no colour without a CPU count', () => {
    expect(loadTone(50, null)).toBe('')
  })
})

describe('percentOf and usageTone', () => {
  it('clamps and guards a zero total', () => {
    expect(percentOf(5, 10)).toBe(50)
    expect(percentOf(20, 10)).toBe(100)
    expect(percentOf(1, 0)).toBe(0)
  })
  it('turns warn at 80 and alert at 90', () => {
    expect(usageTone(79.9)).toBe('')
    expect(usageTone(80)).toBe('warn')
    expect(usageTone(90)).toBe('alert')
  })
})
