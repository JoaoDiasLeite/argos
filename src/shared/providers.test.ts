import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ENABLED_PROVIDERS,
  cleanEnabledProviders,
  defaultModelFor,
  isLastEnabledProvider,
  isProviderId,
  withProviderEnabled
} from './providers'

const MODELS = [
  { id: 'claude-sonnet-5-5', provider: 'claude' as const },
  { id: 'gpt-6-sol', provider: 'codex' as const },
  { id: 'gemini-3-flash-preview', provider: 'gemini' as const }
]

describe('cleanEnabledProviders', () => {
  it('gives the defaults for a config that predates the setting', () => {
    expect(cleanEnabledProviders(undefined)).toEqual(DEFAULT_ENABLED_PROVIDERS)
    expect(cleanEnabledProviders('claude')).toEqual(DEFAULT_ENABLED_PROVIDERS)
    expect(DEFAULT_ENABLED_PROVIDERS).toEqual({ claude: true, codex: true, gemini: false })
  })

  it('keeps the booleans it is given and defaults the rest', () => {
    expect(cleanEnabledProviders({ gemini: true })).toEqual({ claude: true, codex: true, gemini: true })
    expect(cleanEnabledProviders({ claude: false, codex: 'no', other: true })).toEqual({
      claude: false,
      codex: true,
      gemini: false
    })
  })

  it('turns Claude Code back on when everything is off', () => {
    expect(cleanEnabledProviders({ claude: false, codex: false, gemini: false })).toEqual({
      claude: true,
      codex: false,
      gemini: false
    })
  })
})

describe('withProviderEnabled', () => {
  it('switches one CLI', () => {
    expect(withProviderEnabled(DEFAULT_ENABLED_PROVIDERS, 'gemini', true)).toEqual({ claude: true, codex: true, gemini: true })
    expect(withProviderEnabled(DEFAULT_ENABLED_PROVIDERS, 'claude', false)).toEqual({ claude: false, codex: true, gemini: false })
  })

  it('refuses to turn the last one off', () => {
    const onlyCodex = { claude: false, codex: true, gemini: false }
    expect(withProviderEnabled(onlyCodex, 'codex', false)).toBe(onlyCodex)
    expect(isLastEnabledProvider(onlyCodex, 'codex')).toBe(true)
    expect(isLastEnabledProvider(onlyCodex, 'claude')).toBe(false)
    expect(isLastEnabledProvider(DEFAULT_ENABLED_PROVIDERS, 'claude')).toBe(false)
  })
})

describe('defaultModelFor', () => {
  it('keeps the default while its CLI is on', () => {
    expect(defaultModelFor('claude-opus-5-5', 'claude', DEFAULT_ENABLED_PROVIDERS, MODELS)).toBe('claude-opus-5-5')
  })

  it('moves to the first model of a CLI that is on', () => {
    expect(defaultModelFor('claude-opus-5-5', 'claude', { claude: false, codex: true, gemini: true }, MODELS)).toBe('gpt-6-sol')
    expect(defaultModelFor('gpt-6-sol', 'codex', { claude: false, codex: false, gemini: true }, MODELS)).toBe(
      'gemini-3-flash-preview'
    )
  })

  it('keeps the default when the catalog has nothing for the CLIs that are on', () => {
    expect(defaultModelFor('claude-opus-5-5', 'claude', { claude: false, codex: true, gemini: false }, [MODELS[0]])).toBe(
      'claude-opus-5-5'
    )
  })
})

describe('isProviderId', () => {
  it('knows the three ids and nothing else', () => {
    expect(isProviderId('gemini')).toBe(true)
    expect(isProviderId('agy')).toBe(false)
    expect(isProviderId(undefined)).toBe(false)
  })
})
