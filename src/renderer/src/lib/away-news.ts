// What a chat did while you were not looking at its window: how many answers came, and whether
// the CLI is waiting on you. Read from the pty's run state, the one signal every CLI gives: a
// terminal has no messages to count, but each turn ends with the CLI going quiet.

export interface AwayNews {
  /** The window does not have the focus. */
  away: boolean
  /** Turns that ended while it did not. Kept after coming back, until they are seen. */
  answers: number
  waiting: boolean
}

export type AwayEvent =
  | { type: 'leave' }
  | { type: 'return' }
  /** The CLI went quiet after working. */
  | { type: 'idle' }
  | { type: 'waiting'; waiting: boolean }
  /** The notice was clicked, or the user typed: it has done its job. */
  | { type: 'seen' }

export function awayNews(s: AwayNews, e: AwayEvent): AwayNews {
  switch (e.type) {
    case 'leave':
      return { ...s, away: true }
    case 'return':
      return { ...s, away: false }
    case 'idle':
      return s.away ? { ...s, answers: s.answers + 1 } : s
    case 'waiting':
      // Answered from somewhere else (an approval in the main window) takes the mark back.
      if (!e.waiting) return s.waiting ? { ...s, waiting: false } : s
      return s.away ? { ...s, waiting: true } : s
    case 'seen':
      return s.answers || s.waiting ? { ...s, answers: 0, waiting: false } : s
  }
}
