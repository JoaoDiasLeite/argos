/**
 * Whether `codex login status` says there is a login. Signed in, it exits 0 with "Logged in
 * using …"; signed out, it exits 1 with "Not logged in", so the words alone are not enough.
 */
export function codexLoggedIn(code: number, output: string): boolean {
  return code === 0 && /^\s*logged in\b/im.test(output)
}
