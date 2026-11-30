// The Planner step of Argos's proposals (labs, docs/ASSISTANT_PLAN.md phase 5, step 3): what
// a "add to this week's plan" card starts from. Pure, so it is tested without electron or
// the disk; index.ts saves through the Planner's own paths.
//
// As with a todo (assistant-todo-pure.ts), the title of the task is the user's, never the
// model's (rule 2): the question the user typed, with a fixed pattern taken off it ("add to
// my week:", "adiciona ao plano desta semana") and a fixed day word off the end ("on
// Thursday", "na sexta", "tomorrow"), or the whole question when no pattern fits. The user
// sees it in an editable field on the card. The model picks only a day from an enum, and a
// day the user named wins over it.

import { END, QUOTED, capitalised, clipTitle, oneLine, trimTail, withoutCourtesy } from './assistant-todo-pure'
import { cleanPlannerTitle, plannerDayChoice, type PlannerDayChoice } from '../shared/assistant-planner'

/** A day the user may name: a weekday (en, pt), or today and tomorrow. */
const DAY_WORD =
  '(monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tonight|tomorrow|' +
  'segunda(?:-feira)?|ter[çc]a(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|s[áa]bado|domingo|hoje|amanh[ãa])'
/** What may stand before it: "on", "for", "this", "na", "para a", "nesta". Never "next": that is another week. */
const DAY_LEAD = '(?:(?:on|for|this|by|na|no|para(?:\\s+[ao])?|à|nesta|neste|esta|este)\\s+)?'
/** Not right after "next" or "próxima": that day is in another week. */
const NOT_NEXT = '(?<!(?:^|\\s)(?:next|pr[óo]xim[ao]))'

/** This week's plan, as a user names it: "my week", "this week's plan", "the planner". */
const EN_PLAN =
  "(?:my\\s+|this\\s+|the\\s+)?(?:week(?:'s|s)?(?:\\s+plan)?|weekly\\s+plan|plan|planner)(?:\\s+for\\s+(?:this|the)\\s+week)?"
/** "o meu plano desta semana", "o planeador", "a minha semana". */
const PT_PLAN = '(?:(?:o|a)\\s+)?(?:meu\\s+|minha\\s+)?(?:plano(?:\\s+(?:desta|da|para\\s+esta)\\s+semana|\\s+semanal)?|planeador|semana)'

const EN_VERB = '(?:add|put|schedule|plan|pencil\\s+in|slot\\s+in|block(?:\\s+out)?)'
const PT_VERB =
  '(?:adiciona|acrescenta|põe|poe|mete|agenda|marca|planeia|regista|coloca|adicionar|acrescentar|pôr|por|meter|agendar|marcar|planear|registar|colocar)'
const EN_INTO = '(?:to|on|in|into|onto)'
const PT_INTO = '(?:ao|no|na|à|para\\s+o|para\\s+a)'
const A_TASK_EN = '(?:(?:a|an|another|one|new)\\s+)*(?:(?:task|item|entry)s?\\s+)?'
const A_TASK_PT = '(?:(?:uma?|outra|outro|nova|novo)\\s+)*(?:(?:tarefa|item|coisa)s?\\s+)?'

/** "Add a task to my week on Friday: X", "add to this week's plan X". The day, if any, in group 1. */
const EN_PREFIX = new RegExp(
  `^${EN_VERB}\\s+${A_TASK_EN}${EN_INTO}\\s+${EN_PLAN}${END}(?:\\s+${DAY_LEAD}${DAY_WORD}${END})?(?:\\s*(?:to|for|about|called|saying)${END}|\\s*[:,\\-])?\\s*`,
  'iu'
)
/** "Adiciona ao meu plano desta semana, na sexta: X". */
const PT_PREFIX = new RegExp(
  `^${PT_VERB}(?:-me)?\\s+${A_TASK_PT}${PT_INTO}\\s+${PT_PLAN}${END}(?:\\s*,?\\s+${DAY_LEAD}${DAY_WORD}${END})?(?:\\s*(?:para|de|a\\s+dizer|sobre)${END}|\\s*[:,\\-])?\\s*`,
  'iu'
)
/** "Add X to my week (on Thursday)": the title in the middle, the plan at the end. */
const EN_AROUND = new RegExp(`^${EN_VERB}\\s+(.+?)\\s+${EN_INTO}\\s+${EN_PLAN}${END}(?:\\s+${DAY_LEAD}${DAY_WORD})?\\s*$`, 'iu')
const PT_AROUND = new RegExp(`^${PT_VERB}\\s+(.+?)\\s+${PT_INTO}\\s+${PT_PLAN}${END}(?:\\s*,?\\s+${DAY_LEAD}${DAY_WORD})?\\s*$`, 'iu')
/** "Schedule X for Thursday", "agenda X para sexta": only with a day at the end. */
const EN_SCHEDULE = new RegExp(`^(?:schedule|plan|pencil\\s+in)\\s+(.+?)${NOT_NEXT}\\s+${DAY_LEAD}${DAY_WORD}\\s*$`, 'iu')
const PT_SCHEDULE = new RegExp(`^(?:agenda|planeia|marca|agendar|planear|marcar)\\s+(.+?)${NOT_NEXT}\\s+${DAY_LEAD}${DAY_WORD}\\s*$`, 'iu')
/** A day word at the end of the title: the user's own day, taken off it. */
const DAY_TAIL = new RegExp(`${NOT_NEXT}\\s*,?\\s+${DAY_LEAD}${DAY_WORD}$`, 'iu')

const WEEKDAY: Record<string, number> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
  segunda: 0,
  terça: 1,
  terca: 1,
  quarta: 2,
  quinta: 3,
  sexta: 4,
  sábado: 5,
  sabado: 5,
  domingo: 6
}
const TODAY = new Set(['today', 'tonight', 'hoje'])
const TOMORROW = new Set(['tomorrow', 'amanhã', 'amanha'])

/** The Planner's index of the local day `now` falls on (0 = Monday). */
const weekdayOf = (now: number): number => (new Date(now).getDay() + 6) % 7

/**
 * A day word as a choice of this week. Today and tomorrow are read on the clock; tomorrow
 * on a Sunday is next week's, which this card does not reach, so it is the backlog.
 */
export function dayOfWord(word: string, now: number): PlannerDayChoice | null {
  const w = word.toLowerCase().replace(/-feira$/, '')
  if (w in WEEKDAY) return plannerDayChoice(WEEKDAY[w])
  if (TODAY.has(w)) return plannerDayChoice(weekdayOf(now))
  if (TOMORROW.has(w)) {
    const next = weekdayOf(now) + 1
    return next <= 6 ? plannerDayChoice(next) : 'unscheduled'
  }
  return null
}

export interface PlannerDraft {
  title: string
  /** The day the user named, taken off the title; null when they named none. */
  day: PlannerDayChoice | null
}

/**
 * What the add card starts from: the user's question with the request taken off it. Only
 * fixed patterns: no model reads it. When none fits, the whole question (one line, within
 * the title limit). Never empty for a question that is not.
 */
export function plannerDraftFromQuestion(question: string, now: number): PlannerDraft {
  const whole = clipTitle(trimTail(oneLine(question)))
  const rest = withoutCourtesy(whole)
  let title: string | null = null
  let word: string | undefined
  const prefix = EN_PREFIX.exec(rest) ?? PT_PREFIX.exec(rest)
  if (prefix) {
    title = rest.slice(prefix[0].length)
    word = prefix[1]
  } else {
    const around = EN_AROUND.exec(rest) ?? PT_AROUND.exec(rest) ?? EN_SCHEDULE.exec(rest) ?? PT_SCHEDULE.exec(rest)
    if (around) {
      title = around[1]
      word = around[2]
    }
  }
  if (title === null) return { title: capitalised(whole), day: null }
  title = trimTail(title.trim())
  if (!word) {
    const tail = DAY_TAIL.exec(title)
    if (tail) {
      word = tail[1]
      title = trimTail(title.slice(0, tail.index))
    }
  }
  const quoted = QUOTED.exec(title)
  if (quoted) title = quoted[1].trim()
  // Nothing left but the request ("add to my week"): the whole question is still the user's.
  if (!cleanPlannerTitle(title)) return { title: capitalised(whole), day: null }
  return { title: capitalised(title), day: word ? dayOfWord(word, now) : null }
}

/** The day the card starts on: the user's own day word, else the model's enum, else the backlog. */
export function draftDay(draft: PlannerDraft, modelDay: PlannerDayChoice | undefined): PlannerDayChoice {
  return draft.day ?? modelDay ?? 'unscheduled'
}
