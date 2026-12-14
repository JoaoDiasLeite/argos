import { describe, expect, it } from 'vitest'
import { byPlatform } from './platform-text'

describe('byPlatform', () => {
  const choices = { windows: 'w', mac: 'm', other: 'o' }
  it('keeps the Windows and macOS wordings for their own platforms', () => {
    expect(byPlatform('win32', choices)).toBe('w')
    expect(byPlatform('darwin', choices)).toBe('m')
  })
  it('gives every other platform the neutral wording', () => {
    expect(byPlatform('linux', choices)).toBe('o')
    expect(byPlatform('freebsd', choices)).toBe('o')
    expect(byPlatform('', choices)).toBe('o')
  })
})
