import { describe, expect, it } from 'vitest'
import type { Session } from '../types'
import { firstLaunchPatch, needsSetup, popoutSpec } from './chat-launch'

const chat = (patch: Partial<Session> = {}): Session => ({ id: 's1', name: 'Fix', messages: [], ...patch }) as unknown as Session

describe('needsSetup', () => {
  it('asks a chat that knows nothing about where it runs', () => {
    expect(needsSetup(chat())).toBe(true)
    expect(needsSetup(chat({ projectPath: 'C:/x' }))).toBe(false)
    expect(needsSetup(chat({ hasTerminalActivity: true }))).toBe(false)
  })
  it('asks an archived chat until its first terminal, folder or not', () => {
    expect(needsSetup(chat({ projectPath: 'C:/x', archivedTranscript: 'a.md' }))).toBe(true)
    expect(needsSetup(chat({ archivedTranscript: 'a.md', hasTerminalActivity: true }))).toBe(false)
  })
})

describe('popoutSpec', () => {
  const defaults = { defaultAccountId: 'claude-1', codexDefaultAccountId: 'codex-1', geminiDefaultAccountId: 'gemini-1' }
  it('falls back to the default account of the chat’s own provider', () => {
    expect(popoutSpec(chat(), defaults)).toMatchObject({ provider: 'claude', accountId: 'claude-1' })
    expect(popoutSpec(chat({ provider: 'codex' }), defaults)).toMatchObject({ provider: 'codex', accountId: 'codex-1' })
  })
  it('resumes an Antigravity chat by the conversation it was linked to', () => {
    const s = chat({ provider: 'gemini', agyConversationId: 'agy', claudeSessionId: 'cc' })
    expect(popoutSpec(s, defaults).resumeSessionId).toBe('agy')
  })
})

describe('firstLaunchPatch', () => {
  it('names the conversation and marks the launch once', () => {
    const patch = firstLaunchPatch(chat(), () => 'new', 5)
    expect(patch).toEqual({ terminalSessionId: 'new', hasTerminalActivity: true, terminalStartedAt: 5 })
    expect(firstLaunchPatch(chat(patch!), () => 'other', 9)).toBeNull()
  })
  it('never pins a second id on a chat that resumes one', () => {
    expect(firstLaunchPatch(chat({ claudeSessionId: 'cc' }), () => 'new', 5)).not.toHaveProperty('terminalSessionId')
  })
})
