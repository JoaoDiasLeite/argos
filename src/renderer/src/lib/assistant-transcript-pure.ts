import type { OrbCaption } from './assistant-orb-pure'

// The conversation as the assistant view lists it: the finished exchanges, then a tail for
// what is not one of them yet. Which tail, and whether Argos's own line (a note, a notice,
// what an intervention waits on) shows under the list, is decided here so the view stays
// layout only.

/** What follows the finished exchanges:
 *  'flight' a question on its way or its answer streaming in;
 *  'cut'    an answer stopped half way: on screen, but not kept as an exchange;
 *  'error'  a question that got no answer;
 *  'none'   nothing: the last exchange, if any, is the end of the list. */
export type TranscriptTail = 'flight' | 'cut' | 'error' | 'none'

interface TalkLike {
  phase: 'idle' | 'asking' | 'answering' | 'done' | 'error'
  text: string
  turns: readonly { role: 'user' | 'assistant'; text: string }[]
}

export function transcriptTail(talk: TalkLike): TranscriptTail {
  if (talk.phase === 'asking' || talk.phase === 'answering') return 'flight'
  if (talk.phase === 'error') return 'error'
  if (talk.phase !== 'done' || !talk.text) return 'none'
  const last = talk.turns[talk.turns.length - 1]
  return last?.role === 'assistant' && last.text === talk.text ? 'none' : 'cut'
}

/** How far from its end a list may sit and still count as "at the end", in px. */
export const AT_END_SLACK_PX = 40

/**
 * Whether a scroll box is at its end (within a little): the one the conversation keeps
 * following when its size changes. A user who scrolled up to read is further than that.
 */
export function wasAtEnd(box: { scrollTop: number; clientHeight: number; scrollHeight: number }, slack = AT_END_SLACK_PX): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= slack
}

/**
 * Whether the orb's own line shows under the list. The conversation's captions never do:
 * the list already holds them. A resting line ("no intervention runs") shows only while
 * the list is empty, so it does not trail every answer; anything Argos says or waits on
 * (a note, a notice, a command, an approval) always shows.
 */
export function showsOwnLine(caption: OrbCaption, tail: TranscriptTail, turns: number): boolean {
  if (tail === 'flight') return false
  if (caption.kind === 'answer' || caption.kind === 'asking' || caption.kind === 'talk-error') return false
  const resting = caption.kind === 'none' || (caption.kind === 'ready' && !caption.text)
  return resting ? turns === 0 && tail === 'none' : true
}
