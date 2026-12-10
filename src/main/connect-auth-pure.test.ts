import { describe, it, expect } from 'vitest'
import { keyNeedsPassphrase } from './connect-auth-pure'

describe('keyNeedsPassphrase', () => {
  it('reads the parse error', () => {
    expect(keyNeedsPassphrase('Encrypted private OpenSSH key detected, but no passphrase given')).toBe(true)
    expect(keyNeedsPassphrase('bad passphrase?')).toBe(false)
    expect(keyNeedsPassphrase(undefined)).toBe(false)
  })
})
