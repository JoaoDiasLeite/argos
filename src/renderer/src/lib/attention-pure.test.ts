import { describe, it, expect } from 'vitest'
import { attentionReasons } from './attention-pure'
import { chatTerminalId } from './terminal-id'

const none = { approvals: [], terminals: new Map(), live: [], chats: [] }

describe('attentionReasons', () => {
  it('reads a Claude chat off the registry, by either of its session ids', () => {
    const out = attentionReasons({
      ...none,
      live: [
        { sessionId: 'cc-1', waiting: 'permission' },
        { sessionId: 'cc-2', waiting: 'question' },
        { sessionId: 'cc-3' },
        { sessionId: 'elsewhere', waiting: 'question' }
      ],
      chats: [{ id: 'a', claudeSessionId: 'cc-1' }, { id: 'b', terminalSessionId: 'cc-2' }, { id: 'c', claudeSessionId: 'cc-3' }, { id: 'd' }]
    })
    expect([...out]).toEqual([['a', 'permission'], ['b', 'question']])
  })

  it('takes the terminal over the registry, and the approval queue over both', () => {
    const base = {
      ...none,
      live: [{ sessionId: 'cc-1', waiting: 'question' as const }],
      chats: [{ id: 'a', claudeSessionId: 'cc-1' }],
      terminals: new Map([[chatTerminalId('a'), 'error' as const]])
    }
    expect(attentionReasons(base).get('a')).toBe('error')
    expect(attentionReasons({ ...base, approvals: [{ appSessionId: 'a' }] }).get('a')).toBe('permission')
  })

  it('leaves out a terminal that is no chat', () => {
    expect(attentionReasons({ ...none, terminals: new Map([['remoteterm_1', 'input']]) }).size).toBe(0)
  })
})
