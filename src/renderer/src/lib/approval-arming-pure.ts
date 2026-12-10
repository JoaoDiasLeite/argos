/**
 * The one rule for answering "allow" on any approval surface (modal, plan sheet, activity
 * column, toast): the request must have been on screen for `ms`, and a key that is merely
 * being held down (`repeat`) never counts. Clicks and keys go through the same check.
 * Refusing is never gated by any of this.
 */
export const ARM_DELAY_MS = 400

/** Whether a request shown at `shownAt` (epoch ms) is armed at `now`. */
export function isArmed(shownAt: number, now: number, ms: number = ARM_DELAY_MS): boolean {
  return now - shownAt >= ms
}

/** Whether an "allow" input is accepted: armed, and not an auto-repeated key event. */
export function allowAccepted(
  input: { repeat?: boolean },
  shownAt: number,
  now: number,
  ms: number = ARM_DELAY_MS
): boolean {
  return !input.repeat && isArmed(shownAt, now, ms)
}
