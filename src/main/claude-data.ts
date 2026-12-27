import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { app } from 'electron'
import { costFromUsage, splitCacheWrite } from './providers/cost'
import { priceListDate } from './list-prices-pure'
import { iterJsonl, iterJsonlEntries, sniffCwd } from './jsonl'
import {
  boilerplateKeys,
  isInjectedUserEntry,
  meaningfulUserText,
  previewKey,
  previewRestatesTitle,
  stripCommandBlocks,
  stripReminders
} from './transcript-text'
import {
  Matches,
  Segment,
  SearchSnippet,
  collectMatches,
  proseSegments,
  rawPrefilterable,
  searchableSegments,
  snippetText
} from './search-pure'
import {
  ASK_RESULT_PREFIX,
  AskDecision,
  stripPreviewBlocks,
  withDecisions
} from './ask-answers-pure'
import { getWslClaudeRoots, getWslCodexHomes } from './wsl'
import {
  codexTagKey,
  getArchivedProjects,
  getCodexSessionTags,
  projectKey,
  storeGet,
  storeSet
} from './store'
import { readJsonFile } from './json-file'
import { StatCache } from './transcript-cache-pure'
import { persistedStatCache } from './transcript-index'
import { goneFrom, type FieldsOf } from './transcript-index-pure'
import { ChatTail, chatTail } from './chat-status-pure'
import { createArtifactCollector } from './session-artifacts-pure'
import type { SessionArtifact } from '../shared/ipc-contract'
import { FileSearchResult, SearchDepth, SearchMemo, SearchRun, SearchRuns } from './search-cache-pure'
import { SignatureBuilder, inGoneProject, mayContain, queryWindows } from './search-index-pure'
import {
  pruneSignatures,
  rememberSignature,
  searchIndexReady,
  signatureFor,
  wouldKeepSignature
} from './search-index'
import { getAccounts } from './accounts'
import { getProviderAccounts } from './provider-accounts'
import { encodeProjectPath } from './codex-data-pure'
import { InFlight, isUsageCacheFresh } from './usage-pure'
import {
  FileWindowState,
  HOUR,
  TAIL_CHECK_BYTES,
  UsageEvent,
  emptyWindows,
  parseWindowStates,
  planRead,
  pruneEvents,
  takeLines,
  windowsCheckDue,
  windowsFrom
} from './usage-windows-pure'
import {
  CodexSource,
  codexProjects,
  codexSessions,
  codexSources,
  codexWslSources,
  codexTranscript,
  invalidateCodexScan
} from './codex-data'

// ─── Sources (local + WSL distros) ──────────────────────────────────────────

export interface SourceAccount {
  email?: string
  org?: string
  plan?: string
}

/**
 * Which CLI wrote the transcripts a source holds.
 *
 * Absent means 'claude' everywhere it is optional — the field was added when Codex
 * transcripts joined the Projects view, and nothing that predates it is Codex.
 */
export type SourceProvider = 'claude' | 'codex'

export interface ClaudeSource {
  id: string // 'local' | 'account:<id>' | 'wsl:<distro>' | 'codex' | 'codex:<id>' | 'codex-wsl:<distro>'
  label: string // 'Local' | distro name | 'Codex'
  kind: 'local' | 'wsl'
  distro?: string
  projectsDir: string
  claudeJsonPath: string
  account?: SourceAccount
  provider: SourceProvider
  /**
   * Set only when `provider === 'codex'`. Codex stores nothing under `projectsDir`
   * — it has no per-project directory at all — so every path in this file that walks
   * one has to hand a Codex source to codex-data.ts instead. Carrying the reader's
   * own source object is what makes that a one-line delegation rather than a second
   * copy of the discovery.
   */
  codex?: CodexSource
}

function readAccount(claudeJsonPath: string): SourceAccount | undefined {
  try {
    const raw = readJsonFile<any>(claudeJsonPath)
    const a = raw.oauthAccount
    if (!a || typeof a !== 'object') return undefined
    const plan =
      a.organizationType === 'claude_team'
        ? 'Team'
        : a.billingType === 'stripe_subscription'
          ? 'Pro'
          : a.billingType
            ? 'Paid'
            : 'Free'
    return { email: a.emailAddress, org: a.organizationName, plan }
  } catch {
    return undefined
  }
}

export function localSource(): ClaudeSource {
  const claudeJsonPath = path.join(os.homedir(), '.claude.json')
  return {
    id: 'local',
    label: 'Local',
    kind: 'local',
    projectsDir: path.join(os.homedir(), '.claude', 'projects'),
    claudeJsonPath,
    account: readAccount(claudeJsonPath),
    provider: 'claude'
  }
}

/**
 * A Codex home dressed as a source.
 *
 * `projectsDir` and `claudeJsonPath` are filled with the Codex paths that stand in
 * the same relation — the sessions root and the thread-name index — so nothing
 * downstream ever holds an empty string, but neither is read through the Claude Code
 * layout: every walk of `projectsDir` in this file returns early for a Codex source.
 */
function codexAsSource(src: CodexSource): ClaudeSource {
  return {
    id: src.id,
    label: src.label,
    kind: src.kind ?? 'local',
    distro: src.distro,
    projectsDir: src.sessionsDir,
    claudeJsonPath: src.indexPath,
    provider: 'codex',
    codex: src
  }
}

// Cache discovered sources briefly so navigating Usage/Projects doesn't re-probe WSL.
let sourceCache: { at: number; sources: ClaudeSource[] } | null = null
// What a background poll saw without waking anything. Kept apart so a user action never
// gets a list that is missing the distros that were asleep at the time.
let sleepSafeCache: { at: number; sources: ClaudeSource[] } | null = null

/** `wake` false: leave stopped WSL distros stopped (they are not listed). Polls pass false. */
export async function getSources(force = false, wake = true): Promise<ClaudeSource[]> {
  const now = Date.now()
  if (!force && sourceCache && now - sourceCache.at < 30000) return sourceCache.sources
  if (!wake && !force && sleepSafeCache && now - sleepSafeCache.at < 30000) return sleepSafeCache.sources
  // A forced re-probe is the user asking for fresh data, and the Codex reader keeps a
  // cache of its own that would otherwise outlive it by up to 30s.
  if (force) invalidateCodexScan()
  const sources: ClaudeSource[] = [localSource()]
  // Each non-default account runs with CLAUDE_CONFIG_DIR pointed at its own configDir
  // (see accounts.ts), so its transcripts land under <configDir>/projects rather than
  // ~/.claude/projects — without this, chats run under those accounts are invisible to
  // Projects/Resume even though they're on disk.
  for (const account of getAccounts()) {
    if (!account.configDir) continue
    const claudeJsonPath = path.join(account.configDir, '.claude.json')
    sources.push({
      id: `account:${account.id}`,
      label: account.name,
      kind: 'local',
      projectsDir: path.join(account.configDir, 'projects'),
      claudeJsonPath,
      account: readAccount(claudeJsonPath),
      provider: 'claude'
    })
  }
  // Codex homes, discovered the same way and just as cheaply — `codexSources` only
  // stats each candidate's `sessions/` dir. A machine without Codex adds no rows.
  // Each non-default Codex account keeps its own CODEX_HOME with its own `sessions/`
  // tree (see provider-accounts.ts), so its conversations are invisible unless its
  // home is listed too — the same reason the Claude accounts are walked above.
  try {
    const codexAccounts = getProviderAccounts('codex')
      .filter((a) => a.configDir)
      .map((a) => ({ id: a.id, name: a.name, home: a.configDir as string }))
    for (const src of codexSources(codexAccounts)) sources.push(codexAsSource(src))
  } catch {
    // A broken Codex install must never cost the Claude Code sources.
  }
  try {
    for (const root of await getWslClaudeRoots(wake)) {
      sources.push({
        id: `wsl:${root.distro}`,
        label: root.distro,
        kind: 'wsl',
        distro: root.distro,
        projectsDir: root.projectsDir,
        claudeJsonPath: root.claudeJsonPath,
        account: readAccount(root.claudeJsonPath),
        provider: 'claude'
      })
    }
  } catch {
    // WSL probing failed — local only
  }
  // Codex run from a distro's shell keeps its conversations in that distro's ~/.codex.
  // Listed and filed like any Codex home; never launched from (see CodexSource.kind).
  try {
    for (const src of codexWslSources(await getWslCodexHomes(wake))) sources.push(codexAsSource(src))
  } catch {
    // Same as above: a distro that cannot be read costs only its own rows.
  }
  if (wake) sourceCache = { at: now, sources }
  else sleepSafeCache = { at: now, sources }
  return sources
}

export async function resolveSource(id: string): Promise<ClaudeSource | null> {
  if (id === 'local') return localSource()
  return (await getSources()).find((s) => s.id === id) ?? null
}

/**
 * The Codex reader's own source for this id, or null if the id names a Claude Code
 * one. The single place the "is this Codex" question is asked by the read paths.
 */
export async function resolveCodexFor(sourceId: string): Promise<CodexSource | null> {
  const src = await resolveSource(sourceId)
  return src?.provider === 'codex' ? (src.codex ?? null) : null
}

export interface SourceInfo {
  id: string
  label: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  provider?: SourceProvider
}
export async function listSources(): Promise<SourceInfo[]> {
  return (await getSources(true)).map((s) => ({
    id: s.id,
    label: s.label,
    kind: s.kind,
    distro: s.distro,
    account: s.account,
    provider: s.provider
  }))
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CCProject {
  encodedDir: string
  realPath: string
  name: string
  /** Transcripts sitting directly in the project directory. */
  sessionCount: number
  /** Transcripts in the project's `archived/` subdirectory. */
  archivedCount: number
  lastActive: number
  sourceId: string
  sourceLabel: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  /** Which CLI wrote this project's transcripts. Absent means Claude Code. */
  provider?: SourceProvider
  /**
   * Filed away by the user — a preference, not a directory. Orthogonal to archiving
   * a *session*, which moves a file.
   */
  archived: boolean
}

export interface CCSessionMeta {
  sessionId: string
  encodedDir: string
  realPath: string
  title: string
  preview: string
  messageCount: number
  model?: string
  createdAt: number
  updatedAt: number
  sourceId: string
  kind: 'local' | 'wsl'
  distro?: string
  /**
   * Which CLI wrote this transcript. Absent means Claude Code.
   *
   * Load-bearing, not decoration: a `codex` session is NOT resumable by the Claude
   * Code CLI — its id means nothing to `claude --resume` — so anything that reopens a
   * session has to branch on this rather than assume.
   */
  provider?: SourceProvider
  /** Effective tag set — the last `custom-tags` entry in the transcript wins. */
  tags: string[]
  /**
   * The preview adds nothing over the title, or is an opening shared by enough
   * sessions in this project to be a template rather than a subject. The UI hides
   * it; the text is kept so the decision stays inspectable.
   */
  previewRedundant: boolean
  /** Sitting in the project's `archived/` subdirectory rather than beside it. */
  archived: boolean
  /** The claude.ai artifacts it created or updated, newest first. */
  artifacts: SessionArtifact[]
}

/**
 * Just enough of a conversation to decide whether to reopen it.
 *
 * `last` matters more than `first` and is the reason this exists: what a session
 * opened with is often a slash command shared by thirty others, while where it
 * stopped is what answers "do I need to go back in".
 */
export interface SessionPeek {
  first: string
  last: string
  lastRole: 'user' | 'assistant'
  costUsd: number | null
}

export async function readSessionPeek(
  sourceId: string,
  encodedDir: string,
  sessionId: string,
  archived = false
): Promise<SessionPeek | null> {
  // Codex keeps its transcripts in a date tree, so `safeSessionPath` refuses them by
  // design. Peeking still has to work, or every Codex row in Projects opens an empty
  // panel — the cost is 0 because Codex logs no per-message usage.
  const codex = await resolveCodexFor(sourceId)
  if (codex) {
    const messages = await codexTranscript(codex, sessionId)
    const texts = messages.filter((m) => m.text)
    const lastMessage = texts[texts.length - 1]
    return {
      first: texts[0]?.text.slice(0, 400) ?? '',
      last: lastMessage?.text.slice(0, 700) ?? '',
      lastRole: lastMessage?.role ?? 'assistant',
      costUsd: 0
    }
  }
  const full = await safeSessionPath(sourceId, encodedDir, sessionId, archived)
  if (!full) return null
  return peekFile(full)
}

// A peek reads the whole transcript (the cost is a sum over every message), and the
// same row is often clicked again. Kept per file while its mtime and size hold.
const peekCache = new StatCache<SessionPeek>(256)

/** Exported for the tests. */
export function clearPeekCache(): void {
  peekCache.clear()
}

/** The peek of one transcript file, reused while the file is unchanged. Exported for the tests. */
export async function peekFile(full: string): Promise<SessionPeek> {
  // Stat before reading, as readChatFile does: a write landing mid-read leaves a stamp
  // older than the file, so the next call reads again.
  let stamp: { mtimeMs: number; size: number } | null = null
  try {
    const st = await fs.promises.stat(full)
    stamp = { mtimeMs: st.mtimeMs, size: st.size }
    const hit = peekCache.get(full, st.mtimeMs, st.size)
    if (hit) return hit
  } catch {
    // No stamp: read as before and keep nothing.
  }

  let first = ''
  let last = ''
  let lastRole: 'user' | 'assistant' = 'assistant'
  let costUsd: number | null = 0
  const seen = new Set<string>()

  try {
    for await (const obj of iterJsonl(full)) {
      if (obj.type === 'assistant' && obj.message?.usage) {
        // Same dedupe as the usage sweep: resume re-logs an assistant message two or
        // three times, and without this a resumed conversation reads 2-3x its cost.
        const key = obj.message?.id ?? obj.requestId ?? obj.uuid
        if (!key || !seen.has(key)) {
          if (key) seen.add(key)
          // One message with no known price, and the total is not known either.
          const cost = costFromUsage(obj.message.model ?? 'unknown', obj.message.usage)
          costUsd = costUsd === null || cost === null ? null : costUsd + cost
        }
      }
      if (obj.type !== 'user' && obj.type !== 'assistant') continue
      if (!obj.message) continue

      // A skill's body or a task notification is not what this conversation was
      // about, and it is not where it left off either.
      if (obj.type === 'user' && isInjectedUserEntry(obj)) continue
      const text =
        obj.type === 'user'
          ? meaningfulUserText(obj.message.content)
          : stripCommandBlocks(stripReminders(plainText(obj.message.content))).replace(/\s+/g, ' ').trim()
      if (!text) continue

      if (!first) first = text.slice(0, 400)
      last = text.slice(0, 700)
      lastRole = obj.type
    }
  } catch {
    // A partial peek is still worth showing, but not worth keeping.
    return { first, last, lastRole, costUsd }
  }

  const peek: SessionPeek = { first, last, lastRole, costUsd }
  if (stamp) peekCache.set(full, stamp.mtimeMs, stamp.size, peek)
  return peek
}

export interface CCTranscriptMessage {
  role: 'user' | 'assistant'
  text: string
  thinking?: string
  toolCalls: { id: string; tool: string; input: unknown; result?: string; isError?: boolean }[]
  timestamp: number
  /**
   * The choices the owner made in an `AskUserQuestion`, when the pair could be
   * read. Present only on the message that carries them, and that message is the
   * owner's turn — a decision is his, not the tool's.
   */
  decisions?: AskDecision[]
}

// ─── Path helpers ───────────────────────────────────────────────────────────

function realPathMap(claudeJsonPath: string): Map<string, string> {
  const map = new Map<string, string>()
  try {
    const raw = readJsonFile<any>(claudeJsonPath)
    if (raw.projects && typeof raw.projects === 'object') {
      for (const realPath of Object.keys(raw.projects)) {
        map.set(encodePath(realPath), realPath)
      }
    }
  } catch {
    // ignore
  }
  return map
}

/**
 * The canonical implementation lives in codex-data-pure.ts, and this is the name the
 * rest of the app already calls it by. Both readers have to agree exactly — a folder
 * opened in Codex and in Claude Code must produce the same `encodedDir`, or Projects
 * shows it twice — and only a pure module is reachable from a unit test.
 */
export function encodePath(p: string): string {
  return encodeProjectPath(p)
}

/**
 * Whether a CLI started in `cwd` under the machine's default Claude config can
 * `claude --resume` the session `sessionId`: its transcript is in the folder Claude Code
 * keeps for conversations started in `cwd`. Used by a resumed ops intervention, whose
 * terminal runs under no account; a transcript under another account or folder would
 * not be found by that CLI either, so it is not looked for.
 */
export function localTranscriptExists(cwd: string, sessionId: string): boolean {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(sessionId)) return false
  try {
    return fs.existsSync(path.join(localSource().projectsDir, encodePath(cwd), `${sessionId}.jsonl`))
  } catch {
    return false
  }
}

function decodeFallback(encoded: string): string {
  let s = encoded.replace(/-/g, '/').replace(/\/{2,}/g, '/')
  s = s.replace(/^([A-Za-z])\//, '$1:/')
  return s
}

async function cwdFromSessions(dir: string): Promise<string | null> {
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return null
  }
  for (const file of files) {
    try {
      const cwd = await sniffCwd(path.join(dir, file))
      if (cwd) return cwd
    } catch {
      /* next file */
    }
  }
  return null
}

async function resolveRealPath(
  src: ClaudeSource,
  encodedDir: string,
  pathMap: Map<string, string>
): Promise<string> {
  return (
    pathMap.get(encodedDir) ??
    (await cwdFromSessions(path.join(src.projectsDir, encodedDir))) ??
    decodeFallback(encodedDir)
  )
}

/**
 * The real folder a project's transcript directory stands for — the same value
 * `getAllProjects` shows, resolved the same three ways.
 *
 * Exported so project-lifecycle.ts can ask for one project without listing every
 * project, and kept beside `realPathMap`/`resolveRealPath` so there is still exactly
 * one place that knows the order those fallbacks go in.
 *
 * For a WSL source the answer is a POSIX path, because that is what the distro's own
 * `.claude.json` records. It is not a path Windows `fs` can open — see
 * `posixToWslUnc`.
 */
export async function projectRealPath(src: ClaudeSource, encodedDir: string): Promise<string> {
  return resolveRealPath(src, encodedDir, realPathMap(src.claudeJsonPath))
}

/**
 * Resolve a transcript path, or null if the ids don't address one inside their own
 * source. Every write to a transcript must go through this.
 *
 * The renderer supplies `encodedDir` and `sessionId` and they reach the filesystem,
 * so they are checked rather than trusted: no separators, no `..`, and the resolved
 * path must still sit under the source's own projects dir. The last check is the one
 * that matters — the charset tests are a fast reject, but a source's dir is itself
 * built from a discovered path, so containment is verified against the real thing.
 */
const SAFE_ID = /^[A-Za-z0-9._-]+$/

/**
 * Archived sessions live in a subdirectory of their project, not in a database.
 * "Archived" is therefore not a stored flag anywhere — it is where the file is, and
 * unarchiving is the same move back.
 */
export const ARCHIVED_DIR = 'archived'

export async function safeSessionPath(
  sourceId: string,
  encodedDir: string,
  sessionId: string,
  archived = false
): Promise<string | null> {
  if (!SAFE_ID.test(encodedDir) || !SAFE_ID.test(sessionId)) return null
  if (encodedDir === '.' || encodedDir === '..' || sessionId === '.' || sessionId === '..') return null
  const src = await resolveSource(sourceId)
  if (!src) return null
  // A Codex transcript is not at `<projectsDir>/<encodedDir>/<id>.jsonl` — it is in a
  // date tree, and nothing in this file writes to one. Refusing outright is what keeps
  // a rename or an archive from half-working against a path that does not exist.
  if (src.provider === 'codex') return null
  const base = path.resolve(src.projectsDir)
  const rel = archived
    ? path.join(base, encodedDir, ARCHIVED_DIR, `${sessionId}.jsonl`)
    : path.join(base, encodedDir, `${sessionId}.jsonl`)
  const full = path.resolve(rel)
  if (full !== rel) return null
  if (!full.startsWith(base + path.sep)) return null
  return full
}

/**
 * The same guard, resolving to a project directory rather than a transcript. Every
 * write that takes a whole project must go through this.
 *
 * `encodedDir` comes from the renderer and reaches the filesystem, and here it
 * addresses a recursive delete rather than one file, so it is checked rather than
 * trusted: no separators, no `..`, and the resolved path must still sit under the
 * source's own projects dir. Containment is again the check that matters — the
 * charset test is a fast reject, but the source's dir is itself built from a
 * discovered path, so the real thing is what the result is verified against.
 */
export async function safeProjectDir(sourceId: string, encodedDir: string): Promise<string | null> {
  if (!SAFE_ID.test(encodedDir)) return null
  if (encodedDir === '.' || encodedDir === '..') return null
  const src = await resolveSource(sourceId)
  if (!src) return null
  // No such thing as a Codex project directory — see `safeSessionPath`.
  if (src.provider === 'codex') return null
  const base = path.resolve(src.projectsDir)
  const rel = path.join(base, encodedDir)
  const full = path.resolve(rel)
  if (full !== rel) return null
  if (!full.startsWith(base + path.sep)) return null
  return full
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

function parseTimestamp(v: unknown): number {
  if (typeof v === 'string') {
    const t = Date.parse(v)
    if (!Number.isNaN(t)) return t
  }
  return 0
}

// ─── Projects / sessions ────────────────────────────────────────────────────

/** `.jsonl` names in a directory; a missing one is empty, not an error. */
function jsonlIn(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return []
  }
}

async function projectsForSource(src: ClaudeSource): Promise<CCProject[]> {
  // Codex derives its projects from the cwd on each transcript's first line rather
  // than from directories — a different reader entirely, same returned shape. Filing
  // a project away is a preference of Argos's, not of either CLI's, so it is applied
  // here for both.
  if (src.provider === 'codex' && src.codex) {
    const archivedProjects = new Set(getArchivedProjects())
    const projects = await codexProjects(src.codex)
    for (const p of projects) p.archived = archivedProjects.has(projectKey(src.id, p.encodedDir))
    return projects
  }
  if (!fs.existsSync(src.projectsDir)) return []
  const pathMap = realPathMap(src.claudeJsonPath)
  const result: CCProject[] = []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(src.projectsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const archivedProjects = new Set(getArchivedProjects())
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(src.projectsDir, entry.name)
    const jsonlFiles = jsonlIn(dir)
    const archivedFiles = jsonlIn(path.join(dir, ARCHIVED_DIR))
    // A directory with no active transcripts is kept rather than skipped. One holding
    // only archived ones is a real project the user filed away, and an entirely empty
    // one is exactly the project the delete action exists to clear — hiding it made
    // that unreachable.
    let lastActive = 0
    // Archived transcripts count towards it too, or a project whose files are all
    // archived sorts as if it had never been used.
    for (const f of jsonlFiles) {
      const st = safeStat(path.join(dir, f))
      if (st && st.mtimeMs > lastActive) lastActive = st.mtimeMs
    }
    for (const f of archivedFiles) {
      const st = safeStat(path.join(dir, ARCHIVED_DIR, f))
      if (st && st.mtimeMs > lastActive) lastActive = st.mtimeMs
    }
    const realPath = await resolveRealPath(src, entry.name, pathMap)
    result.push({
      encodedDir: entry.name,
      realPath,
      name: realPath.split(/[\\/]/).filter(Boolean).pop() ?? entry.name,
      sessionCount: jsonlFiles.length,
      archivedCount: archivedFiles.length,
      lastActive,
      sourceId: src.id,
      sourceLabel: src.label,
      kind: src.kind,
      distro: src.distro,
      account: src.account,
      archived: archivedProjects.has(projectKey(src.id, entry.name))
    })
  }
  return result
}

/**
 * The real folder one project row stands for.
 *
 * Only a move needs this, and only because moving a Codex conversation means writing
 * that folder into its header — the destination arrives as an `encodedDir`, which is
 * lossy by construction (see `encodeProjectPath`) and cannot be decoded back.
 */
export async function projectRealPathById(
  sourceId: string,
  encodedDir: string
): Promise<string | null> {
  const src = await resolveSource(sourceId)
  if (!src) return null
  if (src.provider === 'codex' && src.codex) {
    const projects = await codexProjects(src.codex)
    return projects.find((p) => p.encodedDir === encodedDir)?.realPath ?? null
  }
  return projectRealPath(src, encodedDir)
}

export async function getAllProjects(): Promise<CCProject[]> {
  const sources = await getSources()
  const all: CCProject[] = []
  for (const src of sources) {
    try {
      all.push(...(await projectsForSource(src)))
    } catch {
      // One source's read error must not empty the whole list. The Codex reader
      // deliberately lets a read error propagate rather than reporting a session as
      // absent (see PLAN.md "Lot 0"), and this is the boundary that failure stops
      // at: its own rows go missing, every other source still lists.
    }
  }
  return all.sort((a, b) => b.lastActive - a.lastActive)
}

// What one transcript pass yields, kept per file so an unchanged transcript is not read
// again each time a project is opened, nor after a restart (see transcript-index.ts).
// Bounded; see StatCache. Only what the list shows is kept: the titles, the opening line
// cut to the preview's length, the tags, and counts and times.
interface TranscriptMeta {
  title: string
  customTitle: string
  preview: string
  model: string | undefined
  messageCount: number
  createdAt: number
  lastMessageAt: number
  tags: string[]
  artifacts: SessionArtifact[]
}
const ARTIFACT_FIELDS: FieldsOf<SessionArtifact> = { id: 'string', title: 'string', url: 'string', updatedAt: 'number' }
const transcriptMetaCache = persistedStatCache<TranscriptMeta>('claude-sessions', 3000, {
  title: 'string',
  customTitle: 'string',
  preview: 'string',
  model: 'string?',
  messageCount: 'number',
  createdAt: 'number',
  lastMessageAt: 'number',
  tags: 'string[]',
  artifacts: { listOf: ARTIFACT_FIELDS }
})

export async function listSessions(
  sourceId: string,
  encodedDir: string,
  archived = false
): Promise<CCSessionMeta[]> {
  const src = await resolveSource(sourceId)
  if (!src) return []
  if (src.provider === 'codex' && src.codex) {
    // Codex tags are the one set Argos keeps outside the transcript (see store.ts),
    // so they are overlaid here rather than read by the Codex reader — which stays
    // free of electron, and of any store the user could be without.
    const sessions = await codexSessions(src.codex, encodedDir, archived)
    const tags = getCodexSessionTags()
    for (const s of sessions) s.tags = tags[codexTagKey(src.id, s.sessionId)] ?? []
    return sessions
  }
  const dir = archived
    ? path.join(src.projectsDir, encodedDir, ARCHIVED_DIR)
    : path.join(src.projectsDir, encodedDir)
  if (!fs.existsSync(dir)) return []
  const realPath = await resolveRealPath(src, encodedDir, realPathMap(src.claudeJsonPath))

  const sessions: CCSessionMeta[] = []
  let files: string[]
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return []
  }
  // The folder was just listed, so what the cache holds for files no longer in it can go.
  const present = new Set(files.map((f) => path.join(dir, f)))
  transcriptMetaCache.prune((f) => goneFrom(f, dir, present, path.sep))
  for (const file of files) {
    const sessionId = file.replace(/\.jsonl$/, '')
    const full = path.join(dir, file)
    const st = safeStat(full)
    const cached = st ? transcriptMetaCache.get(full, st.mtimeMs, st.size) : undefined
    let title = ''
    let customTitle = ''
    let preview = ''
    let model: string | undefined
    let messageCount = 0
    let createdAt = 0
    // The time of the last real message — NOT the file's mtime. Renaming or tagging a
    // session appends a line, which bumps mtime, which would float a conversation
    // nothing happened in to the top of a date-sorted list. mtime is the fallback for
    // a transcript whose entries carry no usable timestamp.
    let lastMessageAt = 0
    // Read in the pass that is already happening rather than via readEffectiveTags:
    // a second walk of the transcript to fetch one line would double the cost of
    // opening a project.
    let tags: string[] = []
    let artifacts: SessionArtifact[] = []
    let parsedOk = false
    if (cached) {
      ;({ title, customTitle, preview, model, messageCount, createdAt, lastMessageAt, tags, artifacts } =
        cached)
    } else
    try {
      const collector = createArtifactCollector()
      for await (const obj of iterJsonl(full)) {
        collector.visit(obj)
        if (obj.type === 'ai-title' && obj.aiTitle) title = obj.aiTitle
        // A name the owner chose beats one the model generated, and the last one
        // wins — the same precedence the CLI uses, so a `/rename` there shows here
        // and a rename here shows there.
        if (obj.type === 'custom-title' && obj.customTitle) customTitle = obj.customTitle
        // Last one wins, same rule as the title.
        if (obj.type === 'custom-tags' && Array.isArray(obj.tags)) {
          tags = obj.tags.filter((t: unknown) => typeof t === 'string')
        }
        if (obj.type === 'assistant' && obj.message) {
          messageCount++
          if (obj.message.model) model = obj.message.model
          const ts = parseTimestamp(obj.timestamp)
          if (ts && !createdAt) createdAt = ts
          if (ts) lastMessageAt = Math.max(lastMessageAt, ts)
        }
        if (obj.type === 'user' && obj.message) {
          messageCount++
          if (!preview && !isInjectedUserEntry(obj)) {
            // Empty means this entry carried no prose of the owner's — a slash
            // command's own body, a loaded skill, a reminder. Falling through to the
            // next entry is what makes the preview the conversation rather than the
            // plumbing that opened it.
            preview = meaningfulUserText(obj.message.content).slice(0, 160)
          }
        }
      }
      artifacts = collector.artifacts()
      parsedOk = true
    } catch {
      /* skip */
    }
    // Only a complete read is kept: a failed one may be a transcript caught mid-write.
    if (parsedOk && st) {
      transcriptMetaCache.set(full, st.mtimeMs, st.size, {
        title, customTitle, preview, model, messageCount, createdAt, lastMessageAt, tags, artifacts
      })
    }
    sessions.push({
      sessionId,
      encodedDir,
      realPath,
      title: customTitle || title || preview || sessionId.slice(0, 8),
      preview,
      messageCount,
      model,
      createdAt: createdAt || (st?.birthtimeMs ?? 0),
      updatedAt: lastMessageAt || (st?.mtimeMs ?? 0),
      sourceId: src.id,
      kind: src.kind,
      distro: src.distro,
      tags,
      previewRedundant: false,
      archived,
      artifacts
    })
  }

  // Whether a preview is worth showing can only be decided against the rest of the
  // project: the same opening on three sessions is a command being re-run, and a line
  // that appears on a third of the list has stopped telling any of them apart.
  const boilerplate = boilerplateKeys(sessions.map((s) => s.preview))
  for (const s of sessions) {
    s.previewRedundant =
      !s.preview ||
      boilerplate.has(previewKey(s.preview)) ||
      previewRestatesTitle(s.preview, s.title)
  }

  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * An entry's text for the peek. Unlike `contentToText` this keeps thinking blocks:
 * where a conversation left off is sometimes the assistant still reasoning.
 */
function plainText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b: any) => (b.type === 'text' ? b.text ?? '' : b.type === 'thinking' ? b.thinking ?? '' : ''))
      .join(' ')
  }
  return ''
}

export interface SearchHit {
  sessionId: string
  encodedDir: string
  realPath: string
  projectName: string
  title: string
  snippet: string
  updatedAt: number
  model?: string
  sourceId: string
  kind: 'local' | 'wsl'
  distro?: string
  account?: SourceAccount
  /** Every occurrence, not just the ones a snippet was cut for. */
  matchCount: number
  /** The first few hits with their surroundings and the kind of text they sit in. */
  snippets: SearchSnippet[]
}

/**
 * Where a search looks, and — because of that — how deep it reads.
 *
 * Naming a project narrows the sweep to it *and* narrows what counts as a hit to
 * prose. The two go together on purpose: inside one project you are looking for a
 * conversation you had, and matching tool inputs there buries it under every file
 * path the assistant ever touched. Across everything you are looking for anywhere a
 * thing was mentioned at all, and a command or a result is a fair place to find it.
 */
export interface SearchScope {
  sourceId: string
  encodedDir: string
}

/** Snippets kept per transcript, the same number collectMatches keeps by default. */
const SNIPPETS_PER_SESSION = 3

/**
 * One transcript, searched. Null when nothing in it matched, undefined when `run` was
 * cancelled part-way (a partial answer, which nothing may remember). `signature`, when
 * given, is fed the segments of every entry at both depths.
 */
async function searchOneSession(
  full: string,
  query: string,
  depth: SearchDepth,
  run?: SearchRun,
  signature?: SignatureBuilder
): Promise<FileSearchResult | null | undefined> {
  const segmentsOf = depth === 'prose' ? proseSegments : searchableSegments
  const prefilter = rawPrefilterable(query)
  const lower = query.toLowerCase()
  // Matched entry by entry rather than over the whole transcript's segments at the end:
  // a query that cannot use the prefilter would otherwise hold every segment of the file.
  let matchCount = 0
  const snippets: Matches['snippets'] = []
  let title = ''
  let model: string | undefined
  let updatedAt = 0
  for await (const { raw, obj } of iterJsonlEntries(full)) {
    if (run?.cancelled) return undefined
    if (obj.type === 'ai-title' && obj.aiTitle) title = obj.aiTitle
    if (obj.type === 'custom-title' && obj.customTitle) title = obj.customTitle
    if (obj.type === 'assistant' && obj.message?.model) model = obj.message.model
    const ts = parseTimestamp(obj.timestamp)
    if (ts) updatedAt = Math.max(updatedAt, ts)
    // Building segments for a line that cannot match is most of what a sweep over
    // every transcript would spend its time on. The test is a superset one — see
    // rawPrefilterable for the queries it is not allowed to be used for.
    // The signature is taken of the very segments a hit is decided on, at both depths,
    // for every entry whatever this query is (see search-index-pure.ts).
    let segments: Segment[] | undefined
    if (signature) {
      const all = searchableSegments(obj)
      const prose = proseSegments(obj)
      signature.addEntry(all, prose)
      segments = depth === 'prose' ? prose : all
    }
    if (prefilter && !raw.toLowerCase().includes(lower)) continue
    const m = collectMatches(segments ?? segmentsOf(obj), query, { snippetCap: SNIPPETS_PER_SESSION - snippets.length })
    matchCount += m.matchCount
    snippets.push(...m.snippets)
  }
  if (!matchCount) return null
  return { matches: { matchCount, snippets }, title, model, updatedAt }
}

// Searches remember, per unchanged transcript, what each recent query found or ruled
// out (see search-cache-pure.ts), and a newer query stops the sweep it replaces.
const searchMemo = new SearchMemo()
const searchRuns = new SearchRuns()

/** Exported for the tests. */
export function clearSearchMemo(): void {
  searchMemo.clear()
}

/**
 * One transcript, searched through the memo. Exported for the tests, which search a
 * file directly rather than through sources.
 */
export async function searchTranscriptFile(
  full: string,
  query: string,
  depth: SearchDepth,
  st: { mtimeMs: number; size: number } | null,
  run?: SearchRun
): Promise<FileSearchResult | null | undefined> {
  if (st) {
    const known = searchMemo.lookup(depth, full, st.mtimeMs, st.size, query)
    if (known.known) return known.result
  }
  // A transcript whose signature lacks one of the query's windows has no hit: it is not
  // read. Without a signature for it as it is now, the read below takes one.
  await searchIndexReady()
  const sig = st ? signatureFor(full, st.mtimeMs, st.size) : undefined
  if (sig) {
    const windows = queryWindows(query)
    if (windows && !mayContain(depth === 'prose' ? sig.prose : sig.all, windows)) return null
  }
  const collector = st && !sig && wouldKeepSignature(st.mtimeMs) ? new SignatureBuilder() : undefined
  const found = await searchOneSession(full, query, depth, run, collector)
  if (found !== undefined && st) {
    searchMemo.remember(depth, full, st.mtimeMs, st.size, query, found)
    // Only from a read that went to the end, and stamped with the stat taken before it:
    // a transcript appended to meanwhile has another stamp now, and is read again.
    const taken = collector?.signature()
    if (taken) rememberSignature(full, st.mtimeMs, st.size, taken)
  }
  return found
}

/**
 * Search transcripts. Global by default; scoped to one project, and to prose, when
 * a scope is given.
 */
export async function searchSessions(
  query: string,
  limit = 100,
  scope?: SearchScope
): Promise<SearchHit[]> {
  const q = query.trim()
  if (q.length < 2) return []
  const depth: SearchDepth = scope ? 'prose' : 'all'
  // The renderer drops the answer of a query it has moved past; stopping its sweep is
  // what spares the main process from finishing it anyway. Its partial hits are still
  // returned, sorted, and nobody reads them.
  const run = searchRuns.start(scope ? 'project' : 'global', q, !!scope)
  try {
    return await sweepSearch(q, limit, depth, run, scope)
  } finally {
    searchRuns.end(run)
  }
}

async function sweepSearch(
  q: string,
  limit: number,
  depth: SearchDepth,
  run: SearchRun,
  scope?: SearchScope
): Promise<SearchHit[]> {
  const sources = scope ? [await resolveSource(scope.sourceId)] : await getSources()
  const hits: SearchHit[] = []

  for (const src of sources) {
    if (run.cancelled) break
    if (!src || !fs.existsSync(src.projectsDir)) continue
    // Codex's sessions root looks walkable but its subdirectories are dates, not
    // projects — reading it here would produce hits filed under a project called
    // "2026". Searching Codex transcripts is worth doing and is not done yet; saying
    // so is better than returning nonsense.
    if (src.provider === 'codex') continue
    const pathMap = realPathMap(src.claudeJsonPath)
    let dirNames: string[]
    if (scope) {
      dirNames = [scope.encodedDir]
    } else {
      try {
        dirNames = fs
          .readdirSync(src.projectsDir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
      } catch {
        continue
      }
      // The listing just succeeded: a saved signature of a project folder that is gone
      // goes with it.
      const presentDirs = new Set(dirNames)
      pruneSignatures((f) => inGoneProject(f, src.projectsDir, presentDirs, path.sep))
    }
    for (const encodedDir of dirNames) {
      if (run.cancelled) break
      const realPath = await resolveRealPath(src, encodedDir, pathMap)
      const projectName = realPath.split(/[\/]/).filter(Boolean).pop() ?? encodedDir
      const dir = path.join(src.projectsDir, encodedDir)
      let files: string[]
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
      } catch {
        continue
      }
      const present = new Set(files.map((f) => path.join(dir, f)))
      pruneSignatures((f) => goneFrom(f, dir, present, path.sep))
      // The project's own name is a match worth returning — but only when searching
      // across projects, where naming one is how you find it. Inside a project it
      // would match every session in it and tell you nothing.
      const projectMatch = !scope && projectName.toLowerCase().includes(q.toLowerCase())
      for (const file of files) {
        if (run.cancelled) break
        const sessionId = file.replace(/\.jsonl$/, '')
        const fullPath = path.join(dir, file)
        const st = safeStat(fullPath)
        let found: FileSearchResult | null | undefined = null
        try {
          found = await searchTranscriptFile(fullPath, q, depth, st, run)
        } catch {
          continue
        }
        if (found === undefined) break
        if (!found && !projectMatch) continue

        const snippets = found?.matches.snippets ?? []
        hits.push({
          sessionId,
          encodedDir,
          realPath,
          projectName,
          title: found?.title || (snippets[0] ? snippetText(snippets[0]) : '') || sessionId.slice(0, 8),
          snippet: snippets[0] ? snippetText(snippets[0]) : `(matches project ${projectName})`,
          updatedAt: found?.updatedAt || st?.mtimeMs || 0,
          model: found?.model,
          sourceId: src.id,
          kind: src.kind,
          distro: src.distro,
          account: src.account,
          matchCount: found?.matches.matchCount ?? 0,
          snippets
        })
      }
    }
  }
  return hits.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit)
}

function blockText(content: unknown): { text: string; thinking: string; tools: any[] } {
  let text = ''
  let thinking = ''
  const tools: any[] = []
  if (typeof content === 'string') return { text: content, thinking, tools }
  if (Array.isArray(content)) {
    for (const b of content) {
      if (b.type === 'text') text += b.text ?? ''
      else if (b.type === 'thinking') thinking += b.thinking ?? ''
      else if (b.type === 'tool_use') tools.push({ id: b.id, tool: b.name, input: b.input })
    }
  }
  return { text, thinking, tools }
}

/**
 * Locate which source and project directory hold a chat's transcript. Exported so
 * `renameChatSession` (session-lifecycle.ts) can resolve a chat the same way
 * `readChatTranscript` does, without a second copy of this search — it lives here
 * rather than there because session-lifecycle.ts already imports from this file, and
 * the reverse import would be a cycle.
 *
 * A chat that runs in WSL can only have written into that distro's own source — a
 * local chat's transcript is never found in one, and scanning a WSL source's project
 * directory means directory listings over the 9p share for nothing. So `preferSourceId`
 * starting with `wsl:` narrows the search to just that source; otherwise every
 * `kind === 'wsl'` source is skipped entirely.
 *
 * Within the remaining candidates (preferred source first), the cwd Argos recorded is
 * tried first because it's right almost always and costs one stat. Only when nothing
 * is there does this fall back to scanning each candidate's whole `projectsDir` for a
 * subdirectory holding `<sessionId>.jsonl` — the CLI may have been launched from a
 * different folder than Argos has on file (a git worktree, say). A session id is a
 * uuid, so a hit anywhere is still the right conversation.
 */
export async function resolveChatSource(
  cwd: string,
  sessionId: string,
  preferSourceId?: string
): Promise<{ sourceId: string; encodedDir: string } | null> {
  try {
    const all = await getSources()
    // A chat Argos launched is always a `claude` process, so a Codex source can never
    // hold its transcript — and its sessions root would be walked for nothing.
    const claudeOnly = all.filter((s) => s.provider !== 'codex')
    const candidates = preferSourceId?.startsWith('wsl:')
      ? claudeOnly.filter((s) => s.id === preferSourceId)
      : claudeOnly.filter((s) => s.kind !== 'wsl')
    candidates.sort((a, b) => (a.id === preferSourceId ? -1 : b.id === preferSourceId ? 1 : 0))

    const encodedCwd = encodePath(cwd)
    for (const src of candidates) {
      const direct = await safeSessionPath(src.id, encodedCwd, sessionId)
      if (direct && fs.existsSync(direct)) return { sourceId: src.id, encodedDir: encodedCwd }
    }
    for (const src of candidates) {
      if (!fs.existsSync(src.projectsDir)) continue
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(src.projectsDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const full = await safeSessionPath(src.id, entry.name, sessionId)
        if (full && fs.existsSync(full)) return { sourceId: src.id, encodedDir: entry.name }
      }
    }
    return null
  } catch {
    return null
  }
}

export interface ChatTranscript {
  sourceId: string
  encodedDir: string
  title: string
  /** The owner's first message, as the Projects list previews it; empty when there is none
   *  yet. The fallback name of a conversation the CLI never titled. */
  preview: string
  /** How many messages, the last one's time and text: all the sync reads of the
   *  conversation, rather than the conversation (see chat-status-pure.ts). */
  messageCount: number
  lastTimestamp: number
  lastText: string
  /** False when the read stopped short of the end of the file (see `readSessionChecked`).
   *  The count and last message then describe a prefix of the conversation, and say
   *  nothing about whether the chat moved. */
  complete: boolean
}

/** What `readChatTranscript` derives from one transcript file. */
interface ChatFileRead extends ChatTail {
  title: string
  preview: string
  complete: boolean
}

// The terminal sync re-reads every open chat's transcript every 12 s, and most of the
// time nothing has been written. Keyed by path and validated by mtime + size, so an
// unchanged file is answered from here instead of being parsed twice. Only complete
// reads go in: one that failed part-way must be retried, not remembered. The result
// crosses IPC (structured clone), so no consumer can mutate the cached object.
const chatFileCache = new StatCache<ChatFileRead>(64)

/** Exported for the tests. */
export function clearChatFileCache(): void {
  chatFileCache.clear()
}

/** One transcript file's title, preview and message tail, reused while the file is unchanged.
 *  Exported for the tests. */
export async function readChatFile(full: string): Promise<ChatFileRead> {
  // Stat before reading: a write landing mid-read leaves a stamp older than the file, so
  // the next call misses and reads again instead of serving a stale result. This stat
  // replaces the read on a hit; a miss adds nothing the read did not already touch.
  let stamp: { mtimeMs: number; size: number } | null = null
  try {
    const st = fs.statSync(full)
    stamp = { mtimeMs: st.mtimeMs, size: st.size }
    const hit = chatFileCache.get(full, st.mtimeMs, st.size)
    if (hit) return hit
  } catch {
    // No stamp: read as before and cache nothing.
  }
  let aiTitle = ''
  let customTitle = ''
  let preview = ''
  let titleComplete = true
  try {
    for await (const obj of iterJsonl(full)) {
      if (obj.type === 'ai-title' && obj.aiTitle) aiTitle = obj.aiTitle
      // Same rule as listSessions' preview, so a chat named from it here carries the
      // name the Projects list would give it on reopening.
      if (!preview && obj.type === 'user' && obj.message && !isInjectedUserEntry(obj)) {
        preview = meaningfulUserText(obj.message.content).slice(0, 160)
      }
      // Last one wins, same precedence listSessions applies — a `/rename` in the
      // CLI shows up here and a rename here would show up there.
      if (obj.type === 'custom-title' && obj.customTitle) customTitle = obj.customTitle
    }
  } catch {
    // Whatever title was read before the failure still stands.
    titleComplete = false
  }
  const read = await readTranscriptFile(full)
  const result: ChatFileRead = {
    title: customTitle || aiTitle || '',
    preview,
    ...chatTail(read.messages),
    complete: read.complete && titleComplete
  }
  if (result.complete && stamp) chatFileCache.set(full, stamp.mtimeMs, stamp.size, result)
  return result
}

/**
 * The terminal-driven counterpart to `resumeCCSession`'s data source: given the cwd
 * and session id a terminal chat pinned before its CLI even launched, find whatever
 * transcript that produced (if any), read it whole and say how far it has got.
 *
 * Never throws — an unreadable or not-yet-existent transcript is exactly the steady
 * state right after a terminal chat starts, so callers see it as `null`, not a
 * rejected promise.
 */
export async function readChatTranscript(
  cwd: string,
  sessionId: string,
  preferSourceId?: string
): Promise<ChatTranscript | null> {
  try {
    const loc = await resolveChatSource(cwd, sessionId, preferSourceId)
    if (!loc) return null
    const { sourceId, encodedDir } = loc
    const full = await safeSessionPath(sourceId, encodedDir, sessionId)
    let title = ''
    let preview = ''
    let complete: boolean
    let tail: ChatTail
    if (full) {
      const r = await readChatFile(full)
      ;({ title, preview, complete } = r)
      tail = { messageCount: r.messageCount, lastTimestamp: r.lastTimestamp, lastText: r.lastText }
    } else {
      // Read the file resolveChatSource has just found without checking again that it is
      // there: a miss now is the share hiccuping (a `\wsl.localhost` path drops out for a
      // moment), and reading it anyway turns that into a failed, incomplete read instead of
      // the "no file, no messages" a plain readSession would answer.
      const read = await readSessionChecked(sourceId, encodedDir, sessionId)
      tail = chatTail(read.messages)
      complete = read.complete
    }
    // Empty, never a fallback to the session id — the caller needs to be able to tell
    // "not titled yet" from "titled".
    return {
      sourceId,
      encodedDir,
      title,
      preview,
      ...tail,
      complete
    }
  } catch {
    return null
  }
}

export async function readSession(
  sourceId: string,
  encodedDir: string,
  sessionId: string,
  archived = false
): Promise<CCTranscriptMessage[]> {
  return (await readSessionChecked(sourceId, encodedDir, sessionId, archived)).messages
}

/**
 * A transcript read that says whether it got to the end of the file.
 *
 * `messages` is what `readSession` returns, partial or not: a pane would rather show
 * half a conversation than an empty one. `complete` is false when the read stopped
 * short (the file vanished between finding it and opening it, or the stream failed
 * mid-way, which `\\wsl.localhost` does now and then). A caller that compares lengths
 * across reads (the terminal sync's "it grew" check) must ignore such a read: a short
 * read followed by a full one looks exactly like a conversation that moved.
 */
export interface CheckedTranscript {
  messages: CCTranscriptMessage[]
  complete: boolean
}

export async function readSessionChecked(
  sourceId: string,
  encodedDir: string,
  sessionId: string,
  archived = false
): Promise<CheckedTranscript> {
  // Same reason as `readSessionPeek`: Codex transcripts are not addressable through
  // `safeSessionPath`, and a Codex conversation still has to be readable.
  const codex = await resolveCodexFor(sourceId)
  if (codex) return { messages: await codexTranscript(codex, sessionId), complete: true }
  const full = await safeSessionPath(sourceId, encodedDir, sessionId, archived)
  // No path, or no file there: the session has no transcript, which is a complete answer
  // for a plain read. (readChatTranscript, which has just seen the file, skips this check
  // so that a miss there reads as a failed read.)
  if (!full || !fs.existsSync(full)) return { messages: [], complete: true }
  return readTranscriptFile(full)
}

/** The parse behind `readSessionChecked`, on a path already resolved and vetted. Exported
 *  for the tests, which need a file that fails to read part-way. */
export async function readTranscriptFile(full: string): Promise<CheckedTranscript> {
  const messages: CCTranscriptMessage[] = []
  let complete = true
  const toolResults = new Map<string, { result: string; isError: boolean }>()

  // A tool_result always appears after the tool_use it answers, so results are
  // stitched onto the messages after the read rather than during it. That is what
  // lets this be a single pass — the buffered version walked the whole transcript
  // twice, once for the results and once for the messages.
  try {
    for await (const obj of iterJsonl(full)) {
      if (obj.type === 'user' && obj.message && Array.isArray(obj.message.content)) {
        for (const b of obj.message.content) {
          if (b.type === 'tool_result') {
            const txt =
              typeof b.content === 'string'
                ? b.content
                : Array.isArray(b.content)
                  ? b.content.map((c: any) => c.text ?? '').join('')
                  : ''
            // An AskUserQuestion answer has the chosen mockups appended to it, and
            // those are most of its length. Cutting them first is what keeps the
            // last question's answer inside the cap — truncated, the parser finds
            // no anchor for it and the decision silently loses a question.
            const body = txt.startsWith(ASK_RESULT_PREFIX) ? stripPreviewBlocks(txt) : txt
            toolResults.set(b.tool_use_id, { result: body.slice(0, 4000), isError: !!b.is_error })
          }
        }
      }
      if ((obj.type === 'assistant' || obj.type === 'user') && obj.message) {
        const { text, thinking, tools } = blockText(obj.message.content)
        const isToolResultOnly =
          obj.type === 'user' &&
          Array.isArray(obj.message.content) &&
          obj.message.content.every((b: any) => b.type === 'tool_result')
        if (isToolResultOnly) continue
        if (!text && !thinking && tools.length === 0) continue
        messages.push({
          role: obj.type === 'assistant' ? 'assistant' : 'user',
          text,
          thinking: thinking || undefined,
          toolCalls: tools,
          timestamp: parseTimestamp(obj.timestamp)
        })
      }
    }
  } catch {
    // Unreadable transcript. Return whatever was parsed before the failure rather
    // than nothing: a truncated conversation still reads, an empty pane doesn't. But
    // say so, for the callers that must not take this length at face value.
    complete = false
  }

  for (const m of messages) {
    m.toolCalls = m.toolCalls.map((t) => ({ ...t, ...(toolResults.get(t.id) ?? {}) }))
  }
  return { messages: withDecisions(messages), complete }
}

// ─── Usage ────────────────────────────────────────────────────────────────────

export interface UsageEntry {
  day: string // YYYY-MM-DD
  model: string
  project: string
  source: string
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  /** Null when the model has no known price. */
  costUsd: number | null
}

export interface UsageWindows {
  hour: { costUsd: number; tokens: number }
  session: { costUsd: number; tokens: number } // rolling 5h
  week: { costUsd: number; tokens: number }
}

export interface UsageReport {
  entries: UsageEntry[]
  windows: UsageWindows
  /** When the history (`entries`) was swept. */
  generatedAt: number
  /** When the transcripts behind `windows` were last checked; the windows are summed at request time. */
  windowsAt: number
}

interface AssistantUsage {
  key: string | null
  ts: number
  model: string
  inTok: number
  outTok: number
  cacheTok: number
  costUsd: number | null
}

/** The usage one transcript line carries, or null when it carries none. */
function assistantUsage(obj: any): AssistantUsage | null {
  if (obj?.type !== 'assistant' || !obj.message?.usage) return null
  const u = obj.message.usage
  const { write5m, write1h } = splitCacheWrite(u)
  const model = obj.message.model ?? 'unknown'
  return {
    // Resume re-logs the same assistant message 2–3× (same message.id / requestId,
    // different uuid). Count each real API response once or usage inflates ~2.3×.
    key: obj.message?.id ?? obj.requestId ?? obj.uuid ?? null,
    ts: parseTimestamp(obj.timestamp),
    model,
    inTok: u.input_tokens ?? 0,
    outTok: u.output_tokens ?? 0,
    cacheTok: write5m + write1h + (u.cache_read_input_tokens ?? 0),
    costUsd: costFromUsage(model, u)
  }
}

// Only assistant messages carry usage; the raw prefilter keeps the parse off the ~95% of
// lines that can't contribute, which matters because the sweep reads every transcript.
const mayCarryUsage = (raw: string): boolean => raw.includes('"usage"')

async function collectUsage(
  src: ClaudeSource,
  agg: Map<string, UsageEntry>,
  seen: Set<string>
): Promise<void> {
  // This report is Claude's; Codex's sessions have their own (codex-cost.ts).
  if (src.provider === 'codex') return
  if (!fs.existsSync(src.projectsDir)) return
  const pathMap = realPathMap(src.claudeJsonPath)
  let dirs: fs.Dirent[]
  try {
    dirs = fs.readdirSync(src.projectsDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue
    const realPath = await resolveRealPath(src, entry.name, pathMap)
    const projectName = realPath.split(/[\\/]/).filter(Boolean).pop() ?? entry.name
    const dir = path.join(src.projectsDir, entry.name)
    let files: string[]
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const file of files) {
      try {
        for await (const obj of iterJsonl(path.join(dir, file), { match: mayCarryUsage })) {
          const a = assistantUsage(obj)
          if (!a) continue
          if (a.key) {
            if (seen.has(a.key)) continue
            seen.add(a.key)
          }
          const day = a.ts ? new Date(a.ts).toISOString().slice(0, 10) : 'unknown'
          const key = `${src.id}|${day}|${a.model}|${projectName}`
          const e = agg.get(key)
          if (e) {
            e.inputTokens += a.inTok
            e.outputTokens += a.outTok
            e.cacheTokens += a.cacheTok
            // Same model, so both have a price or neither has; a line with no tokens costs 0.
            e.costUsd = e.costUsd === null || a.costUsd === null ? null : e.costUsd + a.costUsd
          } else {
            agg.set(key, {
              day,
              model: a.model,
              project: projectName,
              source: src.id,
              inputTokens: a.inTok,
              outputTokens: a.outTok,
              cacheTokens: a.cacheTok,
              costUsd: a.costUsd
            })
          }
        }
      } catch {
        // Unreadable transcript — it contributes nothing and must not stop the rest.
        continue
      }
    }
  }
}

const USAGE_CACHE_TTL = 12 * HOUR
// Bump when the usage computation changes so stale cached reports are discarded.
// v2: dedupe re-logged assistant messages (was inflating cost/tokens ~2.3×).
// v3: price cache writes by their TTL — Claude Code writes 1h entries, which cost
//     2× input, not the flat 1.25× every write was charged at.
// v4: each model at its own price, for its cache too, and none for a model with no known one.
const USAGE_CACHE_VERSION = 4
/** What is stored holds costs, so a new price list makes it stale too. */
const pricedVersion = (v: number): string => `${v}:${priceListDate()}`

// One transcript sweep at a time: a request that arrives mid-sweep (the view re-opened,
// a second click on refresh) joins it, forced or not, rather than re-reading everything.
const usageSweep = new InFlight<UsageReport>()

/**
 * The history comes from the long cache; the hour / session / week windows never do. They
 * are summed on every request, with the request's clock, from per-file events that are at
 * most WINDOWS_CHECK_MS behind the transcripts on disk.
 */
export async function getUsage(force = false): Promise<UsageReport> {
  let report: UsageReport | null = null
  if (!force) {
    const cached = storeGet<{ report: UsageReport; at: number; v?: string } | null>('usageCache', null)
    if (cached && isUsageCacheFresh(cached, Date.now(), USAGE_CACHE_TTL, pricedVersion(USAGE_CACHE_VERSION))) report = cached.report
  }
  if (!report) report = await usageSweep.run(computeUsage)
  const { windows, at } = await usageWindows(force)
  return { ...report, windows, windowsAt: at }
}

async function computeUsage(): Promise<UsageReport> {
  const now = Date.now()
  // Read before the sweep: a list that arrives during it makes this report an old one.
  const v = pricedVersion(USAGE_CACHE_VERSION)
  const agg = new Map<string, UsageEntry>()
  const seen = new Set<string>()
  for (const src of await getSources()) {
    try {
      await collectUsage(src, agg, seen)
    } catch {
      // skip unreadable source
    }
  }
  // The stored windows are never shown (getUsage sums fresh ones); the field stays so the
  // stored shape, and its version, do not change.
  const report: UsageReport = { entries: [...agg.values()], windows: emptyWindows(), generatedAt: now, windowsAt: now }
  storeSet('usageCache', { report, at: now, v })
  return report
}

// ─── Usage windows ───────────────────────────────────────────────────────────

// How far behind the transcripts the windows may be. A check costs a readdir per project
// and a stat per transcript, plus reading what was appended since the last one; the sums
// themselves are redone on every request. 30 s keeps "last hour" within 1% of the truth
// while a view that is re-opened, or polls, does not walk every project each time.
const WINDOWS_CHECK_MS = 30_000
// v2: the prices of usageCache's v4.
const WINDOWS_STATE_VERSION = 2
const READ_CHUNK = 1024 * 1024

let windowFiles = new Map<string, FileWindowState>()
/** The version `windowFiles` was worked out under; '' before the stored one is read. */
let windowVersion = ''
let windowsCheckedAt = 0
const windowsCheck = new InFlight<void>()

function windowStatePath(): string {
  return path.join(app.getPath('userData'), 'usage-windows.json')
}

function loadWindowState(): void {
  const version = pricedVersion(WINDOWS_STATE_VERSION)
  if (windowVersion === version) return
  windowVersion = version
  try {
    windowFiles = parseWindowStates(readJsonFile(windowStatePath()), version)
  } catch {
    // Missing or unreadable: every recent transcript is simply read once.
    windowFiles = new Map()
  }
}

function saveWindowState(): void {
  const p = windowStatePath()
  const tmp = `${p}.${process.pid}.tmp`
  try {
    // Compact, unlike writeJsonFileAtomic: a week of events is the bulk of this file.
    fs.writeFileSync(tmp, JSON.stringify({ v: windowVersion, files: Object.fromEntries(windowFiles) }), 'utf-8')
    fs.renameSync(tmp, p)
  } catch {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // never made
    }
  }
}

async function usageWindows(force: boolean): Promise<{ windows: UsageWindows; at: number }> {
  if (force || windowsCheckDue(windowsCheckedAt, Date.now(), WINDOWS_CHECK_MS)) {
    await windowsCheck.run(checkWindowFiles)
  }
  const files = [...windowFiles.values()].flatMap((s) => [s.events, s.pending])
  return { windows: windowsFrom(files, Date.now()), at: windowsCheckedAt }
}

/** Every Claude transcript the sweep would read, across sources. */
async function usageTranscripts(): Promise<string[]> {
  const out: string[] = []
  for (const src of await getSources()) {
    if (src.provider === 'codex') continue
    let dirs: fs.Dirent[]
    try {
      dirs = await fs.promises.readdir(src.projectsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue
      const dir = path.join(src.projectsDir, d.name)
      try {
        for (const f of await fs.promises.readdir(dir)) if (f.endsWith('.jsonl')) out.push(path.join(dir, f))
      } catch {
        // unreadable project folder
      }
    }
  }
  return out
}

async function checkWindowFiles(): Promise<void> {
  const now = Date.now()
  loadWindowState()
  const next = new Map<string, FileWindowState>()
  let changed = false
  // Stat everything at once (the thread pool overlaps them; one by one is ~5× slower on
  // a few thousand transcripts), then read only what changed, one file at a time.
  const files = await usageTranscripts()
  const stats = await Promise.all(files.map((f) => fs.promises.stat(f).catch(() => null)))
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const st = stats[i]
    if (!st) continue
    const prev = windowFiles.get(file)
    const updated = await updateWindowFile(file, prev, st, now)
    if (!updated) continue
    if (updated !== prev) changed = true
    next.set(file, updated)
  }
  if (next.size !== windowFiles.size) changed = true
  windowFiles = next
  windowsCheckedAt = now
  if (changed) saveWindowState()
}

/**
 * One transcript's state after a check: the same object when nothing changed, a new one
 * when it was read (only the appended part, when the file grew and the bytes before the
 * old end are unchanged), or null when it is too old to count or could not be read.
 * Exported for tests.
 */
export async function updateWindowFile(
  file: string,
  prev: FileWindowState | undefined,
  st: { mtimeMs: number; size: number },
  now: number
): Promise<FileWindowState | null> {
  const plan = planRead(prev, st, now)
  if (plan.kind === 'skip') return null
  if (plan.kind === 'keep' && prev) {
    const events = pruneEvents(prev.events, now)
    const pending = pruneEvents(prev.pending, now)
    return events === prev.events && pending === prev.pending ? prev : { ...prev, events, pending }
  }
  try {
    if (plan.kind === 'append' && prev) {
      const more = await readUsageEvents(file, plan.from, st.size, prev.tail)
      if (more) {
        return {
          ...more,
          mtimeMs: st.mtimeMs,
          size: st.size,
          events: pruneEvents(prev.events.concat(more.events), now)
        }
      }
      // The bytes before the old end changed: rewritten, not appended to. Read it all.
    }
    const all = await readUsageEvents(file, 0, st.size, null)
    if (!all) return null
    return { ...all, mtimeMs: st.mtimeMs, size: st.size, events: pruneEvents(all.events, now) }
  } catch {
    return null
  }
}

/**
 * The usage events in bytes [from, end) of a transcript, `end` being the size the caller
 * stat'ed (so what was read matches that stamp). With `expectTail`, first checks that the
 * bytes just before `from` are still the ones seen last time, and returns null if not.
 */
async function readUsageEvents(
  file: string,
  from: number,
  end: number,
  expectTail: string | null
): Promise<Omit<FileWindowState, 'mtimeMs' | 'size'> | null> {
  const fh = await fs.promises.open(file, 'r')
  try {
    if (expectTail !== null) {
      const want = Buffer.from(expectTail, 'base64')
      const got = Buffer.alloc(want.length)
      const { bytesRead } = await fh.read(got, 0, want.length, from - want.length)
      if (bytesRead !== want.length || !got.equals(want)) return null
    }
    const events: UsageEvent[] = []
    const toEvent = (line: string): void => {
      if (!line || !mayCarryUsage(line)) return
      let obj: unknown
      try {
        obj = JSON.parse(line)
      } catch {
        return // partial write or corrupt line
      }
      const a = assistantUsage(obj)
      if (a && a.ts) events.push({ ts: a.ts, costUsd: a.costUsd ?? 0, tokens: a.inTok + a.outTok, key: a.key })
    }
    let pos = from
    let rest = Buffer.alloc(0)
    while (pos < end) {
      const chunk = Buffer.alloc(Math.min(READ_CHUNK, end - pos))
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, pos)
      if (!bytesRead) break
      pos += bytesRead
      const buf = rest.length ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead)
      const { lines, used } = takeLines(buf)
      for (const line of lines) toEvent(line)
      rest = buf.subarray(used)
    }
    const consumed = pos - rest.length
    // A last line without its newline is either still being written or the file's final
    // line: count what it parses to now, and read it again with whatever follows it.
    const mark = events.length
    toEvent(rest.toString('utf-8').trim())
    const pending = events.splice(mark)
    const tailLen = Math.min(TAIL_CHECK_BYTES, consumed)
    const tail = Buffer.alloc(tailLen)
    if (tailLen) await fh.read(tail, 0, tailLen, consumed - tailLen)
    return { consumed, tail: tail.toString('base64'), events, pending }
  } finally {
    await fh.close()
  }
}
