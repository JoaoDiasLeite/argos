/**
 * The ops audit ledger's line format, hash chain, manifest and per-run fold
 * (docs/OPS_AGENT_PLAN.md §5). Pure: the disk half (`ops-audit.ts`, O_APPEND writes under
 * userData/ops-audit/) lives elsewhere, so the format can be tested without Electron.
 *
 * What the ledger detects is damage by ACCIDENT, not changes by whoever owns the folder:
 * - Each line carries the sha256 of the previous line's exact text, so a line edited,
 *   deleted, inserted or moved anywhere before the last one breaks the chain at the next link.
 * - The chain alone cannot see the end of a file: lines cut off the end, or a last line
 *   edited along with its hash, leave a chain that verifies. So a manifest next to the day
 *   files (LEDGER_MANIFEST) records each day's entry count and the hash of its last entry,
 *   rewritten after every append. Against it verify reports a day shorter than recorded, a
 *   last entry or a whole day that differs from what was recorded, a recorded day whose file
 *   is gone, and a day file the manifest never recorded.
 * - An append cut off mid-line (crash, power loss, full disk) is a torn tail, reported as an
 *   interrupted write and not as damage; the next append marks it (`ledger.torn`) and the
 *   chain carries on past it.
 * What it does not detect: nothing is signed and nothing is kept outside this folder, so
 * whoever can write the folder can rewrite a day, recompute every hash and rewrite the
 * manifest to match, and verify says intact. A day written before the manifest existed is
 * recorded as it stood at the first append after the upgrade, and checked from then on.
 */

import { createHash } from 'crypto'
import type {
  OpsAuditEvent,
  OpsAuditLine,
  OpsClass,
  OpsDecision,
  OpsHostRef,
  OpsLoggedPlanStep,
  OpsRunBy,
  OpsRunbookRef,
  OpsScope,
  OpsToolName,
  OpsUnansweredCause
} from './ops-types'
import { foldNotes, type FoldedNotes } from './ops-notes-pure'

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** The `prev` of the first line of every ledger file. */
export const GENESIS = 'genesis'

/**
 * Build the next ledger line. `prevRaw` is the previous line's exact text (null at file
 * start), so the hash is over the bytes on disk and not over a re-serialisation that
 * could differ. The returned raw text is a single line; the writer appends `\n`.
 */
export function buildLine(
  prevRaw: string | null,
  event: OpsAuditEvent,
  at: Date
): { raw: string; line: OpsAuditLine } {
  const line: OpsAuditLine = {
    at: at.toISOString(),
    prev: prevRaw === null ? GENESIS : sha256Hex(prevRaw),
    event
  }
  const raw = JSON.stringify(line)
  // JSON.stringify escapes newlines inside strings, so this cannot fire today. It stays
  // as an assertion because a raw newline would split one event into two broken lines.
  if (raw.includes('\n') || raw.includes('\r')) throw new Error('ledger line contains a newline')
  return { raw, line }
}

/** The runId of the ledger's own lines (`ledger.torn`), which belong to no run. */
export const LEDGER_RUN_ID = 'argos-ledger' as const

/**
 * `json`: the text parsed as JSON at all. A line that does not is what a cut-off write
 * leaves (no strict prefix of a JSON object parses); a JSON line of the wrong shape was
 * written whole and then changed, which is damage, never a torn write.
 */
type ScanItem =
  | { lineNo: number; raw: string; line: OpsAuditLine }
  | { lineNo: number; raw: string; error: string; json: boolean }

interface Scan {
  /** Every non-blank line, the last one included even without its newline. */
  items: ScanItem[]
  /** The last line when it has no newline and is not JSON: an append cut off mid-line. */
  partial?: { line: number; text: string }
}

function shapeError(value: unknown): string | null {
  if (!value || typeof value !== 'object') return 'not an object'
  const v = value as Record<string, unknown>
  if (typeof v.at !== 'string') return 'missing "at"'
  if (typeof v.prev !== 'string') return 'missing "prev"'
  const ev = v.event as Record<string, unknown> | undefined
  if (!ev || typeof ev !== 'object' || typeof ev.kind !== 'string') return 'missing "event.kind"'
  return null
}

function scanItem(raw: string, lineNo: number): ScanItem {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { lineNo, raw, error: `invalid JSON: ${(err as Error).message}`, json: false }
  }
  const bad = shapeError(parsed)
  return bad ? { lineNo, raw, error: bad, json: true } : { lineNo, raw, line: parsed as OpsAuditLine }
}

/**
 * One pass over the file. Blank lines are skipped (an editor may leave one at the end).
 * The writer always ends a line with `\n` in the same write, so a last segment without a
 * newline is an interrupted append. When it is JSON all the same, only the newline was
 * lost and it is an entry like any other; when it is not, it is `partial`.
 */
function scan(text: string): Scan {
  const segments = text.split('\n')
  const last = segments.pop() as string
  const items: ScanItem[] = []
  segments.forEach((raw, i) => {
    if (raw.trim() !== '') items.push(scanItem(raw, i + 1))
  })
  const out: Scan = { items }
  if (last.trim() !== '') {
    const item = scanItem(last, segments.length + 1)
    items.push(item)
    if ('error' in item && !item.json) out.partial = { line: item.lineNo, text: last }
  }
  return out
}

/**
 * The entries of a day file: its non-blank lines that are JSON, in order, as written. What
 * the manifest counts and hashes, and what an append chains onto (the last one), so the
 * writer and verify agree on them. A torn fragment is never one.
 */
export function ledgerEntries(text: string): string[] {
  return scan(text)
    .items.filter((i) => !('error' in i) || i.json)
    .map((i) => i.raw)
}

/**
 * Parse a ledger file's text. Bad lines are reported with their 1-based line number and
 * never thrown, so one corrupt line does not hide the rest of the day. `partial` is the
 * trailing line with no newline that is not JSON, when there is one; a torn line that a
 * later append ended is in `errors`, and its `ledger.torn` marker in `lines`.
 */
export function parseLedger(text: string): {
  lines: OpsAuditLine[]
  raws: string[]
  errors: { line: number; reason: string }[]
  partial?: { line: number; text: string }
} {
  const s = scan(text)
  const lines: OpsAuditLine[] = []
  const raws: string[] = []
  const errors: { line: number; reason: string }[] = []
  for (const item of s.items) {
    if ('error' in item) {
      if (s.partial?.line !== item.lineNo) errors.push({ line: item.lineNo, reason: item.error })
    } else {
      lines.push(item.line)
      raws.push(item.raw)
    }
  }
  return s.partial ? { lines, raws, errors, partial: s.partial } : { lines, raws, errors }
}

/** The `ledger.torn` event for these fragment lines (oldest first), as the writer logs it. */
export function tornMarker(fragments: string[]): Extract<OpsAuditEvent, { kind: 'ledger.torn' }> {
  return { kind: 'ledger.torn', runId: LEDGER_RUN_ID, lines: fragments.length, sha256: sha256Hex(fragments.join('\n')) }
}

function marks(line: OpsAuditLine, fragments: ScanItem[]): boolean {
  const e = line.event
  if (e.kind !== 'ledger.torn') return false
  const want = tornMarker(fragments.map((f) => f.raw))
  return e.lines === want.lines && e.sha256 === want.sha256
}

/**
 * Verify the hash chain. Torn versus corrupt:
 * - A TORN write is a run of non-blank lines that are not JSON at all, either at the very
 *   end of the file (nothing written after it yet: the last entry was cut off) or followed
 *   at once by the `ledger.torn` line the next append wrote for exactly those lines, which
 *   chains to the last good line before them. Reported in `interrupted` (line numbers);
 *   the chain is checked on past it.
 * - CORRUPT is anything else, reported at the first bad line, where checking stops as
 *   before: a line that is not JSON with no marker after it (in the middle of a file),
 *   JSON of the wrong shape, or any line (the last one included) whose `prev` is not the
 *   hash of the entry before it.
 * A torn tail that once was a whole last entry looks the same here; the manifest tells
 * them apart (verifyDay: the file is then one entry shorter than recorded).
 */
export function verifyChain(
  text: string
): { ok: true; lines: number; interrupted?: number[] } | { ok: false; brokenAt: number; reason: string } {
  const s = scan(text)
  let prevRaw: string | null = null
  let lines = 0
  let fragments: ScanItem[] = []
  const interrupted: number[] = []
  for (const item of s.items) {
    if ('error' in item && !item.json) {
      fragments.push(item)
      continue
    }
    if (fragments.length > 0) {
      // Not JSON in the middle of a file is torn only when the next line says so.
      if ('error' in item || !marks(item.line, fragments)) {
        const f = fragments[0] as Extract<ScanItem, { error: string }>
        return { ok: false, brokenAt: f.lineNo, reason: f.error }
      }
      interrupted.push(...fragments.map((f) => f.lineNo))
      fragments = []
    }
    if ('error' in item) return { ok: false, brokenAt: item.lineNo, reason: item.error }
    const expected = prevRaw === null ? GENESIS : sha256Hex(prevRaw)
    if (item.line.prev !== expected) {
      return {
        ok: false,
        brokenAt: item.lineNo,
        reason:
          prevRaw === null
            ? `first line's prev is not "${GENESIS}"`
            : "prev does not match the previous line's hash"
      }
    }
    prevRaw = item.raw
    lines++
  }
  // A torn tail with nothing written after it yet.
  interrupted.push(...fragments.map((f) => f.lineNo))
  return interrupted.length > 0 ? { ok: true, lines, interrupted } : { ok: true, lines }
}

// ─── The manifest ───────────────────────────────────────────────────────────────────
//
// `<ledger>/ledger-manifest.json`: per local day, how many entries (ledgerEntries) its file
// holds and the sha256 of the last one, as the writer left them. Written whole, temp file
// then rename, after every append, so a crash leaves the old manifest or the new one, never
// half of each. The day file is appended first and the manifest second: a crash between
// the two leaves the manifest one entry behind the file, which verify reads as "behind"
// (a note), never as a loss. A manifest that is missing or does not parse is built again,
// at the next append, from the day files as they are then.
//
// It catches what happens to the day files by accident: lines lost off the end, a last
// entry or a whole day that changed, a day file lost, or one copied in. It does not catch
// an edit that rewrites the manifest too: it sits in the same folder, unsigned, by design.
// Imported days (imported/) are never in it: they have their own manifest and hashes.

export const LEDGER_MANIFEST = 'ledger-manifest.json'

/** One day in the manifest: its entry count and the sha256 of its last entry's text. */
export interface OpsDayHead {
  lines: number
  head: string
}

export type OpsLedgerManifest = Record<string, OpsDayHead>

/** The manifest's days, or null when there is none or it does not parse (a torn write). */
export function parseLedgerManifest(text: string | null): OpsLedgerManifest | null {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const days = raw && typeof raw === 'object' ? (raw as { days?: unknown }).days : undefined
  if (!days || typeof days !== 'object' || Array.isArray(days)) return null
  const out: OpsLedgerManifest = {}
  for (const [date, v] of Object.entries(days as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !v || typeof v !== 'object') continue
    const e = v as Record<string, unknown>
    if (typeof e.lines === 'number' && Number.isInteger(e.lines) && e.lines > 0 && typeof e.head === 'string') {
      out[date] = { lines: e.lines, head: e.head }
    }
  }
  return out
}

/** Compact: it is rewritten on every append, about 100 bytes a day. */
export function serializeLedgerManifest(m: OpsLedgerManifest): string {
  return JSON.stringify({ version: 1, days: m })
}

/** A day file's manifest entry, or null when it holds no entry. */
export function dayHead(text: string): OpsDayHead | null {
  const entries = ledgerEntries(text)
  return entries.length === 0 ? null : { lines: entries.length, head: sha256Hex(entries[entries.length - 1]) }
}

/**
 * A day against the manifest. The notes (verify still says ok):
 * - none: there is no manifest (a ledger from before it, or lost); the end of the file
 *   cannot be checked until the next append builds one.
 * - behind: the file holds the recorded entries and more after them. By one is the normal
 *   trace of a crash between an append and its manifest write.
 * The problems (verify says the day does not check out):
 * - shorter: fewer entries than recorded; lines were lost off the end.
 * - head-differs: the entry the manifest recorded last is not the one in the file: the end
 *   of the file, or the whole day, was rewritten.
 * - missing: the manifest recorded the day and its file is gone.
 * - unrecorded: a day file with more than one entry the manifest never recorded: it was
 *   copied in or restored from elsewhere (one entry is the crash case, "behind").
 */
export type OpsManifestNote = { kind: 'none' } | { kind: 'behind'; recorded: number; lines: number }
export type OpsManifestProblem =
  | { kind: 'shorter'; recorded: number; lines: number }
  | { kind: 'head-differs'; recorded: number; lines: number }
  | { kind: 'missing'; recorded: number }
  | { kind: 'unrecorded'; lines: number }
export type OpsManifestCheck = OpsManifestNote | OpsManifestProblem

/**
 * `entries`: the day file's (ledgerEntries), null when it has no file. `manifest`: null when
 * there is none. Null back: the day is exactly as recorded, or there is nothing to compare.
 */
export function checkManifest(entries: string[] | null, manifest: OpsLedgerManifest | null, date: string): OpsManifestCheck | null {
  const n = entries?.length ?? 0
  if (manifest === null) return n > 0 ? { kind: 'none' } : null
  const rec = manifest[date]
  if (!rec) {
    if (n === 0) return null
    return n === 1 ? { kind: 'behind', recorded: 0, lines: 1 } : { kind: 'unrecorded', lines: n }
  }
  if (entries === null) return { kind: 'missing', recorded: rec.lines }
  if (n < rec.lines) return { kind: 'shorter', recorded: rec.lines, lines: n }
  if (sha256Hex(entries[rec.lines - 1]) !== rec.head) return { kind: 'head-differs', recorded: rec.lines, lines: n }
  return n === rec.lines ? null : { kind: 'behind', recorded: rec.lines, lines: n }
}

export function isManifestProblem(c: OpsManifestCheck | null | undefined): c is OpsManifestProblem {
  return !!c && c.kind !== 'none' && c.kind !== 'behind'
}

/** The English reason a manifest problem gives in OpsVerifyResult (the screens word their own). */
function manifestReason(c: OpsManifestProblem): string {
  switch (c.kind) {
    case 'shorter':
      return `the file has ${c.lines} entries, the manifest recorded ${c.recorded}: entries were lost off the end`
    case 'head-differs':
      return `entry ${c.recorded} is not the one the manifest recorded: the end of the file or the whole day was rewritten`
    case 'missing':
      return `the day's file is missing; the manifest recorded ${c.recorded} entries`
    case 'unrecorded':
      return 'the manifest never recorded this day: the file was copied in or restored from elsewhere'
  }
}

// ─── Imported days ──────────────────────────────────────────────────────────────────
//
// A day file from a `.argos` profile import has a chain that starts at genesis like any other,
// so it proves nothing about where it was written: anyone can build a consistent one.
// Imported days therefore live apart, in `<ledger>/imported/`, are never appended to, and
// verify as "imported" rather than "verified". Where a file sits is the provenance; the
// manifest Argos writes at import time only adds when and from which archive.

/** The subfolder of the ledger that holds imported day files and the manifest. */
export const IMPORTED_DIR = 'imported'
export const IMPORT_MANIFEST = 'manifest.json'

const DAY_REL = /^(?:imported\/)?(\d{4}-\d{2}-\d{2})\.jsonl$/

/**
 * The day of an archive's ledger file, or null when the entry is not a day file. A day
 * re-exported from `imported/` keeps its date and lands in `imported/` again.
 */
export function importedLedgerDate(rel: string): string | null {
  return DAY_REL.exec(rel)?.[1] ?? null
}

export interface OpsImportedDay {
  /** When this machine imported it (ISO). */
  importedAt: string
  /** The archive's file name, as picked in the open dialog. */
  archive: string
  /** sha256 of the file as written at import time. */
  sha256: string
}

export type OpsImportManifest = Record<string, OpsImportedDay>

/** The manifest's days; anything malformed is dropped (the file location still marks a day imported). */
export function parseImportManifest(text: string | null): OpsImportManifest {
  if (!text) return {}
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {}
  }
  const days = raw && typeof raw === 'object' ? (raw as { days?: unknown }).days : undefined
  if (!days || typeof days !== 'object' || Array.isArray(days)) return {}
  const out: OpsImportManifest = {}
  for (const [date, v] of Object.entries(days as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !v || typeof v !== 'object') continue
    const e = v as Record<string, unknown>
    if (typeof e.importedAt === 'string' && typeof e.archive === 'string' && typeof e.sha256 === 'string') {
      out[date] = { importedAt: e.importedAt, archive: e.archive, sha256: e.sha256 }
    }
  }
  return out
}

export function serializeImportManifest(m: OpsImportManifest): string {
  return JSON.stringify({ days: m }, null, 2)
}

/** What a verify says about the imported copy of a day. */
export interface OpsImportedVerify {
  lines: number
  importedAt?: string
  archive?: string
}

/**
 * `interrupted`: line numbers of torn writes in the local file (verifyChain), the day
 * still ok. `manifest`: what the manifest said when it was not a plain match: a note on
 * an ok day, the reason on a failed one (then without `brokenAt`: the chain itself held).
 */
export type OpsVerifyResult =
  | { ok: true; lines: number; interrupted?: number[]; manifest?: OpsManifestNote; imported?: OpsImportedVerify }
  | { ok: false; brokenAt?: number; reason: string; manifest?: OpsManifestProblem; imported?: OpsImportedVerify }

/**
 * One day's verdict from its local and imported files (null: not there). `lines` counts
 * the local file only; `imported` is present whenever the imported file was checked, so
 * the screen never shows an imported chain as plainly verified. A broken local chain is
 * reported first, then a local day that does not match the manifest. An imported file
 * that no longer matches the hash the import manifest took at import time is broken too.
 * `ledger`: the local manifest (null: there is none) to hold the local file against;
 * absent, it is not checked (the caller set the local file aside, or has no manifest view).
 */
export function verifyDay(
  local: string | null,
  imported: string | null,
  entry?: OpsImportedDay,
  ledger?: { manifest: OpsLedgerManifest | null; date: string }
): OpsVerifyResult {
  let localLines = 0
  let interrupted: number[] | undefined
  if (local !== null) {
    const v = verifyChain(local)
    if (!v.ok) return v
    localLines = v.lines
    interrupted = v.interrupted
  }
  const m = ledger ? checkManifest(local === null ? null : ledgerEntries(local), ledger.manifest, ledger.date) : null
  if (isManifestProblem(m)) return { ok: false, reason: manifestReason(m), manifest: m }
  const notes = { ...(interrupted ? { interrupted } : {}), ...(m ? { manifest: m } : {}) }
  if (imported === null) return { ok: true, lines: localLines, ...notes }
  const meta = entry ? { importedAt: entry.importedAt, archive: entry.archive } : {}
  if (entry && sha256Hex(imported) !== entry.sha256) {
    return { ok: false, reason: 'the imported file changed after it was imported', imported: { lines: 0, ...meta } }
  }
  const v = verifyChain(imported)
  if (!v.ok) return { ...v, imported: { lines: 0, ...meta } }
  return { ok: true, lines: localLines, ...notes, imported: { lines: v.lines, ...meta } }
}

/** Events of one run, in file order. */
export function runEvents(lines: OpsAuditLine[], runId: string): OpsAuditLine[] {
  return lines.filter((l) => l.event.runId === runId)
}

/** The run.end error of a run closed at startup because the app went away under it (ARCH-01). */
export const INTERRUPTED_RUN_ERROR = 'interrupted: the app closed while the run was live'

/**
 * The runs in these lines that started and never logged run.end, and are not live in this
 * process: the app quit, crashed or was killed under them. In start order. A run whose
 * run.end is already there (including one this pass wrote before) is never picked again.
 */
export function interruptedRunIds(lines: OpsAuditLine[], isLive: (runId: string) => boolean): string[] {
  const ended = new Set(lines.filter((l) => l.event.kind === 'run.end').map((l) => l.event.runId))
  const out: string[] = []
  for (const l of lines) {
    const id = l.event.runId
    if (l.event.kind !== 'run.start' || ended.has(id) || out.includes(id) || isLive(id)) continue
    out.push(id)
  }
  return out
}

export interface OpsCallSummary {
  callId: string
  tool: OpsToolName
  hostId: string
  host: string
  class: OpsClass
  decision: OpsDecision
  reason: string
  rule?: string
  title?: string
  argv?: string[]
  path?: string
  rawInput: unknown
  /** 'cancelled': the prompt ended with no operator answer (call.answered cause); the call never ran. */
  answer?: 'allow' | 'deny' | 'stop' | 'cancelled'
  cause?: OpsUnansweredCause
  startedAt?: string
  exitCode?: number | null
  timedOut?: boolean
  durationMs?: number
  stdoutHead?: string
  stderrHead?: string
  backup?: { path: string; backupPath: string }
}

export interface OpsRunSummary {
  runId: string
  startedAt: string
  endedAt?: string
  runbook: OpsRunbookRef
  hosts: OpsHostRef[]
  model: string
  /** The intervention's description, ticket, client and scope, from run.start. */
  task?: string
  ticket?: string
  client?: string
  scope?: OpsScope
  /** The diagnosis this intervention follows (run.start.parentRunId). */
  parentRunId?: string
  /** The earlier run this one resumes, and the ones picked as related (run.start). */
  resumesRunId?: string
  relatedRunIds?: string[]
  /** The Claude session the terminal pinned or resumed (run.start.cliSessionId). */
  cliSessionId?: string
  /** Who ran it (run.start.by); absent on runs from before it was recorded. */
  by?: OpsRunBy
  /** Earlier runs the operator pointed the model at mid-run (run.referenced), in order. */
  referencedRunIds?: string[]
  /** What the model read through past_interventions (history.read): run ids, and how
   *  many times it listed the history. Absent when it read nothing. */
  historyReads?: { runIds: string[]; lists: number }
  /** This diagnosis was handed over to a runbook intervention (run.handover). */
  handover?: { runbook: string; childRunId?: string }
  /** Open scope: the operator's answer per host, in the order given. */
  hostAnswers?: { hostId: string; host: string; answer: 'approved' | 'denied' }[]
  /** Hosts whose syslog could not take Argos's lines, once each, with why. */
  syslogUnavailable?: { hostId: string; host: string; reason: string }[]
  planText?: string
  /** The latest approved plan's steps, when the ledger recorded them. */
  planSteps?: OpsLoggedPlanStep[]
  planDecision?: 'approved' | 'rejected'
  calls: OpsCallSummary[]
  ok?: boolean
  aborted?: boolean
  error?: string
  costUsd?: number
}

/**
 * An earlier run this one is linked to (resumed or related), as far as the reports need
 * it: a renderer only gets the run's own lines, so the caller looks these up and passes
 * them in. A link it could not look up is simply left out and the report names the id.
 */
export interface OpsLinkedRun {
  runId: string
  startedAt: string
  task?: string
}

export const DECIDED_MISSING = 'decided event missing'

/** A prompt nobody answered (call.answered 'cancelled'), in the reports' and briefing's words. */
export function unansweredText(cause: OpsUnansweredCause | undefined): string {
  if (cause === 'call-cancelled') return 'withdrawn by the CLI before the operator answered'
  if (cause === 'no-operator') return 'no operator to answer the prompt'
  return 'run stopped before the operator answered'
}

/**
 * A call event seen before its `call.decided`. The gate logs before it runs, so this
 * means the ledger lost or reordered a line; the call is kept (it may well have run) with
 * the most cautious shape we can give it: unknown host, mutate, ask.
 */
function placeholderCall(callId: string): OpsCallSummary {
  return {
    callId,
    tool: 'run',
    hostId: '',
    host: '',
    class: 'mutate',
    decision: 'ask',
    reason: DECIDED_MISSING,
    rawInput: null
  }
}

/**
 * Fold a run's events into one view the reports and the timeline can render. Null when
 * the run has no `run.start` (nothing to say which runbook or hosts it was).
 */
export function summarizeRun(lines: OpsAuditLine[], runId: string): OpsRunSummary | null {
  const events = runEvents(lines, runId)
  const start = events.find((l) => l.event.kind === 'run.start')
  if (!start || start.event.kind !== 'run.start') return null
  const s: OpsRunSummary = {
    runId,
    startedAt: start.at,
    runbook: start.event.runbook,
    hosts: start.event.hosts,
    model: start.event.model,
    calls: []
  }
  if (start.event.planText !== undefined) s.planText = start.event.planText
  if (start.event.task !== undefined) s.task = start.event.task
  if (start.event.ticket !== undefined) s.ticket = start.event.ticket
  if (start.event.client !== undefined) s.client = start.event.client
  if (start.event.scope !== undefined) s.scope = start.event.scope
  if (start.event.parentRunId !== undefined) s.parentRunId = start.event.parentRunId
  if (start.event.resumesRunId !== undefined) s.resumesRunId = start.event.resumesRunId
  if (start.event.relatedRunIds !== undefined && start.event.relatedRunIds.length) s.relatedRunIds = [...start.event.relatedRunIds]
  if (start.event.cliSessionId !== undefined) s.cliSessionId = start.event.cliSessionId
  if (start.event.by !== undefined) s.by = start.event.by
  const calls = new Map<string, OpsCallSummary>()
  const callFor = (callId: string): OpsCallSummary => {
    let c = calls.get(callId)
    if (!c) {
      c = placeholderCall(callId)
      calls.set(callId, c)
    }
    return c
  }

  for (const { at, event: e } of events) {
    switch (e.kind) {
      case 'run.start':
        break
      case 'plan.approved':
        s.planDecision = 'approved'
        // A terminal run has no plan at run.start: the latest approved plan is the run's.
        if (start.event.planText === undefined && e.planText !== undefined) s.planText = e.planText
        if (e.steps !== undefined) {
          const skipped = new Set(e.skippedSteps ?? [])
          s.planSteps = e.steps.map((p, i) => (skipped.has(i) ? { ...p, skipped: true } : p))
        }
        break
      case 'plan.rejected':
        s.planDecision = 'rejected'
        break
      case 'call.decided': {
        const earlier = calls.get(e.callId)
        const c = callFor(e.callId)
        c.tool = e.tool
        c.hostId = e.hostId
        c.host = e.host
        c.class = e.class
        c.decision = e.decision
        c.rawInput = e.rawInput
        // A decision logged after the call already started is not a gate decision.
        c.reason = earlier ? DECIDED_MISSING : e.reason
        if (e.rule !== undefined) c.rule = e.rule
        if (e.title !== undefined) c.title = e.title
        if (e.argv !== undefined) c.argv = e.argv
        if (e.path !== undefined) c.path = e.path
        break
      }
      case 'call.asked':
        callFor(e.callId)
        break
      case 'call.answered':
        callFor(e.callId).answer = e.answer
        if (e.cause !== undefined) callFor(e.callId).cause = e.cause
        break
      case 'call.started':
        callFor(e.callId).startedAt = at
        break
      case 'call.finished': {
        const c = callFor(e.callId)
        c.exitCode = e.exitCode
        c.timedOut = e.timedOut
        c.durationMs = e.durationMs
        c.stdoutHead = e.stdoutHead
        c.stderrHead = e.stderrHead
        break
      }
      case 'write.backup':
        callFor(e.callId).backup = { path: e.path, backupPath: e.backupPath }
        break
      case 'sudo.password-supplied':
        break
      case 'host.syslog-unavailable':
        ;(s.syslogUnavailable ??= []).push({ hostId: e.hostId, host: e.host, reason: e.reason })
        break
      // The call itself carries its failure; these lines are for the operator's notice.
      case 'host.unreachable':
      case 'host.reachable':
        break
      case 'host.approved':
      case 'host.denied':
        ;(s.hostAnswers ??= []).push({ hostId: e.hostId, host: e.host, answer: e.kind === 'host.approved' ? 'approved' : 'denied' })
        break
      case 'run.handover':
        s.handover = { runbook: e.runbook, ...(e.childRunId !== undefined ? { childRunId: e.childRunId } : {}) }
        break
      case 'run.referenced':
        ;(s.referencedRunIds ??= []).push(e.refRunId)
        break
      // The operator's own terminal, opened from an ask's card: the ask and its answer are
      // what the report reads, this line only says where the operator ran it.
      case 'operator.terminal':
        break
      case 'history.read': {
        const r = (s.historyReads ??= { runIds: [], lists: 0 })
        // The same run read twice is one run read: the report lists what was seen.
        if (e.refRunId === undefined) r.lists++
        else if (!r.runIds.includes(e.refRunId)) r.runIds.push(e.refRunId)
        break
      }
      // The assistant's lines have their own runId, with no run.start: they never reach
      // here through runEvents. Named so a new kind is a decision here too.
      case 'assistant.proposed':
      case 'assistant.confirmed':
      case 'assistant.dismissed':
      case 'assistant.expired':
      // Host-key changes are outside any run too (runId 'argos-ssh-trust').
      case 'hostkey.replaced':
      case 'hostkey.forgotten':
      case 'hostkey.replace-failed':
      case 'hostkey.forget-failed':
      // The ledger's own note on a torn write has its own runId too.
      case 'ledger.torn':
        break
      case 'run.end':
        s.endedAt = at
        s.ok = e.ok
        s.costUsd = e.costUsd
        if (e.aborted !== undefined) s.aborted = e.aborted
        if (e.error !== undefined) s.error = e.error
        break
    }
  }
  s.calls = [...calls.values()]
  return s
}

// ─── Run list (INTERVENTIONS_PLAN §3, the start screen's history) ────────────────

/** One line of the history list: enough to name a run and reopen its report. */
export interface OpsRunListItem {
  runId: string
  appSessionId: string
  startedAt: string
  endedAt?: string
  /** The runbook folder's name. */
  runbook: string
  /** The runbook folder's path (run.start.runbook.path): what a resume loads again. */
  runbookPath: string
  /** The runbook ran added to the base intervention (run.start.runbook.base): a resume
   *  loads it on the base again, not alone. */
  onBase?: true
  /** The hosts the run was about: its locked host, the hosts an open run touched, or (before interventions) every runbook host. */
  hostNames: string[]
  task?: string
  /** The rest of what a resume starts from: the run's scope, ticket and client, the Claude
   *  session it can continue, and the run it itself resumed. */
  scope?: OpsScope
  ticket?: string
  client?: string
  cliSessionId?: string
  resumesRunId?: string
  ok?: boolean
  aborted?: boolean
  calls: number
  costUsd?: number
  /** What the run came to, in one line: the model's summary, else its first confirmed
   *  hypothesis, finding or hypothesis. Absent when it noted nothing. */
  headline?: string
  /** How many findings and hypotheses the model noted. */
  findings?: number
  hypotheses?: number
  /** Hypotheses whose last note left them open: what a resume would pick up. */
  openHypotheses?: number
  /** Actions the model noted (now or later): what is left to do after it. */
  followUps?: number
  /** Operator requests never answered, or declined (a stopped run declines its open ones). */
  unansweredAsks?: number
}

/** The ids of the hosts a run was about, in the sense of OpsRunListItem.hostNames. */
export function runHostIds(s: OpsRunSummary): string[] {
  if (s.scope?.kind === 'host') return [s.scope.hostId]
  if (s.scope?.kind === 'open') {
    const ids = [...s.calls.map((c) => c.hostId), ...(s.hostAnswers ?? []).filter((a) => a.answer === 'approved').map((a) => a.hostId)]
    return [...new Set(ids.filter((id) => id !== ''))]
  }
  return s.hosts.map((h) => h.id)
}

/** Whether a run belongs in one host's history. */
export function runTouchesHost(s: OpsRunSummary, hostId: string): boolean {
  return runHostIds(s).includes(hostId)
}

export function runListItem(
  s: OpsRunSummary,
  appSessionId: string,
  notes?: { headline?: string; findings: number; hypotheses: number; openHypotheses?: number; followUps?: number; unansweredAsks?: number }
): OpsRunListItem {
  const nameOf = (id: string): string =>
    s.hosts.find((h) => h.id === id)?.name ?? s.calls.find((c) => c.hostId === id)?.host ?? s.hostAnswers?.find((a) => a.hostId === id)?.host ?? id
  return {
    runId: s.runId,
    appSessionId,
    startedAt: s.startedAt,
    ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {}),
    runbook: s.runbook.name,
    runbookPath: s.runbook.path,
    ...(s.runbook.base ? { onBase: true as const } : {}),
    hostNames: runHostIds(s).map(nameOf),
    ...(s.task !== undefined ? { task: s.task } : {}),
    ...(s.scope !== undefined ? { scope: s.scope } : {}),
    ...(s.ticket !== undefined ? { ticket: s.ticket } : {}),
    ...(s.client !== undefined ? { client: s.client } : {}),
    ...(s.cliSessionId !== undefined ? { cliSessionId: s.cliSessionId } : {}),
    ...(s.resumesRunId !== undefined ? { resumesRunId: s.resumesRunId } : {}),
    ...(s.ok !== undefined ? { ok: s.ok } : {}),
    ...(s.aborted !== undefined ? { aborted: s.aborted } : {}),
    calls: s.calls.length,
    ...(s.costUsd !== undefined ? { costUsd: s.costUsd } : {}),
    ...(notes?.headline ? { headline: notes.headline } : {}),
    ...(notes?.findings ? { findings: notes.findings } : {}),
    ...(notes?.hypotheses ? { hypotheses: notes.hypotheses } : {}),
    ...(notes?.openHypotheses ? { openHypotheses: notes.openHypotheses } : {}),
    ...(notes?.followUps ? { followUps: notes.followUps } : {}),
    ...(notes?.unansweredAsks ? { unansweredAsks: notes.unansweredAsks } : {})
  }
}

// ─── How a run went (the assistant's snapshot and notices) ───────────────────────

/** Operator requests with no answer, or declined: on an ended run, asks left open. */
export function unansweredAskCount(f: Pick<FoldedNotes, 'asks'>): number {
  return f.asks.filter((a) => !a.answered || a.answered.declined === true).length
}

export type OpsRunOutcome = 'open' | 'finished' | 'finished with follow-ups' | 'failed' | 'stopped' | 'ended'

/**
 * How a run went, in the assistant's words. Whether it is still open is the caller's to
 * say (a live terminal, not the ledger: a terminal that dies logs no run.end). An ended
 * run is "finished with follow-ups" only when its run.end said ok and it left actions or
 * an operator request unanswered or declined; a stopped run never is.
 */
export function outcomeOf(
  r: Pick<OpsRunListItem, 'endedAt' | 'ok' | 'aborted' | 'followUps' | 'unansweredAsks'>,
  open = false
): OpsRunOutcome {
  if (open) return 'open'
  if (r.aborted) return 'stopped'
  if (r.ok === true) {
    const left = (r.followUps ?? 0) + (r.unansweredAsks ?? 0)
    return r.endedAt !== undefined && left > 0 ? 'finished with follow-ups' : 'finished'
  }
  if (r.ok === false) return 'failed'
  return 'ended'
}

/**
 * How one run ended, from its own lines, or null while the ledger holds no run.end for it
 * (or no run.start): a claim about how a run went is made only on that line.
 */
export function interventionOutcome(
  lines: OpsAuditLine[],
  runId: string
): { outcome: Exclude<OpsRunOutcome, 'open' | 'ended'>; followUps: number; unansweredAsks: number } | null {
  const s = summarizeRun(lines, runId)
  if (!s || s.endedAt === undefined) return null
  const f = foldNotes(lines, runId)
  const followUps = f.actions.length
  const unansweredAsks = unansweredAskCount(f)
  const outcome = outcomeOf({ endedAt: s.endedAt, ok: s.ok, aborted: s.aborted, followUps, unansweredAsks })
  // A run.end always carries ok, so 'ended' cannot come out of it; read it as failed if it did.
  return { outcome: outcome === 'open' || outcome === 'ended' ? 'failed' : outcome, followUps, unansweredAsks }
}
