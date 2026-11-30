// The Companion step of Argos's proposals (labs, docs/ASSISTANT_PLAN.md phase 5, step 2):
// what a todo card starts from, and what its click saves. Pure, so it is tested without
// electron or the disk; index.ts saves through the Companion's own paths.
//
// The title of a todo Argos proposes is the user's, never the model's (rule 2): it is the
// question the user typed, with a fixed pattern taken off the front ("add a todo to",
// "adiciona uma tarefa para") and a fixed date word off the end ("tomorrow", "amanhã"), or
// the whole question when no pattern fits. The user sees it in an editable field on the
// card and may change it before the click. The model picks only an enum: when it is due,
// or when to remind. Every date is worked out here, at the click, from the clock.

import { remindersForWhen } from './companion-nlu-pure'
import type { CompanionTodo } from './companion-types'
import { TODO_TITLE_MAX, cleanTodoTitle, type TodoDueChoice, type TodoRemindOffset } from '../shared/assistant-todo'

const L = '\\p{L}'
/** Not followed by a letter: \b knows no "õ" or "ã". */
export const END = `(?![${L}])`

/** Greetings and courtesy in front of the request: "Argos,", "please", "can you", "podes". */
const COURTESY = new RegExp(
  `^(?:(?:hey|hi|ok|okay|olá|ola|ei)${END}[\\s,!]*)?(?:argos${END}[\\s,:!]*)?(?:(?:please|pls|por\\s+favor)${END}[\\s,]*)?` +
    `(?:(?:can|could|would|will)\\s+you|(?:tu\\s+)?(?:podes|podias|consegues|querias))${END}\\s*(?:(?:please|por\\s+favor)${END}[\\s,]*)?`,
  'iu'
)
const COURTESY_ALONE = new RegExp(`^(?:(?:hey|hi|ok|okay|olá|ola|ei)${END}[\\s,!]*)?(?:argos${END}[\\s,:!]*)?(?:(?:please|pls|por\\s+favor)${END}[\\s,]*)?`, 'iu')

/** "Add a todo to X", "create a new task: X", "remind me to X". */
const EN_PREFIX = new RegExp(
  `^(?:(?:add|create|make|put|set\\s+up|note|write\\s+down|jot\\s+down)\\s+(?:(?:a|an|another|one|new|me|the)\\s+)*(?:todo|to-do|task|reminder|item)s?${END}` +
    `(?:\\s*(?:to|for|about|that\\s+says|saying|called|named|reading)${END}|\\s*[:,\\-])?` +
    `|(?:add|put|write)\\s+(?:this\\s+|it\\s+)?(?:to|on|in|onto)\\s+(?:my\\s+|the\\s+)?(?:todos?|to-dos?|todo\\s+list|to-do\\s+list|list|tasks)${END}\\s*[:,\\-]?` +
    `|remind\\s+me\\s+(?:to|about)${END}` +
    `|(?:i\\s+)?(?:need|want)\\s+(?:you\\s+)?to\\s+add\\s+(?:a\\s+)?(?:todo|to-do|task)${END}(?:\\s*(?:to|for|about)${END}|\\s*[:,\\-])?)\\s*`,
  'iu'
)
/** "Adiciona uma tarefa para X", "cria um lembrete: X", "lembra-me de X". */
const PT_PREFIX = new RegExp(
  `^(?:(?:adiciona|acrescenta|cria|põe|poe|mete|regista|anota|adicionar|acrescentar|criar|pôr|por)(?:-me)?\\s+(?:(?:uma?|outra|outro|nova|novo)\\s+)*` +
    `(?:tarefa|to-?do|lembrete|item)s?${END}(?:\\s*(?:para|de|a\\s+dizer|sobre|que\\s+diz|chamada|chamado)${END}|\\s*[:,\\-])?` +
    `|(?:adiciona|acrescenta|põe|poe|mete)\\s+(?:isto\\s+)?(?:[àa]s?|nas?|aos?)\\s+(?:minhas?\\s+)?(?:tarefas|lista(?:\\s+de\\s+tarefas)?|to-?dos)${END}\\s*[:,\\-]?` +
    `|lembra-me\\s+(?:de|que)${END})\\s*`,
  'iu'
)
/** The end of a "title in the middle" request: nothing more, or a date word kept for DUE_WORD. */
const AROUND_END = `${END}(?:\\s+((?:for\\s+|by\\s+|para\\s+|até\\s+)?(?:today|tonight|tomorrow|hoje|amanhã|amanha)))?\\s*$`
/** "Add X to my todos", "põe X na minha lista": the title in the middle, the list at the very end. */
const EN_AROUND = new RegExp(`^(?:add|put|write)\\s+(.+?)\\s+(?:to|on|in|onto)\\s+(?:my\\s+|the\\s+)?(?:todos?|to-dos?|todo\\s+list|to-do\\s+list|list|tasks)${AROUND_END}`, 'iu')
const PT_AROUND = new RegExp(
  `^(?:adiciona|acrescenta|põe|poe|mete|regista|anota)\\s+(.+?)\\s+(?:[àa]s?|nas?|aos?)\\s+(?:minhas?\\s+)?(?:tarefas|lista(?:\\s+de\\s+tarefas)?|to-?dos)${AROUND_END}`,
  'iu'
)

/** A date word at the end: the user's own due, if the title ends with it. */
const DUE_WORD = new RegExp(`\\s+(?:(?:for|by|para|até)\\s+)?(today|tonight|tomorrow|hoje|amanhã|amanha)$`, 'iu')
const DUE_OF: Record<string, TodoDueChoice> = { today: 'today', tonight: 'today', hoje: 'today', tomorrow: 'tomorrow', amanhã: 'tomorrow', amanha: 'tomorrow' }

/** Punctuation and courtesy the title does not keep at its end. */
const TAIL = new RegExp(`(?:[\\s,;:.!?…]+|\\s*,?\\s*(?:please|pls|por\\s+favor|obrigad[oa]|thanks|thank\\s+you)${END})+$`, 'iu')
/** Quotes around the whole title. */
export const QUOTED = /^["“”'‘’«](.+)["“”'‘’»]$/u

export const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
export const trimTail = (s: string): string => {
  for (;;) {
    const next = s.replace(TAIL, '')
    if (next === s) return s
    s = next
  }
}
/** Cut at a whole character (no half of a surrogate pair). */
export const clipTitle = (s: string): string => (s.length <= TODO_TITLE_MAX ? s : Array.from(s.slice(0, TODO_TITLE_MAX)).slice(0, -1).join('').trim())
export const capitalised = (s: string): string => (s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s)

/** The question without the greeting and courtesy in front of the request. */
export function withoutCourtesy(whole: string): string {
  const rest = whole.replace(COURTESY, '')
  return rest === whole ? whole.replace(COURTESY_ALONE, '') : rest
}

export interface TodoDraft {
  title: string
  /** The date word the title ended with, taken off it; null when it had none. */
  due: TodoDueChoice | null
}

/**
 * What the add card starts from: the user's question with the request taken off it. Only
 * fixed patterns: no model reads it. When none fits, the whole question (one line, at most
 * TODO_TITLE_MAX characters). Never empty for a question that is not.
 */
export function todoDraftFromQuestion(question: string): TodoDraft {
  const whole = clipTitle(trimTail(oneLine(question)))
  const rest = withoutCourtesy(whole)
  let title: string | null = null
  // A leading request first ("add a todo to send X to the list"), then the list at the end.
  const cut = rest.replace(EN_PREFIX, '').replace(PT_PREFIX, '')
  if (cut !== rest) title = cut
  else {
    const around = EN_AROUND.exec(rest) ?? PT_AROUND.exec(rest)
    if (around) title = around[2] ? `${around[1]} ${around[2]}` : around[1]
  }
  if (title === null) return { title: capitalised(whole), due: null }
  title = trimTail(title.trim())
  let due: TodoDueChoice | null = null
  const word = DUE_WORD.exec(title)
  if (word) {
    due = DUE_OF[word[1].toLowerCase()] ?? null
    title = trimTail(title.slice(0, word.index))
  }
  const quoted = QUOTED.exec(title)
  if (quoted) title = quoted[1].trim()
  // Nothing left but the request ("add a todo"): the whole question is still the user's.
  if (!cleanTodoTitle(title)) return { title: capitalised(whole), due: null }
  return { title: capitalised(title), due }
}

/** The due the card starts on: the user's own date word, else the model's enum, else none. */
export function draftDue(draft: TodoDraft, modelDue: TodoDueChoice | undefined): TodoDueChoice {
  return draft.due ?? modelDue ?? 'none'
}

export interface TodoClock {
  now: number
  /** The Companion's prefs: the hour a day's reminder goes off, and the lead before a timed one. */
  morningHour: number
  leadMinutes: number
}

const startOfDay = (at: number, plusDays = 0, hour = 0): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plusDays, hour).getTime()
}

/** A due choice as the Companion stores a day: midnight of that day, day precision. */
export function dueFor(choice: TodoDueChoice, now: number): { at: number; precision: 'day' } | null {
  if (choice === 'today') return { at: startOfDay(now), precision: 'day' }
  if (choice === 'tomorrow') return { at: startOfDay(now, 1), precision: 'day' }
  return null
}

/** The new todo a confirmed add card saves: the user's title, the due they kept, its reminder by the Companion's rule. */
export function todoFromAdd(add: { title: string; due: TodoDueChoice }, clock: TodoClock, id: string): CompanionTodo | null {
  const title = cleanTodoTitle(add.title)
  if (!title) return null
  const when = dueFor(add.due, clock.now)
  return {
    id,
    title,
    dueAt: when?.at ?? null,
    ...(when ? { duePrecision: when.precision } : {}),
    // A day reminds at the morning hour, if that is still to come: the Companion's own rule.
    remindAt: remindersForWhen(when, false, { now: clock.now, leadMinutes: clock.leadMinutes, morningHour: clock.morningHour }),
    done: false,
    createdAt: clock.now,
    source: 'argos'
  }
}

/** When a remind card's reminder goes off, from the click. */
export function remindAtFor(offset: TodoRemindOffset, clock: Pick<TodoClock, 'now' | 'morningHour'>): number {
  switch (offset) {
    case 'in_1h':
      return clock.now + 60 * 60_000
    case 'in_3h':
      return clock.now + 3 * 60 * 60_000
    case 'tomorrow_morning':
      // A wall-clock hour, right across a clock change.
      return startOfDay(clock.now, 1, clock.morningHour)
  }
}

/** The todo with one more reminder, as the Companion's own "add a reminder" makes it; null for one done. */
export function withReminder(todo: CompanionTodo, at: number): CompanionTodo | null {
  if (todo.done) return null
  if (todo.remindAt.includes(at)) return todo
  return { ...todo, remindAt: [...todo.remindAt, at].sort((a, b) => a - b) }
}
