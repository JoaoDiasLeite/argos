export type SshAuthType = 'password' | 'key' | 'agent'

export interface SshHost {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: SshAuthType
  password?: string
  privateKeyPath?: string
  passphrase?: string
  remotePath?: string
  claudePath?: string
  /**
   * Another saved host this one is reached through (a gateway, `ssh -J`). Absent or `''`:
   * direct; an id: that host. One hop only. See ssh-jump-pure.ts.
   */
  jumpHostId?: string
}

/**
 * Every secret a saved host can hold, listed once. Whatever strips secrets (the renderer's
 * view of a host, a profile export) works from this list or from PUBLIC_HOST_FIELDS, never
 * by naming fields one by one, so a secret added later cannot slip through a place that
 * was not updated.
 */
export const SECRET_FIELDS = ['password', 'passphrase'] as const
export type SecretField = (typeof SECRET_FIELDS)[number]

/** The fields of a host the renderer may see. An allowlist: a field not named here never
 *  leaves the main process. */
export const PUBLIC_HOST_FIELDS = [
  'id',
  'name',
  'host',
  'port',
  'username',
  'authType',
  'privateKeyPath',
  'remotePath',
  'claudePath',
  'jumpHostId'
] as const
export type PublicHostField = (typeof PUBLIC_HOST_FIELDS)[number]

// Every SshHost key must be either public or secret: a field added to SshHost without being
// classified here fails the typecheck, instead of leaking or silently vanishing.
type Unclassified = Exclude<keyof SshHost, PublicHostField | SecretField>
const everyHostFieldClassified: [Unclassified] extends [never] ? true : Unclassified = true
void everyHostFieldClassified

export interface HostSecretFlags {
  hasPassword: boolean
  hasPassphrase: boolean
}

/** Host with secrets stripped, safe to hand to the renderer. */
export type SshHostPublic = Pick<SshHost, PublicHostField> &
  HostSecretFlags & {
    /** The gateway's name and id, for the "via" hint; or that the one it names is unusable. */
    jumpHostName?: string
    jumpViaId?: string
    jumpMissing?: boolean
  }

/** A host as the renderer sees it: the allowlisted fields plus whether each secret exists. */
export function toPublicHost(h: SshHost): SshHostPublic {
  const out: Partial<Record<PublicHostField, unknown>> = {}
  for (const k of PUBLIC_HOST_FIELDS) {
    if (h[k] !== undefined) out[k] = h[k]
  }
  return {
    ...(out as Pick<SshHost, PublicHostField>),
    hasPassword: !!h.password,
    hasPassphrase: !!h.passphrase
  }
}

/** `h` without any of SECRET_FIELDS. */
export function stripSecrets<T extends object>(h: T): Omit<T, SecretField> {
  const out = { ...h } as Record<string, unknown>
  for (const k of SECRET_FIELDS) delete out[k]
  return out as Omit<T, SecretField>
}

/**
 * Cleaning the text fields of a stored SSH host before they are saved. A pasted address
 * often carries a trailing space or a zero-width character, which Node then resolves as a
 * name ("getaddrinfo ENOTFOUND 192.168.1.10") instead of connecting. Secrets are left
 * alone: a password or passphrase may start or end with a space on purpose.
 */

/** Zero-width space/joiners and the word joiner: invisible, and `trim()` keeps them. */
const INVISIBLE = /[​-‍⁠]/g

/** Strip invisible characters, then surrounding whitespace (including a BOM and NBSP). */
export function cleanHostText(value: string): string {
  return value.replace(INVISIBLE, '').trim()
}

interface HostText {
  name: string
  host: string
  username: string
  privateKeyPath?: string
  remotePath?: string
  claudePath?: string
  jumpHostId?: unknown
}

/** `input` with its address, name and path fields cleaned; everything else is untouched. */
export function cleanHostFields<T extends HostText>(input: T): T {
  const out = {
    ...input,
    name: cleanHostText(input.name),
    host: cleanHostText(input.host),
    username: cleanHostText(input.username)
  }
  if (input.privateKeyPath !== undefined) out.privateKeyPath = cleanHostText(input.privateKeyPath)
  if (input.remotePath !== undefined) out.remotePath = cleanHostText(input.remotePath)
  if (input.claudePath !== undefined) out.claudePath = cleanHostText(input.claudePath)
  // An id, or nothing: an empty value is direct, and is dropped rather than stored.
  if (input.jumpHostId !== undefined) {
    const jump = typeof input.jumpHostId === 'string' ? cleanHostText(input.jumpHostId) : ''
    if (jump) out.jumpHostId = jump
    else delete out.jumpHostId
  }
  return out
}

/**
 * What a saved host may hold before it reaches the `ssh` CLI's argv or a remote shell.
 * The user and host go into argv as `user@host`, where a leading `-` would be read as an
 * option (`-oProxyCommand=...` runs a local command). The paths are typed into a shell on
 * the far side; a control character there acts on the terminal (Ctrl-C, Enter) even
 * inside quotes, so it is refused rather than quoted.
 */

/** C0 controls, DEL and C1 controls. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export function hasControlChars(value: string): boolean {
  return CONTROL.test(value)
}

/** POSIX-style login names, plus `@` and `\` for directory accounts (`user@corp.example`,
 *  `CORP\user`) and a trailing `$` for machine accounts. Never a leading `-`. */
const USERNAME = /^[A-Za-z0-9_.][A-Za-z0-9_.@\\-]*\$?$/

export function isSafeSshUsername(value: string): boolean {
  return value.length > 0 && value.length <= 256 && USERNAME.test(value)
}

/** DNS names (with `_`, which internal zones use) and IPv4, as dot-separated labels that
 *  neither start nor end with `-`; an optional trailing dot. */
const HOSTNAME = /^(?=.{1,253}\.?$)[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?)*\.?$/
/** IPv6, bare or bracketed, with an optional zone (`fe80::1%eth0`). Loose on purpose: it
 *  only has to keep option-like and shell-special text out, ssh rejects a bad address. */
const IPV6 = /^[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%[A-Za-z0-9_.-]+)?$/

export function isSafeSshHost(value: string): boolean {
  if (HOSTNAME.test(value)) return true
  const bare = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  return bare.length <= 64 && IPV6.test(bare)
}

export type HostFieldProblem = 'username' | 'host' | 'remotePath' | 'claudePath'

/** The first field of a (cleaned) host that may not be used, or null when all are fine. */
export function hostFieldProblem(h: {
  host: string
  username: string
  remotePath?: string
  claudePath?: string
}): HostFieldProblem | null {
  if (!isSafeSshUsername(h.username)) return 'username'
  if (!isSafeSshHost(h.host)) return 'host'
  if (h.remotePath && hasControlChars(h.remotePath)) return 'remotePath'
  if (h.claudePath && hasControlChars(h.claudePath)) return 'claudePath'
  return null
}

/** The i18n key that explains a HostFieldProblem. */
export function hostFieldProblemKey(p: HostFieldProblem): `main.ssh.invalid.${HostFieldProblem}` {
  return `main.ssh.invalid.${p}`
}

/** The `ssh` CLI's destination, after `--` so that nothing in it can be read as an option.
 *  Null when the user or host would not pass hostFieldProblem. */
export function sshDestinationArgs(username: string, host: string): string[] | null {
  if (!isSafeSshUsername(username) || !isSafeSshHost(host)) return null
  return ['--', `${username}@${host}`]
}

/** POSIX single-quoting: `'...'`, each `'` written as `'\''`. */
export function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * A configured command path (the host's claude) as one word for a POSIX shell. A leading
 * `~/` stays outside the quotes so the remote shell still expands it to the user's home,
 * the usual spelling for a per-user install (`~/.local/bin/claude`).
 */
export function remoteCommandWord(path: string): string {
  return path.startsWith('~/') ? `~/${quotePosix(path.slice(2))}` : quotePosix(path)
}

export type HostSecrets = Partial<Record<SecretField, string>>

/**
 * The secrets a saved host ends up with. For each field: `undefined` (or an empty string)
 * keeps the stored value, `null` clears it, a non-empty string replaces it. A secret the
 * host's auth type does not use is dropped, so switching leaves nothing stale.
 */
export function mergeSecrets(
  prev: HostSecrets | undefined,
  input: {
    authType: SshAuthType
    password?: string | null
    passphrase?: string | null
  }
): HostSecrets {
  const pick = (next: string | null | undefined, old: string | undefined): string | undefined =>
    next === null ? undefined : next ? next : old
  const out: HostSecrets = {}
  if (input.authType === 'password') {
    const v = pick(input.password, prev?.password)
    if (v) out.password = v
  } else if (input.authType === 'key') {
    const v = pick(input.passphrase, prev?.passphrase)
    if (v) out.passphrase = v
  }
  return out
}

/**
 * Reading the saved hosts file. A failed read must never look like "no hosts": the write
 * paths do read-modify-write, so mistaking a transient decrypt failure for an empty list
 * and then saving would silently destroy every host and its secrets.
 */
export type HostsRead<T> = { ok: true; hosts: T[] } | { ok: false; error: string }

export interface HostsCodec {
  /** `safeStorage.isEncryptionAvailable()` right now. */
  encryptionAvailable: boolean
  /** `safeStorage.decryptString`; may throw. */
  decrypt: (buf: Buffer) => string
}

function parseHostList<T>(json: string): T[] {
  const parsed: unknown = JSON.parse(json)
  if (!Array.isArray(parsed)) throw new Error('not a list of hosts')
  return parsed as T[]
}

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * Decode the file's bytes into a host list. The file may have been written in the other
 * mode (encrypted vs plaintext) on an earlier run, as encryption availability can change
 * between launches, so the current mode is tried first and the other one as a fallback.
 * Only when both fail is it an error.
 */
export function decodeHostsFile<T>(buf: Buffer, codec: HostsCodec): HostsRead<T> {
  const encrypted = (): T[] => parseHostList<T>(codec.decrypt(buf))
  const plain = (): T[] => parseHostList<T>(buf.toString('utf-8'))
  const attempts: [string, () => T[]][] = codec.encryptionAvailable
    ? [['encrypted', encrypted], ['plaintext', plain]]
    : [['plaintext', plain], ['encrypted', encrypted]]
  const failures: string[] = []
  for (const [mode, attempt] of attempts) {
    try {
      return { ok: true, hosts: attempt() }
    } catch (e) {
      failures.push(`${mode}: ${reason(e)}`)
    }
  }
  return { ok: false, error: failures.join('; ') }
}

/**
 * Did saving a host change what its pooled connection was opened with? Any address, login
 * field or secret that differs counts; the paths do not.
 */
export function hostConnectionChanged(prev: SshHost, next: SshHost): boolean {
  return (
    prev.host !== next.host ||
    (prev.port || 22) !== (next.port || 22) ||
    prev.username !== next.username ||
    prev.authType !== next.authType ||
    (prev.privateKeyPath ?? '') !== (next.privateKeyPath ?? '') ||
    (prev.password ?? '') !== (next.password ?? '') ||
    (prev.passphrase ?? '') !== (next.passphrase ?? '') ||
    (prev.jumpHostId ?? '') !== (next.jumpHostId ?? '')
  )
}
