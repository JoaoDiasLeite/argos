/**
 * Turns the raw text of a failed SSH connection (Node's socket errors and ssh2's own
 * messages) into a sentence and a next step. The raw text is kept as a detail, so nothing
 * the library said is lost; an error that is not recognised is returned as it came.
 *
 * Pure: the caller hands in its translate function, so this holds no electron and no i18n.
 */

export type SshErrorKind =
  | 'refused'
  | 'hostNotFound'
  | 'timeout'
  | 'unreachable'
  | 'reset'
  | 'authFailed'
  | 'badKey'
  | 'noAlgorithm'

// Order matters: the first rule that matches wins. "Handshake failed: no matching ..."
// would otherwise read as a plain handshake problem, and an "authentication" message that
// mentions a key must not be taken for a key that cannot be read.
const RULES: readonly { kind: SshErrorKind; re: RegExp }[] = [
  { kind: 'noAlgorithm', re: /no matching (key exchange|host key|cipher|mac|.*algorithm)|handshake failed/i },
  { kind: 'badKey', re: /cannot parse privatekey|unsupported key format|bad passphrase|malformed .*private key|no passphrase given/i },
  { kind: 'authFailed', re: /all configured authentication methods failed|authentication failed|permission denied/i },
  { kind: 'refused', re: /ECONNREFUSED|connection refused/i },
  { kind: 'hostNotFound', re: /ENOTFOUND|EAI_AGAIN|getaddrinfo/i },
  { kind: 'unreachable', re: /EHOSTUNREACH|ENETUNREACH|ENETDOWN|no route to host/i },
  { kind: 'timeout', re: /ETIMEDOUT|timed out while waiting for handshake|connect timeout|connection timed out/i },
  { kind: 'reset', re: /ECONNRESET|EPIPE|connection lost before handshake|connection reset/i }
]

/** Which common failure this error is, or null when it is not one of them. */
export function classifySshError(raw: string): SshErrorKind | null {
  for (const rule of RULES) if (rule.re.test(raw)) return rule.kind
  return null
}

/** The message keys `explainSshError` asks its translate function for. */
export type SshErrorKey =
  | 'main.ssh.err.refused'
  | 'main.ssh.err.hostNotFound'
  | 'main.ssh.err.timeout'
  | 'main.ssh.err.unreachable'
  | 'main.ssh.err.reset'
  | 'main.ssh.err.authFailed'
  | 'main.ssh.err.badKey'
  | 'main.ssh.err.noAlgorithm'
  | 'main.ssh.err.withDetails'

export function sshErrorKey(kind: SshErrorKind): SshErrorKey {
  return `main.ssh.err.${kind}`
}

/**
 * `raw` as a sentence with what to do about it, followed by the original text. Anything not
 * recognised comes back unchanged. Apply it once per error: its own output still contains
 * the original text and would be explained a second time.
 */
export function explainSshError(
  raw: string,
  translate: (key: SshErrorKey, params?: Record<string, string>) => string
): string {
  const kind = classifySshError(raw)
  if (!kind) return raw
  return translate('main.ssh.err.withDetails', { explanation: translate(sshErrorKey(kind)), raw })
}
