import { describe, expect, it } from 'vitest'
import { isScreenReaderMode, screenReaderEnabled } from './screen-reader'

describe('screenReaderEnabled', () => {
  it('follows the system signal in automatic, and when the preference is absent or unknown', () => {
    expect(screenReaderEnabled('auto', true)).toBe(true)
    expect(screenReaderEnabled('auto', false)).toBe(false)
    expect(screenReaderEnabled(undefined, true)).toBe(true)
    expect(screenReaderEnabled('loud', true)).toBe(true)
    expect(screenReaderEnabled(undefined, false)).toBe(false)
  })

  it('stays off until the signal has been read', () => {
    expect(screenReaderEnabled('auto', null)).toBe(false)
    expect(screenReaderEnabled(undefined, null)).toBe(false)
  })

  it('on and off ignore the system signal', () => {
    expect(screenReaderEnabled('on', false)).toBe(true)
    expect(screenReaderEnabled('on', null)).toBe(true)
    expect(screenReaderEnabled('off', true)).toBe(false)
  })
})

describe('isScreenReaderMode', () => {
  it('accepts the three values only', () => {
    for (const v of ['auto', 'on', 'off']) expect(isScreenReaderMode(v)).toBe(true)
    for (const v of ['', 'ON', 1, null, undefined]) expect(isScreenReaderMode(v)).toBe(false)
  })
})
