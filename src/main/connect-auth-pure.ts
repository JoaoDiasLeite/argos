/** ssh2's parse error for an encrypted private key opened without a passphrase (OpenSSH,
 *  old-style OpenSSH and PPK all say "…, but no passphrase given"). */
export function keyNeedsPassphrase(parseError: string | undefined): boolean {
  return !!parseError && /no passphrase given/i.test(parseError)
}
