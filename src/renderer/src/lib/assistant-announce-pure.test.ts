import { describe, expect, it } from 'vitest'
import { announcementFor } from './assistant-announce-pure'

describe('announcementFor', () => {
  it('stays quiet while an answer streams, then says it whole', () => {
    expect(announcementFor({ kind: 'answer', text: 'Hel', streaming: true }, 'Hel')).toBe('')
    expect(announcementFor({ kind: 'answer', text: 'Hello', streaming: false }, 'Hello')).toBe('Hello')
  })
  it('says notices and refusals', () => {
    expect(announcementFor({ kind: 'notice', text: 'x' }, 'A chat waits on you')).toBe('A chat waits on you')
    expect(announcementFor({ kind: 'talk-error', reason: 'budget' }, 'Budget spent')).toBe('Budget spent')
  })
  it('says a fresh note in full, not the typed-out part, and not an old one', () => {
    expect(announcementFor({ kind: 'note', text: 'Done', fresh: true }, 'Done')).toBe('Done')
    expect(announcementFor({ kind: 'note', text: 'Done', fresh: false }, 'Done')).toBe('')
  })
  it('says nothing for the resting and working captions', () => {
    expect(announcementFor({ kind: 'none' }, 'x')).toBe('')
    expect(announcementFor({ kind: 'asking' }, 'Thinking')).toBe('')
    expect(announcementFor({ kind: 'thinking' }, 'x')).toBe('')
    expect(announcementFor({ kind: 'ready' }, 'x')).toBe('')
  })
})
