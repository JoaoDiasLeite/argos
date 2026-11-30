import { describe, expect, it } from 'vitest'
import { captionFor, noticeText } from './assistant-caption'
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
