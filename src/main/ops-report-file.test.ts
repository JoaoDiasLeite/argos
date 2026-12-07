import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createLedger, type OpsLedger } from './ops-audit'
import { INTERRUPTED_RUN_ERROR } from './ops-audit-pure'
import { writeClientFileAtRunEnd, writeNewReportFile } from './ops-report-file'
import type { OpsAuditEvent } from './ops-types'

let dir: string
let reports: string
let ledger: OpsLedger

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-report-file-'))
  // Not created: the reports folder may not exist yet.
  reports = path.join(dir, 'reports', 'nested')
  ledger = createLedger(path.join(dir, 'ops-audit'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const HOST = { id: 'h1', name: 'web-01', host: '10.20.0.11' }
const OPTS = { hostGroups: { web: ['web-*'] }, hosts: [HOST] }
const AT = new Date('2026-03-05T10:00:00.000Z')

function start(runId: string): OpsAuditEvent {
  return {
    kind: 'run.start',
    runId,
    appSessionId: 's1',
    runbook: { name: 'reiniciar-servico', path: '/repo/runbooks/reiniciar-servico', policySha256: 'a'.repeat(64), runbookMdSha256: 'b'.repeat(64) },
    hosts: [HOST],
    model: 'claude-opus'
  }
}

function call(runId: string, cls: 'read' | 'mutate'): OpsAuditEvent[] {
  return [
    {
      kind: 'call.decided',
      runId,
      callId: 'c1',
      tool: 'run',
      hostId: 'h1',
      host: 'web-01',
      rawInput: { tool: 'run', hostId: 'h1', cmd: 'systemctl restart nginx-frontend' },
      argv: ['systemctl', 'restart', 'nginx-frontend'],
      class: cls,
      decision: 'allow',
      reason: 'matched allow[0]',
      title: 'O reinício do serviço web'
    },
    { kind: 'call.started', runId, callId: 'c1' },
    {
      kind: 'call.finished',
      runId,
      callId: 'c1',
      exitCode: 0,
      timedOut: false,
      durationMs: 120,
      stdoutBytes: 0,
      stderrBytes: 0,
      stdoutSha256: 'c'.repeat(64),
      stderrSha256: 'd'.repeat(64),
      stdoutHead: '',
      stderrHead: ''
    }
  ]
}

async function log(events: OpsAuditEvent[]): Promise<void> {
  for (const e of events) await ledger.append(e, AT)
}

const END = (runId: string, extra: Partial<Extract<OpsAuditEvent, { kind: 'run.end' }>> = {}): OpsAuditEvent => ({
  kind: 'run.end',
  runId,
  ok: true,
  costUsd: 0,
  ...extra
})

describe('writeClientFileAtRunEnd', () => {
  it('leaves the sanitised client report as <date>-<runId>-cliente.md, creating the folder', async () => {
    await log([start('run-1'), ...call('run-1', 'mutate'), END('run-1')])
    const r = await writeClientFileAtRunEnd(ledger, 'run-1', reports, OPTS)
    const file = path.join(reports, '2026-03-05-run-1-cliente.md')
    expect(r).toEqual({ ok: true, written: file })
    const text = fs.readFileSync(file, 'utf-8')
    // The same markdown the client report renders, with nothing executable in it.
    const rendered = await ledger.report('run-1', 'client', OPTS)
    expect(rendered.ok && rendered.markdown).toBe(text)
    expect(text).toContain('## Assunto')
    for (const leak of ['systemctl', 'nginx-frontend', '10.20.0.11', 'web-01']) expect(text).not.toContain(leak)
  })

  it('writes nothing for a read-only run, an open one, or one closed as interrupted', async () => {
    await log([start('read'), ...call('read', 'read'), END('read')])
    expect(await writeClientFileAtRunEnd(ledger, 'read', reports, OPTS)).toEqual({ ok: true, skipped: 'read-only' })
    await log([start('open'), ...call('open', 'mutate')])
    expect(await writeClientFileAtRunEnd(ledger, 'open', reports, OPTS)).toEqual({ ok: true, skipped: 'still-open' })
    await log([start('gone'), ...call('gone', 'mutate'), END('gone', { ok: false, aborted: true, error: INTERRUPTED_RUN_ERROR })])
    expect(await writeClientFileAtRunEnd(ledger, 'gone', reports, OPTS)).toEqual({ ok: true, skipped: 'interrupted' })
    expect(fs.existsSync(reports)).toBe(false)
  })

  it('leaves an existing file of the same run as it is', async () => {
    await log([start('run-1'), ...call('run-1', 'mutate'), END('run-1')])
    const file = path.join(reports, '2026-03-05-run-1-cliente.md')
    fs.mkdirSync(reports, { recursive: true })
    fs.writeFileSync(file, 'edited by hand')
    expect(await writeClientFileAtRunEnd(ledger, 'run-1', reports, OPTS)).toEqual({ ok: true, skipped: 'exists' })
    expect(fs.readFileSync(file, 'utf-8')).toBe('edited by hand')
  })

  it('reports a folder it cannot create as an error, without throwing', async () => {
    await log([start('run-1'), ...call('run-1', 'mutate'), END('run-1')])
    const blocker = path.join(dir, 'a-file')
    fs.writeFileSync(blocker, '')
    const r = await writeClientFileAtRunEnd(ledger, 'run-1', path.join(blocker, 'reports'), OPTS)
    expect(r.ok).toBe(false)
  })

  it('reports an unknown run as skipped, and a ledger that throws as an error', async () => {
    expect(await writeClientFileAtRunEnd(ledger, 'missing', reports, OPTS)).toMatchObject({ ok: true, skipped: 'no-run' })
    const broken = {
      readRun: () => Promise.reject(new Error('disk gone')),
      report: () => Promise.reject(new Error('unreachable'))
    }
    expect(await writeClientFileAtRunEnd(broken, 'run-1', reports, OPTS)).toEqual({ ok: false, error: 'disk gone' })
  })
})

describe('writeNewReportFile', () => {
  it('takes the first free name and never overwrites', async () => {
    fs.mkdirSync(reports, { recursive: true })
    fs.writeFileSync(path.join(reports, 'a.md'), 'old')
    expect(await writeNewReportFile(reports, ['a.md', 'a-2.md'], 'new')).toEqual({ ok: true, path: path.join(reports, 'a-2.md') })
    expect(fs.readFileSync(path.join(reports, 'a.md'), 'utf-8')).toBe('old')
    expect(await writeNewReportFile(reports, ['a.md', 'a-2.md'], 'newer')).toEqual({ ok: false, code: 'exists', path: path.join(reports, 'a-2.md') })
  })
})
