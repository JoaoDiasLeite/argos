import { describe, it, expect } from 'vitest'
import { ASSISTANT_PREFS_DEFAULTS, cleanAssistantPrefs, type AssistantPrefs } from './assistant-prefs-pure'

const BASE = ASSISTANT_PREFS_DEFAULTS

describe('cleanAssistantPrefs', () => {
  it('has the agreed defaults', () => {
    expect(BASE).toEqual({
      saveConversations: true,
      retentionDays: 30,
      model: 'balanced',
      dailyBudgetUsd: 1,
      morningLine: true,
      summonShortcut: '',
      miniOrb: false,
      proposals: false,
      voiceIn: false,
      voiceOut: false,
      voiceEngine: 'os'
    })
  })

  it('keeps the base for anything that is not an object', () => {
    for (const patch of [undefined, null, 'x', 3, true, ['model']]) {
      expect(cleanAssistantPrefs(BASE, patch)).toEqual(BASE)
    }
  })

  it('takes every well-typed value', () => {
    const next: AssistantPrefs = {
      saveConversations: false,
      retentionDays: 7,
      model: 'fast',
      dailyBudgetUsd: 2.5,
      morningLine: false,
      summonShortcut: 'Ctrl+Alt+A',
      miniOrb: true,
      proposals: true,
      voiceIn: true,
      voiceOut: true,
      voiceEngine: 'local'
    }
    expect(cleanAssistantPrefs(BASE, next)).toEqual(next)
  })

  it('keeps the base value for a wrong type', () => {
    const out = cleanAssistantPrefs(BASE, {
      saveConversations: 'no',
      retentionDays: '10',
      model: 'opus',
      dailyBudgetUsd: null,
      morningLine: 0,
      summonShortcut: 5,
      miniOrb: 'true',
      proposals: 1,
      voiceIn: {},
      voiceOut: [],
      voiceEngine: 'azure'
    })
    expect(out).toEqual(BASE)
  })

  it('keeps the base value for NaN and infinities', () => {
    const out = cleanAssistantPrefs(BASE, { retentionDays: NaN, dailyBudgetUsd: Infinity })
    expect(out.retentionDays).toBe(30)
    expect(out.dailyBudgetUsd).toBe(1)
    expect(cleanAssistantPrefs(BASE, { retentionDays: -Infinity }).retentionDays).toBe(30)
  })

  it('clamps the numbers into range', () => {
    expect(cleanAssistantPrefs(BASE, { retentionDays: 0 }).retentionDays).toBe(1)
    expect(cleanAssistantPrefs(BASE, { retentionDays: 9999 }).retentionDays).toBe(365)
    expect(cleanAssistantPrefs(BASE, { retentionDays: 12.6 }).retentionDays).toBe(13)
    expect(cleanAssistantPrefs(BASE, { dailyBudgetUsd: -3 }).dailyBudgetUsd).toBe(0)
    expect(cleanAssistantPrefs(BASE, { dailyBudgetUsd: 1000 }).dailyBudgetUsd).toBe(100)
    expect(cleanAssistantPrefs(BASE, { dailyBudgetUsd: 0.25 }).dailyBudgetUsd).toBe(0.25)
    expect(cleanAssistantPrefs(BASE, { dailyBudgetUsd: 0 }).dailyBudgetUsd).toBe(0)
  })

  it('trims the shortcut, takes an empty one as off, and refuses an overlong one', () => {
    expect(cleanAssistantPrefs(BASE, { summonShortcut: '  Ctrl+Shift+Space ' }).summonShortcut).toBe('Ctrl+Shift+Space')
    const set = cleanAssistantPrefs(BASE, { summonShortcut: 'Ctrl+K' })
    expect(cleanAssistantPrefs(set, { summonShortcut: '   ' }).summonShortcut).toBe('')
    expect(cleanAssistantPrefs(set, { summonShortcut: 'x'.repeat(200) }).summonShortcut).toBe('Ctrl+K')
  })

  it('takes only a known voice engine', () => {
    const local = cleanAssistantPrefs(BASE, { voiceEngine: 'local' })
    expect(local.voiceEngine).toBe('local')
    expect(cleanAssistantPrefs(local, { voiceEngine: 'os' }).voiceEngine).toBe('os')
    for (const bad of ['OS', 'web-speech', '', null, 1, {}]) {
      expect(cleanAssistantPrefs(local, { voiceEngine: bad }).voiceEngine).toBe('local')
    }
  })

  it('drops keys that are not settings', () => {
    const out = cleanAssistantPrefs(BASE, { model: 'app', evil: true, __proto__: { voiceIn: true } }) as unknown as Record<string, unknown>
    expect(out.model).toBe('app')
    expect('evil' in out).toBe(false)
    expect(Object.keys(out).sort()).toEqual(Object.keys(BASE).sort())
    expect(out.voiceIn).toBe(false)
  })

  it('lays a partial patch over the base, leaving the rest', () => {
    const base = cleanAssistantPrefs(BASE, { model: 'fast', voiceIn: true })
    const out = cleanAssistantPrefs(base, { retentionDays: 90 })
    expect(out).toEqual({ ...BASE, model: 'fast', voiceIn: true, retentionDays: 90 })
  })
})
