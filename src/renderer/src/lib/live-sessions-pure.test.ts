import { describe, expect, it } from 'vitest'
import { sameLiveSessions } from './live-sessions-pure'

const row = (over: Record<string, unknown> = {}) => ({
  pid: 1,
  sessionId: 's1',
  status: 'idle',
  updatedAt: 100,
  ...over
})

describe('sameLiveSessions', () => {
  it('treats a repeated read as the same list', () => {
    expect(sameLiveSessions([row(), row({ pid: 2, sessionId: 's2' })], [row(), row({ pid: 2, sessionId: 's2' })])).toBe(true)
    expect(sameLiveSessions([], [])).toBe(true)
  })

  it('sees a status flip, a newer update or another process', () => {
    expect(sameLiveSessions([row()], [row({ status: 'busy' })])).toBe(false)
    expect(sameLiveSessions([row()], [row({ updatedAt: 101 })])).toBe(false)
    expect(sameLiveSessions([row()], [row({ pid: 9 })])).toBe(false)
  })

  it('sees a row coming, going or a field appearing', () => {
    expect(sameLiveSessions([row()], [row(), row({ sessionId: 's2' })])).toBe(false)
    expect(sameLiveSessions([row(), row({ sessionId: 's2' })], [row()])).toBe(false)
    expect(sameLiveSessions([row()], [row({ version: '2.0' })])).toBe(false)
  })

  it('counts a change of order as a change', () => {
    const a = row()
    const b = row({ sessionId: 's2' })
    expect(sameLiveSessions([a, b], [b, a])).toBe(false)
  })
})
