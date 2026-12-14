import { app, dialog, type BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import type {
  ExportCandidate,
  ExportCandidates,
  ExportMode,
  ExportRequest,
  ExportResult,
  ImportPreviewResult,
  ImportProjectPreview,
  ImportRequest,
  ImportResult,
  ImportSkip,
  TeamRefusals
} from '../shared/profile-transfer'
import { PROFILE_FILE_EXTENSION } from '../shared/profile-transfer'
import { t } from './i18n'
import { plural } from '../shared/i18n'
import { importLedgerDay } from './ops-audit'
import { importedLedgerDate } from './ops-audit-pure'
import { getAllProjects, getSources, type ClaudeSource } from './claude-data'
import {
  appendThreadNames,
  codexIndexPath,
  scanCodexArchived,
  scanCodexRollouts,
  defaultCodexHome,
  invalidateCodexScan,
  threadNames
} from './codex-data'
import { encodeProjectPath, missingThreadNames, pickThreadNames } from './codex-data-pure'
import {
  readCredentialsWithSecrets,
  readSavedGroups,
  readHostsWithSecrets,
  updateCredentialsWith,
  updateGroupsWith,
  updateHostsWith,
  type SshCredential,
  type StoredSshHost
} from './ssh'
import { SECRET_FIELDS, type HostSecrets } from './ssh-host-pure'
import { groupsFromFile, mergeGroups } from './ssh-group-pure'
import { getApiKey, setApiKey, loadAuthState } from './auth'
import { loadAccounts } from './accounts'
import { loadProviderAccounts } from './provider-accounts'
import { getConfig, loadConfig } from './config'
import { isDevModeOn } from './labs'
import { mayAskAssistant } from './assistant-pure'
import { reloadStore } from './store'
import { listDistros, wslHome, wslShareRoot } from './wsl'
import { byPlatform } from '../shared/platform-text'
import {
  ASSISTANT_DIR,
  ASSISTANT_FACTS_FILE,
  BACKUP_FILES,
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  BundleError,
  BundleWriter,
  CHAT_ID,
  COMPANION_FILES,
  DEFAULT_ACCOUNT_ID,
  MAX_NAME_LENGTH,
  PROFILE_DIRS,
  CLEAR_DIRS,
  SEALED_DIRS,
  BUNDLE_VERSION_SEALED,
  BUNDLE_VERSION_TEAM,
  bundleMode,
  emptyTeamRefusals,
  exportOptions,
  mergeTeamGroups,
  projectFileTravels,
  screenTeamProfile,
  teamHostsForMerge,
  teamChatRecord,
  teamLineRefusal,
  teamRefusalTotal,
  deriveSealKey,
  sealItem,
  openSealed,
  type SealedLine,
  PROFILE_JSON_FILES,
  assistantDayKept,
  assistantDayRel,
  assistantPrefsAfterImport,
  assistantRel,
  boundProfile,
  candidateKey,
  chatRecordIdsOk,
  childDirInside,
  decryptSecrets,
  defaultExportName,
  encryptSecrets,
  FILE_PIECE_BYTES,
  importedFolders,
  isRemoteChat,
  isTranscriptRel,
  makePathRemapper,
  MAX_BUNDLE_LINE_CHARS,
  measureFileLine,
  mergeAccountGroup,
  mergeAssistantDay,
  mergeAssistantFacts,
  mergeCompanionList,
  mergeHosts,
  mergeImportedConfig,
  mergeStore,
  mergeTrust,
  openBundle,
  remapStore,
  safeMdName,
  safeRel,
  selectChats,
  sourceAccountId,
  splitHostSecrets,
  stripLocalStoreKeys,
  type AccountGroupLike,
  type BundleHeader,
  type BundleLine,
  type ChatLine,
  type FileLine,
  type HostAddressChange,
  type OpenedBundle,
  type PathRemapper,
  type ProfileLine,
  type ProjectLine,
  type SecretsPayload
} from './profile-transfer-pure'

/**
 * Moving Argos to another machine: one `.argos` file with the profile and the chats of the
 * projects the user picks (see shared/profile-transfer.ts for the contract, and
 * profile-transfer-pure.ts for the format and merge rules). Logins never travel; secrets
 * travel only under a passphrase.
 */

const userData = (): string => app.getPath('userData')
const sessionsDir = (): string => path.join(userData(), 'sessions')
const chatExportsDir = (): string => path.join(userData(), 'exports', 'chats')
const isWindows = process.platform === 'win32'

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// The one file the import may read: whatever the open dialog last returned. The renderer
// hands the path back, so it is checked rather than trusted.
let previewedFile: string | null = null

// ─── Small fs helpers ─────────────────────────────────────────────────────────

interface WalkedFile {
  abs: string
  /** Relative to the walk root, forward slashes. */
  rel: string
  size: number
}

async function walkFiles(root: string, depth = 8): Promise<WalkedFile[]> {
  const out: WalkedFile[] = []
  const walk = async (dir: string, level: number): Promise<void> => {
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (level < depth) await walk(abs, level + 1)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const st = await fs.promises.stat(abs)
        out.push({ abs, rel: path.relative(root, abs).split(path.sep).join('/'), size: st.size })
      } catch {
        // gone between readdir and stat
      }
    }
  }
  await walk(root, 0)
  return out
}

async function readJson(file: string): Promise<unknown> {
  try {
    const text = await fs.promises.readFile(file, 'utf8')
    return JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return undefined
  }
}

/** Write only when nothing is there yet. False when the file already existed. */
async function writeIfAbsent(file: string, data: string | Buffer): Promise<boolean> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  try {
    await fs.promises.writeFile(file, data, { flag: 'wx' })
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') return false
    throw e
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`
  await fs.promises.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await fs.promises.rename(tmp, file)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

async function readChatRecords(): Promise<Record<string, unknown>[]> {
  let names: string[]
  try {
    names = (await fs.promises.readdir(sessionsDir())).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
  const out: Record<string, unknown>[] = []
  for (const name of names) {
    const rec = await readJson(path.join(sessionsDir(), name))
    if (isPlainObject(rec) && typeof rec.id === 'string') out.push(rec)
  }
  return out
}

// ─── Export: candidates ───────────────────────────────────────────────────────

interface ProjectFiles {
  /** Where `files[].rel` is relative to. */
  root: string
  files: WalkedFile[]
  transcripts: number
  /** Codex only: the session ids of the rollouts in `files`. */
  sessionIds?: string[]
}

/** The files one project's transcripts occupy, Claude Code or Codex. */
async function projectFiles(src: ClaudeSource, encodedDir: string): Promise<ProjectFiles> {
  if (src.provider === 'codex' && src.codex) {
    const home = src.codex.home
    const facts = [...(await scanCodexRollouts(src.codex)), ...(await scanCodexArchived(src.codex))].filter(
      (f) => encodeProjectPath(f.cwd) === encodedDir
    )
    const files: WalkedFile[] = []
    const sessionIds: string[] = []
    for (const f of facts) {
      try {
        const st = await fs.promises.stat(f.file)
        files.push({ abs: f.file, rel: path.relative(home, f.file).split(path.sep).join('/'), size: st.size })
        sessionIds.push(f.sessionId)
      } catch {
        // rotated out from under the scan
      }
    }
    return { root: home, files, transcripts: files.length, sessionIds }
  }
  const root = path.join(src.projectsDir, encodedDir)
  const files = await walkFiles(root)
  // Top-level and archived transcripts; subagent logs in per-session folders travel too
  // but are not conversations of their own.
  const transcripts = files.filter((f) => isTranscriptRel(f.rel, 'claude')).length
  return { root, files, transcripts }
}

interface CandidateWithSource {
  candidate: ExportCandidate
  source: ClaudeSource
  encodedDir: string
}

async function collectCandidates(withSizes = true): Promise<CandidateWithSource[]> {
  const sources = await getSources(true)
  const projects = await getAllProjects()
  const out: CandidateWithSource[] = []
  for (const p of projects) {
    const source = sources.find((s) => s.id === p.sourceId)
    if (!source) continue
    let bytes = 0
    if (withSizes) {
      try {
        const pf = await projectFiles(source, p.encodedDir)
        bytes = pf.files.reduce((n, f) => n + f.size, 0)
      } catch {
        // a source that fails to read still lists, with no size
      }
    }
    out.push({
      source,
      encodedDir: p.encodedDir,
      candidate: {
        key: candidateKey(p.sourceId, p.encodedDir),
        sourceId: p.sourceId,
        sourceLabel: p.sourceLabel,
        provider: p.provider ?? 'claude',
        kind: p.kind,
        realPath: p.realPath,
        name: p.name,
        sessionCount: p.sessionCount + p.archivedCount,
        bytes,
        lastActive: p.lastActive
      }
    })
  }
  return out
}

export async function listExportCandidates(): Promise<ExportCandidates> {
  const [candidates, records, assistant] = await Promise.all([collectCandidates(), readChatRecords(), readAssistantFiles()])
  return {
    projects: candidates.map((c) => c.candidate),
    remoteChatCount: records.filter(isRemoteChat).length,
    ledgerDays: (await ledgerDayFiles()).length,
    ...(assistant
      ? {
          assistant: {
            days: Object.keys(assistant).filter((rel) => assistantRel(rel)?.kind === 'day').length,
            facts: countFacts(assistant[ASSISTANT_FACTS_FILE])
          }
        }
      : {})
  }
}

/** Labs and the assistant's own switch, read live: the assistant's data is offered, and
 *  exported, only while both are on. */
const assistantOn = (): boolean => mayAskAssistant(isDevModeOn(), getConfig().assistant === true)

function countFacts(text: string | undefined): number {
  if (text === undefined) return 0
  try {
    const v = JSON.parse(text) as unknown
    return isPlainObject(v) && Array.isArray(v.facts) ? v.facts.length : 0
  } catch {
    return 0
  }
}

/**
 * The assistant's files that may travel, by bundle-relative path: facts.json and the day
 * files still inside retention. Never usage.json, a corrupt copy kept aside or a temp file.
 * null while the assistant is off.
 */
async function readAssistantFiles(): Promise<Record<string, string> | null> {
  if (!assistantOn()) return null
  const root = path.join(userData(), ASSISTANT_DIR)
  const retentionDays = getConfig().assistantPrefs.retentionDays
  const now = Date.now()
  const files: Record<string, string> = {}
  for (const f of await walkFiles(root, 1)) {
    const kind = assistantRel(f.rel)
    if (!kind || (kind.kind === 'day' && !assistantDayKept(kind.day, now, retentionDays))) continue
    try {
      files[f.rel] = await fs.promises.readFile(f.abs, 'utf8')
    } catch {
      // unreadable (locked): left behind
    }
  }
  return files
}

// ─── Export ───────────────────────────────────────────────────────────────────

async function readProfileDirs(): Promise<Record<string, Record<string, string>>> {
  const dirs: Record<string, Record<string, string>> = {}
  for (const name of CLEAR_DIRS) {
    const root = path.join(userData(), name)
    const files: Record<string, string> = {}
    for (const f of await walkFiles(root, 3)) {
      if (name === 'companion' && !(COMPANION_FILES as readonly string[]).includes(f.rel)) continue
      try {
        files[f.rel] = await fs.promises.readFile(f.abs, 'utf8')
      } catch {
        // unreadable: left behind
      }
    }
    dirs[name] = files
  }
  return dirs
}

/** The ledger's day files (including days imported earlier), by path; the manifest and anything
 *  else in the folder stays. */
async function ledgerDayFiles(): Promise<WalkedFile[]> {
  return (await walkFiles(path.join(userData(), 'ops-audit'), 3)).filter((f) => importedLedgerDate(f.rel))
}

function defaultAccountIdOf(json: unknown): string {
  return isPlainObject(json) && typeof json.defaultAccountId === 'string' ? json.defaultAccountId : DEFAULT_ACCOUNT_ID
}

export async function exportProfile(win: BrowserWindow | null, req: ExportRequest): Promise<ExportResult> {
  const options = {
    title: t('main.profile.exportTitle'),
    defaultPath: path.join(app.getPath('documents'), defaultExportName(new Date())),
    filters: [{ name: t('main.profile.fileFilter'), extensions: [PROFILE_FILE_EXTENSION] }]
  }
  const pick = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (pick.canceled || !pick.filePath) return { ok: false, canceled: true }
  const target = pick.filePath
  // Written aside and renamed at the end, so a failed export never leaves a half file
  // under the name the user picked.
  const partial = `${target}.partial`
  let writer: BundleWriter | null = null

  // A team file is decided here once: no passphrase, no assistant data, and its profile line
  // goes through screenTeamProfile below.
  const opts = exportOptions(req)
  const team = opts.mode === 'team'

  try {
    // Profile JSON, parsed.
    const json: Record<string, unknown> = {}
    for (const name of PROFILE_JSON_FILES) {
      const value = await readJson(path.join(userData(), name))
      if (value === undefined) continue
      json[name] = name === 'store.json' && isPlainObject(value) ? stripLocalStoreKeys(value) : value
    }
    const dirs = await readProfileDirs()
    // Argos's conversations and facts: only when ticked, and only while it is on.
    if (opts.includeAssistant) {
      const assistant = await readAssistantFiles()
      if (assistant && Object.keys(assistant).length) dirs[ASSISTANT_DIR] = assistant
    }

    // Servers travel without their secrets; those go in the envelope, if any.
    const hostsRead = readHostsWithSecrets()
    if (!hostsRead.ok) console.warn(`[profile] ssh hosts unreadable, exported without them: ${hostsRead.error}`)
    const { hosts, secrets: sshSecrets } = splitHostSecrets(hostsRead.ok ? hostsRead.hosts : [])
    // Shared credentials travel the same way: fields in the profile, secrets in the envelope.
    const credsRead = readCredentialsWithSecrets()
    if (!credsRead.ok) console.warn(`[profile] ssh credentials unreadable, exported without them: ${credsRead.error}`)
    const { hosts: credentials, secrets: credentialSecrets } = splitHostSecrets(credsRead.ok ? credsRead.hosts : [])
    const passphrase = opts.passphrase
    let secrets: ProfileLine['secrets']
    if (passphrase) {
      const payload: SecretsPayload = { ssh: sshSecrets, sshCredentials: credentialSecrets }
      const apiKey = getApiKey()
      if (apiKey) payload.apiKey = apiKey
      secrets = await encryptSecrets(payload, passphrase)
    }

    // Client data (the ops ledger) travels only sealed under the key the secrets use; without a
    // passphrase it stays behind, and the result says so.
    const ledgerFiles = team ? [] : await ledgerDayFiles()
    const sealKey = passphrase && secrets && ledgerFiles.length ? await deriveSealKey(passphrase, secrets.salt) : null

    const wanted = new Set(opts.projects)
    const candidates = (await collectCandidates(false)).filter((c) => wanted.has(c.candidate.key))
    const records = selectChats(
      await readChatRecords(),
      candidates.map((c) => ({ sourceId: c.candidate.sourceId, kind: c.candidate.kind, realPath: c.candidate.realPath })),
      {
        includeRemote: opts.includeRemoteChats,
        windows: isWindows,
        claudeAccountId: defaultAccountIdOf(json['accounts.json']),
        codexAccountId: defaultAccountIdOf(isPlainObject(json['provider-accounts.json']) ? json['provider-accounts.json'].codex : undefined)
      }
    )

    const full: ProfileLine = {
      type: 'profile',
      json,
      dirs,
      sshHosts: hosts as Record<string, unknown>[],
      sshCredentials: credentials as Record<string, unknown>[],
      ...(secrets ? { secrets } : {})
    }
    const profileLine = team ? screenTeamProfile(full).profile : full

    writer = new BundleWriter(fs.createWriteStream(partial))
    const header: BundleHeader = {
      format: BUNDLE_FORMAT,
      version: team ? BUNDLE_VERSION_TEAM : sealKey ? BUNDLE_VERSION_SEALED : BUNDLE_VERSION,
      createdAt: Date.now(),
      appVersion: app.getVersion(),
      platform: process.platform,
      home: os.homedir(),
      userData: userData(),
      ...(team ? { mode: 'team' as const } : {})
    }
    await writer.write(header)
    await writer.write(profileLine)

    // The ledger, one sealed line per day file, read and sealed one at a time.
    if (sealKey) {
      for (const f of ledgerFiles) {
        let text: string
        try {
          text = await fs.promises.readFile(f.abs, 'utf8')
        } catch {
          continue // unreadable (locked): left behind
        }
        await writer.write(sealItem(sealKey, { dir: SEALED_DIRS[0], rel: f.rel, text }))
      }
    }

    // Chat records of those projects (plus remote ones if asked), with archived transcripts.
    for (const found of records) {
      const record = team ? teamChatRecord(found).record : found
      const chat: ChatLine = { type: 'chat', record }
      const md = typeof record.archivedTranscript === 'string' ? path.resolve(record.archivedTranscript) : ''
      const rel = md ? path.relative(chatExportsDir(), md) : ''
      if (md && rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        try {
          chat.archivedMd = { name: path.basename(md), text: await fs.promises.readFile(md, 'utf8') }
        } catch {
          // the export file is gone; the record still travels
        }
      }
      await writer.write(chat)
    }

    // Each project, then its files, read one at a time as they are written.
    let transcripts = 0
    // Codex thread names live in the home's session_index.jsonl, read once per source.
    const namesBySource = new Map<string, Promise<Map<string, string>>>()
    const codexNames = (c: CandidateWithSource): Promise<Map<string, string>> => {
      const codex = c.source.codex
      if (!codex) return Promise.resolve(new Map())
      let names = namesBySource.get(c.candidate.sourceId)
      if (!names) {
        names = threadNames(codex).catch((e) => {
          console.warn(`[profile] codex thread names unreadable, exported without them: ${errMsg(e)}`)
          return new Map<string, string>()
        })
        namesBySource.set(c.candidate.sourceId, names)
      }
      return names
    }
    for (const [index, c] of candidates.entries()) {
      const pf = await projectFiles(c.source, c.encodedDir)
      pf.files = pf.files.filter((f) => projectFileTravels(opts.mode, f.rel, c.candidate.provider))
      const projectTranscripts = pf.files.filter((f) => isTranscriptRel(f.rel, c.candidate.provider)).length
      transcripts += projectTranscripts
      const names = pf.sessionIds?.length ? pickThreadNames(await codexNames(c), pf.sessionIds) : undefined
      await writer.write({
        type: 'project',
        index,
        sourceId: c.candidate.sourceId,
        sourceLabel: c.candidate.sourceLabel,
        provider: c.candidate.provider,
        kind: c.candidate.kind,
        distro: c.source.distro,
        accountId: sourceAccountId(c.candidate.sourceId),
        realPath: c.candidate.realPath,
        encodedDir: c.encodedDir,
        files: pf.files.length,
        transcripts: projectTranscripts,
        ...(names ? { threadNames: names } : {})
      })
      for (const f of pf.files) {
        let handle: fs.promises.FileHandle
        try {
          handle = await fs.promises.open(f.abs, 'r')
        } catch {
          continue // unreadable transcript: left behind rather than failing the export
        }
        try {
          // Both passes read up to the size seen now, through the one handle: a live
          // transcript keeps growing, and the line must carry the bytes that were measured.
          let size: number
          let measured: { utf8: boolean; chars: number }
          try {
            size = (await handle.stat()).size
            measured = await measureFileLine(index, f.rel, filePieces(handle, size))
          } catch {
            continue // unreadable: left behind, as above
          }
          // A line no version could import is not written (the newline is not part of it).
          if (measured.chars - 1 > MAX_BUNDLE_LINE_CHARS) {
            console.warn(`[profile] ${f.rel} is too large for a profile file, left behind`)
            continue
          }
          // Once the line has started, a read failure can no longer leave the file behind:
          // the export fails instead of writing half a line.
          await writer.writeFile(index, f.rel, filePieces(handle, size), measured.utf8)
        } finally {
          await handle.close().catch(() => undefined)
        }
      }
    }

    await writer.end()
    writer = null
    await fs.promises.rename(partial, target)
    const bytes = (await fs.promises.stat(target)).size
    return {
      ok: true,
      path: target,
      bytes,
      counts: {
        projects: candidates.length,
        transcripts,
        chats: records.length,
        sprints: Object.keys(profileLine.dirs.sprints ?? {}).length,
        servers: profileLine.sshHosts.length,
        secrets: !!profileLine.secrets,
        ledger: !ledgerFiles.length ? 'none' : sealKey ? 'sealed' : 'left-out',
        mode: opts.mode
      }
    }
  } catch (e) {
    writer?.abort()
    await fs.promises.rm(partial, { force: true }).catch(() => undefined)
    return { ok: false, error: t('main.profile.error.write', { error: errMsg(e) }) }
  }
}

/** The first `size` bytes of an open file, in pieces, read from the start each time. */
async function* filePieces(handle: fs.promises.FileHandle, size: number): AsyncGenerator<Buffer> {
  let pos = 0
  while (pos < size) {
    const buf = Buffer.allocUnsafe(Math.min(FILE_PIECE_BYTES, size - pos))
    const { bytesRead } = await handle.read(buf, 0, buf.length, pos)
    if (bytesRead === 0) throw new Error('file shrank while it was exported')
    pos += bytesRead
    yield bytesRead === buf.length ? buf : buf.subarray(0, bytesRead)
  }
}

// ─── Import: reading and planning ─────────────────────────────────────────────

function bundleErrorText(e: unknown, file: string): string {
  if (e instanceof BundleError) {
    if (e.code === 'unsupported-version') return t('main.profile.error.version', { version: String(e.version ?? '?') })
    if (e.code === 'too-large') return t('main.profile.error.tooLarge')
    return t(e.code === 'not-argos' ? 'main.profile.error.notArgos' : 'main.profile.error.corrupt')
  }
  return t('main.profile.error.read', { path: file, error: errMsg(e) })
}

/** Open a bundle and read through its profile line, which always comes first. Its lists are
 *  capped (boundProfile); `overLimit` counts what the caps left out. A team file's profile
 *  line is screened here, for the preview and the import alike, so neither ever sees what a
 *  team file must not carry; `teamRefused` counts it. */
async function openForImport(
  file: string,
  skipFiles: boolean
): Promise<
  | { ok: true; opened: OpenedBundle; profile: ProfileLine; overLimit: number; mode: ExportMode; teamRefused: TeamRefusals }
  | { ok: false; error: string }
> {
  try {
    await fs.promises.access(file, fs.constants.R_OK)
  } catch (e) {
    return { ok: false, error: t('main.profile.error.read', { path: file, error: errMsg(e) }) }
  }
  let opened: OpenedBundle | null = null
  try {
    opened = await openBundle(fs.createReadStream(file), { skipFiles })
    const first = await opened.lines.next()
    if (first.done || !first.value || first.value.type !== 'profile') throw new BundleError('corrupt')
    const { profile: bounded, refused } = boundProfile(first.value)
    const mode = bundleMode(opened.header)
    if (mode === 'team') {
      const screened = screenTeamProfile(bounded)
      return { ok: true, opened, profile: screened.profile, overLimit: refused, mode, teamRefused: screened.refused }
    }
    return { ok: true, opened, profile: bounded, overLimit: refused, mode, teamRefused: emptyTeamRefusals() }
  } catch (e) {
    await opened?.lines.return(undefined).catch(() => undefined)
    return { ok: false, error: bundleErrorText(e, file) }
  }
}

type Dest = { kind: 'claude'; dir: string } | { kind: 'codex'; home: string }

interface PlannedProject {
  line: ProjectLine
  preview: ImportProjectPreview
  /** Null when the transcripts have nowhere to go here (unresolved or too long). */
  dest: Dest | null
  /** Rewrite transcript text to this machine's paths (local projects only). */
  remapText: boolean
}

interface ImportContext {
  header: BundleHeader
  profile: ProfileLine
  remap: PathRemapper
  crossPlatform: boolean
  claudeAccounts: { group: AccountGroupLike; created: string[] }
  providerAccounts: Record<string, unknown>
  providerCreated: string[]
  codexGroup: AccountGroupLike | undefined
  wslDirs: Map<string, Promise<string | null>>
  distros: Promise<Set<string>> | null
  /** What opens the sealed lines; null when no passphrase was given. Set by applyImport. */
  sealKey: Buffer | null
  /** The archive's file name, noted in the ledger's import manifest. */
  archive: string
  /** Sealed lines left unopened for want of the key, and ones that failed to authenticate. */
  sealedNoKey: number
  sealedBad: number
  /** 'team': the team rules apply to every line (see openForImport and applyLine). */
  mode: ExportMode
  /** What a team file carried and was refused, counted as the import goes. */
  teamRefused: TeamRefusals
}

const safeAccountGroup = (raw: unknown): AccountGroupLike | undefined => {
  if (!isPlainObject(raw) || !Array.isArray(raw.accounts)) return undefined
  return {
    accounts: raw.accounts.filter(
      (a): a is AccountGroupLike['accounts'][number] => isPlainObject(a) && typeof a.id === 'string' && CHAT_ID.test(a.id)
    ),
    defaultAccountId: typeof raw.defaultAccountId === 'string' ? raw.defaultAccountId : DEFAULT_ACCOUNT_ID
  }
}

/** A WSL distro's $HOME as a Windows-side UNC path, or null when it is not installed. */
function wslUncHome(ctx: ImportContext, distro: string): Promise<string | null> {
  if (!isWindows) return Promise.resolve(null)
  let hit = ctx.wslDirs.get(distro)
  if (!hit) {
    ctx.distros ??= listDistros().then((ds) => new Set(ds.map((d) => d.name)))
    hit = ctx.distros.then(async (installed) => {
      if (!installed.has(distro)) return null
      const home = await wslHome(distro)
      return home ? `${wslShareRoot(distro)}${home.replace(/\//g, '\\')}` : null
    })
    ctx.wslDirs.set(distro, hit)
  }
  return hit
}

/** A WSL distro's Claude projects dir on this machine, or null when it is not installed. */
async function wslProjectsDir(ctx: ImportContext, distro: string): Promise<string | null> {
  const home = await wslUncHome(ctx, distro)
  return home ? `${home}\\.claude\\projects` : null
}

/** A WSL distro's Codex home (~/.codex) on this machine, or null when it is not installed. */
async function wslCodexHome(ctx: ImportContext, distro: string): Promise<string | null> {
  const home = await wslUncHome(ctx, distro)
  return home ? `${home}\\.codex` : null
}

async function planProfile(header: BundleHeader, profile: ProfileLine): Promise<ImportContext> {
  const mode = bundleMode(header)
  const crossPlatform = header.platform !== process.platform
  const remap = makePathRemapper(
    crossPlatform
      ? []
      : [
          { from: header.userData, to: userData() },
          { from: header.home, to: os.homedir() }
        ],
    isWindows
  )

  const claudeAccounts = mergeAccountGroup(
    safeAccountGroup(await readJson(path.join(userData(), 'accounts.json'))),
    safeAccountGroup(profile.json['accounts.json']),
    (id) => path.join(userData(), 'cc-accounts', id)
  )

  const localProviders = await readJson(path.join(userData(), 'provider-accounts.json'))
  const importedProviders = profile.json['provider-accounts.json']
  const providerAccounts: Record<string, unknown> = isPlainObject(localProviders) ? { ...localProviders } : {}
  const providerCreated: string[] = []
  for (const provider of ['codex', 'gemini']) {
    const imported = isPlainObject(importedProviders) ? safeAccountGroup(importedProviders[provider]) : undefined
    if (!imported) continue
    const merged = mergeAccountGroup(
      safeAccountGroup(isPlainObject(localProviders) ? localProviders[provider] : undefined),
      imported,
      (id) => path.join(userData(), 'provider-accounts', provider, id)
    )
    providerAccounts[provider] = { ...merged.group, accounts: merged.group.accounts.map((a) => ({ ...a, provider })) }
    providerCreated.push(...merged.created)
  }

  return {
    header,
    profile,
    remap,
    crossPlatform,
    claudeAccounts,
    providerAccounts,
    providerCreated,
    codexGroup: safeAccountGroup(providerAccounts.codex),
    wslDirs: new Map(),
    distros: null,
    sealKey: null,
    archive: '',
    sealedNoKey: 0,
    sealedBad: 0,
    mode,
    teamRefused: emptyTeamRefusals()
  }
}

async function planProject(ctx: ImportContext, project: ProjectLine): Promise<PlannedProject> {
  const { remap } = ctx
  const wsl = project.kind === 'wsl'
  const toPath = wsl ? project.realPath : remap.value(project.realPath)
  const destName = wsl ? project.encodedDir : remap.encoded(project.encodedDir)
  const tooLong = project.provider !== 'codex' && destName.length > MAX_NAME_LENGTH
  const codex = project.provider === 'codex'
  const wslRoot = wsl && project.distro ? await (codex ? wslCodexHome : wslProjectsDir)(ctx, project.distro) : null

  let dest: Dest | null = null
  if (codex) {
    // A distro's Codex home has no accounts of its own: whoever is signed in there.
    if (wsl) {
      if (wslRoot) dest = { kind: 'codex', home: wslRoot }
    } else {
      if (project.sourceId === 'codex') dest = { kind: 'codex', home: defaultCodexHome() }
      else {
        const acc = ctx.codexGroup?.accounts.find((a) => a.id === project.accountId)
        if (acc) dest = { kind: 'codex', home: acc.configDir ?? defaultCodexHome() }
      }
    }
  } else if (wsl) {
    // childDirInside: null (nothing written) unless the archive's dir name stays a
    // single directory strictly inside the projects root.
    const dir = wslRoot ? childDirInside(wslRoot, destName) : null
    if (dir) dest = { kind: 'claude', dir }
  } else {
    let root: string | null = null
    if (project.sourceId === 'local') root = path.join(os.homedir(), '.claude', 'projects')
    else {
      const acc = ctx.claudeAccounts.group.accounts.find((a) => a.id === project.accountId)
      if (acc) root = acc.configDir ? path.join(acc.configDir, 'projects') : path.join(os.homedir(), '.claude', 'projects')
    }
    const dir = root ? childDirInside(root, destName) : null
    if (dir) dest = { kind: 'claude', dir }
  }

  let exists = false
  try {
    exists = wsl
      ? !!wslRoot && !!project.distro && fs.existsSync(`${wslShareRoot(project.distro)}${toPath.replace(/\//g, '\\')}`)
      : fs.existsSync(toPath)
  } catch {
    exists = false
  }
  return {
    line: project,
    dest: tooLong ? null : dest,
    remapText: !wsl,
    preview: {
      name: toPath.split(/[\\/]/).filter(Boolean).pop() ?? toPath,
      provider: project.provider,
      sourceLabel: project.sourceLabel,
      fromPath: project.realPath,
      toPath,
      exists,
      unresolved: !dest,
      tooLong,
      transcripts: typeof project.transcripts === 'number' ? project.transcripts : 0
    }
  }
}

export async function previewImport(win: BrowserWindow | null): Promise<ImportPreviewResult> {
  const options = {
    title: t('main.profile.importTitle'),
    properties: ['openFile' as const],
    filters: [{ name: t('main.profile.fileFilter'), extensions: [PROFILE_FILE_EXTENSION] }]
  }
  const pick = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true }
  const file = pick.filePaths[0]
  previewedFile = file

  const open = await openForImport(file, true)
  if (!open.ok) return { ok: false, error: open.error }
  const { opened, profile } = open
  try {
    const ctx = await planProfile(opened.header, profile)
    const teamRefused = { ...open.teamRefused }
    let chats = 0
    let sealedLines = 0
    const projects: ImportProjectPreview[] = []
    // Read to the end: counts the chats and proves the file is whole. File lines are
    // skipped unparsed, so this keeps metadata only.
    for await (const line of opened.lines) {
      if (!line) continue
      const refusal = open.mode === 'team' ? teamLineRefusal(line) : null
      if (refusal) teamRefused[refusal]++
      else if (line.type === 'chat') chats++
      else if (line.type === 'sealed') sealedLines++
      else if (line.type === 'project') projects.push((await planProject(ctx, line)).preview)
    }
    const accountNames: string[] = []
    for (const a of safeAccountGroup(profile.json['accounts.json'])?.accounts ?? []) accountNames.push(a.name)
    const providers = profile.json['provider-accounts.json']
    const codex = isPlainObject(providers) ? safeAccountGroup(providers.codex) : undefined
    for (const a of codex?.accounts ?? []) if (a.id !== DEFAULT_ACCOUNT_ID) accountNames.push(a.name)
    return {
      ok: true,
      preview: {
        path: file,
        createdAt: opened.header.createdAt,
        appVersion: opened.header.appVersion,
        platform: opened.header.platform,
        crossPlatform: ctx.crossPlatform,
        fromHome: opened.header.home,
        toHome: os.homedir(),
        projects,
        chats,
        sprints: Object.keys(profile.dirs.sprints ?? {}).length,
        servers: profile.sshHosts.length,
        accounts: accountNames,
        hasSecrets: !!profile.secrets,
        ...ledgerPreview(profile, sealedLines),
        ...assistantPreview(profile),
        // As applyProfile takes them: remapped to this machine's home first.
        folders: importedFolders(ctx.remap.deep(profile.json['config.json'])),
        mode: open.mode,
        ...(open.mode === 'team' ? { teamRefused } : {})
      }
    }
  } catch (e) {
    await opened.lines.return(undefined).catch(() => undefined)
    return { ok: false, error: e instanceof BundleError ? bundleErrorText(e, file) : t('main.profile.error.import', { error: errMsg(e) }) }
  }
}

/** The ops ledger the bundle carries: sealed lines (version 3), or day files in the clear
 *  (an older build's export). Absent when it carries none. */
function ledgerPreview(profile: ProfileLine, sealedLines: number): { ledger?: { days: number; sealed: boolean } } {
  if (sealedLines) return { ledger: { days: sealedLines, sealed: true } }
  const files = profile.dirs['ops-audit']
  const days = isPlainObject(files) ? Object.keys(files).filter((rel) => importedLedgerDate(rel)).length : 0
  return days ? { ledger: { days, sealed: false } } : {}
}

/** What of Argos's data the bundle carries, for the preview; nothing when it carries none. */
function assistantPreview(profile: ProfileLine): { assistant?: { days: number; facts: number } } {
  const files = profile.dirs[ASSISTANT_DIR]
  if (!isPlainObject(files)) return {}
  let days = 0
  let facts = 0
  for (const [rel, text] of Object.entries(files)) {
    const kind = assistantRel(rel)
    if (kind?.kind === 'day') days++
    else if (kind?.kind === 'facts' && typeof text === 'string') facts = countFacts(text)
  }
  return days || facts ? { assistant: { days, facts } } : {}
}

// ─── Import: applying ─────────────────────────────────────────────────────────

function timestamp(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

async function backupProfile(): Promise<string> {
  const dir = path.join(userData(), 'backups', `pre-import-${timestamp(new Date())}`)
  await fs.promises.mkdir(dir, { recursive: true })
  for (const name of BACKUP_FILES) {
    const src = path.join(userData(), name)
    try {
      await fs.promises.copyFile(src, path.join(dir, name))
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e
    }
  }
  return dir
}

function fileData(f: FileLine, remapText: PathRemapper['text'] | null): string | Buffer {
  if (f.encoding === 'base64') return Buffer.from(f.text, 'base64')
  return remapText ? remapText(f.text) : f.text
}

/** Profile-level steps: any failure here stops the import. */
type Imported = Record<string, unknown> & { id: string }

/** An imported entry with the secrets the envelope holds for its id, as typed fields. */
function withRestoredSecrets<T extends { id: string }>(entry: T, s: HostSecrets | undefined): T {
  const restored: HostSecrets = {}
  for (const k of SECRET_FIELDS) {
    const v = s?.[k]
    if (typeof v === 'string' && v) restored[k] = v
  }
  return { ...entry, ...restored }
}

async function applyProfile(
  ctx: ImportContext,
  secrets: SecretsPayload | null,
  importedHosts: Imported[],
  importedCredentials: Imported[],
  skipped: ImportSkip[]
): Promise<void> {
  const { remap } = ctx
  const pj = ctx.profile.json
  const ud = userData()

  // config.json: the settings that travel replace this machine's; a network folder does not.
  if (isPlainObject(pj['config.json'])) {
    const local = await readJson(path.join(ud, 'config.json'))
    const { config, refused } = mergeImportedConfig(isPlainObject(local) ? local : {}, remap.deep(pj['config.json']))
    await writeJsonAtomic(path.join(ud, 'config.json'), config)
    for (const f of refused) skipped.push({ name: f.path, reason: t('main.profile.folderRefused') })
  }

  // store.json: key-wise merge.
  if (isPlainObject(pj['store.json'])) {
    const local = await readJson(path.join(ud, 'store.json'))
    const merged = mergeStore(isPlainObject(local) ? local : {}, remapStore(pj['store.json'], remap))
    await writeJsonAtomic(path.join(ud, 'store.json'), merged)
  }

  // Accounts: metadata only, each new one with an empty config dir of its own.
  if (pj['accounts.json'] !== undefined) {
    for (const dir of ctx.claudeAccounts.created) await fs.promises.mkdir(dir, { recursive: true })
    await writeJsonAtomic(path.join(ud, 'accounts.json'), ctx.claudeAccounts.group)
  }
  if (pj['provider-accounts.json'] !== undefined) {
    for (const dir of ctx.providerCreated) await fs.promises.mkdir(dir, { recursive: true })
    await writeJsonAtomic(path.join(ud, 'provider-accounts.json'), ctx.providerAccounts)
  }

  if (isPlainObject(pj['auth-state.json'])) await writeJsonAtomic(path.join(ud, 'auth-state.json'), pj['auth-state.json'])
  if (isPlainObject(pj['ssh-trust.json'])) {
    const local = await readJson(path.join(ud, 'ssh-trust.json'))
    const { trust, refused } = mergeTrust(isPlainObject(local) ? local : {}, pj['ssh-trust.json'])
    await writeJsonAtomic(path.join(ud, 'ssh-trust.json'), trust)
    if (refused) skipped.push({ name: 'ssh-trust.json', reason: plural(t, 'main.profile.hostKeysRefused', refused) })
  }

  // Shared credentials first, so the servers that link them never point at a missing one;
  // both through ssh.ts, so they are encrypted for this machine.
  if (importedCredentials.length) {
    const incoming = importedCredentials.map((c) => {
      const cred = remap.deep(c) as unknown as SshCredential
      return withRestoredSecrets(cred, secrets?.sshCredentials?.[cred.id])
    })
    const res = updateCredentialsWith((local) => mergeHosts(local, incoming))
    if (!res.ok) throw new Error(res.error)
  }
  // Server groups next, merged by id, so the hosts that name one find it. Plain data; nothing
  // in a group is a path to remap.
  const importedGroups = groupsFromFile(pj['ssh-groups.json'])
  if (importedGroups.length) {
    const res = updateGroupsWith((local) =>
      ctx.mode === 'team' ? mergeTeamGroups(local, importedGroups) : mergeGroups(local, importedGroups)
    )
    if (!res.ok) throw new Error(res.error)
  }
  if (importedHosts.length) {
    const incoming = importedHosts.map((h) => {
      const host = remap.deep(h) as unknown as StoredSshHost
      return withRestoredSecrets(host, secrets?.ssh[host.id])
    })
    let changes: HostAddressChange[] = []
    const res = updateHostsWith((local) => {
      changes = []
      // A team file never brings a login nor takes one from here (teamHostsForMerge).
      const entries = ctx.mode === 'team' ? teamHostsForMerge(local, incoming as unknown as Record<string, unknown>[]) : incoming
      return mergeHosts(local, entries, changes)
    })
    if (!res.ok) throw new Error(res.error)
    for (const c of changes) {
      skipped.push({ name: c.name, reason: t(c.kept === 'secrets-dropped' ? 'main.profile.hostSecretsDropped' : 'main.profile.hostAddressKept') })
    }
  }
  if (secrets?.apiKey) setApiKey(secrets.apiKey)
}

/** Sprints, planner, ops ledger: add-only, file by file. The ledger is hash-chained, so
 *  it is written exactly as exported. */
async function applyProfileDirs(ctx: ImportContext, skipped: ImportSkip[], archive: string): Promise<void> {
  for (const name of PROFILE_DIRS) {
    const files = ctx.profile.dirs[name]
    if (!isPlainObject(files)) continue
    if (name === 'companion') {
      await applyCompanion(ctx, files, skipped)
      continue
    }
    if (name === 'ops-audit') {
      await applyLedger(files, skipped, archive)
      continue
    }
    for (const [rel, text] of Object.entries(files)) {
      const safe = safeRel(rel)
      if (!safe || typeof text !== 'string') continue
      let data = text
      if (safe.endsWith('.json')) {
        try {
          data = JSON.stringify(ctx.remap.deep(JSON.parse(text)), null, 2)
        } catch {
          // not JSON after all: as exported
        }
      }
      try {
        await writeIfAbsent(path.join(userData(), name, ...safe.split('/')), data)
      } catch (e) {
        skipped.push({ name: `${name}/${safe}`, reason: errMsg(e) })
      }
    }
  }
}

/**
 * Ledger days go to the ledger's `imported/` folder, never next to the days this machine
 * wrote: their chain is self-contained, so it proves nothing about where they came from,
 * and a local append must never chain onto one. A day already here is not touched; one
 * that differs from it is reported. Anything that is not a day file stays behind.
 */
async function applyLedger(files: Record<string, unknown>, skipped: ImportSkip[], archive: string): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    if (typeof text === 'string') await applyLedgerFile(rel, text, skipped, archive)
  }
}

async function applyLedgerFile(rel: string, text: string, skipped: ImportSkip[], archive: string): Promise<void> {
  const safe = safeRel(rel)
  if (!safe) return
  const date = importedLedgerDate(safe)
  if (!date) return
  try {
    const r = await importLedgerDay(path.join(userData(), 'ops-audit'), date, text, archive)
    if (r === 'conflict') skipped.push({ name: `ops-audit/${safe}`, reason: t('main.profile.ledgerDayExists', { date }) })
  } catch (e) {
    skipped.push({ name: `ops-audit/${safe}`, reason: errMsg(e) })
  }
}

/** One sealed line: opened with the passphrase's key and written as a ledger day. Without the
 *  key, or when the line does not authenticate, nothing is written and it is counted for the
 *  one report applyImport adds. */
async function applySealed(ctx: ImportContext, line: SealedLine, skipped: ImportSkip[]): Promise<void> {
  if (!ctx.sealKey) {
    ctx.sealedNoKey++
    return
  }
  const item = openSealed(ctx.sealKey, line)
  if (!item) {
    ctx.sealedBad++
    return
  }
  if (item.dir === 'ops-audit') await applyLedgerFile(item.rel, item.text, skipped, ctx.archive)
}

/** Companion todos and notes: merged by id, the ones already here win. */
async function applyCompanion(ctx: ImportContext, files: Record<string, unknown>, skipped: ImportSkip[]): Promise<void> {
  for (const name of COMPANION_FILES) {
    const text = files[name]
    if (typeof text !== 'string') continue
    const file = path.join(userData(), 'companion', name)
    try {
      let local: string | null = null
      try {
        local = await fs.promises.readFile(file, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      let incoming = text
      try {
        incoming = JSON.stringify(ctx.remap.deep(JSON.parse(text)))
      } catch {
        // not JSON: mergeCompanionList refuses it below
      }
      const merged = mergeCompanionList(local, incoming)
      if (merged === null) continue
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.import-${process.pid}`
      await fs.promises.writeFile(tmp, merged, 'utf8')
      await fs.promises.rename(tmp, file)
    } catch (e) {
      skipped.push({ name: `companion/${name}`, reason: errMsg(e) })
    }
  }
}

/** A file's text, null when it does not exist; throws when it exists and cannot be read. */
async function readTextOrNull(file: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

/**
 * Argos's conversations and facts, when the bundle carries them: facts merged by id and text
 * up to the cap, conversations merged turn by turn into their day's file, the ones here kept.
 * A day past the retention that applies after the import is not restored, and no day is while
 * saving conversations is off. A file here that cannot be read or parsed is left alone. The
 * file names are rebuilt from the day, never taken from the bundle.
 */
async function applyAssistant(ctx: ImportContext, skipped: ImportSkip[]): Promise<void> {
  const files = ctx.profile.dirs[ASSISTANT_DIR]
  if (!isPlainObject(files)) return
  const prefs = assistantPrefsAfterImport(ctx.profile.json['config.json'], getConfig().assistantPrefs)
  const root = path.join(userData(), ASSISTANT_DIR)
  const now = Date.now()
  const refused = (kind: 'bad-local' | 'bad-import'): string =>
    t(kind === 'bad-local' ? 'main.profile.assistantLocalUnreadable' : 'main.profile.assistantImportBad')
  for (const [rel, text] of Object.entries(files)) {
    const kind = assistantRel(rel)
    if (!kind || typeof text !== 'string') continue
    const name = `${ASSISTANT_DIR}/${kind.kind === 'facts' ? ASSISTANT_FACTS_FILE : assistantDayRel(kind.day)}`
    try {
      if (kind.kind === 'facts') {
        const file = path.join(root, ASSISTANT_FACTS_FILE)
        const r = mergeAssistantFacts(await readTextOrNull(file), text)
        if (r.kind === 'bad-local' || r.kind === 'bad-import') {
          skipped.push({ name, reason: refused(r.kind) })
          continue
        }
        if (r.kind === 'write') {
          await fs.promises.mkdir(root, { recursive: true })
          await writeJsonAtomic(file, r.file)
        }
        if (r.dropped) skipped.push({ name, reason: t('main.profile.assistantFactsFull', { n: r.dropped }) })
        continue
      }
      if (!prefs.saveConversations || !assistantDayKept(kind.day, now, prefs.retentionDays)) continue
      const dir = path.join(root, 'conversations')
      const file = path.join(dir, path.basename(assistantDayRel(kind.day)))
      const r = mergeAssistantDay(await readTextOrNull(file), text, kind.day)
      if (r.kind === 'bad-local' || r.kind === 'bad-import') {
        skipped.push({ name, reason: refused(r.kind) })
        continue
      }
      if (r.kind === 'write') {
        await fs.promises.mkdir(dir, { recursive: true })
        await writeJsonAtomic(file, r.file)
      }
    } catch (e) {
      skipped.push({ name, reason: errMsg(e) })
    }
  }
}

/** One chat record (and its archived transcript): add-only by id. False when it is refused
 *  for an id of a shape Argos never writes (chatRecordIdsOk). */
async function applyChat(ctx: ImportContext, chat: ChatLine): Promise<boolean> {
  const record = chat.record
  if (!chatRecordIdsOk(record)) return false
  const next = ctx.remap.deep(record)
  const mdName = chat.archivedMd ? safeMdName(chat.archivedMd.name) : null
  if (mdName && chat.archivedMd && typeof chat.archivedMd.text === 'string') {
    const mdPath = path.join(chatExportsDir(), mdName)
    await writeIfAbsent(mdPath, chat.archivedMd.text)
    next.archivedTranscript = mdPath
  }
  await writeIfAbsent(path.join(sessionsDir(), `${record.id}.json`), JSON.stringify(next, null, 2))
  return true
}

interface ProjectState {
  plan: PlannedProject
  /** This project's entry in `skipped`, once a file of it has failed. */
  failure: ImportSkip | null
  firstError: string
  failed: number
}

/**
 * Merge the bundle into this machine's profile, streaming it. Nothing is written until the
 * passphrase (when one is given) has opened the secrets and this machine's server list has
 * been read; everything replaced is copied aside first. Past the profile itself, a chat,
 * sprint or transcript that cannot be written is skipped and reported, and the rest goes on.
 * The caller relaunches the app.
 */
export async function applyImport(req: ImportRequest): Promise<ImportResult> {
  if (!previewedFile || req.path !== previewedFile) return { ok: false, error: t('main.profile.error.notPreviewed') }
  const open = await openForImport(req.path, false)
  if (!open.ok) return { ok: false, error: open.error }
  const { opened, profile } = open
  const close = (): Promise<unknown> => opened.lines.return(undefined).catch(() => undefined)

  // A team file's profile line has no envelope left (openForImport), so a passphrase is never
  // tried on it; the check on the mode says so outright.
  let secrets: SecretsPayload | null = null
  if (open.mode !== 'team' && profile.secrets && req.passphrase) {
    secrets = await decryptSecrets(profile.secrets, req.passphrase)
    if (!secrets) {
      await close()
      return { ok: false, error: 'bad-passphrase' }
    }
  }
  const isImported = (h: unknown): h is Imported => isPlainObject(h) && typeof h.id === 'string'
  const importedHosts = profile.sshHosts.filter(isImported)
  const importedCredentials = profile.sshCredentials.filter(isImported)
  if (importedHosts.length) {
    const hostsNow = readHostsWithSecrets()
    if (!hostsNow.ok) {
      await close()
      return { ok: false, error: t('main.profile.error.hostsUnreadable', { error: hostsNow.error }) }
    }
  }
  if (importedCredentials.length) {
    const credsNow = readCredentialsWithSecrets()
    if (!credsNow.ok) {
      await close()
      return { ok: false, error: t('main.profile.error.credentialsUnreadable', { error: credsNow.error }) }
    }
  }
  // The groups file is merged, not replaced: one that cannot be read now stops the import
  // before anything is written, as the hosts and credentials do. Its error names the file.
  if (groupsFromFile(profile.json['ssh-groups.json']).length) {
    const groupsNow = readSavedGroups()
    if (!groupsNow.ok) {
      await close()
      return { ok: false, error: groupsNow.error }
    }
  }

  let backupDir: string
  try {
    backupDir = await backupProfile()
  } catch (e) {
    await close()
    return { ok: false, error: t('main.profile.error.import', { error: errMsg(e) }) }
  }

  const skipped: ImportSkip[] = []
  if (open.overLimit) skipped.push({ name: path.basename(req.path), reason: plural(t, 'main.profile.overLimit', open.overLimit) })
  try {
    const ctx = await planProfile(opened.header, profile)
    ctx.archive = path.basename(req.path)
    ctx.teamRefused = { ...open.teamRefused }
    // The key is the secrets envelope's: with it open, the passphrase is right.
    if (open.mode !== 'team' && profile.secrets && req.passphrase && secrets) ctx.sealKey = await deriveSealKey(req.passphrase, profile.secrets.salt)
    await applyProfile(ctx, secrets, importedHosts, importedCredentials, skipped)
    await applyProfileDirs(ctx, skipped, path.basename(req.path))
    await applyAssistant(ctx, skipped)

    const projects = new Map<number, ProjectState>()
    for await (const line of opened.lines) {
      if (!line) continue
      await applyLine(ctx, line, projects, skipped)
    }
    await applyThreadNames(projects)
    if (ctx.sealedNoKey) skipped.push({ name: 'ops-audit', reason: plural(t, 'main.profile.ledgerSealedNoKey', ctx.sealedNoKey) })
    if (ctx.sealedBad) skipped.push({ name: 'ops-audit', reason: plural(t, 'main.profile.ledgerSealedBad', ctx.sealedBad) })
    if (ctx.mode === 'team') reportTeamRefusals(ctx.teamRefused, skipped)
    reloadAfterImport()
    return { ok: true, backupDir, skipped }
  } catch (e) {
    // A profile-level step failed, or the file turned out damaged partway. Whatever was
    // written stays; the backup holds the profile as it was.
    await close()
    reloadAfterImport()
    const error = e instanceof BundleError ? bundleErrorText(e, req.path) : errMsg(e)
    return { ok: false, error: t('main.profile.error.importPartial', { error, backup: backupDir }) }
  }
}

async function applyLine(ctx: ImportContext, line: BundleLine, projects: Map<number, ProjectState>, skipped: ImportSkip[]): Promise<void> {
  const refusal = ctx.mode === 'team' ? teamLineRefusal(line) : null
  if (refusal) {
    ctx.teamRefused[refusal]++
    return
  }
  if (line.type === 'sealed') {
    await applySealed(ctx, line, skipped)
    return
  }
  if (line.type === 'chat' && ctx.mode === 'team') {
    const screened = teamChatRecord(line.record)
    if (screened.hadAccount) ctx.teamRefused.accounts++
    line = { ...line, record: screened.record }
  }
  if (line.type === 'chat') {
    const name = typeof line.record.name === 'string' && line.record.name ? line.record.name : String(line.record.id)
    try {
      if (!(await applyChat(ctx, line))) skipped.push({ name, reason: t('main.profile.chatIdRefused') })
    } catch (e) {
      skipped.push({ name, reason: errMsg(e) })
    }
    return
  }
  if (line.type === 'project') {
    const plan = await planProject(ctx, line)
    const state: ProjectState = { plan, failure: null, firstError: '', failed: 0 }
    if (plan.preview.tooLong) {
      const reason = byPlatform(process.platform, {
        windows: 'main.profile.skip.tooLong',
        mac: 'main.profile.skip.tooLongOther',
        other: 'main.profile.skip.tooLongOther'
      })
      state.failure = { name: plan.preview.toPath, reason: t(reason, { max: MAX_NAME_LENGTH }) }
      skipped.push(state.failure)
    }
    projects.set(line.index, state)
    return
  }
  if (line.type !== 'file') return
  const state = projects.get(line.project)
  const dest = state?.plan.dest
  if (!state || !dest) return
  const safe = safeRel(line.rel)
  if (!safe) return
  if (!projectFileTravels(ctx.mode, safe, state.plan.line.provider)) {
    ctx.teamRefused.other++
    return
  }
  const root = dest.kind === 'claude' ? dest.dir : dest.home
  try {
    await writeIfAbsent(path.join(root, ...safe.split('/')), fileData(line, state.plan.remapText ? ctx.remap.text : null))
  } catch (e) {
    // One entry per project however many of its files fail: a folder that cannot be
    // created fails every file in it the same way.
    state.failed++
    if (!state.failure) {
      state.firstError = errMsg(e)
      state.failure = { name: state.plan.preview.toPath, reason: state.firstError }
      skipped.push(state.failure)
    } else {
      state.failure.reason = t('main.profile.skip.files', { count: state.failed, error: state.firstError })
    }
  }
}

/**
 * Once every project's rollouts are written, name the imported Codex sessions in their
 * destination home's `session_index.jsonl` — add-only, so a session already named here
 * keeps its name. Grouped per home: the index is read once and appended to once.
 * A failure only costs the names; the transcripts are already in place.
 */
async function applyThreadNames(projects: Map<number, ProjectState>): Promise<void> {
  const byHome = new Map<string, Record<string, string>>()
  for (const { plan } of projects.values()) {
    if (plan.dest?.kind !== 'codex' || !plan.line.threadNames) continue
    byHome.set(plan.dest.home, { ...byHome.get(plan.dest.home), ...plan.line.threadNames })
  }
  for (const [home, imported] of byHome) {
    try {
      const local = await threadNames({ indexPath: codexIndexPath(home) })
      await appendThreadNames(home, missingThreadNames(local, imported))
    } catch (e) {
      console.warn(`[profile] codex thread names not imported into ${home}: ${errMsg(e)}`)
    }
  }
}

/** One line per kind a team file carried and the import refused, in the order the sheet lists them. */
function reportTeamRefusals(r: TeamRefusals, skipped: ImportSkip[]): void {
  if (!teamRefusalTotal(r)) return
  const kinds: (keyof TeamRefusals)[] = ['hostKeys', 'secrets', 'credentials', 'ledger', 'accounts', 'settings', 'other']
  for (const k of kinds) {
    if (r[k]) skipped.push({ name: t('main.profile.team.fileName'), reason: plural(t, `main.profile.team.refused.${k}`, r[k]) })
  }
}

/** Point the modules that keep the profile in memory at what is now on disk, so nothing
 *  writes the old state back before the relaunch. */
function reloadAfterImport(): void {
  loadAuthState()
  loadAccounts()
  loadProviderAccounts()
  loadConfig()
  reloadStore()
  invalidateCodexScan()
  void getSources(true).catch(() => undefined)
}
