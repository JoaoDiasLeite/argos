import { describe, it, expect } from 'vitest'
import { draftDue, dueFor, remindAtFor, todoDraftFromQuestion, todoFromAdd, withReminder } from './assistant-todo-pure'
import { TODO_TITLE_MAX, cleanTodoTitle } from '../shared/assistant-todo'
import type { CompanionTodo } from './companion-types'

// Wednesday 25 November 2026, 15:00 local.
const NOW = new Date(2026, 10, 25, 15, 0).getTime()
const CLOCK = { now: NOW, morningHour: 9, leadMinutes: 10 }
const day = (d: number, h = 0): number => new Date(2026, 10, d, h, 0).getTime()

describe('todoDraftFromQuestion: the title is the user\'s words', () => {
  const cases: [string, string, string | null][] = [
    ['Add a todo to call the vet', 'Call the vet', null],
    ['add a todo to call the vet tomorrow', 'Call the vet', 'tomorrow'],
    ['Can you add a task: renew the portal certificate?', 'Renew the portal certificate', null],
    ['Argos, please create a new todo called "Buy milk"', 'Buy milk', null],
    ['Remind me to send the invoice today.', 'Send the invoice', 'today'],
    ['Add "review the release notes" to my todos', 'Review the release notes', null],
    ['Add to my list: book the dentist', 'Book the dentist', null],
    ['Could you please add a reminder about the backup', 'The backup', null],
    ['Adiciona uma tarefa para ligar ao veterinário amanhã', 'Ligar ao veterinário', 'tomorrow'],
    ['Podes criar uma tarefa: renovar o certificado do portal', 'Renovar o certificado do portal', null],
    ['Põe comprar pão na minha lista', 'Comprar pão', null],
    ['Adiciona às minhas tarefas: rever as notas da versão, por favor', 'Rever as notas da versão', null],
    ['Lembra-me de enviar a fatura hoje', 'Enviar a fatura', 'today'],
    ['Acrescenta um lembrete para pagar a luz', 'Pagar a luz', null],
    // A list named inside the title is not the request.
    ['Add a todo to send the report to the list owners', 'Send the report to the list owners', null],
    ['Adiciona uma tarefa para enviar o relatório à lista de distribuição', 'Enviar o relatório à lista de distribuição', null],
    ['Add call the bank to my todos for tomorrow', 'Call the bank', 'tomorrow']
  ]
  for (const [q, title, due] of cases) {
    it(`"${q}"`, () => {
      expect(todoDraftFromQuestion(q)).toEqual({ title, due })
    })
  }

  it('keeps the whole question when no pattern fits, or when nothing is left after one', () => {
    expect(todoDraftFromQuestion('The portal certificate needs renewing')).toEqual({ title: 'The portal certificate needs renewing', due: null })
    expect(todoDraftFromQuestion('add a todo')).toEqual({ title: 'Add a todo', due: null })
    expect(todoDraftFromQuestion('  ')).toEqual({ title: '', due: null })
  })

  it('is one line, at most the title limit, whatever the question', () => {
    const d = todoDraftFromQuestion('Add a todo to\ncall\tthe   vet\r\nnow')
    expect(d.title).toBe('Call the vet now')
    const long = todoDraftFromQuestion(`Add a todo to ${'x'.repeat(2000)}`)
    expect(long.title.length).toBeLessThanOrEqual(TODO_TITLE_MAX)
    expect(cleanTodoTitle(long.title)).toBe(long.title)
  })

  it('takes nothing but a fixed date word as a due: no other date is read', () => {
    expect(todoDraftFromQuestion('Add a todo to call the vet on Friday at 3')).toEqual({ title: 'Call the vet on Friday at 3', due: null })
  })
})

describe('draftDue', () => {
  it("prefers the user's date word to the model's enum", () => {
    expect(draftDue({ title: 'x', due: 'tomorrow' }, 'today')).toBe('tomorrow')
    expect(draftDue({ title: 'x', due: null }, 'today')).toBe('today')
    expect(draftDue({ title: 'x', due: null }, undefined)).toBe('none')
  })
})

describe('cleanTodoTitle', () => {
  it('takes one non-empty line within the limit, and refuses anything else', () => {
    expect(cleanTodoTitle('  Call\nthe vet ')).toBe('Call the vet')
    expect(cleanTodoTitle('')).toBeNull()
    expect(cleanTodoTitle(' \n\t ')).toBeNull()
    expect(cleanTodoTitle('x'.repeat(TODO_TITLE_MAX))).toBe('x'.repeat(TODO_TITLE_MAX))
    expect(cleanTodoTitle('x'.repeat(TODO_TITLE_MAX + 1))).toBeNull()
    for (const bad of [null, undefined, 3, {}, ['a']]) expect(cleanTodoTitle(bad)).toBeNull()
  })
})

describe('the dates, worked out at the click', () => {
  it('a due day is that midnight, day precision; none is no date', () => {
    expect(dueFor('today', NOW)).toEqual({ at: day(25), precision: 'day' })
    expect(dueFor('tomorrow', NOW)).toEqual({ at: day(26), precision: 'day' })
    expect(dueFor('none', NOW)).toBeNull()
  })

  it('builds the todo the Companion would: its reminder at the morning hour when still ahead', () => {
    expect(todoFromAdd({ title: ' Call the vet ', due: 'tomorrow' }, CLOCK, 'id1')).toEqual({
      id: 'id1',
      title: 'Call the vet',
      dueAt: day(26),
      duePrecision: 'day',
      remindAt: [day(26, 9)],
      done: false,
      createdAt: NOW,
      source: 'argos'
    })
    // Today at 15:00: the morning has gone, so no reminder.
    expect(todoFromAdd({ title: 'x', due: 'today' }, CLOCK, 'id2')?.remindAt).toEqual([])
    expect(todoFromAdd({ title: 'x', due: 'none' }, CLOCK, 'id3')).toMatchObject({ dueAt: null, remindAt: [] })
    expect(todoFromAdd({ title: 'x', due: 'none' }, CLOCK, 'id3')).not.toHaveProperty('duePrecision')
    expect(todoFromAdd({ title: '\n', due: 'none' }, CLOCK, 'id4')).toBeNull()
  })

  it('a reminder offset is from the click', () => {
    expect(remindAtFor('in_1h', CLOCK)).toBe(NOW + 3_600_000)
    expect(remindAtFor('in_3h', CLOCK)).toBe(NOW + 3 * 3_600_000)
    expect(remindAtFor('tomorrow_morning', { now: NOW, morningHour: 8 })).toBe(day(26, 8))
  })

  it('adds a reminder in order, once, and never to a done todo', () => {
    const todo: CompanionTodo = { id: 't', title: 'x', remindAt: [NOW + 10, NOW - 10], done: false, createdAt: 0, source: 'text' }
    expect(withReminder(todo, NOW)?.remindAt).toEqual([NOW - 10, NOW, NOW + 10])
    expect(withReminder(todo, NOW + 10)).toBe(todo)
    expect(withReminder({ ...todo, done: true }, NOW)).toBeNull()
  })
})
