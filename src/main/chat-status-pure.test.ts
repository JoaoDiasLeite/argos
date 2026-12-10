import { describe, expect, it } from 'vitest'
import { CHAT_LAST_TEXT_MAX, chatTail } from './chat-status-pure'

describe('chatTail', () => {
  it('keeps the count and the last message, on one line', () => {
    expect(
      chatTail([
        { text: 'first', timestamp: 1 },
        { text: '  two\n\nlines\there ', timestamp: 5 }
      ])
    ).toEqual({ messageCount: 2, lastTimestamp: 5, lastText: 'two lines here' })
  })

  it('answers an empty conversation with zeros', () => {
    expect(chatTail([])).toEqual({ messageCount: 0, lastTimestamp: 0, lastText: '' })
  })

  it('caps the text it sends', () => {
    const t = chatTail([{ text: 'x'.repeat(CHAT_LAST_TEXT_MAX + 50), timestamp: 1 }])
    expect(t.lastText).toHaveLength(CHAT_LAST_TEXT_MAX)
  })
})
