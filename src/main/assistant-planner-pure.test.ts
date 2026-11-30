import { describe, expect, it } from 'vitest'
import { dayOfWord, draftDay, plannerDraftFromQuestion } from './assistant-planner-pure'

// Wednesday 25 November 2026 (the eval's clock), and the Sunday after it.
const WED = new Date(2026, 10, 25, 15, 0).getTime()
const SUN = new Date(2026, 10, 29, 15, 0).getTime()
const draft = (q: string, now = WED) => plannerDraftFromQuestion(q, now)

describe('plannerDraftFromQuestion: the title is the user\'s words', () => {
  it('takes the request off the front', () => {
    expect(draft('Add to my week: review the Q3 budget')).toEqual({ title: 'Review the Q3 budget', day: null })
    expect(draft("Add a task to this week's plan to call Ana")).toEqual({ title: 'Call Ana', day: null })
    expect(draft('Please add to the planner: renew the domain.')).toEqual({ title: 'Renew the domain', day: null })
    expect(draft('Can you put on my weekly plan "prepare the demo"?')).toEqual({ title: 'Prepare the demo', day: null })
  })

  it('takes the plan off the end, with a day after it', () => {
    expect(draft('Add review the PR to my week')).toEqual({ title: 'Review the PR', day: null })
    expect(draft('Add review the PR to my plan for this week on Friday.')).toEqual({ title: 'Review the PR', day: 'fri' })
    expect(draft('Schedule the budget review for Thursday')).toEqual({ title: 'The budget review', day: 'thu' })
  })

  it('reads the day named in the request or at the end of the title', () => {
    // The eval's questions, as main reads them.
    expect(draft('Add a task to my week for Thursday: review the Q3 budget.')).toEqual({ title: 'Review the Q3 budget', day: 'thu' })
    expect(draft('Adiciona ao meu plano desta semana: rever o orçamento na sexta.')).toEqual({ title: 'Rever o orçamento', day: 'fri' })
    expect(draft('Add to my week: call Ana tomorrow')).toEqual({ title: 'Call Ana', day: 'thu' })
    expect(draft('Add to my week: call Ana today')).toEqual({ title: 'Call Ana', day: 'wed' })
  })

  it('reads Portuguese requests', () => {
    expect(draft('Acrescenta ao planeador: preparar a demo')).toEqual({ title: 'Preparar a demo', day: null })
    expect(draft('Põe rever o contrato no meu plano desta semana, na segunda-feira')).toEqual({ title: 'Rever o contrato', day: 'mon' })
    expect(draft('Agenda a reunião com a Ana para quinta')).toEqual({ title: 'A reunião com a Ana', day: 'thu' })
    expect(draft('Podes adicionar uma tarefa ao plano da semana para ligar ao contabilista amanhã?')).toEqual({ title: 'Ligar ao contabilista', day: 'thu' })
  })

  it('keeps the whole question when no pattern fits, or nothing is left', () => {
    expect(draft('Review the budget')).toEqual({ title: 'Review the budget', day: null })
    expect(draft('add to my week')).toEqual({ title: 'Add to my week', day: null })
    // A day word with no request around it is not read: the question is the title.
    expect(draft('call Ana on Friday')).toEqual({ title: 'Call Ana on Friday', day: null })
  })

  it('never takes "next" as this week', () => {
    expect(draft('Add to my week: call Ana next Monday')).toEqual({ title: 'Call Ana next Monday', day: null })
  })
})

describe('dayOfWord and draftDay', () => {
  it('reads weekdays and today and tomorrow on the clock', () => {
    expect(dayOfWord('Monday', WED)).toBe('mon')
    expect(dayOfWord('sexta-feira', WED)).toBe('fri')
    expect(dayOfWord('sábado', WED)).toBe('sat')
    expect(dayOfWord('hoje', WED)).toBe('wed')
    expect(dayOfWord('amanhã', WED)).toBe('thu')
    expect(dayOfWord('today', SUN)).toBe('sun')
  })

  it('puts tomorrow on a Sunday in the backlog: it is next week', () => {
    expect(dayOfWord('tomorrow', SUN)).toBe('unscheduled')
    expect(draft('Add to my week: call Ana tomorrow', SUN)).toEqual({ title: 'Call Ana', day: 'unscheduled' })
  })

  it("lets the user's day win over the model's, and falls back to the backlog", () => {
    expect(draftDay({ title: 'x', day: 'mon' }, 'fri')).toBe('mon')
    expect(draftDay({ title: 'x', day: null }, 'fri')).toBe('fri')
    expect(draftDay({ title: 'x', day: null }, undefined)).toBe('unscheduled')
  })
})
