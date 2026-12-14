/**
 * The ops audit ledger on disk (docs/OPS_AGENT_PLAN.md §5): `<dir>/YYYY-MM-DD.jsonl`, one
 * file per UTC day, one event per line, each line chained to the previous by sha256
 * (format in ops-audit-pure.ts). No electron: the caller passes the directory
 * (`userData/ops-audit` in the app), so this is tested on a real temp folder.
 *
 * One writer per ledger. Appends go through a promise chain, so lines land in call
 * order and each `prev` is the line written just before it. The previous line is read
 * from the file's tail once, at first use and after a day change, then kept in memory,
 * with the day's entry count for the manifest (LEDGER_MANIFEST), which is rewritten after
 * every append.
 */
import { promises as fsp } from 'fs'
import * as path from 'path'
import { SECRET_DIR_MODE, SECRET_FILE_MODE } from './secret-files-pure'
import {
  buildLine,
  checkManifest,
  dayHead,
  IMPORT_MANIFEST,
  IMPORTED_DIR,
  INTERRUPTED_RUN_ERROR,
  interruptedRunIds,
  LEDGER_MANIFEST,
  ledgerEntries,
  parseImportManifest,
  parseLedger,
  parseLedgerManifest,
  serializeImportManifest,
  serializeLedgerManifest,
  tornMarker,
  type OpsLedgerManifest,
  sha256Hex,
  verifyDay,
  runEvents,
  runListItem,
  unansweredAskCount,
  runTouchesHost,
  summarizeRun,
  type OpsLinkedRun,
  type OpsRunListItem,
  type OpsRunSummary,
  type OpsVerifyResult
} from './ops-audit-pure'
import { renderHandover } from './ops-handover-pure'
import { foldNotes, runHeadline } from './ops-notes-pure'
import {
  clientReportWarnings,
  hostSyslogWarnings,
  renderClientReport,
  renderInternalReport,
  type ClientReportOptions
} from './ops-report-pure'
import type { OpsAuditEvent, OpsAuditLine } from './ops-types'
import { makeT, type TFunction } from '../shared/i18n'

/** internal: ours, in English; client: the sanitised Relatório Técnico; handover: our pt-PT incident file. */
export type OpsReportKind = 'internal' | 'client' | 'handover'

export interface OpsLedger {
  append(event: OpsAuditEvent, at?: Date): Promise<{ ok: true; raw: string } | { ok: false; error: string }>
  /**
   * All lines of this run. Looks in the day of `around` (default now) and the day before,
   * since a run that crosses midnight continues in the next file; when neither has the
   * run, every file is searched, so an old run's report still renders.
   */
  readRun(runId: string, around?: Date): Promise<{ ok: true; lines: OpsAuditLine[] } | { ok: false; error: string }>
  /**
   * Every line of every run of one chat (`run.start.appSessionId`), in file order, for a
   * reopened chat's timeline. Scans the newest SESSION_SCAN_FILES day files only.
   */
  readSession(appSessionId: string): Promise<{ ok: true; lines: OpsAuditLine[] } | { ok: false; error: string }>
  /**
   * Run summaries for the history list, newest first: only those about `hostId` when
   * given, at most `limit`. Day files are read newest first until `limit` runs are found,
   * up to LIST_SCAN_MAX_FILES of them, so a quiet month does not hide an older run.
   * `next`, when there may be older runs, is where the following page starts: pass it back
   * as `cursor` (with the same `hostId`) to read on, a page at a time, as far back as the
   * ledger goes.
   */
  listRuns(opts?: {
    hostId?: string
    limit?: number
    cursor?: OpsRunsCursor
  }): Promise<{ ok: true; runs: OpsRunListItem[]; next?: OpsRunsCursor } | { ok: false; error: string }>
  report(
    runId: string,
    kind: OpsReportKind,
    opts?: ClientReportOptions
  ): Promise<{ ok: true; markdown: string; warnings: string[] } | { ok: false; error: string }>
  /**
   * The day's hash chain, and the local file against the manifest (ops-audit-pure.ts). A
   * day imported from a profile archive is checked too but comes back marked `imported`:
   * consistent, origin not verifiable. With `runId`, only the file that holds that run is
   * checked when the day has both.
   */
  verify(date: string, runId?: string): Promise<OpsVerifyResult>
  info(): Promise<{ dir: string; files: number; bytes: number }>
  /**
   * Close the runs the app left open (ARCH-01): every run that starts in this machine's
   * newest SESSION_SCAN_FILES day files, has no run.end and is not live gets a run.end
   * (aborted, INTERRUPTED_RUN_ERROR), appended like any other line: chained, in the file of
   * the day it is written, as a run crossing midnight logs its own run.end. Imported days
   * are someone else's record and are left alone. Returns the run ids it closed.
   */
  closeInterruptedRuns(isLive: (runId: string) => boolean, at?: Date): Promise<{ ok: true; closed: string[] } | { ok: false; error: string }>
}

/**
 * Where a page of listRuns starts: a day file, and how many of that day's listed runs
 * (newest first, after the host filter) earlier pages already gave. A run started since
 * on that same day shifts the count, so a page can repeat a run already listed, never
 * skip one.
 */
export interface OpsRunsCursor {
  day: string
  skip: number
}

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TAIL_CHUNK = 64 * 1024
/** How many day files readSession and closeInterruptedRuns look through, newest first. */
export const SESSION_SCAN_FILES = 30
/** The most day files listRuns reads to fill its list: a year of days with interventions. */
export const LIST_SCAN_MAX_FILES = 366
/** Newer day files a later page of listRuns also reads, for the lines of a run that
 *  started on its first day and went on past it (its end, its last calls). */
export const LIST_PAGE_OVERLAP_FILES = 3
/** listRuns' default and ceiling for `limit`. */
export const RUN_LIST_DEFAULT = 50
export const RUN_LIST_MAX = 500

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const dayOf = (at: Date): string => at.toISOString().slice(0, 10)
const dayBefore = (date: string): string => dayOf(new Date(Date.parse(`${date}T00:00:00.000Z`) - 86_400_000))
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

/** A file's text, or null when it does not exist. */
async function readIfExists(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf-8')
  } catch (e) {
    if (isMissing(e)) return null
    throw e
  }
}

/** The first non-blank line of a day file: its genesis line, which no other ledger shares. */
const firstLine = (text: string): string | undefined => text.split('\n').find((l) => l.trim() !== '')

/**
 * Put one day file from a profile archive into `<dir>/imported/` and note it in the
 * manifest. Never overwrites or merges: the local day file is never touched, and an
 * imported one already there is left as it is. Another machine's day goes to `imported/`
 * even when this machine has its own file for that date: each keeps its own chain, and
 * the history reads both. A copy of this machine's own day (the same first line) is
 * not imported again: 'same' when the local file holds it whole, so a re-import of one's
 * own export is not reported; 'conflict' when it differs, as when the imported slot for
 * that date already holds a different file.
 */
export async function importLedgerDay(
  dir: string,
  date: string,
  text: string,
  archive: string,
  at = new Date()
): Promise<'imported' | 'same' | 'conflict'> {
  if (!DATE.test(date)) throw new Error(`not a ledger day: ${date}`)
  const local = await readIfExists(path.join(dir, `${date}.jsonl`))
  if (local !== null && (local === text || firstLine(local) === firstLine(text))) return local.startsWith(text) ? 'same' : 'conflict'
  const importedDir = path.join(dir, IMPORTED_DIR)
  await fsp.mkdir(importedDir, { recursive: true, mode: SECRET_DIR_MODE })
  try {
    await fsp.writeFile(path.join(importedDir, `${date}.jsonl`), text, { flag: 'wx', mode: SECRET_FILE_MODE })
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e
    return (await readIfExists(path.join(importedDir, `${date}.jsonl`))) === text ? 'same' : 'conflict'
  }
  const manifestFile = path.join(importedDir, IMPORT_MANIFEST)
  const manifest = parseImportManifest(await readIfExists(manifestFile))
  manifest[date] = { importedAt: at.toISOString(), archive, sha256: sha256Hex(text) }
  const tmp = `${manifestFile}.tmp`
  await fsp.writeFile(tmp, serializeImportManifest(manifest), { encoding: 'utf-8', mode: SECRET_FILE_MODE })
  await fsp.rename(tmp, manifestFile)
  return 'imported'
}

const isJson = (s: string): boolean => {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}

/**
 * The end of a day file, read backwards in chunks so a large file is not loaded whole on
 * startup: `last`, its last entry (the last non-blank line that is JSON, which the next
 * line chains to, ledgerEntries' last); `torn`, the non-blank lines after it that are not
 * JSON, oldest first, which an interrupted append left (a second crash while recovering
 * from the first can leave more than one); `unterminated`, the file does not end with a
 * newline, so the next line must start on a fresh one.
 */
async function readTail(file: string): Promise<{ last: string | null; torn: string[]; unterminated: boolean }> {
  let fh: fsp.FileHandle
  try {
    fh = await fsp.open(file, 'r')
  } catch (e) {
    if (isMissing(e)) return { last: null, torn: [], unterminated: false }
    throw e
  }
  try {
    const size = (await fh.stat()).size
    let pos = size
    let acc = Buffer.alloc(0)
    while (pos > 0) {
      const n = Math.min(TAIL_CHUNK, pos)
      pos -= n
      const chunk = Buffer.alloc(n)
      await fh.read(chunk, 0, n, pos)
      acc = Buffer.concat([chunk, acc])
      const unterminated = acc[acc.length - 1] !== 0x0a
      const segments = acc.toString('utf-8').split('\n')
      // Before the start of the file the first segment may be cut mid-line (or mid-character).
      if (pos > 0) segments.shift()
      const torn: string[] = []
      for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i].trim() === '') continue
        if (isJson(segments[i])) return { last: segments[i], torn, unterminated }
        torn.unshift(segments[i])
      }
      if (pos === 0) return { last: null, torn, unterminated }
    }
    return { last: null, torn: [], unterminated: false }
  } finally {
    await fh.close()
  }
}

/**
 * `t` words the errors and reasons handed back to the screen (absent: English). The
 * ledger's own lines are never translated.
 */
export function createLedger(dir: string, t: TFunction = makeT('en')): OpsLedger {
  const fileFor = (date: string): string => path.join(dir, `${date}.jsonl`)
  // Imported days: read with the rest, never appended to (doAppend only knows fileFor).
  const importedFor = (date: string): string => path.join(dir, IMPORTED_DIR, `${date}.jsonl`)
  const manifestFile = path.join(dir, LEDGER_MANIFEST)
  let queue: Promise<unknown> = Promise.resolve()
  /**
   * Today's file as the writer knows it. `torn`: fragment lines to mark before the next
   * line. `lines`: the file's entry count. `track`: the manifest follows this day; false
   * when the file already disagreed with it (shorter, rewritten, never recorded), so the
   * entry stays as recorded and verify keeps saying so instead of the writer blessing it.
   */
  let state: { date: string; prevRaw: string | null; needsNewline: boolean; torn: string[]; lines: number; track: boolean } | null = null
  /** The manifest as last written (or to be written): this process is its only writer. */
  let manifest: OpsLedgerManifest | null = null

  /** Runs after every append queued so far, so a read sees all of them. */
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn)
    queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  /**
   * The manifest, read once per process. Missing (a ledger from before it, or lost) or
   * unreadable (a torn write): built from the local day files as they are now, trusting
   * them, which is all a first manifest can do; an unreadable one is kept aside.
   */
  async function loadManifest(): Promise<OpsLedgerManifest> {
    if (manifest) return manifest
    const text = await readIfExists(manifestFile)
    const parsed = parseLedgerManifest(text)
    if (parsed) return (manifest = parsed)
    if (text !== null) await fsp.rename(manifestFile, `${manifestFile}.corrupt-${Date.now()}`).catch(() => undefined)
    const built: OpsLedgerManifest = {}
    for (const f of await dayNames(dir)) {
      // A day that cannot be read now is left out; its own verify says it cannot be read.
      const day = await readIfExists(path.join(dir, f)).catch(() => null)
      const head = day === null ? null : dayHead(day)
      if (head) built[f.slice(0, 10)] = head
    }
    return (manifest = built)
  }

  /** One small write, temp then rename. A failure is left for the next append to repair: the line is on disk. */
  async function writeManifest(m: OpsLedgerManifest): Promise<void> {
    const tmp = `${manifestFile}.tmp`
    try {
      await fsp.writeFile(tmp, serializeLedgerManifest(m), { encoding: 'utf-8', mode: SECRET_FILE_MODE })
      await fsp.rename(tmp, manifestFile)
    } catch {
      // Verify reads the manifest as behind until a later append writes it whole again.
    }
  }

  async function openDay(date: string): Promise<NonNullable<typeof state>> {
    await fsp.mkdir(dir, { recursive: true, mode: SECRET_DIR_MODE })
    const tail = await readTail(fileFor(date))
    // The manifest is a check on the ledger, never a condition for writing it: one that
    // cannot be read (locked, a folder in its place) leaves this day untracked, and the
    // next day, or the next append after a failed one, tries again.
    let m: OpsLedgerManifest
    try {
      m = await loadManifest()
    } catch {
      return { date, prevRaw: tail.last, needsNewline: tail.unterminated, torn: tail.torn, lines: 0, track: false }
    }
    const rec = m[date]
    let lines = 0
    let track = rec === undefined
    if (tail.last !== null && rec && rec.head === sha256Hex(tail.last)) {
      // The usual case: the file ends where the manifest says, no need to count it.
      lines = rec.lines
      track = true
    } else if (tail.last !== null) {
      // After a crash (manifest behind), or a file that disagrees with it: count it once.
      const entries = ledgerEntries((await readIfExists(fileFor(date))) ?? '')
      lines = entries.length
      const c = checkManifest(entries, m, date)
      track = c === null || c.kind === 'behind'
    }
    return { date, prevRaw: tail.last, needsNewline: tail.unterminated, torn: tail.torn, lines, track }
  }

  async function doAppend(event: OpsAuditEvent, at: Date): Promise<{ ok: true; raw: string } | { ok: false; error: string }> {
    try {
      const date = dayOf(at)
      if (!state || state.date !== date) state = await openDay(date)
      // What an interrupted append left stays in the file as it is; a ledger.torn line naming
      // it goes first, chained to the last good line, and our line chains to that.
      const out: string[] = []
      let prev = state.prevRaw
      if (state.torn.length > 0) {
        prev = buildLine(prev, tornMarker(state.torn), at).raw
        out.push(prev)
      }
      const { raw } = buildLine(prev, event, at)
      out.push(raw)
      await fsp.appendFile(fileFor(date), (state.needsNewline ? '\n' : '') + out.map((r) => r + '\n').join(''), { flag: 'a', mode: SECRET_FILE_MODE })
      state.prevRaw = raw
      state.needsNewline = false
      state.torn = []
      state.lines += out.length
      // After the line, never before: a crash in between leaves the manifest one behind.
      if (state.track && manifest) {
        manifest[date] = { lines: state.lines, head: sha256Hex(raw) }
        await writeManifest(manifest)
      }
      return { ok: true, raw }
    } catch (e) {
      // We no longer know what the file ends with; read the tail again next time.
      state = null
      return { ok: false, error: t('runbook.audit.appendFailed', { error: message(e) }) }
    }
  }

  /** A day's lines: the imported file's, then the local one's. A run lives in one of them. */
  async function readDay(date: string): Promise<OpsAuditLine[]> {
    const lines: OpsAuditLine[] = []
    for (const file of [importedFor(date), fileFor(date)]) {
      const text = await readIfExists(file)
      if (text !== null) lines.push(...parseLedger(text).lines)
    }
    return lines
  }

  async function dayNames(folder: string): Promise<string[]> {
    try {
      return (await fsp.readdir(folder)).filter((f) => DAY_FILE.test(f))
    } catch (e) {
      if (isMissing(e)) return []
      throw e
    }
  }

  /** Every day with a local or an imported file, once, oldest first. */
  async function dayFiles(): Promise<string[]> {
    const names = new Set([...(await dayNames(dir)), ...(await dayNames(path.join(dir, IMPORTED_DIR)))])
    return [...names].sort()
  }

  async function readRun(
    runId: string,
    around = new Date()
  ): Promise<{ ok: true; lines: OpsAuditLine[] } | { ok: false; error: string }> {
    return enqueue(async () => {
      try {
        const today = dayOf(around)
        const near = [dayBefore(today), today]
        let lines: OpsAuditLine[] = []
        for (const d of near) lines.push(...runEvents(await readDay(d), runId))
        // Without its start the near days hold only a tail of the run (a run.end or a
        // handover written days after it began): read every day, in order, for all of it.
        if (!lines.some((l) => l.event.kind === 'run.start')) {
          const all: OpsAuditLine[] = []
          for (const f of await dayFiles()) all.push(...runEvents(await readDay(f.slice(0, 10)), runId))
          if (all.length > 0) lines = all
        }
        return { ok: true as const, lines }
      } catch (e) {
        return { ok: false as const, error: t('runbook.audit.readFailed', { error: message(e) }) }
      }
    })
  }

  /** The day and task of each run `s` resumed or was related to; one that cannot be read is left out. */
  async function linkedRunsOf(s: OpsRunSummary): Promise<OpsLinkedRun[]> {
    const ids = [...new Set([...(s.resumesRunId ? [s.resumesRunId] : []), ...(s.relatedRunIds ?? [])])]
    const out: OpsLinkedRun[] = []
    for (const id of ids) {
      const r = await readRun(id, new Date(s.startedAt))
      const start = r.ok ? r.lines.find((l) => l.event.kind === 'run.start') : undefined
      if (start?.event.kind !== 'run.start') continue
      out.push({ runId: id, startedAt: start.at, ...(start.event.task ? { task: start.event.task } : {}) })
    }
    return out
  }

  return {
    append(event, at = new Date()) {
      return enqueue(() => doAppend(event, at))
    },

    readRun,

    readSession(appSessionId) {
      return enqueue(async () => {
        try {
          // Newest first, so the cap keeps the recent days; a run that crossed midnight
          // has its start in an older file than its end, so every scanned file is kept
          // until the run ids are known.
          const files = (await dayFiles()).reverse().slice(0, SESSION_SCAN_FILES).reverse()
          const days: OpsAuditLine[][] = []
          const runIds = new Set<string>()
          for (const f of files) {
            const day = await readDay(f.slice(0, 10))
            days.push(day)
            for (const l of day) {
              if (l.event.kind === 'run.start' && l.event.appSessionId === appSessionId) runIds.add(l.event.runId)
            }
          }
          const lines = runIds.size === 0 ? [] : days.flat().filter((l) => runIds.has(l.event.runId))
          return { ok: true as const, lines }
        } catch (e) {
          return { ok: false as const, error: t('runbook.audit.readFailed', { error: message(e) }) }
        }
      })
    },

    listRuns(opts = {}) {
      return enqueue(async () => {
        try {
          const limit =
            typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0
              ? Math.min(Math.floor(opts.limit), RUN_LIST_MAX)
              : RUN_LIST_DEFAULT
          const days = (await dayFiles()).map((f) => f.slice(0, 10)).reverse()
          // Newest day first. A run's later lines sit in newer files, read before its start,
          // so once a day is read every run that starts in it is whole, and every run in a
          // day not yet read started earlier than all of these: the list can stop there.
          let from = 0
          let skip = 0
          if (opts.cursor) {
            from = days.findIndex((d) => d <= opts.cursor!.day)
            if (from < 0) return { ok: true as const, runs: [] }
            if (days[from] === opts.cursor.day) skip = opts.cursor.skip
          }
          // Lines grouped by run, in file order, so each run is folded from its own lines only.
          const byRun = new Map<string, OpsAuditLine[]>()
          // An older day's lines go before the newer ones already read.
          const merge = (dayByRun: Map<string, OpsAuditLine[]>): void => {
            for (const [id, lines] of dayByRun) byRun.set(id, [...lines, ...(byRun.get(id) ?? [])])
          }
          const group = (lines: OpsAuditLine[]): Map<string, OpsAuditLine[]> => {
            const dayByRun = new Map<string, OpsAuditLine[]>()
            for (const l of lines) {
              let g = dayByRun.get(l.event.runId)
              if (!g) dayByRun.set(l.event.runId, (g = []))
              g.push(l)
            }
            return dayByRun
          }
          // A later page: the few newer days first, for the runs that went on past its first
          // day. Their own runs were listed by an earlier page.
          for (const day of days.slice(Math.max(0, from - LIST_PAGE_OVERLAP_FILES), from)) merge(group(await readDay(day)))
          const itemFor = (runId: string, appSessionId: string): OpsRunListItem | null => {
            const s = summarizeRun(byRun.get(runId) ?? [], runId)
            if (!s) return null
            if (opts.hostId !== undefined && !runTouchesHost(s, opts.hostId)) return null
            const f = foldNotes(byRun.get(runId) ?? [], runId)
            const headline = runHeadline(f)
            return runListItem(s, appSessionId, { ...(headline ? { headline } : {}), findings: f.findings.length, hypotheses: f.hypotheses.length, openHypotheses: f.hypotheses.filter((h) => h.status === 'open').length, followUps: f.actions.length, unansweredAsks: unansweredAskCount(f) })
          }
          const runs: OpsRunListItem[] = []
          let next: OpsRunsCursor | undefined
          for (let i = from; i < days.length; i++) {
            if (i - from >= LIST_SCAN_MAX_FILES) {
              next = { day: days[i], skip: 0 }
              break
            }
            const lines = await readDay(days[i])
            merge(group(lines))
            const dayRuns: OpsRunListItem[] = []
            for (const l of lines) {
              if (l.event.kind !== 'run.start') continue
              const item = itemFor(l.event.runId, l.event.appSessionId)
              if (item) dayRuns.push(item)
            }
            dayRuns.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : a.runId < b.runId ? 1 : a.runId > b.runId ? -1 : 0))
            const first = i === from ? skip : 0
            const taken = dayRuns.slice(first, first + (limit - runs.length))
            runs.push(...taken)
            if (first + taken.length < dayRuns.length) {
              next = { day: days[i], skip: first + taken.length }
              break
            }
            if (runs.length >= limit) {
              if (i + 1 < days.length) next = { day: days[i + 1], skip: 0 }
              break
            }
          }
          // A run on a later page still open after the overlap may have gone on for longer
          // (left open, or closed at the next start by closeInterruptedRuns): its lines are
          // looked for further on, as far as readSession looks, before it is listed as open.
          const open = new Set(runs.filter((r) => r.endedAt === undefined).map((r) => r.runId))
          const further = days.slice(Math.max(0, from - SESSION_SCAN_FILES), Math.max(0, from - LIST_PAGE_OVERLAP_FILES)).reverse()
          for (const day of further) {
            if (open.size === 0) break
            for (const l of await readDay(day)) {
              const id = l.event.runId
              if (!open.has(id)) continue
              byRun.get(id)?.push(l)
              if (l.event.kind === 'run.end') open.delete(id)
            }
          }
          if (further.length && runs.some((r) => r.endedAt === undefined)) {
            for (let i = 0; i < runs.length; i++) {
              if (runs[i].endedAt !== undefined) continue
              runs[i] = itemFor(runs[i].runId, runs[i].appSessionId) ?? runs[i]
            }
          }
          return { ok: true as const, runs, ...(next ? { next } : {}) }
        } catch (e) {
          return { ok: false as const, error: t('runbook.audit.readFailed', { error: message(e) }) }
        }
      })
    },

    async report(runId, kind, opts) {
      const r = await readRun(runId)
      if (!r.ok) return r
      const summary = summarizeRun(r.lines, runId)
      if (!summary) return { ok: false, error: t('runbook.audit.noRunStart', { runId }) }
      const warnings = [...hostSyslogWarnings(summary), ...clientReportWarnings(summary)]
      if (kind === 'internal') return { ok: true, markdown: renderInternalReport(summary), warnings }
      // The pt-PT reports name earlier runs by day and task, which only those runs' own
      // starts hold. Unless the caller already looked them up, read them here.
      const linkedRuns = opts?.linkedRuns ?? (await linkedRunsOf(summary))
      // The handover is ours, not the client's: only the syslog warnings concern it.
      if (kind === 'handover') {
        return { ok: true, markdown: renderHandover(summary, r.lines, { hostGroups: {}, hosts: [], ...opts, linkedRuns }), warnings: hostSyslogWarnings(summary) }
      }
      // Without the policy's groups the hosts still get sanitised, as plain "[servidor]".
      const clientOpts = { ...(opts ?? { hostGroups: {}, hosts: summary.hosts }), linkedRuns }
      return { ok: true, markdown: renderClientReport(summary, clientOpts), warnings }
    },

    verify(date, runId) {
      return enqueue(async (): Promise<OpsVerifyResult> => {
        if (!DATE.test(date)) return { ok: false as const, reason: t('runbook.audit.badDate', { date }) }
        try {
          // No file is no entries, not a broken chain: the day simply has not been written to.
          let local = await readIfExists(fileFor(date))
          let imported = await readIfExists(importedFor(date))
          let localSetAside = false
          if (runId && local !== null && imported !== null) {
            const has = (text: string): boolean => parseLedger(text).lines.some((l) => l.event.runId === runId)
            if (has(local)) imported = null
            else if (has(imported)) {
              local = null
              localSetAside = true
            }
          }
          const entry = imported === null ? undefined : parseImportManifest(await readIfExists(path.join(dir, IMPORTED_DIR, IMPORT_MANIFEST)))[date]
          // The manifest on disk, not this writer's copy: what verify holds the day to is what was recorded.
          // One that cannot be read is no manifest: the day's own chain is still checked.
          const ledgerManifest = localSetAside ? undefined : { manifest: parseLedgerManifest(await readIfExists(manifestFile).catch(() => null)), date }
          return verifyDay(local, imported, entry, ledgerManifest)
        } catch (e) {
          return { ok: false as const, reason: t('runbook.audit.readDayFailed', { date, error: message(e) }) }
        }
      })
    },

    async info() {
      let files = 0
      let bytes = 0
      try {
        for (const f of await dayFiles()) {
          const st = await fsp.stat(path.join(dir, f)).catch(() => null)
          if (!st) continue
          files++
          bytes += st.size
        }
      } catch {
        // An unreadable folder reports as empty; Settings shows the path either way.
      }
      return { dir, files, bytes }
    },

    closeInterruptedRuns(isLive, at = new Date()) {
      // One queued task for the scan and the appends, so no line lands between them.
      return enqueue(async () => {
        try {
          const files = (await dayNames(dir)).sort().reverse().slice(0, SESSION_SCAN_FILES).reverse()
          const lines: OpsAuditLine[] = []
          for (const f of files) {
            const text = await readIfExists(fileFor(f.slice(0, 10)))
            if (text !== null) lines.push(...parseLedger(text).lines)
          }
          const closed: string[] = []
          for (const runId of interruptedRunIds(lines, isLive)) {
            const r = await doAppend({ kind: 'run.end', runId, ok: false, costUsd: 0, aborted: true, error: INTERRUPTED_RUN_ERROR }, at)
            if (!r.ok) return { ok: false as const, error: r.error }
            closed.push(runId)
          }
          return { ok: true as const, closed }
        } catch (e) {
          return { ok: false as const, error: t('runbook.audit.readFailed', { error: message(e) }) }
        }
      })
    }
  }
}
