import { describe, it, expect } from 'vitest'
import type { Session } from '../types'
import { planAfterDelete } from './delete-plan-pure'

const defaults = { defaultAccountId: 'a', codexDefaultAccountId: undefined, geminiDefaultAccountId: undefined }
// A chat that has been used (hasHistory) and belongs to Claude account `acct`.
const chat = (id: string, acct = 'a'): Session =>
  ({ id, name: id, accountId: acct, provider: 'claude', hasTerminalActivity: true, createdAt: 1, updatedAt: 1 }) as Session
const none = new Set<string>()

describe('planAfterDelete', () => {
  it('lands on the next chat of the same account when the active one goes', () => {
    const list = [chat('x', 'b'), chat('one'), chat('two')]
    expect(planAfterDelete('one', 'one', list, none, defaults)).toEqual({ closePane: false, focus: 'two' })
  })

  it('closes the pane when nothing is left to land on', () => {
    expect(planAfterDelete('one', 'one', [chat('one'), chat('x', 'b')], none, defaults)).toEqual({ closePane: true })
  })

  it('closes this pane and focuses the successor already on screen elsewhere', () => {
    const list = [chat('one'), chat('two')]
    expect(planAfterDelete('one', 'one', list, new Set(['two']), defaults)).toEqual({ closePane: true, focus: 'two' })
  })

  it('only closes the pane when the chat is no longer the active one', () => {
    // The user moved on while the terminal was being killed: the focus must not jump back.
    const list = [chat('one'), chat('two')]
    expect(planAfterDelete('one', 'two', list, none, defaults)).toEqual({ closePane: true })
  })
})
