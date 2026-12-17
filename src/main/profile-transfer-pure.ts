import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from 'crypto'
import { createGunzip, createGzip } from 'zlib'
import { once } from 'events'
import { pipeline } from 'stream/promises'
import { StringDecoder } from 'string_decoder'
import { constants as bufferConstants } from 'buffer'
import type { Readable, Writable } from 'stream'
import { promisify } from 'util'
import * as path from 'path'
import { encodeProjectPath } from './codex-data-pure'
import { projectNameKey } from './project-move-pure'
import { canonicalTrustKey, parseTrustEntry, verifiedTrustEntry, type TrustEntry } from './ssh-trust-pure'
import { SECRET_FIELDS, hostAuthSource, stripSecrets, type HostSecrets, type SecretField, type SshHost } from './ssh-host-pure'
import { ASSISTANT_PREFS_DEFAULTS, cleanAssistantPrefs, type AssistantPrefs } from './assistant-prefs-pure'
import { safeResumeId } from './terminal-ops-pure'
import type { AppConfig } from './config'
import type { ExportMode, ExportRequest, ImportFolder, TeamRefusals } from '../shared/profile-transfer'
import type { SshGroup } from './ssh-group-pure'
import {
  FACTS_MAX,
  STORE_VERSION,
  cleanConversationDay,
  cleanFacts,
  dayFileName,
  dayOfFileName,
  expiredFiles,
  isConversationDayFile,
  isFactsFile,
  type ConversationDayFile,
  type FactsFile
} from './assistant-store-pure'

/**
 * The parts of profile export/import that need no Electron and no disk: the bundle format,
 * its secrets envelope, rewriting paths from the exporting machine's home to this one's,
 * and the merge rules that fold an imported profile into the one already here.
 */

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>

export const BUNDLE_FORMAT = 'argos-profile'
/** 2: gzip-compressed NDJSON, streamed. (1, one JSON document, never shipped.) */
export const BUNDLE_VERSION = 2
/** 3: the same, plus 'sealed' lines (client data under the passphrase). Written only when a
 *  file carries one, so an export without a passphrase stays version 2 and older builds,
 *  which accept nothing but 2, still read it; they refuse a version 3 file outright. */
export const BUNDLE_VERSION_SEALED = 3
/** 4: a team file (see Team mode below). Its own version because a build that knows only 2
 *  and 3 would take it as a personal file and replace this machine's servers and groups
 *  wholesale with the stripped entries, losing their logins, credentials and tunnels; such a
 *  build refuses version 4 outright. A personal export never writes it. */
export const BUNDLE_VERSION_TEAM = 4

/** Top-level profile JSON files that travel in the bundle. */
export const PROFILE_JSON_FILES = [
  'config.json',
  'store.json',
  'accounts.json',
  'provider-accounts.json',
  'auth-state.json',
  'ssh-trust.json',
  // Server groups: plain data (a name and a credential id), merged by id on import.
  'ssh-groups.json'
] as const

/** Profile folders that travel file by file. */
export const PROFILE_DIRS = ['sprints', 'planner', 'ops-audit', 'companion'] as const

/**
 * Folders of client data: command lines, host names and output excerpts of the servers the
 * user works on. They travel only sealed under the passphrase (see 'sealed' lines), never
 * in the profile line's clear `dirs`. Older files carry them in the clear and still import.
 */
export const SEALED_DIRS = ['ops-audit'] as const

/** PROFILE_DIRS that may be written in the clear. */
export const CLEAR_DIRS = PROFILE_DIRS.filter((d) => !(SEALED_DIRS as readonly string[]).includes(d))

/**
 * The companion's files that travel: its todos and notes. state.json (pet position per
 * display, quiet mode, last catch-up) describes this machine and stays.
 */
export const COMPANION_FILES = ['todos.json', 'notes.json'] as const

/** Everything an import may replace or merge, copied aside before it starts. */
export const BACKUP_FILES = [...PROFILE_JSON_FILES, 'ssh-hosts.bin', 'ssh-credentials.bin', 'api-key.bin']

/** store.json keys that describe this machine rather than the user: never exported. */
export const STORE_LOCAL_KEYS = ['usageCache', 'sessionMigration']

/** The longest file or folder name NTFS (and ext4, in bytes) accepts. */
export const MAX_NAME_LENGTH = 255

export interface BundleFile {
  /** Relative, forward slashes. */
  rel: string
  text: string
  /** Set when the file was not valid UTF-8 and `text` holds base64. */
  encoding?: 'base64'
}

export interface EncryptedSecrets {
  kdf: 'scrypt'
  salt: string
  iv: string
  tag: string
  data: string
}

export interface SecretsPayload {
  ssh: Record<string, HostSecrets>
  /** The shared credentials' secrets, keyed by credential id. Absent in older bundles. */
  sshCredentials?: Record<string, HostSecrets>
  apiKey?: string
}

// ─── Bundle format ────────────────────────────────────────────────────────────
//
// A `.argos` file is gzip over NDJSON: a header line, one 'profile' line, then any
// number of 'chat' lines, then each project as a 'project' line followed by its 'file'
// lines. Every line is one JSON object whose first key is `type`, so a reader that only
// wants counts can skip the file lines without parsing them. Streamed both ways: a
// profile can hold hundreds of MB of transcripts, past V8's longest string.

export interface BundleHeader {
  format: typeof BUNDLE_FORMAT
  version: number
  createdAt: number
  appVersion: string
  platform: string
  home: string
  userData: string
  /** Present only on a team file. Absent: personal. */
  mode?: 'team'
}

export interface ProfileLine {
  type: 'profile'
  json: Record<string, unknown>
  dirs: Record<string, Record<string, string>>
  sshHosts: Record<string, unknown>[]
  /** Shared credentials, without their secrets (those go in `secrets`). Empty in older bundles. */
  sshCredentials: Record<string, unknown>[]
  secrets?: EncryptedSecrets
}

export interface ChatLine {
  type: 'chat'
  record: Record<string, unknown>
  archivedMd?: { name: string; text: string }
}

export interface ProjectLine {
  type: 'project'
  /** Referenced by this project's 'file' lines, which follow it. */
  index: number
  sourceId: string
  sourceLabel: string
  provider: 'claude' | 'codex'
  kind: 'local' | 'wsl'
  distro?: string
  /** The Argos account id the source belongs to ('default' for the machine login). */
  accountId: string
  realPath: string
  encodedDir: string
  files: number
  transcripts: number
  /** Codex only: session id → thread name from `session_index.jsonl`, for the sessions
   *  whose rollouts travel on this line. Absent when none are named. */
  threadNames?: Record<string, string>
}

export interface FileLine extends BundleFile {
  type: 'file'
  /** The `index` of its project line. */
  project: number
}

/** One file of a sealed folder, encrypted: `data` is AES-256-GCM over the JSON of a SealedItem,
 *  under the key the secrets use, with a nonce of its own. Nothing about the file is in the clear. */
export interface SealedLine {
  type: 'sealed'
  iv: string
  tag: string
  data: string
}

export interface SealedItem {
  /** One of SEALED_DIRS. */
  dir: string
  /** Relative to that folder, forward slashes. */
  rel: string
  text: string
}

export type BundleLine = ProfileLine | ChatLine | ProjectLine | FileLine | SealedLine

/** `too-large`: a line or the whole file decompresses past the bounds below. */
export type DecodeError = 'not-argos' | 'unsupported-version' | 'corrupt' | 'too-large'

export class BundleError extends Error {
  constructor(
    readonly code: DecodeError,
    readonly version?: number
  ) {
    super(code)
  }
}

/** One NDJSON line, `type` first. */
export function encodeLine(line: BundleHeader | BundleLine): string {
  return JSON.stringify(line) + '\n'
}

export function validateHeader(parsed: unknown): BundleHeader {
  const h = parsed as Partial<BundleHeader> | null
  if (!h || typeof h !== 'object' || h.format !== BUNDLE_FORMAT) throw new BundleError('not-argos')
  if (h.version !== BUNDLE_VERSION && h.version !== BUNDLE_VERSION_SEALED && h.version !== BUNDLE_VERSION_TEAM) {
    throw new BundleError('unsupported-version', typeof h.version === 'number' ? h.version : undefined)
  }
  if (typeof h.home !== 'string' || typeof h.userData !== 'string' || typeof h.platform !== 'string') {
    throw new BundleError('corrupt')
  }
  // A mode this build does not know is not read as personal: the file is refused. Version 4 is
  // always a team file, and so is any file that says team, whatever its version.
  const mode: unknown = (h as { mode?: unknown }).mode
  if (mode !== undefined && mode !== 'team' && mode !== 'personal') throw new BundleError('corrupt')
  if (h.version === BUNDLE_VERSION_TEAM && mode === 'personal') throw new BundleError('corrupt')
  const team = mode === 'team' || h.version === BUNDLE_VERSION_TEAM
  return {
    format: BUNDLE_FORMAT,
    version: h.version,
    createdAt: typeof h.createdAt === 'number' ? h.createdAt : 0,
    appVersion: typeof h.appVersion === 'string' ? h.appVersion : '',
    platform: h.platform,
    home: h.home,
    userData: h.userData,
    ...(team ? { mode: 'team' as const } : {})
  }
}

/** The mode a header (as validateHeader returns it) puts the import under. */
export function bundleMode(header: BundleHeader): ExportMode {
  return header.mode === 'team' ? 'team' : 'personal'
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** An object of string → string kept as is; anything else (or an empty one) is dropped. */
function stringRecord(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== 'string') return undefined
    out[k] = val
  }
  return Object.keys(out).length ? out : undefined
}

/** A body line, checked for the fields its type needs. Throws 'corrupt'. */
export function parseLine(raw: string): BundleLine {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    throw new BundleError('corrupt')
  }
  if (!isObj(v)) throw new BundleError('corrupt')
  switch (v.type) {
    case 'profile':
      return {
        type: 'profile',
        json: isObj(v.json) ? v.json : {},
        dirs: isObj(v.dirs) ? (v.dirs as ProfileLine['dirs']) : {},
        sshHosts: Array.isArray(v.sshHosts) ? v.sshHosts.filter(isObj) : [],
        sshCredentials: Array.isArray(v.sshCredentials) ? v.sshCredentials.filter(isObj) : [],
        ...(isObj(v.secrets) ? { secrets: v.secrets as unknown as EncryptedSecrets } : {})
      }
    case 'chat':
      if (!isObj(v.record)) throw new BundleError('corrupt')
      return v as unknown as ChatLine
    case 'project':
      if (typeof v.index !== 'number' || typeof v.sourceId !== 'string' || typeof v.realPath !== 'string' || !isSafeEncodedDir(v.encodedDir)) {
        throw new BundleError('corrupt')
      }
      {
        const { threadNames, ...rest } = v
        const names = stringRecord(threadNames)
        return { ...(rest as unknown as ProjectLine), ...(names ? { threadNames: names } : {}) }
      }
    case 'sealed':
      if (typeof v.iv !== 'string' || typeof v.tag !== 'string' || typeof v.data !== 'string') throw new BundleError('corrupt')
      return { type: 'sealed', iv: v.iv, tag: v.tag, data: v.data }
    case 'file':
      if (typeof v.project !== 'number' || typeof v.rel !== 'string' || typeof v.text !== 'string') throw new BundleError('corrupt')
      return v as unknown as FileLine
    default:
      throw new BundleError('corrupt')
  }
}

/** A file line's raw text, recognised without parsing it (see encodeLine: `type` is first). */
export function isFileLine(raw: string): boolean {
  return raw.startsWith('{"type":"file"')
}

/** A sealed line, recognised without parsing it (its payload can be tens of MB). */
export function isSealedLine(raw: string): boolean {
  return raw.startsWith('{"type":"sealed"')
}

/**
 * Writes a bundle to `out` through gzip, one line at a time, waiting whenever the
 * compressor's buffer is full. `end()` resolves once the file is flushed.
 */
export class BundleWriter {
  private readonly gzip = createGzip()
  private readonly done: Promise<void>
  private failure: unknown = null

  constructor(out: Writable) {
    this.done = pipeline(this.gzip, out)
    this.done.catch((e) => {
      this.failure = e ?? new Error('write failed')
    })
  }

  async write(line: BundleHeader | BundleLine): Promise<void> {
    await this.writeText(encodeLine(line))
  }

  /**
   * One file line, written as it is read rather than built whole first: the same bytes
   * `write({ type: 'file', project, ...fileEntry(rel, buf) })` writes, without holding the
   * file, its text and the line in memory at once. `utf8` comes from measureFileLine, over
   * the same bytes.
   */
  async writeFile(project: number, rel: string, pieces: AsyncIterable<Buffer>, utf8: boolean): Promise<void> {
    for await (const text of fileLinePieces(project, rel, pieces, utf8)) await this.writeText(text)
  }

  private async writeText(text: string): Promise<void> {
    if (this.failure) throw this.failure
    if (!this.gzip.write(text)) {
      await Promise.race([once(this.gzip, 'drain'), this.done])
      if (this.failure) throw this.failure
    }
  }

  async end(): Promise<void> {
    this.gzip.end()
    await this.done
  }

  /** Stop and discard; `out` is destroyed with it. */
  abort(): void {
    this.gzip.destroy()
  }
}

/**
 * The longest line a bundle may hold, in characters: the longest string the engine can
 * build. A line has always been one string on both sides, so no file an earlier version
 * wrote is refused by this, and the export leaves behind a file whose line would not fit.
 */
export const MAX_BUNDLE_LINE_CHARS = bufferConstants.MAX_STRING_LENGTH
/** The most a bundle may decompress to, in bytes, far above any real profile. */
export const MAX_BUNDLE_BYTES = 32 * 1024 ** 3

export interface BundleLimits {
  lineChars: number
  totalBytes: number
}

const BUNDLE_LIMITS: BundleLimits = { lineChars: MAX_BUNDLE_LINE_CHARS, totalBytes: MAX_BUNDLE_BYTES }

/**
 * The raw lines of a gzip stream, as they decompress. Throws 'not-argos'/'corrupt', and
 * 'too-large' as soon as a line or the total passes `limits`: a small file can expand to
 * far more than memory holds, and nothing is kept past the bound.
 */
async function* gunzipLines(input: Readable, limits: BundleLimits = BUNDLE_LIMITS): AsyncGenerator<string> {
  const gunzip = createGunzip()
  const piped = pipeline(input, gunzip)
  piped.catch(() => undefined)
  const decoder = new StringDecoder('utf8')
  // A line can be tens of MB (one transcript), so its pieces are collected and joined
  // once, and each chunk is searched only for its own newlines.
  let parts: string[] = []
  let pending = 0
  let total = 0
  let first = true
  const hold = (piece: string): void => {
    pending += piece.length
    if (pending > limits.lineChars) throw new BundleError('too-large')
    parts.push(piece)
  }
  try {
    for await (const chunk of gunzip) {
      first = false
      total += (chunk as Buffer).length
      if (total > limits.totalBytes) throw new BundleError('too-large')
      const text = decoder.write(chunk as Buffer)
      let start = 0
      let nl: number
      while ((nl = text.indexOf('\n', start)) >= 0) {
        hold(text.slice(start, nl))
        const line = parts.join('')
        parts = []
        pending = 0
        start = nl + 1
        if (line) yield line
      }
      if (start < text.length) hold(text.slice(start))
    }
  } catch (e) {
    if (e instanceof BundleError) throw e
    // Failing before any byte came out: not gzip at all. After: truncated or damaged.
    throw new BundleError(first ? 'not-argos' : 'corrupt')
  } finally {
    gunzip.destroy()
  }
  hold(decoder.end())
  const last = parts.join('')
  if (last) yield last
}

export interface OpenedBundle {
  header: BundleHeader
  /** The body lines, parsed; `skipFiles` yields file lines as null without parsing them. */
  lines: AsyncGenerator<BundleLine | null>
}

/**
 * Read the header (validating format and version) and hand back the rest as a stream.
 * The header is read before this resolves, so a wrong file fails here.
 */
export async function openBundle(
  input: Readable,
  opts: { skipFiles?: boolean; limits?: BundleLimits } = {}
): Promise<OpenedBundle> {
  const raw = gunzipLines(input, opts.limits)
  const first = await raw.next()
  if (first.done) throw new BundleError('not-argos')
  let parsed: unknown
  try {
    parsed = JSON.parse(first.value)
  } catch {
    await raw.return(undefined)
    throw new BundleError('not-argos')
  }
  let header: BundleHeader
  try {
    header = validateHeader(parsed)
  } catch (e) {
    await raw.return(undefined)
    throw e
  }
  async function* body(): AsyncGenerator<BundleLine | null> {
    for await (const line of raw) {
      if (opts.skipFiles && isFileLine(line)) {
        yield null
        continue
      }
      // Counted, not opened: the preview has no key and needs only to know the file carries one.
      if (opts.skipFiles && isSealedLine(line)) {
        yield { type: 'sealed', iv: '', tag: '', data: '' }
        continue
      }
      yield parseLine(line)
    }
  }
  return { header, lines: body() }
}

// ─── Bounds ───────────────────────────────────────────────────────────────────
//
// A `.argos` file is input from outside, so the lists its profile line carries are capped
// before anything reads them: the import preview and the import itself both see the capped
// profile. The folders it carries (sprints, ledger, companion) and its transcripts are not
// capped: a real ledger or transcript can run to tens of MB.

/** Servers, shared credentials, server groups and pinned host keys a file may carry, each. */
export const MAX_IMPORT_LIST = 5000
/** One server, credential, group or host key as JSON. A server's notes (MAX_NOTES_LENGTH,
 *  20 000 characters), tags, tunnels and VPNs fit in it many times over. */
export const MAX_IMPORT_ENTRY_CHARS = 256 * 1024

/** The profile line with each list cut to the caps; `refused` counts what was left out. */
export function boundProfile(profile: ProfileLine): { profile: ProfileLine; refused: number } {
  let refused = 0
  const small = (x: unknown): boolean => (JSON.stringify(x) ?? '').length <= MAX_IMPORT_ENTRY_CHARS
  const capped = <T>(items: T[]): T[] => {
    const out: T[] = []
    for (const x of items) {
      if (out.length >= MAX_IMPORT_LIST || !small(x)) refused++
      else out.push(x)
    }
    return out
  }
  const json = { ...profile.json }
  const groups = json['ssh-groups.json']
  if (isObj(groups) && Array.isArray(groups.groups)) json['ssh-groups.json'] = { ...groups, groups: capped(groups.groups) }
  const trust = json['ssh-trust.json']
  if (isObj(trust)) json['ssh-trust.json'] = Object.fromEntries(capped(Object.entries(trust)))
  return {
    profile: { ...profile, json, sshHosts: capped(profile.sshHosts), sshCredentials: capped(profile.sshCredentials) },
    refused
  }
}

// ─── File name ────────────────────────────────────────────────────────────────

export function defaultExportName(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `argos-profile-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.argos`
}

export function candidateKey(sourceId: string, encodedDir: string): string {
  return `${sourceId}::${encodedDir}`
}

/** Transcripts among a project's files: Codex rollouts, or a Claude project's top-level and archived `.jsonl`. */
export function isTranscriptRel(rel: string, provider: 'claude' | 'codex'): boolean {
  return rel.endsWith('.jsonl') && (provider === 'codex' || !rel.includes('/') || rel.startsWith('archived/'))
}

/** Text of a file for the bundle; base64 when it does not survive a UTF-8 round trip. */
export function fileEntry(rel: string, buf: Buffer): BundleFile {
  const text = buf.toString('utf8')
  if (Buffer.byteLength(text, 'utf8') === buf.length && Buffer.from(text, 'utf8').equals(buf)) return { rel, text }
  return { rel, text: buf.toString('base64'), encoding: 'base64' }
}

// ─── File lines, streamed ─────────────────────────────────────────────────────
//
// A transcript can run to hundreds of MB. Built whole, its line holds the file, its text,
// a second copy for the round-trip check and the JSON string at once. Streamed, it is read
// twice in pieces (once to decide text or base64 and measure, once to write) and the line
// that comes out is byte for byte the one fileEntry and encodeLine would have built, so
// every version reads it.

/** How much of a file is read at a time. A multiple of 3, so base64 pieces join cleanly. */
export const FILE_PIECE_BYTES = 3 * 64 * 1024

/** A decoder that accepts exactly what survives Buffer's UTF-8 round trip, and keeps a BOM. */
const strictUtf8 = (): TextDecoder => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** JSON string escaping of `text`, without the quotes. Pieces from a streaming decoder never
 *  split a surrogate pair, so escaping piece by piece equals escaping the whole. */
const escapeJsonPiece = (text: string): string => JSON.stringify(text).slice(1, -1)

/** The start of a file line, up to the opening quote of its text: `type` first (isFileLine). */
function fileLineHead(project: number, rel: string): string {
  return JSON.stringify({ type: 'file', project, rel, text: '' }).slice(0, -2)
}

function fileLineTail(utf8: boolean): string {
  return utf8 ? '"}\n' : '","encoding":"base64"}\n'
}

/**
 * First pass over a file: whether it goes as text (well-formed UTF-8, the test fileEntry
 * makes) or base64, and how many characters its line will have, newline included.
 * Throws whatever reading the pieces throws.
 */
export async function measureFileLine(
  project: number,
  rel: string,
  pieces: AsyncIterable<Buffer>
): Promise<{ utf8: boolean; chars: number }> {
  const decoder = strictUtf8()
  let utf8 = true
  let escaped = 0
  let bytes = 0
  for await (const piece of pieces) {
    bytes += piece.length
    if (!utf8) continue
    try {
      escaped += escapeJsonPiece(decoder.decode(piece, { stream: true })).length
    } catch {
      utf8 = false
    }
  }
  if (utf8) {
    try {
      escaped += escapeJsonPiece(decoder.decode()).length
    } catch {
      utf8 = false
    }
  }
  const body = utf8 ? escaped : Math.ceil(bytes / 3) * 4
  return { utf8, chars: fileLineHead(project, rel).length + body + fileLineTail(utf8).length }
}

/** Second pass: the line itself, in pieces. Throws if the bytes no longer decode as `utf8` said. */
export async function* fileLinePieces(
  project: number,
  rel: string,
  pieces: AsyncIterable<Buffer>,
  utf8: boolean
): AsyncGenerator<string> {
  yield fileLineHead(project, rel)
  if (utf8) {
    const decoder = strictUtf8()
    for await (const piece of pieces) {
      const text = decoder.decode(piece, { stream: true })
      if (text) yield escapeJsonPiece(text)
    }
    const rest = decoder.decode()
    if (rest) yield escapeJsonPiece(rest)
  } else {
    let carry: Buffer = Buffer.alloc(0)
    for await (const piece of pieces) {
      const buf = carry.length ? Buffer.concat([carry, piece]) : piece
      const whole = buf.length - (buf.length % 3)
      if (whole) yield buf.subarray(0, whole).toString('base64')
      carry = Buffer.from(buf.subarray(whole))
    }
    if (carry.length) yield carry.toString('base64')
  }
  yield fileLineTail(utf8)
}

/** A bundle-relative path that cannot climb out of the directory it is written under. */
export function safeRel(rel: unknown): string | null {
  if (typeof rel !== 'string' || !rel) return null
  const parts = rel.split(/[\\/]+/)
  if (parts.some((p) => p === '..' || p === '')) return null
  if (/^[A-Za-z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\')) return null
  return parts.join('/')
}

/**
 * A project's `encodedDir` as it may travel in a bundle: one directory name, joined
 * under a projects root on import. Every legitimate value is a single path segment —
 * a Claude Code projects-dir entry (`C--Users-X-proj`, `-home-x-proj`) or, for Codex,
 * `encodeProjectPath(cwd)`, which leaves only `[A-Za-z0-9-]` — so anything that could
 * name another directory is refused: separators, `.`/`..`, a drive colon, control
 * characters (NUL included).
 */
export function isSafeEncodedDir(v: unknown): v is string {
  if (typeof v !== 'string' || !v) return false
  if (v === '.' || v === '..') return false
  return !/[\\/:\u0000-\u001f\u007f]/.test(v)
}

/**
 * `root` joined with the single directory `name`, or null when the result is not
 * strictly inside `root` (it is `root` itself, or climbs out of it). Defence in depth
 * behind isSafeEncodedDir for every archive-supplied name that becomes a directory.
 */
export function childDirInside(root: string, name: string): string | null {
  if (!isSafeEncodedDir(name)) return null
  const base = path.resolve(root)
  const dest = path.resolve(base, name)
  const rel = path.relative(base, dest)
  if (!rel || rel === '..' || path.isAbsolute(rel) || rel.includes(path.sep) || rel.includes('/')) return null
  return dest
}

// ─── Secrets ──────────────────────────────────────────────────────────────────

export async function encryptSecrets(payload: SecretsPayload, passphrase: string): Promise<EncryptedSecrets> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await scrypt(passphrase, salt, 32)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  return {
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  }
}

/** The secrets, or null when the passphrase is wrong (or the envelope was tampered with). */
export async function decryptSecrets(enc: EncryptedSecrets, passphrase: string): Promise<SecretsPayload | null> {
  try {
    const key = await scrypt(passphrase, Buffer.from(enc.salt, 'base64'), 32)
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64'))
    const text = Buffer.concat([decipher.update(Buffer.from(enc.data, 'base64')), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(text) as Partial<SecretsPayload>
    return {
      ssh: parsed.ssh && typeof parsed.ssh === 'object' ? parsed.ssh : {},
      sshCredentials: parsed.sshCredentials && typeof parsed.sshCredentials === 'object' ? parsed.sshCredentials : {},
      apiKey: parsed.apiKey
    }
  } catch {
    return null
  }
}

// ─── Sealed lines ─────────────────────────────────────────────────────────────
//
// Client data goes line by line under the same key the secrets envelope uses (scrypt over
// the passphrase and the envelope's own salt), AES-256-GCM, a fresh random 96-bit nonce per
// line. Per line rather than one blob so a ledger of tens of MB is never held twice, and so
// a damaged line costs one file. The folder and name are inside the ciphertext.

const SEALED_AAD = Buffer.from('argos-profile-sealed-1')

/** The key for sealed lines: derived exactly as encryptSecrets derives its own. */
export function deriveSealKey(passphrase: string, saltB64: string): Promise<Buffer> {
  return scrypt(passphrase, Buffer.from(saltB64, 'base64'), 32)
}

export function sealItem(key: Buffer, item: SealedItem): SealedLine {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(SEALED_AAD)
  const data = Buffer.concat([cipher.update(JSON.stringify(item), 'utf8'), cipher.final()])
  return { type: 'sealed', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

/** The item, or null when the line was tampered with, the key is wrong or the payload is not an item. */
export function openSealed(key: Buffer, line: SealedLine): SealedItem | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(line.iv, 'base64'))
    decipher.setAAD(SEALED_AAD)
    decipher.setAuthTag(Buffer.from(line.tag, 'base64'))
    const text = Buffer.concat([decipher.update(Buffer.from(line.data, 'base64')), decipher.final()]).toString('utf8')
    const v = JSON.parse(text) as unknown
    if (!isObj(v) || typeof v.dir !== 'string' || typeof v.rel !== 'string' || typeof v.text !== 'string') return null
    return { dir: v.dir, rel: v.rel, text: v.text }
  } catch {
    return null
  }
}

// ─── Path remap ───────────────────────────────────────────────────────────────

export interface RemapPair {
  from: string
  to: string
}

export interface PathRemapper {
  /** A whole string value: rewritten only when it starts with a mapped root. */
  value: (s: string) => string
  /** Raw JSON/JSONL text: rewrites string literals that start with a mapped root. */
  text: (s: string) => string
  /** Any parsed JSON value, recursively. */
  deep: <T>(v: T) => T
  /** A Claude Code encoded project dir (`C--Users-X-proj`). */
  encoded: (s: string) => string
  identity: boolean
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Rewrite paths from the exporting machine's roots to this machine's.
 *
 * Prefix-only, and only at a path boundary: `C:\Users\Jo` never matches
 * `C:\Users\Joana`. Each root is tried in the spellings Argos and the CLIs store:
 * backslashes, forward slashes (session records) and, in raw JSONL text, the
 * JSON-escaped backslashes (`C:\\Users\\X`). The replacement keeps the spelling it
 * replaced. `pairs` are tried in order, so the more specific root goes first.
 */
export function makePathRemapper(pairs: RemapPair[], caseInsensitive: boolean): PathRemapper {
  const fold = (s: string): string => (caseInsensitive ? s.toLowerCase() : s)
  const active = pairs.filter((p) => p.from && p.to && fold(norm(p.from)) !== fold(norm(p.to)))
  const prepared = active.map((p) => {
    const from = trimSep(p.from)
    const to = trimSep(p.to)
    return {
      back: from.replace(/\//g, '\\'),
      fwd: from.replace(/\\/g, '/'),
      toBack: to.replace(/\//g, '\\'),
      toFwd: to.replace(/\\/g, '/'),
      encFrom: encodeProjectPath(from),
      encTo: encodeProjectPath(to)
    }
  })

  const value = (s: string): string => {
    for (const p of prepared) {
      for (const [spelling, repl] of [
        [p.back, p.toBack],
        [p.fwd, p.toFwd]
      ] as const) {
        if (s.length < spelling.length) continue
        if (fold(s.slice(0, spelling.length)) !== fold(spelling)) continue
        const rest = s.slice(spelling.length)
        if (rest && rest[0] !== '\\' && rest[0] !== '/') continue
        return repl + rest
      }
    }
    return s
  }

  const flags = caseInsensitive ? 'gi' : 'g'
  const textRules = prepared.flatMap((p) => {
    const escBack = p.back.replace(/\\/g, '\\\\')
    const escToBack = p.toBack.replace(/\\/g, '\\\\')
    const rules = [
      { re: new RegExp(`"${escapeRegex(escBack)}(?=\\\\\\\\|/|")`, flags), to: `"${escToBack}` },
      { re: new RegExp(`"${escapeRegex(p.fwd)}(?=\\\\\\\\|/|")`, flags), to: `"${p.toFwd}` }
    ]
    // Some writers escape non-ASCII (`João`): match that spelling of the root too.
    const asciiBack = asciiEscape(escBack)
    if (asciiBack !== escBack) {
      rules.push(
        { re: new RegExp(`"${escapeRegex(asciiBack)}(?=\\\\\\\\|/|")`, flags), to: `"${escToBack}` },
        { re: new RegExp(`"${escapeRegex(asciiEscape(p.fwd))}(?=\\\\\\\\|/|")`, flags), to: `"${p.toFwd}` }
      )
    }
    return rules
  })
  const text = (s: string): string => {
    let out = s
    // `replace` with a function so `$` in a path is never read as a substitution.
    for (const r of textRules) out = out.replace(r.re, () => r.to)
    return out
  }

  const deep = <T>(v: T): T => {
    if (typeof v === 'string') return value(v) as T
    if (Array.isArray(v)) return v.map((x) => deep(x)) as T
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = deep(x)
      return out as T
    }
    return v
  }

  const encoded = (s: string): string => {
    for (const p of prepared) {
      if (s.length < p.encFrom.length) continue
      if (fold(s.slice(0, p.encFrom.length)) !== fold(p.encFrom)) continue
      const rest = s.slice(p.encFrom.length)
      if (rest && rest[0] !== '-') continue
      return p.encTo + rest
    }
    return s
  }

  return { value, text, deep, encoded, identity: prepared.length === 0 }
}

/** A string's JSON spelling with every non-ASCII character as `\uXXXX`. */
function asciiEscape(s: string): string {
  return s.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function norm(p: string): string {
  return trimSep(p).replace(/\\/g, '/')
}

function trimSep(p: string): string {
  return p.replace(/[\\/]+$/, '')
}

/** Favourite/archived project keys are `<sourceId>:<encodedDir>`; remap the dir part. */
export function remapProjectPrefKey(key: string, remap: PathRemapper): string {
  const i = key.lastIndexOf(':')
  if (i < 0) return key
  return key.slice(0, i + 1) + remap.encoded(key.slice(i + 1))
}

/** store.json with this machine's paths: project-name keys, project pref keys, values. */
export function remapStore(store: Record<string, unknown>, remap: PathRemapper): Record<string, unknown> {
  if (remap.identity) return store
  const out = remap.deep(store)
  for (const k of ['favoriteProjects', 'archivedProjects']) {
    const v = out[k]
    if (Array.isArray(v)) out[k] = v.map((x) => (typeof x === 'string' ? remapProjectPrefKey(x, remap) : x))
  }
  const names = out['project-names']
  if (names && typeof names === 'object' && !Array.isArray(names)) {
    const next: Record<string, unknown> = {}
    for (const [key, name] of Object.entries(names as Record<string, unknown>)) {
      next[projectNameKey(remap.value(key))] = name
    }
    out['project-names'] = next
  }
  return out
}

// ─── Merges ───────────────────────────────────────────────────────────────────

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function unionArrays(a: unknown[], b: unknown[]): unknown[] {
  const seen = new Set(a.map((x) => JSON.stringify(x)))
  const out = [...a]
  for (const x of b) {
    const key = JSON.stringify(x)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(x)
  }
  return out
}

/** Key-wise: objects merged (imported wins per key), arrays unioned, scalars imported wins. */
export function mergeStore(local: Record<string, unknown>, imported: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...local }
  for (const [k, v] of Object.entries(imported)) {
    if (STORE_LOCAL_KEYS.includes(k)) continue
    const mine = out[k]
    if (isPlainObject(mine) && isPlainObject(v)) out[k] = { ...mine, ...v }
    else if (Array.isArray(mine) && Array.isArray(v)) out[k] = unionArrays(mine, v)
    else out[k] = v
  }
  return out
}

export function stripLocalStoreKeys(store: Record<string, unknown>): Record<string, unknown> {
  const out = { ...store }
  for (const k of STORE_LOCAL_KEYS) delete out[k]
  return out
}

/** config.json keys an import takes from the file, each replacing this machine's whole value. */
export const CONFIG_IMPORT_KEYS = [
  'defaultModel',
  'limits',
  'ui',
  'system',
  'ops',
  'companion',
  'providers',
  'updateClis',
  'devMode',
  'labs',
  'assistant',
  // assistantPrefsAfterImport relies on this one travelling.
  'assistantPrefs'
] as const

/** config.json keys that describe this machine: an import leaves them as they are here. */
export const CONFIG_LOCAL_KEYS = ['cliUpdateFailures', 'agyInstallConsent'] as const

// Every AppConfig key is either imported or local: a setting added later without being
// classified here fails the typecheck, instead of silently not travelling.
type UnclassifiedConfigKey = Exclude<keyof AppConfig, (typeof CONFIG_IMPORT_KEYS)[number] | (typeof CONFIG_LOCAL_KEYS)[number]>
const everyConfigKeyClassified: [UnclassifiedConfigKey] extends [never] ? true : UnclassifiedConfigKey = true
void everyConfigKeyClassified

/** The folder settings under `ops` that hold one path each. */
const OPS_FOLDER_KEYS = ['reportsDir', 'handoversDir', 'runbooksDir'] as const

/**
 * A network share or device path: `\\host\share`, `//host/share`, `\\?\…`, `\\.\…`. Opening
 * one from an imported setting would write client reports to someone else's machine, read
 * runbooks from it, or send this user's Windows credentials to it (NTLM) on first access.
 */
export function isNetworkOrDevicePath(p: string): boolean {
  return /^[\\/]{2}/.test(p.trim()) || /^\\\?\?\\/.test(p.trim())
}

const folderOf = (key: string, v: unknown): ImportFolder | null =>
  typeof v === 'string' && v.trim() ? { key, path: v, refused: isNetworkOrDevicePath(v) } : null

/** The folder settings an imported config.json carries, in the order Settings shows them. */
export function importedFolders(imported: unknown): ImportFolder[] {
  if (!isObj(imported)) return []
  const out: ImportFolder[] = []
  const ops = imported.ops
  if (isObj(ops)) {
    for (const k of OPS_FOLDER_KEYS) {
      const f = folderOf(`ops.${k}`, ops[k])
      if (f) out.push(f)
    }
    if (Array.isArray(ops.runbookFolders)) {
      for (const v of ops.runbookFolders) {
        const f = folderOf('ops.runbookFolders', v)
        if (f) out.push(f)
      }
    }
  }
  const vault = isObj(imported.companion) ? folderOf('companion.obsidianVault', imported.companion.obsidianVault) : null
  if (vault) out.push(vault)
  return out
}

/**
 * config.json after an import: the keys in CONFIG_IMPORT_KEYS that the file carries replace
 * this machine's, anything else stays as it is here, and a key the file adds that Argos does
 * not know is dropped. A folder setting that is a network or device path is not taken (see
 * isNetworkOrDevicePath): this machine's value stays, or none, and the folder is listed in
 * `refused`. config.ts cleans every value again when it loads the file.
 */
export function mergeImportedConfig(
  local: Record<string, unknown>,
  imported: Record<string, unknown>
): { config: Record<string, unknown>; refused: ImportFolder[] } {
  const config: Record<string, unknown> = { ...local }
  for (const k of CONFIG_IMPORT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(imported, k)) config[k] = imported[k]
  }
  const refused = importedFolders(imported).filter((f) => f.refused)
  if (!refused.length) return { config, refused }

  const localOps = isObj(local.ops) ? local.ops : {}
  if (isObj(imported.ops)) {
    const ops: Record<string, unknown> = { ...imported.ops }
    for (const k of OPS_FOLDER_KEYS) {
      const v = ops[k]
      if (typeof v !== 'string' || !isNetworkOrDevicePath(v)) continue
      if (localOps[k] !== undefined) ops[k] = localOps[k]
      else delete ops[k]
    }
    if (Array.isArray(ops.runbookFolders)) {
      ops.runbookFolders = ops.runbookFolders.filter((v) => typeof v !== 'string' || !isNetworkOrDevicePath(v))
    }
    config.ops = ops
  }
  if (isObj(imported.companion)) {
    const v = imported.companion.obsidianVault
    if (typeof v === 'string' && isNetworkOrDevicePath(v)) {
      const localVault = isObj(local.companion) ? local.companion.obsidianVault : undefined
      config.companion = { ...imported.companion, obsidianVault: typeof localVault === 'string' ? localVault : '' }
    }
  }
  return { config, refused }
}

export interface AccountLike {
  id: string
  name: string
  configDir: string | null
  isDefault: boolean
  [extra: string]: unknown
}

export interface AccountGroupLike {
  accounts: AccountLike[]
  defaultAccountId: string
}

export const DEFAULT_ACCOUNT_ID = 'default'

/**
 * Merge account metadata by id. Logins never travel, so a new non-default account gets an
 * empty config dir of its own here (`newConfigDir`) and the user signs in again; an account
 * this machine already has keeps its own dir. The imported name wins. This machine keeps
 * its default account choice unless it only had the built-in one.
 */
export function mergeAccountGroup(
  local: AccountGroupLike | undefined,
  imported: AccountGroupLike | undefined,
  newConfigDir: (id: string) => string
): { group: AccountGroupLike; created: string[] } {
  const base: AccountGroupLike = local && Array.isArray(local.accounts)
    ? { accounts: local.accounts.map((a) => ({ ...a })), defaultAccountId: local.defaultAccountId || DEFAULT_ACCOUNT_ID }
    : { accounts: [], defaultAccountId: DEFAULT_ACCOUNT_ID }
  const onlyDefault = base.accounts.every((a) => a.id === DEFAULT_ACCOUNT_ID)
  const created: string[] = []
  for (const acc of imported && Array.isArray(imported.accounts) ? imported.accounts : []) {
    if (!acc || typeof acc.id !== 'string') continue
    const existing = base.accounts.find((a) => a.id === acc.id)
    if (existing) {
      if (typeof acc.name === 'string' && acc.name) existing.name = acc.name
      continue
    }
    if (acc.id === DEFAULT_ACCOUNT_ID) {
      base.accounts.unshift({ ...acc, configDir: null, isDefault: true })
      continue
    }
    const configDir = newConfigDir(acc.id)
    base.accounts.push({ ...acc, configDir, isDefault: false })
    created.push(configDir)
  }
  if (onlyDefault && imported?.defaultAccountId && base.accounts.some((a) => a.id === imported.defaultAccountId)) {
    base.defaultAccountId = imported.defaultAccountId
  }
  return { group: base, created }
}

export type HostLike = {
  id: string
  name?: unknown
  host?: unknown
  port?: unknown
  username?: unknown
  jumpHostId?: unknown
  elevation?: string
  credentialId?: string
  authSource?: string
} & HostSecrets

/** A saved server the import pointed somewhere else, and what was done so this machine's
 *  secrets do not follow it there. */
export interface HostAddressChange {
  id: string
  name: string
  /** 'secrets-dropped': its own saved secrets were not kept. 'address-kept': its login
   *  comes from a shared credential or its group, so this machine's address stayed. */
  kept: 'secrets-dropped' | 'address-kept'
}

/** Where a host's login goes. A host logging in with its own fields also sends its user. */
const LINKED_ADDRESS_FIELDS = ['host', 'port', 'jumpHostId'] as const
const OWN_ADDRESS_FIELDS = [...LINKED_ADDRESS_FIELDS, 'username'] as const

/**
 * Merge SSH hosts (or shared credentials, which hold the same secrets) by id: imported fields
 * win, and a secret the import lacks is kept from here. A kept elevation password is dropped
 * when the merged entry no longer uses one (its elevation mode is not `other`), as saving it
 * from the form would, and a host that now links a shared credential, or inherits its
 * group's, keeps no secret of its own.
 *
 * A server whose imported entry has another address (host, port, gateway, or its user when it
 * logs in with its own fields) does not take this machine's secrets there: its own kept ones
 * are dropped, and one whose login comes from a shared credential or its group, whose secret
 * is not on the entry, keeps this machine's address. Compared exactly: a false difference
 * only costs typing the password again. Each such server is added to `changes`. Secrets the
 * file itself carries are the file's own, and go wherever it says.
 */
export function mergeHosts<T extends HostLike>(local: T[], imported: T[], changes: HostAddressChange[] = []): T[] {
  const out = local.map((h) => ({ ...h }))
  for (const h of imported) {
    if (!h || typeof h.id !== 'string') continue
    const idx = out.findIndex((x) => x.id === h.id)
    if (idx < 0) {
      out.push({ ...h })
      continue
    }
    const prev = out[idx]
    const merged: T = { ...h }
    const own = hostAuthSource(h) === 'own'
    // Only servers have an address; a shared credential is a login, wherever it is used.
    const moved = 'host' in prev && (own ? OWN_ADDRESS_FIELDS : LINKED_ADDRESS_FIELDS).some((f) => prev[f] !== h[f])
    const name = typeof h.name === 'string' && h.name ? h.name : h.id
    if (moved && !own) {
      for (const f of LINKED_ADDRESS_FIELDS) {
        if (prev[f] === undefined) delete merged[f]
        else merged[f] = prev[f] as T[typeof f]
      }
      changes.push({ id: h.id, name, kept: 'address-kept' })
    }
    const dropLocal = moved && own
    for (const k of SECRET_FIELDS) {
      const v = h[k] || (dropLocal ? undefined : prev[k])
      if (v) merged[k] = v as T[SecretField]
      else delete merged[k]
    }
    if (merged.elevation !== 'other') delete merged.elevationPassword
    if (hostAuthSource(merged) !== 'own') for (const k of SECRET_FIELDS) delete merged[k]
    // Reported only when a secret the merge would otherwise have kept was left behind.
    const lost = SECRET_FIELDS.some((k) => prev[k] && !h[k] && (k !== 'elevationPassword' || merged.elevation === 'other'))
    if (dropLocal && lost) changes.push({ id: h.id, name, kept: 'secrets-dropped' })
    out[idx] = merged
  }
  return out
}

/** The hosts as they travel: no secrets in the clear. Every field in SECRET_FIELDS goes to
 *  the secrets payload (which is only exported encrypted), so a secret added later travels
 *  the same way without touching this. */
export function splitHostSecrets<T extends HostLike>(hosts: T[]): { hosts: Omit<T, SecretField>[]; secrets: SecretsPayload['ssh'] } {
  const secrets: SecretsPayload['ssh'] = {}
  const out = hosts.map((h) => {
    const found: HostSecrets = {}
    for (const k of SECRET_FIELDS) {
      const v = h[k]
      if (typeof v === 'string' && v) found[k] = v
    }
    if (Object.keys(found).length) secrets[h.id] = found
    return stripSecrets(h)
  })
  return { hosts: out, secrets }
}

/**
 * A companion list (todos.json or notes.json) merged by id: imported items this machine
 * lacks are appended, one it already has stays as it is here. null when nothing is new,
 * or when either side is not a JSON array (the local file is then left alone).
 */
export function mergeCompanionList(localText: string | null, importedText: string): string | null {
  let local: unknown = []
  let imported: unknown
  try {
    if (localText !== null) local = JSON.parse(localText)
    imported = JSON.parse(importedText)
  } catch {
    return null
  }
  if (!Array.isArray(local) || !Array.isArray(imported)) return null
  const id = (x: unknown): string | null =>
    isObj(x) && typeof (x as { id?: unknown }).id === 'string' ? ((x as { id: string }).id) : null
  const have = new Set(local.map(id).filter((x): x is string => x !== null))
  const added = imported.filter((x) => {
    const k = id(x)
    if (k === null || have.has(k)) return false
    have.add(k)
    return true
  })
  if (!added.length) return null
  return JSON.stringify([...local, ...added], null, 2)
}

/**
 * Host-key trust: entries this machine has not seen are added; one it has verified stays.
 * The one exception fills in rather than replaces: a local fingerprint-only entry takes the
 * imported type and key when the fingerprints are equal, since that key is the one already
 * trusted here.
 * An imported entry is taken only as a first connection could have left it: under the exact
 * store key trustKey writes for a literal host (canonicalTrustKey), and with a key that is
 * what it claims to be (verifiedTrustEntry). Anything else is left out and counted in
 * `refused`; a `*` entry would otherwise become a known_hosts line that matches every server.
 */
export function mergeTrust(local: Record<string, unknown>, imported: Record<string, unknown>): { trust: Record<string, unknown>; refused: number } {
  const merged: Record<string, unknown> = { ...local }
  let refused = 0
  for (const [storeKey, raw] of Object.entries(imported)) {
    const endpoint = canonicalTrustKey(storeKey)
    const theirs = endpoint === null ? null : verifiedTrustEntry(raw)
    if (endpoint === null || !theirs) {
      refused++
      continue
    }
    if (!Object.prototype.hasOwnProperty.call(merged, endpoint)) {
      merged[endpoint] = theirs
      continue
    }
    const mine = parseTrustEntry(merged[endpoint])
    if (!mine || mine.key || !theirs.type || !theirs.key || theirs.fp !== mine.fp) continue
    merged[endpoint] = { fp: mine.fp, type: theirs.type, key: theirs.key } satisfies TrustEntry
  }
  return { trust: merged, refused }
}

// ─── Team mode ────────────────────────────────────────────────────────────────
//
// A team file hands a colleague the servers one works on: where they are and how they are
// grouped, never how to get in. screenTeamProfile alone decides what of a profile line a team
// file carries. The export runs the profile it read through it; the import runs whatever a team
// file holds through it again and counts what it had to take out, so a file that says team is
// held to these rules by what it contains, not by what its header claims about it.

/** The server fields a team file carries. */
export const TEAM_HOST_FIELDS = ['id', 'name', 'host', 'port', 'username', 'authType', 'groupId', 'jumpHostId', 'production', 'tags'] as const

/**
 * The server fields a team file never carries, secrets aside: a login or a link to one, a key
 * path on this disk, what makes a machine run something (tunnels that start on their own, VPN
 * up and down lines run through sudo, the remote CLI path and folder), the user's own notes and
 * favourites, elevation, which is about this user's rights on the server, and the services
 * this user's Status pane watches there.
 */
export const TEAM_HOST_LEFT_OUT = [
  'authSource',
  'credentialId',
  'privateKeyPath',
  'remotePath',
  'claudePath',
  'codexPath',
  'agyPath',
  'elevation',
  'elevateCommand',
  'favorite',
  'notes',
  'forwards',
  'vpns',
  'vpnId',
  'vpnAutoUp',
  'statusServices'
] as const

// Every server field is classified for team files too: one added later fails the typecheck
// here instead of travelling to a colleague by default.
type UnclassifiedTeamHostField = Exclude<
  keyof SshHost,
  (typeof TEAM_HOST_FIELDS)[number] | (typeof TEAM_HOST_LEFT_OUT)[number] | SecretField
>
const everyTeamHostFieldClassified: [UnclassifiedTeamHostField] extends [never] ? true : UnclassifiedTeamHostField = true
void everyTeamHostFieldClassified

/** A server group as a team file carries it: its name and its gateway, never its credential or VPN. */
export const TEAM_GROUP_FIELDS = ['id', 'name', 'jumpHostId'] as const

const AUTH_TYPES: readonly unknown[] = ['password', 'key', 'agent']

/** profile.json files that are logins or accounts, and ones that are settings. */
const TEAM_ACCOUNT_FILES = ['accounts.json', 'provider-accounts.json', 'auth-state.json']
const TEAM_SETTINGS_FILES = ['config.json', 'store.json']

const pick = (v: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const k of keys) if (v[k] !== undefined) out[k] = v[k]
  return out
}

/** A server as a team file carries it. One whose login comes from a shared credential or its
 *  group has no user or auth type of its own, so it travels without them. */
export function teamHost(h: Record<string, unknown>): Record<string, unknown> {
  const out = pick(h, TEAM_HOST_FIELDS)
  if (hostAuthSource(h) !== 'own') {
    delete out.username
    delete out.authType
  }
  if (out.authType !== undefined && !AUTH_TYPES.includes(out.authType)) delete out.authType
  return out
}

export function teamGroup(g: Record<string, unknown>): Record<string, unknown> {
  return pick(g, TEAM_GROUP_FIELDS)
}

export function emptyTeamRefusals(): TeamRefusals {
  return { hostKeys: 0, secrets: 0, credentials: 0, ledger: 0, accounts: 0, settings: 0, other: 0 }
}

export function teamRefusalTotal(r: TeamRefusals): number {
  return r.hostKeys + r.secrets + r.credentials + r.ledger + r.accounts + r.settings + r.other
}

/**
 * The profile line a team file carries: servers (teamHost) and server groups (teamGroup), and
 * nothing else; no secrets envelope, no shared credentials, no server keys, no accounts, no
 * settings, no folders (the ledger, sprints, planner, companion, assistant). `refused` counts
 * what was taken out, by kind; an export ignores it, an import reports it.
 */
export function screenTeamProfile(profile: ProfileLine): { profile: ProfileLine; refused: TeamRefusals } {
  const refused = emptyTeamRefusals()
  if (profile.secrets) refused.secrets++
  refused.credentials += profile.sshCredentials.length

  const json: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(profile.json)) {
    if (name === 'ssh-groups.json') {
      const groups = isObj(value) && Array.isArray(value.groups) ? value.groups.filter(isObj) : []
      for (const g of groups) if (typeof g.credentialId === 'string' && g.credentialId) refused.credentials++
      if (groups.length) json[name] = { groups: groups.map(teamGroup) }
    } else if (name === 'ssh-trust.json') {
      refused.hostKeys += isObj(value) ? Object.keys(value).length : 1
    } else if (TEAM_ACCOUNT_FILES.includes(name)) refused.accounts++
    else if (TEAM_SETTINGS_FILES.includes(name)) refused.settings++
    else refused.other++
  }

  for (const [name, files] of Object.entries(profile.dirs)) {
    const n = isObj(files) ? Object.keys(files).length : 1
    if ((SEALED_DIRS as readonly string[]).includes(name)) refused.ledger += n
    else refused.other += n
  }

  const sshHosts = profile.sshHosts.map((h) => {
    for (const k of SECRET_FIELDS) if (typeof h[k] === 'string' && h[k]) refused.secrets++
    if (hostAuthSource(h) !== 'own') refused.credentials++
    return teamHost(h)
  })

  return { profile: { type: 'profile', json, dirs: {}, sshHosts, sshCredentials: [] }, refused }
}

/** The fields of a chat record that name the exporter's CLI accounts: a team file carries none. */
export const TEAM_CHAT_LEFT_OUT = ['accountId', 'accountName', 'codexAccountId', 'codexAccountName', 'geminiAccountId', 'geminiAccountName'] as const

/** A chat record as a team file carries it, and whether it named an account (counted on import).
 *  Without them the chat goes to the default account of whoever imports it. */
export function teamChatRecord(record: Record<string, unknown>): { record: Record<string, unknown>; hadAccount: boolean } {
  const out = { ...record }
  let hadAccount = false
  for (const k of TEAM_CHAT_LEFT_OUT) {
    if (out[k] !== undefined) hadAccount = true
    delete out[k]
  }
  return { record: out, hadAccount }
}

/** A body line a team file must not carry, and the kind it is counted under; null when it may.
 *  A sealed line is ledger: a team file has no passphrase to seal anything under. */
export function teamLineRefusal(line: BundleLine): keyof TeamRefusals | null {
  return line.type === 'sealed' ? 'ledger' : null
}

/** A project's file travels: every file in a personal file, transcripts only in a team file
 *  (Claude Code keeps other things in a project folder, such as its memory, that are not a
 *  colleague's to receive). */
export function projectFileTravels(mode: ExportMode, rel: string, provider: 'claude' | 'codex'): boolean {
  return mode === 'personal' || isTranscriptRel(rel, provider)
}

/** What an export does with a request. A team file never takes a passphrase, so it holds no
 *  secrets and no sealed ledger, and never Argos's own conversations and facts. Anything but
 *  'team' is personal, as files written before the modes were. */
export function exportOptions(req: ExportRequest): {
  mode: ExportMode
  projects: string[]
  includeRemoteChats: boolean
  includeAssistant: boolean
  passphrase: string
} {
  const mode: ExportMode = req.mode === 'team' ? 'team' : 'personal'
  const projects = Array.isArray(req.projects) ? req.projects.filter((p): p is string => typeof p === 'string') : []
  const includeRemoteChats = req.includeRemoteChats === true
  if (mode === 'team') return { mode, projects, includeRemoteChats, includeAssistant: false, passphrase: '' }
  return {
    mode,
    projects,
    includeRemoteChats,
    includeAssistant: req.includeAssistant === true,
    passphrase: typeof req.passphrase === 'string' ? req.passphrase : ''
  }
}

/**
 * A team file's servers, made ready for mergeHosts against this machine's.
 *
 * A server new here logs in with its own fields, which a team file leaves empty: it never takes
 * its group's credential nor links one, so a server the file adds cannot carry a login of this
 * machine to the address the file gives it.
 *
 * A server this machine already has keeps everything a team file does not carry (its login and
 * the link to its credential, its key path, tunnels, VPNs, notes) and its group and auth type,
 * which decide how it logs in. The address, gateway and user the file gives then go through
 * mergeHosts' own rules, which drop this machine's secrets, or keep this machine's address, when
 * they differ. No secret of this machine is on the entry handed over, so mergeHosts decides
 * alone whether one stays.
 */
export function teamHostsForMerge<T extends HostLike>(local: T[], imported: Record<string, unknown>[]): T[] {
  const out: T[] = []
  for (const raw of imported) {
    if (!isObj(raw) || typeof raw.id !== 'string') continue
    const h = teamHost(raw)
    const prev = local.find((x) => x.id === h.id)
    if (!prev) {
      out.push({
        ...h,
        authSource: 'own',
        authType: AUTH_TYPES.includes(h.authType) ? h.authType : 'password',
        username: typeof h.username === 'string' ? h.username : ''
      } as unknown as T)
      continue
    }
    const entry: Record<string, unknown> = { ...stripSecrets(prev), ...h }
    const keep: string[] = ['groupId', 'authType']
    if (hostAuthSource(prev) !== 'own') keep.push('username')
    for (const k of keep) {
      const v = (prev as Record<string, unknown>)[k]
      if (v === undefined) delete entry[k]
      else entry[k] = v
    }
    out.push(entry as T)
  }
  return out
}

/** A team file's server groups merged into this machine's: a new group comes with its name and
 *  gateway only; a group this machine has stays exactly as it is here, since its credential and
 *  gateway decide how its servers log in and which way they go. */
export function mergeTeamGroups(local: SshGroup[], imported: SshGroup[]): SshGroup[] {
  const out = local.map((g) => ({ ...g }))
  for (const g of imported) {
    if (out.some((x) => x.id === g.id)) continue
    out.push(teamGroup(g as unknown as Record<string, unknown>) as unknown as SshGroup)
  }
  return out
}

// ─── Chats ↔ projects ─────────────────────────────────────────────────────────

/** A comparable spelling of a project folder: forward slashes, no trailing one, case-folded on Windows. */
export function projectPathKey(p: string, opts: { wsl: boolean; windows: boolean }): string {
  let s = p
  if (opts.wsl) {
    // `\\wsl.localhost\Distro\home\x` and `/home/x` are the same folder.
    s = s.replace(/^[\\/]{2}wsl(?:\.localhost|\$)[\\/][^\\/]+/i, '')
    s = s.replace(/\\/g, '/')
    if (!s.startsWith('/')) s = '/' + s
    return s.replace(/\/+$/, '') || '/'
  }
  s = s.replace(/\\/g, '/').replace(/\/+$/, '')
  return opts.windows ? s.toLowerCase() : s
}

/** True for a chat that runs on an SSH host: its folder is not on this machine. */
export function isRemoteChat(record: Record<string, unknown>): boolean {
  return typeof record.remoteHostId === 'string' && !!record.remoteHostId
}

/**
 * The source a chat's transcripts live in, as `getSources` names it, or null for one that
 * has none here (remote, Gemini).
 */
export function chatSourceId(
  record: Record<string, unknown>,
  defaults: { claudeAccountId: string; codexAccountId: string }
): string | null {
  if (isRemoteChat(record)) return null
  const provider = typeof record.provider === 'string' ? record.provider : 'claude'
  // Codex typed into a distro's shell writes to that distro's ~/.codex.
  if (typeof record.wslDistro === 'string' && record.wslDistro) {
    return provider === 'codex' ? `codex-wsl:${record.wslDistro}` : `wsl:${record.wslDistro}`
  }
  if (provider === 'codex') {
    const id = typeof record.codexAccountId === 'string' && record.codexAccountId ? record.codexAccountId : defaults.codexAccountId
    return id === DEFAULT_ACCOUNT_ID ? 'codex' : `codex:${id}`
  }
  if (provider === 'claude') {
    const id = typeof record.accountId === 'string' && record.accountId ? record.accountId : defaults.claudeAccountId
    return id === DEFAULT_ACCOUNT_ID ? 'local' : `account:${id}`
  }
  return null
}

export interface SelectedProject {
  sourceId: string
  kind: 'local' | 'wsl'
  realPath: string
}

/**
 * Which chat records travel with the selected projects: those whose folder and source
 * match one of them (a chat on another provider with no source of its own, Gemini, goes
 * when its folder matches any selected local project), plus remote chats when asked.
 */
export function selectChats(
  records: Record<string, unknown>[],
  selected: SelectedProject[],
  opts: { includeRemote: boolean; windows: boolean; claudeAccountId: string; codexAccountId: string }
): Record<string, unknown>[] {
  const bySource = new Set(
    selected.map((p) => `${p.sourceId}|${projectPathKey(p.realPath, { wsl: p.kind === 'wsl', windows: opts.windows })}`)
  )
  const localPaths = new Set(
    selected.filter((p) => p.kind === 'local').map((p) => projectPathKey(p.realPath, { wsl: false, windows: opts.windows }))
  )
  return records.filter((r) => {
    if (isRemoteChat(r)) return opts.includeRemote
    const projectPath = typeof r.projectPath === 'string' ? r.projectPath : ''
    if (!projectPath) return false
    const wsl = typeof r.wslDistro === 'string' && !!r.wslDistro
    const key = projectPathKey(projectPath, { wsl, windows: opts.windows })
    const sourceId = chatSourceId(r, opts)
    if (sourceId) return bySource.has(`${sourceId}|${key}`)
    return !wsl && localPaths.has(key)
  })
}

/** The account id a source id belongs to, for the bundle. */
export function sourceAccountId(sourceId: string): string {
  if (sourceId.startsWith('account:')) return sourceId.slice('account:'.length)
  if (sourceId.startsWith('codex:')) return sourceId.slice('codex:'.length)
  return DEFAULT_ACCOUNT_ID
}

export const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** The fields of a chat record that name a CLI conversation. The chat's terminal puts the
 *  first three bare on the CLI's command line (`--resume <id>`, `--session-id <id>`). */
export const CHAT_CLI_ID_FIELDS = ['claudeSessionId', 'terminalSessionId', 'agyConversationId', 'codexThreadId'] as const

/**
 * An imported chat record whose ids are all of the shape Argos and the CLIs write: its own id
 * a CHAT_ID, and each CLI conversation id it names one safeResumeId accepts. A record with
 * any other id, such as `--dangerously-skip-permissions` as its Claude session, is refused
 * whole rather than repaired.
 */
export function chatRecordIdsOk(record: Record<string, unknown>): boolean {
  if (typeof record.id !== 'string' || !CHAT_ID.test(record.id)) return false
  return CHAT_CLI_ID_FIELDS.every((k) => {
    const v = record[k]
    return v === undefined || v === null || v === '' || safeResumeId(v) !== null
  })
}

/** A file name for an archived chat transcript, or null if it is anything else. */
export function safeMdName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  if (!/^[^\\/:*?"<>|]+\.md$/.test(name) || name.startsWith('.')) return null
  return name
}

// ─── Argos, the assistant (labs): opt-in ──────────────────────────────────────
//
// Its folder (userData/assistant) is not in PROFILE_DIRS: its conversations and facts travel
// only when the user ticks them in the export dialog, under `dirs.assistant`, which a build
// that does not know them ignores. usage.json never travels: it is this machine's spend
// tally, which the daily budget reads, and a copy would count the other machine's spend here.

export const ASSISTANT_DIR = 'assistant'
export const ASSISTANT_FACTS_FILE = 'facts.json'
const ASSISTANT_CONVERSATIONS = 'conversations'

/** What a bundle-relative path under `assistant/` is, or null for anything that does not travel. */
export type AssistantRel = { kind: 'facts' } | { kind: 'day'; day: string }

export function assistantRel(rel: unknown): AssistantRel | null {
  if (rel === ASSISTANT_FACTS_FILE) return { kind: 'facts' }
  if (typeof rel !== 'string') return null
  const parts = rel.split('/')
  if (parts.length !== 2 || parts[0] !== ASSISTANT_CONVERSATIONS) return null
  const day = dayOfFileName(parts[1])
  return day ? { kind: 'day', day } : null
}

/** The bundle-relative path of a day's conversation file. */
export const assistantDayRel = (day: string): string => `${ASSISTANT_CONVERSATIONS}/${dayFileName(day)}`

/** A day still inside retention: the same boundary the store prunes by. */
export function assistantDayKept(day: string, now: number, retentionDays: number): boolean {
  return expiredFiles([dayFileName(day)], now, retentionDays).length === 0
}

/**
 * The assistant settings that will apply after an import: the imported config.json replaces
 * this machine's, so its `assistantPrefs` (cleaned over the defaults, as config.ts loads them)
 * win; with no config.json in the bundle, this machine's stay.
 */
export function assistantPrefsAfterImport(importedConfig: unknown, local: AssistantPrefs): AssistantPrefs {
  if (!isObj(importedConfig)) return local
  return cleanAssistantPrefs(ASSISTANT_PREFS_DEFAULTS, importedConfig.assistantPrefs)
}

/** A merge that wrote nothing because one side is not what it should be. 'bad-local': the
 *  file here does not parse or has the wrong shape, and is left alone. */
export type AssistantMergeRefusal = { kind: 'bad-local' } | { kind: 'bad-import' }

const parseText = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export type FactsMerge =
  | { kind: 'write'; file: FactsFile; added: number; dropped: number }
  | { kind: 'none'; dropped: number }
  | AssistantMergeRefusal

/**
 * facts.json merged: the facts here stay, in their order; an imported one is added when its id
 * and its text (case aside, as addFactTo compares) are both new, until the cap. What the cap
 * leaves out is counted in `dropped`, never made room for.
 */
export function mergeAssistantFacts(localText: string | null, importedText: string): FactsMerge {
  const local = localText === null ? { v: STORE_VERSION, facts: [] } : parseText(localText)
  if (!isFactsFile(local)) return { kind: 'bad-local' }
  const imported = parseText(importedText)
  if (!isFactsFile(imported)) return { kind: 'bad-import' }
  const facts = cleanFacts(local.facts)
  const ids = new Set(facts.map((f) => f.id))
  const texts = new Set(facts.map((f) => f.text.toLowerCase()))
  let added = 0
  let dropped = 0
  for (const f of cleanFacts(imported.facts)) {
    const key = f.text.toLowerCase()
    if (ids.has(f.id) || texts.has(key)) continue
    if (facts.length >= FACTS_MAX) {
      dropped++
      continue
    }
    facts.push(f)
    ids.add(f.id)
    texts.add(key)
    added++
  }
  if (!added) return { kind: 'none', dropped }
  return { kind: 'write', file: { v: STORE_VERSION, facts }, added, dropped }
}

export type DayMerge = { kind: 'write'; file: ConversationDayFile; added: number } | { kind: 'none' } | AssistantMergeRefusal

/**
 * One day's conversation file merged: the turns here stay as they are; an imported turn with
 * an id this day lacks is added. The imported file must be for `day`.
 */
export function mergeAssistantDay(localText: string | null, importedText: string, day: string): DayMerge {
  const local = localText === null ? { v: STORE_VERSION, day, turns: [] } : parseText(localText)
  if (!isConversationDayFile(local) || local.day !== day) return { kind: 'bad-local' }
  const imported = parseText(importedText)
  if (!isConversationDayFile(imported) || imported.day !== day) return { kind: 'bad-import' }
  const turns = cleanConversationDay(local)
  const ids = new Set(turns.map((t) => t.id))
  let added = 0
  for (const t of cleanConversationDay(imported)) {
    if (ids.has(t.id)) continue
    turns.push(t)
    ids.add(t.id)
    added++
  }
  if (!added) return { kind: 'none' }
  turns.sort((a, b) => a.at - b.at)
  return { kind: 'write', file: { v: STORE_VERSION, day, turns }, added }
}
