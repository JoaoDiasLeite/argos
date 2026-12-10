import { describe, it, expect } from 'vitest'
import { ARM_DELAY_MS, allowAccepted, isArmed } from './approval-arming-pure'

describe('approval arming', () => {
  it('is unarmed until the delay has passed, armed from then on', () => {
    expect(isArmed(1000, 1000)).toBe(false)
    expect(isArmed(1000, 1000 + ARM_DELAY_MS - 1)).toBe(false)
    expect(isArmed(1000, 1000 + ARM_DELAY_MS)).toBe(true)
    expect(isArmed(1000, 5000, 100)).toBe(true)
  })

  it('accepts an allow only when armed and not a key repeat', () => {
    const late = 1000 + ARM_DELAY_MS
    expect(allowAccepted({}, 1000, late)).toBe(true)
    expect(allowAccepted({ repeat: false }, 1000, late)).toBe(true)
    expect(allowAccepted({ repeat: true }, 1000, late)).toBe(false)
    expect(allowAccepted({}, 1000, late - 1)).toBe(false)
  })
})
