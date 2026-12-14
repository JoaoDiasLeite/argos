import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { createLedger, importLedgerDay } from './ops-audit'
import { buildLine, GENESIS, INTERRUPTED_RUN_ERROR, LEDGER_MANIFEST, sha256Hex } from './ops-audit-pure'
import type { OpsAuditEvent } from './ops-types'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ops-audit-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const HOST = { id: 'h1', name: 'web-01', host: '10.20.0.11' }

const START: OpsAuditEvent = {
  kind: 'run.start',
  runId: 'run-1',
  appSessionId: 's1',
  runbook: {
    name: 'nginx-config-reload',
    path: '/repo/runbooks/nginx-config-reload',
    policySha256: 'a'.repeat(64),
    runbookMdSha256: 'b'.repeat(64),
    platform: '*Acme Portal*'
  },
  hosts: [HOST],
  model: 'claude-opus',
  planText: '1. Check nginx'
}

const DECIDED: OpsAuditEvent = {
  kind: 'call.decided',
  runId: 'run-1',
  callId: 'c1',
  tool: 'run',
  hostId: 'h1',
  host: 'web-01',
  rawInput: { tool: 'run', hostId: 'h1', cmd: 'systemctl status nginx-frontend' },
  argv: ['systemctl', 'status', 'nginx-frontend'],
  class: 'read',
  decision: 'allow',
  reason: 'matched allow[0]',
  rule: '^systemctl status nginx-frontend$',
  title: 'A verificação do estado do serviço web'
}

const STARTED: OpsAuditEvent = { kind: 'call.started', runId: 'run-1', callId: 'c1' }

const FINISHED: OpsAuditEvent = {
  kind: 'call.finished',
  runId: 'run-1',
  callId: 'c1',
  exitCode: 0,
  timedOut: false,
  durationMs: 120,
  stdoutBytes: 30,
  stderrBytes: 0,
  stdoutSha256: 'c'.repeat(64),
  stderrSha256: 'd'.repeat(64),
  stdoutHead: 'nginx-frontend.service active',
  stderrHead: ''
}

const END: OpsAuditEvent = { kind: 'run.end', runId: 'run-1', ok: true, costUsd: 0.01 }

const OTHER: OpsAuditEvent = { kind: 'plan.approved', runId: 'run-2', by: 'user' }

const lines = (file: string): string[] => fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean)

describe('ops ledger on disk', () => {
  it('appends three events to one day file, creating the folder, and verifies', async () => {
    const sub = path.join(dir, 'ops-audit')
    const ledger = createLedger(sub)
    const at = new Date('2026-03-05T10:00:00.000Z')
    const results = await Promise.all([ledger.append(START, at), ledger.append(DECIDED, at), ledger.append(STARTED, at)])
    expect(results.every((r) => r.ok)).toBe(true)
    const file = path.join(sub, '2026-03-05.jsonl')
    const raws = lines(file)
    expect(raws.map((r) => JSON.parse(r).event.kind)).toEqual(['run.start', 'call.decided', 'call.started'])
    expect(JSON.parse(raws[0]).prev).toBe(GENESIS)
    expect(await ledger.verify('2026-03-05')).toEqual({ ok: true, lines: 3 })
    expect(await ledger.info()).toEqual({ dir: sub, files: 1, bytes: fs.statSync(file).size })
  })

  it('continues the chain from the file tail after a restart', async () => {
    const at = new Date('2026-03-05T10:00:00.000Z')
    await createLedger(dir).append(START, at)
    const second = createLedger(dir)
    await second.append(DECIDED, at)
    expect(await second.verify('2026-03-05')).toEqual({ ok: true, lines: 2 })
  })

  it('starts a new file at genesis across midnight, and readRun finds both halves', async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, new Date('2026-03-05T23:59:58.000Z'))
    await ledger.append(DECIDED, new Date('2026-03-05T23:59:59.000Z'))
    await ledger.append(OTHER, new Date('2026-03-05T23:59:59.500Z'))
    await ledger.append(STARTED, new Date('2026-03-06T00:00:01.000Z'))
    await ledger.append(FINISHED, new Date('2026-03-06T00:00:02.000Z'))

    const day1 = lines(path.join(dir, '2026-03-05.jsonl'))
    const day2 = lines(path.join(dir, '2026-03-06.jsonl'))
    expect(day1).toHaveLength(3)
    expect(day2).toHaveLength(2)
    expect(JSON.parse(day2[0]).prev).toBe(GENESIS)
    expect(await ledger.verify('2026-03-05')).toEqual({ ok: true, lines: 3 })
    expect(await ledger.verify('2026-03-06')).toEqual({ ok: true, lines: 2 })

    const near = await ledger.readRun('run-1', new Date('2026-03-06T08:00:00.000Z'))
    expect(near.ok && near.lines.map((l) => l.event.kind)).toEqual([
      'run.start',
      'call.decided',
      'call.started',
      'call.finished'
    ])
    // Read months later: the fallback scan still finds it.
    const later = await ledger.readRun('run-1', new Date('2026-09-01T00:00:00.000Z'))
    expect(later.ok && later.lines).toHaveLength(4)
    expect(await ledger.readRun('nope')).toEqual({ ok: true, lines: [] })
  })

  it('detects a tampered byte', async () => {
    const ledger = createLedger(dir)
    const at = new Date('2026-03-05T10:00:00.000Z')
    for (const e of [START, DECIDED, STARTED]) await ledger.append(e, at)
    const file = path.join(dir, '2026-03-05.jsonl')
    const text = fs.readFileSync(file, 'utf-8')
    fs.writeFileSync(file, text.replace('nginx-frontend', 'nginx-frontenD'))
    const r = await ledger.verify('2026-03-05')
    expect(r).toMatchObject({ ok: false, brokenAt: 3 })
  })

  it('does not fuse a new line onto an interrupted one', async () => {
    const at = new Date('2026-03-05T10:00:00.000Z')
    await createLedger(dir).append(START, at)
    const file = path.join(dir, '2026-03-05.jsonl')
    fs.appendFileSync(file, '{"at":"cut off')
    const ledger = createLedger(dir)
    expect((await ledger.append(DECIDED, at)).ok).toBe(true)
    const raws = lines(file)
    expect(raws).toHaveLength(4)
    // The cut line stays as it was; a marker naming it chains to the line before it, and
    // the new line chains to the marker (ARCH-12).
    expect(raws[1]).toBe('{"at":"cut off')
    const marker = JSON.parse(raws[2])
    expect(marker.prev).toBe(sha256Hex(raws[0]))
    expect(marker.event).toEqual({ kind: 'ledger.torn', runId: 'argos-ledger', lines: 1, sha256: sha256Hex('{"at":"cut off') })
    expect(JSON.parse(raws[3])).toMatchObject({ prev: sha256Hex(raws[2]), event: { kind: 'call.decided' } })
    expect(await ledger.verify('2026-03-05')).toEqual({ ok: true, lines: 3, interrupted: [2] })
  })

  it('verify refuses a bad date and reads a missing day as empty', async () => {
    const ledger = createLedger(dir)
    expect(await ledger.verify('05-03-2026')).toMatchObject({ ok: false })
    expect(await ledger.verify('2026-01-01')).toEqual({ ok: true, lines: 0 })
  })

  it('renders the internal report with the argv and the client report without it', async () => {
    const ledger = createLedger(dir)
    const at = new Date()
    for (const e of [START, DECIDED, STARTED, FINISHED, END]) await ledger.append(e, at)

    const internal = await ledger.report('run-1', 'internal')
    expect(internal.ok).toBe(true)
    if (!internal.ok) return
    expect(internal.markdown).toContain('systemctl status nginx-frontend')
    expect(internal.warnings).toEqual([])

    const client = await ledger.report('run-1', 'client', { hostGroups: { web: ['web-*'] }, hosts: [HOST] })
    expect(client.ok).toBe(true)
    if (!client.ok) return
    expect(client.markdown).not.toContain('systemctl')
    expect(client.markdown).not.toContain('nginx-frontend')
    expect(client.markdown).not.toContain('10.20.0.11')
    expect(client.markdown).not.toContain('web-01')

    // The handover is ours: commands and all, in Portuguese.
    const handover = await ledger.report('run-1', 'handover')
    expect(handover.ok).toBe(true)
    if (!handover.ok) return
    expect(handover.markdown).toMatch(/^# Incidente: /)
    expect(handover.markdown).toContain('systemctl status nginx-frontend')

    expect(await ledger.report('missing', 'internal')).toMatchObject({ ok: false })
  })

  it('readSession returns every run of one chat, across days, in file order', async () => {
    const ledger = createLedger(dir)
    const START2: OpsAuditEvent = { ...START, runId: 'run-3' } as OpsAuditEvent
    const OTHER_START: OpsAuditEvent = { ...START, runId: 'run-2', appSessionId: 's2' } as OpsAuditEvent
    await ledger.append(START, new Date('2026-03-05T23:59:58.000Z'))
    await ledger.append(OTHER_START, new Date('2026-03-05T23:59:59.000Z'))
    await ledger.append(OTHER, new Date('2026-03-05T23:59:59.500Z'))
    await ledger.append(DECIDED, new Date('2026-03-06T00:00:01.000Z'))
    await ledger.append(END, new Date('2026-03-06T00:00:02.000Z'))
    await ledger.append(START2, new Date('2026-03-07T09:00:00.000Z'))
    await ledger.append({ kind: 'plan.approved', runId: 'run-3', by: 'user' }, new Date('2026-03-07T09:00:01.000Z'))

    const r = await ledger.readSession('s1')
    expect(r.ok && r.lines.map((l) => `${l.event.runId}:${l.event.kind}`)).toEqual([
      'run-1:run.start',
      'run-1:call.decided',
      'run-1:run.end',
      'run-3:run.start',
      'run-3:plan.approved'
    ])
    const other = await ledger.readSession('s2')
    expect(other.ok && other.lines.map((l) => `${l.event.runId}:${l.event.kind}`)).toEqual(['run-2:run.start', 'run-2:plan.approved'])
    expect(await ledger.readSession('nobody')).toEqual({ ok: true, lines: [] })
    expect(await createLedger(path.join(dir, 'not-yet')).readSession('s1')).toEqual({ ok: true, lines: [] })
  })

  it('readSession looks through the newest 30 day files only', async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, new Date('2026-01-01T10:00:00.000Z'))
    for (let d = 0; d < 30; d++) {
      await ledger.append(OTHER, new Date(Date.parse('2026-02-01T10:00:00.000Z') + d * 86_400_000))
    }
    expect(await ledger.readSession('s1')).toEqual({ ok: true, lines: [] })
  })

  it('reports an empty folder that does not exist yet', async () => {
    const missing = path.join(dir, 'not-yet')
    expect(await createLedger(missing).info()).toEqual({ dir: missing, files: 0, bytes: 0 })
  })
})

describe('verify on a day with no file', () => {
  it('is empty, not broken', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ledger-empty-'))
    const ledger = createLedger(dir)
    expect(await ledger.verify('2026-01-01')).toEqual({ ok: true, lines: 0 })
  })
})

describe('listRuns', () => {
  let ldir: string
  beforeEach(() => {
    ldir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ledger-runs-'))
  })
  afterEach(() => {
    fs.rmSync(ldir, { recursive: true, force: true })
  })

  const DB = { id: 'h2', name: 'db-01', host: '10.20.0.12' }
  const startOf = (runId: string, over: Record<string, unknown> = {}): OpsAuditEvent =>
    ({ ...START, runId, hosts: [HOST, DB], planText: undefined, ...over }) as OpsAuditEvent
  const decidedOn = (runId: string, callId: string, hostId: string, host: string): OpsAuditEvent =>
    ({ ...DECIDED, runId, callId, hostId, host }) as OpsAuditEvent

  it('folds each run, newest first, across day files, and filters by host', async () => {
    const ledger = createLedger(ldir)
    // Before interventions: no scope, about every runbook host.
    await ledger.append(startOf('old'), new Date('2026-03-04T10:00:00.000Z'))
    // Locked to web-01, crossing midnight, ended.
    await ledger.append(
      startOf('locked', {
        hosts: [HOST],
        scope: { kind: 'host', hostId: 'h1' },
        task: 'Reload nginx',
        ticket: 'WM-7',
        client: 'CM X',
        appSessionId: 't1',
        resumesRunId: 'old',
        cliSessionId: 'sess-1'
      }),
      new Date('2026-03-05T23:59:00.000Z')
    )
    await ledger.append(decidedOn('locked', 'c1', 'h1', 'web-01'), new Date('2026-03-05T23:59:30.000Z'))
    await ledger.append({ kind: 'run.end', runId: 'locked', ok: true, costUsd: 0.25 }, new Date('2026-03-06T00:00:10.000Z'))
    // Open, touched db-01 only.
    await ledger.append(startOf('open', { scope: { kind: 'open' } }), new Date('2026-03-06T09:00:00.000Z'))
    await ledger.append({ kind: 'host.approved', runId: 'open', hostId: 'h2', host: 'db-01', by: 'user' }, new Date('2026-03-06T09:00:01.000Z'))
    await ledger.append(decidedOn('open', 'c1', 'h2', 'db-01'), new Date('2026-03-06T09:00:02.000Z'))

    const all = await ledger.listRuns()
    expect(all.ok && all.runs.map((r) => r.runId)).toEqual(['open', 'locked', 'old'])
    expect(all.ok && all.runs[1]).toEqual({
      runId: 'locked',
      appSessionId: 't1',
      startedAt: '2026-03-05T23:59:00.000Z',
      endedAt: '2026-03-06T00:00:10.000Z',
      runbook: 'nginx-config-reload',
      runbookPath: '/repo/runbooks/nginx-config-reload',
      hostNames: ['web-01'],
      task: 'Reload nginx',
      scope: { kind: 'host', hostId: 'h1' },
      ticket: 'WM-7',
      client: 'CM X',
      cliSessionId: 'sess-1',
      resumesRunId: 'old',
      ok: true,
      calls: 1,
      costUsd: 0.25
    })
    expect(all.ok && all.runs[0]).toMatchObject({ hostNames: ['db-01'], calls: 1 })
    expect(all.ok && all.runs[0]).not.toHaveProperty('ok')

    const web = await ledger.listRuns({ hostId: 'h1' })
    expect(web.ok && web.runs.map((r) => r.runId)).toEqual(['locked', 'old'])
    const db = await ledger.listRuns({ hostId: 'h2' })
    expect(db.ok && db.runs.map((r) => r.runId)).toEqual(['open', 'old'])
    const one = await ledger.listRuns({ limit: 1 })
    expect(one.ok && one.runs.map((r) => r.runId)).toEqual(['open'])
  })

  it('reads older days until the list is full, so a quiet month does not hide a run, and an empty ledger has no runs', async () => {
    expect(await createLedger(path.join(ldir, 'not-yet')).listRuns()).toEqual({ ok: true, runs: [] })
    const ledger = createLedger(ldir)
    await ledger.append(startOf('ancient'), new Date('2026-01-01T10:00:00.000Z'))
    for (let d = 0; d < 30; d++) {
      await ledger.append(OTHER, new Date(Date.parse('2026-02-01T10:00:00.000Z') + d * 86_400_000))
    }
    const r = await ledger.listRuns()
    expect(r.ok && r.runs.map((x) => x.runId)).toEqual(['ancient'])
  })

  it('stops at the limit with every listed run whole, even one that crossed midnight', async () => {
    const ledger = createLedger(ldir)
    await ledger.append(startOf('older'), new Date('2026-03-01T10:00:00.000Z'))
    await ledger.append(startOf('crossing'), new Date('2026-03-05T23:59:00.000Z'))
    await ledger.append({ kind: 'run.end', runId: 'crossing', ok: true, costUsd: 0 }, new Date('2026-03-06T00:00:10.000Z'))
    await ledger.append(startOf('newest'), new Date('2026-03-06T09:00:00.000Z'))
    const two = await ledger.listRuns({ limit: 2 })
    expect(two.ok && two.runs.map((x) => [x.runId, x.endedAt])).toEqual([
      ['newest', undefined],
      ['crossing', '2026-03-06T00:00:10.000Z']
    ])
  })

  it('pages back through the whole ledger, a day at a time, without losing or repeating a run', async () => {
    const ledger = createLedger(ldir)
    // Three runs on one day, so a page can end in the middle of it.
    await ledger.append(startOf('a1'), new Date('2026-03-01T08:00:00.000Z'))
    await ledger.append(startOf('a2'), new Date('2026-03-01T09:00:00.000Z'))
    await ledger.append(startOf('a3'), new Date('2026-03-01T10:00:00.000Z'))
    // A run that starts before a page boundary and ends after it.
    await ledger.append(startOf('crossing'), new Date('2026-03-05T23:59:00.000Z'))
    await ledger.append({ kind: 'run.end', runId: 'crossing', ok: true, costUsd: 0 }, new Date('2026-03-06T00:00:10.000Z'))
    await ledger.append(startOf('b1'), new Date('2026-03-06T09:00:00.000Z'))
    await ledger.append(startOf('b2'), new Date('2026-03-06T10:00:00.000Z'))

    const seen: string[] = []
    const ended: Record<string, string | undefined> = {}
    let cursor: { day: string; skip: number } | undefined
    let pages = 0
    do {
      const page = await ledger.listRuns({ limit: 2, ...(cursor ? { cursor } : {}) })
      if (!page.ok) throw new Error(page.error)
      for (const r of page.runs) {
        seen.push(r.runId)
        ended[r.runId] = r.endedAt
      }
      cursor = page.next
      pages++
    } while (cursor && pages < 10)
    expect(seen).toEqual(['b2', 'b1', 'crossing', 'a3', 'a2', 'a1'])
    expect(ended.crossing).toBe('2026-03-06T00:00:10.000Z')
    expect(pages).toBe(3)
  })

  it('a later page still finds the end of a run that went on for many days', async () => {
    const ledger = createLedger(ldir)
    await ledger.append(startOf('long'), new Date('2026-03-01T10:00:00.000Z'))
    for (let d = 1; d <= 6; d++) await ledger.append(startOf(`day-${d}`), new Date(Date.parse('2026-03-01T10:00:00.000Z') + d * 86_400_000))
    await ledger.append({ kind: 'run.end', runId: 'long', ok: false, aborted: true, costUsd: 0 }, new Date('2026-03-08T10:00:00.000Z'))
    const first = await ledger.listRuns({ limit: 6 })
    expect(first.ok && first.runs.map((r) => r.runId)).not.toContain('long')
    const second = await ledger.listRuns({ limit: 6, cursor: first.ok ? first.next : undefined })
    expect(second.ok && second.runs.map((r) => [r.runId, r.endedAt])).toEqual([['long', '2026-03-08T10:00:00.000Z']])
  })

  it('pages one server at a time, and has no next page once the ledger is read to its start', async () => {
    const ledger = createLedger(ldir)
    await ledger.append(startOf('web-old', { hosts: [HOST], scope: { kind: 'host', hostId: 'h1' } }), new Date('2026-02-01T10:00:00.000Z'))
    await ledger.append(startOf('db', { hosts: [DB], scope: { kind: 'host', hostId: 'h2' } }), new Date('2026-02-02T10:00:00.000Z'))
    await ledger.append(startOf('web-new', { hosts: [HOST], scope: { kind: 'host', hostId: 'h1' } }), new Date('2026-02-03T10:00:00.000Z'))
    const first = await ledger.listRuns({ hostId: 'h1', limit: 1 })
    expect(first.ok && first.runs.map((r) => r.runId)).toEqual(['web-new'])
    const next = first.ok ? first.next : undefined
    expect(next).toEqual({ day: '2026-02-02', skip: 0 })
    const second = await ledger.listRuns({ hostId: 'h1', limit: 1, cursor: next })
    expect(second).toEqual({ ok: true, runs: [expect.objectContaining({ runId: 'web-old' })] })
    const all = await ledger.listRuns()
    expect(all.ok && all.next).toBeUndefined()
    // A cursor older than the oldest day is an empty page, not an error.
    expect(await ledger.listRuns({ cursor: { day: '2025-01-01', skip: 0 } })).toEqual({ ok: true, runs: [] })
  })
})

describe('report of a resumed run', () => {
  it('looks up the resumed run so the pt-PT reports can date it', async () => {
    const ldir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ledger-linked-'))
    try {
      const ledger = createLedger(ldir)
      await ledger.append({ ...START, runId: 'first', task: 'Reload nginx' } as OpsAuditEvent, new Date('2026-03-01T10:00:00.000Z'))
      await ledger.append({ ...START, runId: 'second', resumesRunId: 'first', relatedRunIds: ['gone'] } as OpsAuditEvent, new Date('2026-03-09T10:00:00.000Z'))
      const handover = await ledger.report('second', 'handover')
      expect(handover.ok && handover.markdown).toContain('Na sequência de: intervenção de 2026-03-01 (Reload nginx), que esta retoma; execução `gone`.')
      const client = await ledger.report('second', 'client')
      expect(client.ok && client.markdown).toContain('Continuação da intervenção de 01-03-2026.')
    } finally {
      fs.rmSync(ldir, { recursive: true, force: true })
    }
  })
})

/** A day file with a valid chain, as anyone could build one outside Argos. */
function fabricatedDay(events: OpsAuditEvent[], at: Date): string {
  let prev: string | null = null
  let text = ''
  for (const e of events) {
    const { raw } = buildLine(prev, e, at)
    text += `${raw}\n`
    prev = raw
  }
  return text
}

describe('imported ledger days', () => {
  const DAY = '2026-04-01'
  const AT = new Date(`${DAY}T09:00:00.000Z`)
  const IMPORT_AT = new Date('2026-04-10T12:00:00.000Z')

  it('a fabricated day with a consistent chain verifies as imported, never as plainly verified', async () => {
    const text = fabricatedDay([START, END], AT)
    expect(await importLedgerDay(dir, DAY, text, 'other-pc.argos', IMPORT_AT)).toBe('imported')
    // Kept apart from the days this machine writes.
    expect(fs.existsSync(path.join(dir, `${DAY}.jsonl`))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), 'utf-8')).toBe(text)
    const ledger = createLedger(dir)
    expect(await ledger.verify(DAY)).toEqual({
      ok: true,
      lines: 0,
      imported: { lines: 2, importedAt: IMPORT_AT.toISOString(), archive: 'other-pc.argos' }
    })
  })

  it('imported runs still read back, and local appends that day never chain onto the imported file', async () => {
    await importLedgerDay(dir, DAY, fabricatedDay([START, END], AT), 'other-pc.argos')
    const ledger = createLedger(dir)
    const r = await ledger.readRun('run-1', AT)
    expect(r.ok && r.lines.map((l) => l.event.kind)).toEqual(['run.start', 'run.end'])
    expect((await ledger.listRuns()).ok).toBe(true)

    const mine: OpsAuditEvent = { ...START, runId: 'run-9' }
    expect((await ledger.append(mine, new Date(`${DAY}T15:00:00.000Z`))).ok).toBe(true)
    const local = lines(path.join(dir, `${DAY}.jsonl`))
    expect(local).toHaveLength(1)
    expect(JSON.parse(local[0]).prev).toBe(GENESIS)
    expect(lines(path.join(dir, 'imported', `${DAY}.jsonl`))).toHaveLength(2)

    // The day has both: the local chain counts as verified, the imported part is marked.
    expect(await ledger.verify(DAY)).toMatchObject({ ok: true, lines: 1, imported: { lines: 2 } })
    // Asked about one run, only the file that holds it is checked.
    expect(await ledger.verify(DAY, 'run-9')).toEqual({ ok: true, lines: 1 })
    expect(await ledger.verify(DAY, 'run-1')).toMatchObject({ ok: true, lines: 0, imported: { lines: 2 } })
  })

  it("never touches a day this machine already has, and keeps a colleague's day beside it", async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, AT)
    const before = fs.readFileSync(path.join(dir, `${DAY}.jsonl`), 'utf-8')
    // Byte-identical (one's own export re-imported): nothing to report, nothing written.
    expect(await importLedgerDay(dir, DAY, before, 'mine.argos')).toBe('same')
    // An older export of this machine's own day: already here, not imported twice.
    await ledger.append(END, new Date(`${DAY}T10:00:00.000Z`))
    const grown = fs.readFileSync(path.join(dir, `${DAY}.jsonl`), 'utf-8')
    expect(await importLedgerDay(dir, DAY, before, 'mine-older.argos')).toBe('same')
    // A copy of this machine's day that differs from it is reported, not added.
    const forked = before + fabricatedDay([OTHER], AT).replace(/"prev":"[0-9a-f]+"/, `"prev":"${sha256Hex(before.trim())}"`)
    expect(await importLedgerDay(dir, DAY, forked, 'forked.argos')).toBe('conflict')
    expect(fs.existsSync(path.join(dir, 'imported', `${DAY}.jsonl`))).toBe(false)

    // A colleague's day for the same date: kept apart, with its own chain, and listed.
    const theirs = fabricatedDay([{ ...START, runId: 'run-theirs' } as OpsAuditEvent], AT)
    expect(await importLedgerDay(dir, DAY, theirs, 'colleague.argos', IMPORT_AT)).toBe('imported')
    expect(fs.readFileSync(path.join(dir, `${DAY}.jsonl`), 'utf-8')).toBe(grown)
    expect(fs.readFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), 'utf-8')).toBe(theirs)
    const fresh = createLedger(dir)
    const listed = await fresh.listRuns()
    expect(listed.ok && listed.runs.map((r) => r.runId).sort()).toEqual(['run-1', 'run-theirs'])
    expect(await fresh.verify(DAY)).toMatchObject({ ok: true, lines: 2, imported: { lines: 1, archive: 'colleague.argos' } })
    // A third machine's day for that date finds the slot taken: reported, nothing replaced.
    expect(await importLedgerDay(dir, DAY, fabricatedDay([OTHER], AT), 'third.argos')).toBe('conflict')
    expect(fs.readFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), 'utf-8')).toBe(theirs)
  })

  it('a second import of the same day does not replace the first', async () => {
    const first = fabricatedDay([START], AT)
    await importLedgerDay(dir, DAY, first, 'a.argos', IMPORT_AT)
    expect(await importLedgerDay(dir, DAY, first, 'a.argos')).toBe('same')
    expect(await importLedgerDay(dir, DAY, fabricatedDay([OTHER], AT), 'b.argos')).toBe('conflict')
    expect(fs.readFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), 'utf-8')).toBe(first)
    expect(await createLedger(dir).verify(DAY)).toMatchObject({ imported: { archive: 'a.argos' } })
  })

  it('an imported file edited after import is reported broken, still as imported', async () => {
    await importLedgerDay(dir, DAY, fabricatedDay([START, END], AT), 'a.argos')
    // Rebuilt with a consistent chain, so only the manifest's hash can tell.
    fs.writeFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), fabricatedDay([START], AT))
    const v = await createLedger(dir).verify(DAY)
    expect(v).toMatchObject({ ok: false, imported: { archive: 'a.argos' } })
  })

  it('a file dropped into imported/ without a manifest entry is still treated as imported', async () => {
    fs.mkdirSync(path.join(dir, 'imported'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'imported', `${DAY}.jsonl`), fabricatedDay([START], AT))
    expect(await createLedger(dir).verify(DAY)).toEqual({ ok: true, lines: 0, imported: { lines: 1 } })
  })

  it('refuses a name that is not a day', async () => {
    await expect(importLedgerDay(dir, '../x', 'x', 'a.argos')).rejects.toThrow()
  })
})

describe('the manifest on disk (SEC-25, TEST-01)', () => {
  const DAY = '2026-03-05'
  const AT = new Date(`${DAY}T10:00:00.000Z`)
  const dayFile = (): string => path.join(dir, `${DAY}.jsonl`)
  const manifestFile = (): string => path.join(dir, LEDGER_MANIFEST)
  const manifestDays = (): Record<string, { lines: number; head: string }> => JSON.parse(fs.readFileSync(manifestFile(), 'utf-8')).days

  async function threeLines(): Promise<string[]> {
    const ledger = createLedger(dir)
    for (const e of [START, DECIDED, STARTED]) expect((await ledger.append(e, AT)).ok).toBe(true)
    return lines(dayFile())
  }

  it('is rewritten after every append with the count and last hash, and leaves no temp file', async () => {
    const raws = await threeLines()
    expect(manifestDays()).toEqual({ [DAY]: { lines: 3, head: sha256Hex(raws[2]) } })
    expect(fs.existsSync(`${manifestFile()}.tmp`)).toBe(false)
    expect(await createLedger(dir).verify(DAY)).toEqual({ ok: true, lines: 3 })
  })

  it('catches lines cut off the end', async () => {
    const raws = await threeLines()
    fs.writeFileSync(dayFile(), raws.slice(0, 2).map((r) => r + '\n').join(''))
    expect(await createLedger(dir).verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'shorter', recorded: 3, lines: 2 } })
  })

  it('catches a last line edited along with its hash', async () => {
    const raws = await threeLines()
    const forged = buildLine(raws[1], { ...STARTED, callId: 'c9' }, AT).raw
    fs.writeFileSync(dayFile(), [raws[0], raws[1], forged].map((r) => r + '\n').join(''))
    expect(await createLedger(dir).verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'head-differs' } })
  })

  it('catches a whole day re-hashed, and a later append does not paper over it', async () => {
    await threeLines()
    fs.writeFileSync(dayFile(), fabricatedDay([START, OTHER, STARTED], AT))
    const ledger = createLedger(dir)
    expect(await ledger.verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'head-differs', recorded: 3, lines: 3 } })
    await ledger.append(END, AT)
    expect(await ledger.verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'head-differs', recorded: 3, lines: 4 } })
  })

  it('a day file that is gone is reported missing', async () => {
    await threeLines()
    fs.rmSync(dayFile())
    expect(await createLedger(dir).verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'missing', recorded: 3 } })
  })

  it('one behind after a crash between the line and the manifest is a note, and the next append catches up', async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, AT)
    await ledger.append(DECIDED, AT)
    const afterTwo = fs.readFileSync(manifestFile(), 'utf-8')
    await ledger.append(STARTED, AT)
    // The crash: the third line reached the file, its manifest write did not.
    fs.writeFileSync(manifestFile(), afterTwo)
    const restarted = createLedger(dir)
    expect(await restarted.verify(DAY)).toEqual({ ok: true, lines: 3, manifest: { kind: 'behind', recorded: 2, lines: 3 } })
    await restarted.append(FINISHED, AT)
    expect(await restarted.verify(DAY)).toEqual({ ok: true, lines: 4 })
  })

  it('a torn last line is tolerated, and the next append chains past it and keeps the manifest true', async () => {
    const raws = await threeLines()
    fs.appendFileSync(dayFile(), raws[2].slice(0, 25))
    const ledger = createLedger(dir)
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 3, interrupted: [4] })
    expect((await ledger.append(FINISHED, AT)).ok).toBe(true)
    const after = lines(dayFile())
    expect(JSON.parse(after[4]).event.kind).toBe('ledger.torn')
    expect(JSON.parse(after[4]).prev).toBe(sha256Hex(raws[2]))
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 5, interrupted: [4] })
    expect(manifestDays()[DAY]).toEqual({ lines: 5, head: sha256Hex(after[5]) })
  })

  it('a failed manifest write does not fail the append, and a later one repairs it', async () => {
    fs.mkdirSync(`${manifestFile()}.tmp`, { recursive: true })
    const ledger = createLedger(dir)
    expect((await ledger.append(START, AT)).ok).toBe(true)
    expect(fs.existsSync(manifestFile())).toBe(false)
    fs.rmSync(`${manifestFile()}.tmp`, { recursive: true })
    expect((await ledger.append(DECIDED, AT)).ok).toBe(true)
    expect(manifestDays()[DAY].lines).toBe(2)
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 2 })
  })

  it('a ledger from before the manifest verifies as before with a note, and the first append records every local day', async () => {
    const OLD = '2026-03-01'
    fs.mkdirSync(dir, { recursive: true })
    const oldText = fabricatedDay([START, END], new Date(`${OLD}T09:00:00.000Z`))
    fs.writeFileSync(path.join(dir, `${OLD}.jsonl`), oldText)
    await importLedgerDay(dir, '2026-02-01', fabricatedDay([OTHER], new Date('2026-02-01T09:00:00.000Z')), 'other.argos')
    const ledger = createLedger(dir)
    expect(await ledger.verify(OLD)).toEqual({ ok: true, lines: 2, manifest: { kind: 'none' } })
    await ledger.append(START, AT)
    // Built from the files as they stood (trust on first use); imported days are not in it.
    expect(Object.keys(manifestDays()).sort()).toEqual([OLD, DAY])
    expect(await ledger.verify(OLD)).toEqual({ ok: true, lines: 2 })
    expect(await ledger.verify('2026-02-01')).toEqual({ ok: true, lines: 0, imported: { lines: 1, importedAt: expect.any(String), archive: 'other.argos' } })
    // From then on the old day's end is checked too.
    fs.writeFileSync(path.join(dir, `${OLD}.jsonl`), oldText.split('\n')[0] + '\n')
    expect(await ledger.verify(OLD)).toMatchObject({ ok: false, manifest: { kind: 'shorter' } })
  })

  it('an unreadable manifest is kept aside and built again at the next append', async () => {
    await threeLines()
    fs.writeFileSync(manifestFile(), '{"version":1,"da')
    const ledger = createLedger(dir)
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 3, manifest: { kind: 'none' } })
    await ledger.append(FINISHED, AT)
    expect(manifestDays()[DAY].lines).toBe(4)
    expect(fs.readdirSync(dir).some((f) => f.startsWith(`${LEDGER_MANIFEST}.corrupt-`))).toBe(true)
  })

  it('a last line that lost only its newline is chained onto by the next append', async () => {
    const raws = await threeLines()
    fs.writeFileSync(dayFile(), fs.readFileSync(dayFile(), 'utf-8').slice(0, -1))
    const ledger = createLedger(dir)
    await ledger.append(FINISHED, AT)
    const after = lines(dayFile())
    expect(after.slice(0, 3)).toEqual(raws)
    expect(JSON.parse(after[3]).prev).toBe(sha256Hex(raws[2]))
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 4 })
  })

  it('two fragments (a crash while recovering from a crash) get one marker', async () => {
    await threeLines()
    fs.appendFileSync(dayFile(), '{"at":"first cut\n{"at":"second cut')
    const ledger = createLedger(dir)
    await ledger.append(FINISHED, AT)
    const after = lines(dayFile())
    expect(JSON.parse(after[5]).event).toMatchObject({ kind: 'ledger.torn', lines: 2 })
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 5, interrupted: [4, 5] })
  })

  it('a cut tail keeps being reported after later appends', async () => {
    const raws = await threeLines()
    fs.writeFileSync(dayFile(), raws.slice(0, 1).map((r) => r + '\n').join(''))
    const ledger = createLedger(dir)
    for (const e of [FINISHED, END, OTHER]) await ledger.append(e, AT)
    expect(await ledger.verify(DAY)).toMatchObject({ ok: false, manifest: { kind: 'head-differs', recorded: 3, lines: 4 } })
  })

  it('a manifest that cannot be read never stops an append, and verify still checks the chain', async () => {
    fs.mkdirSync(manifestFile(), { recursive: true })
    const ledger = createLedger(dir)
    expect((await ledger.append(START, AT)).ok).toBe(true)
    expect((await ledger.append(DECIDED, AT)).ok).toBe(true)
    expect(await ledger.verify(DAY)).toEqual({ ok: true, lines: 2, manifest: { kind: 'none' } })
  })

  it('a day file copied in that the manifest never recorded is reported', async () => {
    await threeLines()
    fs.writeFileSync(path.join(dir, '2026-03-04.jsonl'), fabricatedDay([START, OTHER], new Date('2026-03-04T09:00:00.000Z')))
    expect(await createLedger(dir).verify('2026-03-04')).toMatchObject({ ok: false, manifest: { kind: 'unrecorded', lines: 2 } })
  })
})

describe('a run that the app left open (ARCH-01)', () => {
  const STARTED_AT = new Date('2026-03-02T10:00:00.000Z')
  const NOW = new Date('2026-03-05T09:00:00.000Z')

  it('readRun still finds the start of a run whose end was written days later', async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, STARTED_AT)
    await ledger.append(DECIDED, STARTED_AT)
    await ledger.append(END, NOW)
    const r = await ledger.readRun('run-1', NOW)
    expect(r.ok && r.lines.map((l) => l.event.kind)).toEqual(['run.start', 'call.decided', 'run.end'])
    expect((await ledger.report('run-1', 'internal')).ok).toBe(true)
  })

  it('closes it as interrupted, chained into the day it is written, once, and never a live run', async () => {
    const ledger = createLedger(dir)
    await ledger.append(START, STARTED_AT)
    await ledger.append(DECIDED, STARTED_AT)
    await ledger.append({ ...START, runId: 'run-2' }, STARTED_AT)
    await ledger.append({ ...END, runId: 'run-2' }, STARTED_AT)
    await ledger.append({ ...START, runId: 'run-3' }, NOW)

    const r = await ledger.closeInterruptedRuns((id) => id === 'run-3', NOW)
    expect(r).toEqual({ ok: true, closed: ['run-1'] })

    // Today's file, after today's own line, on the same chain.
    const today = lines(path.join(dir, '2026-03-05.jsonl'))
    expect(today).toHaveLength(2)
    const end = JSON.parse(today[1])
    expect(end.at).toBe(NOW.toISOString())
    expect(end.event).toEqual({ kind: 'run.end', runId: 'run-1', ok: false, costUsd: 0, aborted: true, error: INTERRUPTED_RUN_ERROR })
    expect(await ledger.verify('2026-03-05')).toEqual({ ok: true, lines: 2 })
    expect(lines(path.join(dir, '2026-03-02.jsonl'))).toHaveLength(4)

    // The history now reads it as stopped, not as running forever.
    const listed = await ledger.listRuns()
    const item = listed.ok ? listed.runs.find((x) => x.runId === 'run-1') : undefined
    expect(item).toMatchObject({ aborted: true, ok: false })

    // A second startup appends nothing.
    expect(await ledger.closeInterruptedRuns(() => false, new Date('2026-03-06T09:00:00.000Z'))).toEqual({ ok: true, closed: ['run-3'] })
    expect(await ledger.closeInterruptedRuns(() => false, new Date('2026-03-06T10:00:00.000Z'))).toEqual({ ok: true, closed: [] })
    expect(lines(path.join(dir, '2026-03-06.jsonl'))).toHaveLength(1)
  })

  it('leaves an imported run alone', async () => {
    await importLedgerDay(dir, '2026-03-02', fabricatedDay([START], STARTED_AT), 'other-pc.argos')
    const ledger = createLedger(dir)
    expect(await ledger.closeInterruptedRuns(() => false, NOW)).toEqual({ ok: true, closed: [] })
    expect(fs.existsSync(path.join(dir, '2026-03-05.jsonl'))).toBe(false)
  })
})
