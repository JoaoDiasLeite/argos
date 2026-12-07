/**
 * Report files on disk. Argos only ever creates one: `wx` refuses an existing file rather
 * than editing it. Used by the sheet's save (ops:save-report) and by the client file left
 * in the reports folder when an intervention closes, which a report skill converts to a
 * document outside the app.
 */

import { promises as fsp } from 'fs'
import * as path from 'path'
import type { OpsLedger } from './ops-audit'
import { summarizeRun } from './ops-audit-pure'
import { clientFileAtRunEnd, type ClientFileDecision, type ClientReportOptions } from './ops-report-pure'

export type NewReportFileResult =
  | { ok: true; path: string }
  | { ok: false; code: 'exists'; path: string }
  | { ok: false; code: 'failed'; error: string }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * Write `markdown` as a new file in `dir` (created when missing) under the first of
 * `names` not taken. `exists` names the last one tried when all of them are.
 */
export async function writeNewReportFile(dir: string, names: string[], markdown: string): Promise<NewReportFileResult> {
  try {
    await fsp.mkdir(dir, { recursive: true })
  } catch (e) {
    return { ok: false, code: 'failed', error: message(e) }
  }
  let file = ''
  for (const name of names) {
    file = path.join(dir, name)
    try {
      await fsp.writeFile(file, markdown, { encoding: 'utf-8', flag: 'wx' })
      return { ok: true, path: file }
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') continue
      return { ok: false, code: 'failed', error: message(e) }
    }
  }
  return { ok: false, code: 'exists', path: file }
}

export type ClientFileResult =
  | { ok: true; written: string }
  | { ok: true; skipped: Extract<ClientFileDecision, { write: false }>['reason'] | 'exists' }
  | { ok: false; error: string }

/**
 * Leave the sanitised client report of a closed run in `dir`, when `clientFileAtRunEnd`
 * says the run gets one. Called after run.end is in the ledger. A file of the same name
 * (the same run) is left as it is. Never throws.
 */
export async function writeClientFileAtRunEnd(
  ledger: Pick<OpsLedger, 'readRun' | 'report'>,
  runId: string,
  dir: string,
  opts: Omit<ClientReportOptions, 'linkedRuns'>,
  now = new Date()
): Promise<ClientFileResult> {
  try {
    const lines = await ledger.readRun(runId)
    if (!lines.ok) return { ok: false, error: lines.error }
    const decision = clientFileAtRunEnd(summarizeRun(lines.lines, runId), now)
    if (!decision.write) return { ok: true, skipped: decision.reason }
    const report = await ledger.report(runId, 'client', opts)
    if (!report.ok) return { ok: false, error: report.error }
    const r = await writeNewReportFile(dir, [decision.name], report.markdown)
    if (r.ok) return { ok: true, written: r.path }
    return r.code === 'exists' ? { ok: true, skipped: 'exists' } : { ok: false, error: r.error }
  } catch (e) {
    return { ok: false, error: message(e) }
  }
}
