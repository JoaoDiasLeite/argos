import { describe, expect, it } from 'vitest'
import type { Session } from '../types'
import { NEW_CHAT_NAME } from './chat-name'
import { transcriptPatch, type TranscriptRead } from './transcript-sync-pure'

function chat(over: Partial<Session> = {}): Session {
  return {
    id: 'c1',
    name: NEW_CHAT_NAME,
    hasTerminalActivity: true,
    claudeSessionId: 'cc1',
    preview: 'last turn',
    createdAt: 0,
    updatedAt: 100,
    ...over
  }
}

function read(over: Partial<TranscriptRead> = {}): TranscriptRead {
  return { sessionId: 'cc1', title: null, firstMessage: null, lastAt: 100, preview: 'last turn', grew: false, ...over }
}

describe('transcriptPatch', () => {
  it('changes nothing when the read repeats what the chat holds', () => {
    expect(transcriptPatch(chat(), read(), false)).toBeNull()
  })

  it('names a chat still on the placeholder from the CLI title', () => {
    expect(transcriptPatch(chat(), read({ title: 'Fix the login' }), false)).toMatchObject({ name: 'Fix the login' })
  })

  it('leaves a name the user typed alone, however the read began', () => {
    // The read started while the chat was still "New chat"; the user renamed it meanwhile.
    const renamed = chat({ name: 'My name' })
    expect(transcriptPatch(renamed, read({ title: 'CLI title' }), false)).toBeNull()
    expect(transcriptPatch(renamed, read({ firstMessage: 'first message' }), false)).toBeNull()
  })

  it('renames a chat named from its first message once the CLI titles it', () => {
    const p = transcriptPatch(chat({ name: 'first message', nameFromPreview: true }), read({ title: 'Titled' }), false)
    expect(p).toMatchObject({ name: 'Titled', nameFromPreview: undefined })
  })

  it('names an untitled conversation from its first message', () => {
    expect(transcriptPatch(chat(), read({ firstMessage: 'hello there' }), false)).toMatchObject({
      name: 'hello there',
      nameFromPreview: true
    })
  })

  it('marks new turns unread only off screen', () => {
    expect(transcriptPatch(chat(), read({ grew: true }), false)).toMatchObject({ unread: true })
    expect(transcriptPatch(chat(), read({ grew: true }), true)).toBeNull()
    expect(transcriptPatch(chat({ unread: true }), read({ grew: true }), false)).toBeNull()
  })

  it('moves the chat forward only to a later turn', () => {
    expect(transcriptPatch(chat(), read({ lastAt: 200 }), false)).toMatchObject({ updatedAt: 200 })
    expect(transcriptPatch(chat(), read({ lastAt: 50 }), false)).toBeNull()
  })

  it('records the conversation id and the preview when they change', () => {
    expect(transcriptPatch(chat({ claudeSessionId: undefined }), read(), false)).toMatchObject({ claudeSessionId: 'cc1' })
    expect(transcriptPatch(chat(), read({ preview: 'newer' }), false)).toMatchObject({ preview: 'newer' })
  })
})
