import { describe, expect, it } from 'vitest'
import { entriesOf, liveCards, navigationFor, nextExpiry, type CardEntry } from './assistant-cards'
import type { AssistantProposalCard } from '../types'

const card = (id: string, expiresAt: number): AssistantProposalCard => ({
  id,
  askId: 'a',
  kind: 'open-view',
  label: { key: 'app.assistant.card.openView', params: { view: 'usage' } },
  expiresAt
})

describe('card list policy', () => {
  it('drops a card past its expiry and keeps one that came back refused', () => {
    const list: CardEntry[] = [{ card: card('1', 100) }, { card: card('2', 300) }, { card: card('3', 50), gone: true }]
    expect(liveCards(list, 200).map((e) => e.card.id)).toEqual(['2', '3'])
  })

  it('never shows more than two', () => {
    const list: CardEntry[] = [{ card: card('1', 999) }, { card: card('2', 999) }, { card: card('3', 999) }]
    expect(liveCards(list, 0)).toHaveLength(2)
    expect(entriesOf([card('1', 9), card('2', 9), card('3', 9)])).toHaveLength(2)
  })

  it('waits for the nearest expiry, and for none when nothing is live', () => {
    expect(nextExpiry([{ card: card('1', 500) }, { card: card('2', 300) }], 100)).toBe(300)
    expect(nextExpiry([{ card: card('1', 50) }, { card: card('2', 9), gone: true }], 100)).toBeNull()
  })

  it('takes only well-formed cards from an answer', () => {
    expect(entriesOf(undefined)).toEqual([])
    expect(entriesOf([null, 'x', { id: 1 }, { id: 'a', expiresAt: 5 }])).toEqual([])
    expect(entriesOf([card('1', 9)])).toEqual([{ card: card('1', 9) }])
  })
})

describe('intent to navigation', () => {
  it('maps each kind to the app control it stands for', () => {
    expect(navigationFor({ kind: 'open-chat', chatId: 'c1' })).toEqual({ to: 'chat', chatId: 'c1' })
    expect(navigationFor({ kind: 'open-intervention', runId: 'r1' })).toEqual({ to: 'intervention', runId: 'r1' })
    expect(navigationFor({ kind: 'open-project', projectPath: 'C:\\x' })).toEqual({ to: 'project', path: 'C:\\x' })
    expect(navigationFor({ kind: 'open-settings', section: 'ops' })).toEqual({ to: 'settings', section: 'ops' })
  })

  it('maps the named views to the real ones', () => {
    expect(navigationFor({ kind: 'open-view', view: 'servers' })).toEqual({ to: 'view', view: 'remote' })
    expect(navigationFor({ kind: 'open-view', view: 'planner' })).toEqual({ to: 'view', view: 'planner' })
    expect(navigationFor({ kind: 'open-view', view: 'sprints' })).toEqual({ to: 'view', view: 'planner', plannerMode: 'sprint' })
    expect(navigationFor({ kind: 'open-view', view: 'companion' })).toEqual({ to: 'view', view: 'companion' })
    expect(navigationFor({ kind: 'open-view', view: 'usage' })).toEqual({ to: 'view', view: 'usage' })
  })

  it('refuses anything outside the closed set', () => {
    for (const bad of [null, 'open-chat', {}, { kind: 'approve', id: 'x' }, { kind: 'open-chat' }, { kind: 'open-chat', chatId: '' },
      { kind: 'open-settings', section: 'about' }, { kind: 'open-view', view: 'assistant' }, { kind: 'open-view', view: 'toString' }]) {
      expect(navigationFor(bad)).toBeNull()
    }
  })
})
