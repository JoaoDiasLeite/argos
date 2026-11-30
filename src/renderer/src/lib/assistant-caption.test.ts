import { describe, expect, it } from 'vitest'
import { askErrorKey, captionFor, noticeText } from './assistant-caption'
import { makeT } from '../../../shared/i18n'
import type { AssistantAskFailure } from '../types'
import type { Notice } from './assistant-notices-pure'

// A fake t that shows the key and the name it was given.
const t = ((key: string, p?: Record<string, unknown>) => (p?.name ? `${key}|${String(p.name)}` : key)) as unknown as Parameters<typeof captionFor>[0]

const ended = (extra: Partial<Notice> = {}): Notice => ({
  key: 'intervention:a:ended',
  subject: 'intervention',
  subjectId: 'a',
  kind: 'ended',
  name: 'web-01',
  at: 1,
  seen: false,
  ...extra
})

describe('captionFor', () => {
  it('picks the follow-ups text when the last run ended that way', () => {
    expect(captionFor(t, { kind: 'ended', outcome: 'followUps' })).toBe('app.assistant.caption.ended.followUps')
    expect(captionFor(t, { kind: 'ended', outcome: 'ok', text: 'Fine.' })).toBe('app.assistant.caption.ended.ok Fine.')
  })
})

describe('noticeText', () => {
  it('says the follow-ups sentence only for an upgraded notice', () => {
    expect(noticeText(t, ended())).toBe('app.assistant.notice.intervention.ended|web-01')
    expect(noticeText(t, ended({ followUps: true }))).toBe('app.assistant.notice.intervention.followUps|web-01')
  })
})

describe('askErrorKey', () => {
  const reasons: AssistantAskFailure[] = [
    'labs-off',
    'provider',
    'busy',
    'stopped',
    'timeout',
    'plan-limit',
    'engine-missing',
    'signed-out',
    'tools',
    'budget',
    'error'
  ]

  it('gives each reason its own line, in both languages', () => {
    const keys = reasons.map(askErrorKey)
    expect(new Set(keys).size).toBe(reasons.length)
    for (const key of keys) {
      expect(makeT('en')(key)).not.toBe(key)
      expect(makeT('pt-PT')(key)).not.toBe(key)
    }
  })

  it('says the generic line for anything it does not know', () => {
    expect(askErrorKey('empty')).toBe('app.assistant.ask.failed')
    expect(askErrorKey('something new')).toBe('app.assistant.ask.failed')
  })

  it('names each lookup, the new ones included', () => {
    for (const [lookup, key] of [
      ['recent_chats', 'app.assistant.lookup.chats'],
      ['companion_notes', 'app.assistant.lookup.notes'],
      ['cli_updates', 'app.assistant.lookup.updates']
    ] as const) {
      expect(captionFor(t, { kind: 'asking', lookup })).toBe(key)
    }
  })
})
