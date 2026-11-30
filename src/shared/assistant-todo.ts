// What a todo card of Argos, the assistant (labs), may hold, shared by main (which checks
// it) and the card (which edits it). The model never writes any of this: it picks one of
// the enums below, and the title comes from the user's own words (main), then from the
// user's own edit on the card.

/** When a todo Argos proposes is due: a day, or no date. Resolved to a time by main at the click. */
export const TODO_DUE_CHOICES = ['none', 'today', 'tomorrow'] as const
export type TodoDueChoice = (typeof TODO_DUE_CHOICES)[number]

/** When a reminder Argos proposes goes off, from the click. Resolved by main at the click. */
export const TODO_REMIND_OFFSETS = ['in_1h', 'in_3h', 'tomorrow_morning'] as const
export type TodoRemindOffset = (typeof TODO_REMIND_OFFSETS)[number]

/** The longest title the Companion's own title field takes (CompanionView, maxLength). */
export const TODO_TITLE_MAX = 500

/**
 * A title as it may be saved: one line, spaces collapsed, trimmed, not empty, at most
 * TODO_TITLE_MAX characters. Null for anything else (too long is refused, not cut: the card
 * holds the user's words, and a cut they did not see is not theirs).
 */
export function cleanTodoTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // Control characters and line breaks (a pasted tab, a newline, and the line separators
  // \s matches) become one space: a title is one line.
  const title = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!title || title.length > TODO_TITLE_MAX) return null
  return title
}

export const isTodoDueChoice = (v: unknown): v is TodoDueChoice => typeof v === 'string' && (TODO_DUE_CHOICES as readonly string[]).includes(v)
export const isTodoRemindOffset = (v: unknown): v is TodoRemindOffset =>
  typeof v === 'string' && (TODO_REMIND_OFFSETS as readonly string[]).includes(v)
