import { describe, it, expect } from 'vitest'
import { prefillToType, PREFILL_MAX } from './terminal-prefill-pure'

const ready = { done: false, byBackstop: false, atSecretPrompt: false }

describe('prefillToType', () => {
  it('types a plain command once the shell has painted', () => {
    expect(prefillToType('df -h', ready)).toBe('df -h')
  })

  it('types it once: never again after a Restart or Reconnect', () => {
    expect(prefillToType('df -h', { ...ready, done: true })).toBeNull()
  })

  it('types nothing while the shell sits at a password prompt', () => {
    expect(prefillToType('df -h', { ...ready, atSecretPrompt: true })).toBeNull()
  })

  it('types nothing when only the loader gave up waiting', () => {
    expect(prefillToType('df -h', { ...ready, byBackstop: true })).toBeNull()
  })

  it('types nothing with a line break, carriage return, tab, ESC or other control in it', () => {
    for (const bad of ['df\n', 'df\r', 'df\t-h', '\x1b[200~df', 'df\x03', 'df\x7f', 'df \x9b201~', 'df\u2028']) {
      expect(prefillToType(bad, ready), JSON.stringify(bad)).toBeNull()
    }
  })

  it('types nothing for an empty or overlong command', () => {
    expect(prefillToType(undefined, ready)).toBeNull()
    expect(prefillToType('  ', ready)).toBeNull()
    expect(prefillToType('a'.repeat(PREFILL_MAX + 1), ready)).toBeNull()
  })
})
