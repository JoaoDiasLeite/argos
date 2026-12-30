/**
 * Why a chat needs the user. Shared by main, which reads it off a CLI's terminal, and the
 * renderer, which also gets it from Claude Code's own session registry.
 */
export type WaitReason =
  /** It wants a yes or a no before it goes on. */
  | 'permission'
  | 'question'
  /** It waits for the user to sign in. */
  | 'signin'
  /** Its turn ended on an error. */
  | 'error'
  /** It waits, and does not say for what. */
  | 'input'

/** The words for each reason: a key per reason, so a missing one fails the build. */
export const WAIT_REASON_KEY = {
  permission: 'common.wait.permission',
  question: 'common.wait.question',
  signin: 'common.wait.signin',
  error: 'common.wait.error',
  input: 'common.wait.input'
} as const satisfies Record<WaitReason, string>
