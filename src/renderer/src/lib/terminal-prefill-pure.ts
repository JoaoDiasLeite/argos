/**
 * Whether a remote terminal types its `prefill` (an intervention's command, for the operator
 * to review and send) now. Main already refused a command that is not safe to type; this is
 * the terminal's own second look, so a caller that forgets the first never sends anything.
 */

/** C0 and C1 controls, DEL and the line separators: anything that could act or break a line. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** As main's limit for the same text: past it the operator copies the command instead. */
export const PREFILL_MAX = 1000

/**
 * The text to type, or null to type nothing. Typed at most once per terminal (`done`), only
 * once the shell has painted something (not on the loader's backstop, when nothing showed),
 * never while the shell sits at a password prompt (the text would become the password), and
 * never with a control character in it. Never with Enter: the caller writes it as it is.
 */
export function prefillToType(
  text: string | undefined,
  state: { done: boolean; byBackstop: boolean; atSecretPrompt: boolean }
): string | null {
  if (state.done || state.byBackstop || state.atSecretPrompt) return null
  if (!text || !text.trim() || text.length > PREFILL_MAX || UNSAFE.test(text)) return null
  return text
}
