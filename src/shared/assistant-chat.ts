// What a "start a chat" card of Argos, the assistant (labs), may hold, shared by main (which
// checks it) and the card (which edits it). The model never writes any of this: it picks a
// project by its position, and the first prompt comes from the user's own words (main),
// then from the user's own edit on the card. Nothing reaches a CLI before the click.

/** The longest first prompt a card takes. Far above a question's own limit, so the prompt
 *  drawn from a question is always shown whole; an edit past it is refused, not cut. */
export const CHAT_PROMPT_MAX = 4000

/**
 * A first prompt as it may be handed to a new chat: line breaks kept (as Home's start box
 * keeps them), every other control character dropped (an escape typed into a CLI would be
 * a keystroke, not text), trimmed, not empty, at most CHAT_PROMPT_MAX characters. Null for
 * anything else.
 */
export function cleanChatPrompt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const prompt = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
  if (!prompt || prompt.length > CHAT_PROMPT_MAX) return null
  return prompt
}
