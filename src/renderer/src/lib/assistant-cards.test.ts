import { describe, expect, it } from 'vitest'
import { cardEditFor, confirmKeyFor, draftOf, entriesOf, liveCards, navigationFor, nextExpiry, type CardEntry } from './assistant-cards'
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

describe('todo cards', () => {
  const add: AssistantProposalCard = {
    id: 'p',
    askId: 'a',
    kind: 'todo-add',
    label: { key: 'app.assistant.card.todoAdd', params: { title: 'Call the vet', due: 'tomorrow' } },
    expiresAt: 9
  }

  it('names the button by what the click does', () => {
    expect(confirmKeyFor('open-chat')).toBe('app.assistant.card.confirm')
    expect(confirmKeyFor('open-view')).toBe('app.assistant.card.confirm')
    expect(confirmKeyFor('todo-add')).toBe('app.assistant.card.confirmAdd')
    expect(confirmKeyFor('todo-done')).toBe('app.assistant.card.confirmDone')
    expect(confirmKeyFor('todo-remind')).toBe('app.assistant.card.confirmRemind')
    expect(confirmKeyFor('planner-task')).toBe('app.assistant.card.confirmAdd')
    expect(confirmKeyFor('sprint-move')).toBe('app.assistant.card.confirmMove')
  })

  it("sends an add card's fields as the user left them, and nothing for another card", () => {
    expect(cardEditFor(add, undefined)).toEqual({ title: 'Call the vet', due: 'tomorrow' })
    expect(cardEditFor(add, { title: '  Call the vet\nabout Rex ', due: 'none' })).toEqual({ title: 'Call the vet about Rex', due: 'none' })
    expect(cardEditFor(card('x', 9), { title: 'x', due: 'today' })).toBeUndefined()
  })

  it('keeps the button off for a title main would not save', () => {
    for (const title of ['', '   ', '\n', 'x'.repeat(501)]) expect(cardEditFor(add, { title, due: 'none' })).toBeNull()
  })

  it('never navigates for a todo intent or a todo card main ran', () => {
    for (const intent of [{ kind: 'applied' }, { kind: 'todo-add', title: 'x', due: 'none' }, { kind: 'todo-done', todoId: 't' }, { kind: 'todo-remind', todoId: 't', offset: 'in_1h' }]) {
      expect(navigationFor(intent)).toBeNull()
    }
  })
})

describe('Planner cards', () => {
  const task: AssistantProposalCard = {
    id: 'p',
    askId: 'a',
    kind: 'planner-task',
    label: { key: 'app.assistant.card.plannerTask', params: { title: 'Review the PR', day: 'thu' } },
    expiresAt: 9
  }
  const move: AssistantProposalCard = {
    id: 'm',
    askId: 'a',
    kind: 'sprint-move',
    label: { key: 'app.assistant.card.sprintMove', params: { name: 'DNS', to: 'Sprint 13' } },
    expiresAt: 9
  }

  it("sends a task card's title and day as the user left them", () => {
    expect(cardEditFor(task, undefined)).toEqual({ title: 'Review the PR', day: 'thu' })
    expect(cardEditFor(task, { title: ' Review\nthe PR ', day: 'unscheduled' })).toEqual({ title: 'Review the PR', day: 'unscheduled' })
    for (const title of ['', ' ', 'x'.repeat(501)]) expect(cardEditFor(task, { title, day: 'mon' })).toBeNull()
  })

  it('sends nothing with a move card, and never navigates for a Planner intent', () => {
    expect(cardEditFor(move, undefined)).toBeUndefined()
    for (const intent of [
      { kind: 'planner-task', title: 'x', day: 'mon', weekStart: '2026-11-23' },
      { kind: 'sprint-move', fromSprintId: 'a', itemId: 'i', toSprintId: 'b' }
    ]) {
      expect(navigationFor(intent)).toBeNull()
    }
  })
})

describe('chat cards', () => {
  const start = (prompt: string): AssistantProposalCard => ({
    id: 's',
    askId: 'a',
    kind: 'chat-start',
    label: { key: 'app.assistant.card.chatStart', params: { name: 'portal', prompt } },
    expiresAt: 9
  })
  const stop: AssistantProposalCard = {
    id: 'x',
    askId: 'a',
    kind: 'chat-stop',
    label: { key: 'app.assistant.card.chatStop', params: { name: 'Fix the login' } },
    expiresAt: 9
  }

  it('names the buttons Start and Stop', () => {
    expect(confirmKeyFor('chat-start')).toBe('app.assistant.card.confirmStart')
    expect(confirmKeyFor('chat-stop')).toBe('app.assistant.card.confirmStop')
  })

  it("starts with main's prompt whole, and sends it as the user left it, line breaks kept", () => {
    expect(draftOf(start('Fix the login\nthen add a test'))).toEqual({ prompt: 'Fix the login\nthen add a test' })
    expect(cardEditFor(start('Fix the login'), undefined)).toEqual({ prompt: 'Fix the login' })
    expect(cardEditFor(start('Fix the login'), { prompt: ' Fix it\r\nand test it ' })).toEqual({ prompt: 'Fix it\nand test it' })
  })

  it('keeps the button off with no prompt (none in the question, or the user cleared it) or one too long', () => {
    expect(cardEditFor(start(''), undefined)).toBeNull()
    expect(cardEditFor(start('x'), { prompt: '  ' })).toBeNull()
    expect(cardEditFor(start('x'), { prompt: 'x'.repeat(4001) })).toBeNull()
    expect(cardEditFor(start(''), { prompt: 'Bump the version' })).toEqual({ prompt: 'Bump the version' })
  })

  it('sends nothing with a stop card', () => {
    expect(draftOf(stop)).toBeUndefined()
    expect(cardEditFor(stop, undefined)).toBeUndefined()
  })

  it('maps a start to a new chat and a stop to closing its terminal, and nothing malformed', () => {
    expect(navigationFor({ kind: 'chat-start', projectPath: 'C:\work\portal', prompt: 'Fix it' })).toEqual({
      to: 'start-chat',
      projectPath: 'C:\work\portal',
      prompt: 'Fix it'
    })
    expect(navigationFor({ kind: 'chat-stop', chatId: 'c2' })).toEqual({ to: 'stop-chat', chatId: 'c2' })
    for (const bad of [
      { kind: 'chat-start', projectPath: '', prompt: 'x' },
      { kind: 'chat-start', projectPath: 'C:\p', prompt: '' },
      { kind: 'chat-start', projectPath: 'C:\p' },
      { kind: 'chat-stop', chatId: '' },
      { kind: 'chat-answer', chatId: 'c2', text: 'yes' },
      { kind: 'chat-approve', chatId: 'c2' }
    ]) {
      expect(navigationFor(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('diagnosis cards', () => {
  const diagnosis: AssistantProposalCard = {
    id: 'd',
    askId: 'a',
    kind: 'diagnosis-open',
    label: { key: 'app.assistant.card.diagnosis', params: { name: 'web-01', production: true } },
    expiresAt: 9
  }

  it('names the button Open, not Start: the click starts nothing', () => {
    expect(confirmKeyFor('diagnosis-open')).toBe('app.assistant.card.confirm')
  })

  it('has no field: no task, symptom or runbook rides with the click', () => {
    expect(draftOf(diagnosis)).toBeUndefined()
    expect(cardEditFor(diagnosis, undefined)).toBeUndefined()
  })

  it('maps to the start screen on that host, and nothing malformed or that would start a run', () => {
    expect(navigationFor({ kind: 'diagnosis-open', hostId: 'h1' })).toEqual({ to: 'diagnosis', hostId: 'h1' })
    for (const bad of [
      { kind: 'diagnosis-open', hostId: '' },
      { kind: 'diagnosis-open' },
      { kind: 'diagnosis-start', hostId: 'h1' },
      { kind: 'intervention-start', hostId: 'h1', runbookPath: '/opt/runbooks/rb' },
      { kind: 'ops-start', hostId: 'h1' }
    ]) {
      expect(navigationFor(bad), JSON.stringify(bad)).toBeNull()
    }
    // Only the host travels, whatever else an intent carries.
    expect(navigationFor({ kind: 'diagnosis-open', hostId: 'h1', runbookPath: '/opt/runbooks/rb', task: 'x' })).toEqual({ to: 'diagnosis', hostId: 'h1' })
  })
})
