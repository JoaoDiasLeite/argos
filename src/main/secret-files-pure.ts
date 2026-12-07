/**
 * Pure rules for the files under userData that hold secrets: how private they are on disk,
 * and what to make of a stored value when the OS keyring is, or is not, really there.
 * No fs and no Electron here (secret-files.ts and the stores bring those).
 */

/** Owner read/write only. Windows ignores `mode`; its profile ACLs already do the job. */
export const SECRET_FILE_MODE = 0o600
/** Owner only, for the folders that hold them. */
export const SECRET_DIR_MODE = 0o700

/**
 * How much protection `safeStorage` really gives right now:
 *  - `keyring`: Keychain, DPAPI, libsecret or KWallet, a key the OS guards;
 *  - `basic_text`: Linux without a keyring. Electron says encryption is "available" but the
 *    key is a constant baked into Chromium, so it is obfuscation, not protection;
 *  - `unavailable`: `isEncryptionAvailable()` is false, nothing can be encrypted.
 */
export type EncryptionLevel = 'keyring' | 'basic_text' | 'unavailable'

export function encryptionLevel(available: boolean, backend: string | undefined, platform: string): EncryptionLevel {
  if (!available) return 'unavailable'
  return platform === 'linux' && backend === 'basic_text' ? 'basic_text' : 'keyring'
}

/** Whether a saved secret is really protected, which is what the user is told. */
export function isReallyEncrypted(level: EncryptionLevel): boolean {
  return level === 'keyring'
}

/**
 * What a write stores. `basic_text` still goes through `encryptString` (as it always did,
 * and a later keyring can decrypt it), but it is reported as unprotected.
 */
export function writeEncoding(level: EncryptionLevel): 'encrypt' | 'plain' {
  return level === 'unavailable' ? 'plain' : 'encrypt'
}

export type StoredForm = 'encrypted' | 'plain'

/**
 * Which form to try first on a read. The other one is the fallback, because the level can
 * change between launches (a keyring installed or removed).
 */
export function readOrder(level: EncryptionLevel): [StoredForm, StoredForm] {
  return level === 'keyring' ? ['encrypted', 'plain'] : ['plain', 'encrypted']
}

/**
 * A plain value met a real keyring. Two origins look the same from here: the user ran
 * without a keyring earlier and has now installed one (the common, legitimate case), or
 * something planted the file. Refusing would lock the first user out of every saved
 * server, so it is accepted ONCE and the caller re-encrypts it straight away, logging
 * it: after that it is an ordinary encrypted file and a plain one is never read again.
 */
export function shouldMigratePlain(level: EncryptionLevel, form: StoredForm): boolean {
  return level === 'keyring' && form === 'plain'
}

export type SecretListRead<T> =
  | { ok: true; items: T[]; form: StoredForm; migrate: boolean }
  | { ok: false; error: string }

function parseList<T>(json: string): T[] {
  const parsed: unknown = JSON.parse(json)
  if (!Array.isArray(parsed)) throw new Error('not a list')
  return parsed as T[]
}

/** Decode a stored list: the preferred form for `level` first, the other as a fallback. */
export function decodeSecretList<T>(
  buf: Buffer,
  level: EncryptionLevel,
  decrypt: (b: Buffer) => string
): SecretListRead<T> {
  const failures: string[] = []
  for (const form of readOrder(level)) {
    try {
      const json = form === 'encrypted' ? decrypt(buf) : buf.toString('utf-8')
      return { ok: true, items: parseList<T>(json), form, migrate: shouldMigratePlain(level, form) }
    } catch (e) {
      failures.push(`${form}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { ok: false, error: failures.join('; ') }
}

const PLAIN_KEY_PREFIX = 'plain:'

/** The API key file's bytes for `key`. `encrypted` is what `encryptString` made, if the
 *  level allows encrypting at all. */
export function encodeApiKey(key: string, level: EncryptionLevel, encrypt: (s: string) => Buffer): Buffer {
  return writeEncoding(level) === 'encrypt' ? encrypt(key) : Buffer.from(`${PLAIN_KEY_PREFIX}${key}`, 'utf-8')
}

/**
 * The key in the API key file, or null when it cannot be read. A `plain:` value is read
 * under any level (see shouldMigratePlain for why), `migrate` telling the caller to
 * re-encrypt it. Encrypted bytes with `unavailable` stay unreadable.
 */
export function decodeApiKey(
  buf: Buffer,
  level: EncryptionLevel,
  decrypt: (b: Buffer) => string
): { key: string; migrate: boolean } | null {
  if (buf.subarray(0, PLAIN_KEY_PREFIX.length).toString('utf-8') === PLAIN_KEY_PREFIX) {
    return { key: buf.subarray(PLAIN_KEY_PREFIX.length).toString('utf-8'), migrate: shouldMigratePlain(level, 'plain') }
  }
  if (level === 'unavailable') return null
  return { key: decrypt(buf), migrate: false }
}

/** The files under userData that hold secrets, tightened at startup when they exist. */
export const SECRET_FILE_NAMES: readonly string[] = [
  'ssh-hosts.bin',
  'ssh-credentials.bin',
  'api-key.bin',
  // The trust store is no secret, but a planted entry would be a trusted host: keep it ours.
  'ssh-trust.json',
  'ssh-known-hosts'
]

/** Private folders (relative to userData): the ops ledger and the per-terminal MCP configs
 *  that carry a session token. Their files are guarded by the folder's mode. */
export const SECRET_DIR_NAMES: readonly string[] = ['ops-audit', 'ops-mcp']

export interface TightenStep {
  /** '' is userData itself. */
  rel: string
  mode: number
}

/** What `tightenSecretFiles` chmods: userData itself, its private folders, then the files.
 *  Nothing recursive: the rest of the tree is left alone. POSIX only. */
export function tightenPlan(platform: string): TightenStep[] {
  if (platform === 'win32') return []
  return [
    { rel: '', mode: SECRET_DIR_MODE },
    ...SECRET_DIR_NAMES.map((rel) => ({ rel, mode: SECRET_DIR_MODE })),
    ...SECRET_FILE_NAMES.map((rel) => ({ rel, mode: SECRET_FILE_MODE }))
  ]
}
