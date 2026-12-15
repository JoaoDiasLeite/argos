/**
 * The "Generate a key" form of the SSH keys sheet: whether it may be sent, and what goes to
 * main. The passphrase is optional; once one is typed, its confirmation has to match.
 */

/** As main's limit for a new key's passphrase (ssh-keys.ts). */
export const MAX_KEY_PASSPHRASE = 1024

export type KeyGenProblem = 'noName' | 'mismatch' | 'tooLong'

/** Why the form cannot be sent yet, or null. A passphrase is taken exactly as typed: spaces
 *  count, and an empty one means no passphrase (the confirmation is then ignored). */
export function keyGenProblem(form: { name: string; passphrase: string; confirm: string }): KeyGenProblem | null {
  if (!form.name.trim()) return 'noName'
  if (form.passphrase === '') return null
  if (form.passphrase.length > MAX_KEY_PASSPHRASE) return 'tooLong'
  return form.passphrase === form.confirm ? null : 'mismatch'
}

/** The passphrase to send: undefined for none, so main keeps today's unencrypted key. */
export function passphraseToSend(passphrase: string): string | undefined {
  return passphrase === '' ? undefined : passphrase
}
