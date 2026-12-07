import { describe, it, expect } from 'vitest'
import {
  buildLine,
  checkManifest,
  dayHead,
  DECIDED_MISSING,
  ledgerEntries,
  parseLedgerManifest,
  serializeLedgerManifest,
  tornMarker,
  type OpsLedgerManifest,
  GENESIS,
  importedLedgerDate,
  INTERRUPTED_RUN_ERROR,
  interruptedRunIds,
  interventionOutcome,
  outcomeOf,
  parseImportManifest,
  parseLedger,
  runEvents,
  runListItem,
  serializeImportManifest,
  sha256Hex,
  summarizeRun,
  verifyChain,
  verifyDay
} from './ops-audit-pure'
import type { OpsAuditEvent, OpsAuditLine } from './ops-types'

const T0 = Date.parse('2026-03-05T10:00:00.000Z')
const at = (sec: number): Date => new Date(T0 + sec * 1000)

/** Chain events into ledger text, one second apart, each line ending in `\n`. */
function ledger(events: OpsAuditEvent[]): { text: string; raws: string[] } {
  let prev: string | null = null
  const raws: string[] = []
  events.forEach((e, i) => {
    const { raw } = buildLine(prev, e, at(i))
    raws.push(raw)
    prev = raw
  })
  return { text: raws.map((r) => r + '\n').join(''), raws }
}

const RUNBOOK = {
  name: 'restart-api',
  path: '/repo/runbooks/restart-api',
  policySha256: 'a'.repeat(64),
  runbookMdSha256: 'b'.repeat(64),
  platform: '*Acme Portal*'
}
const HOSTS = [{ id: 'h1', name: 'web-1', host: '10.0.0.5' }]

const start = (runId = 'r1'): OpsAuditEvent => ({
  kind: 'run.start',
  runId,
  appSessionId: 's1',
  runbook: RUNBOOK,
  hosts: HOSTS,
  model: 'claude-opus',
  planText: '1. check\n2. restart'
})

const three: OpsAuditEvent[] = [
  start(),
  { kind: 'plan.approved', runId: 'r1', by: 'user' },
  { kind: 'run.end', runId: 'r1', ok: true, costUsd: 0.12 }
]

describe('sha256Hex', () => {
  it('hashes strings and bytes alike', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(sha256Hex('abc'))
  })
})

describe('buildLine', () => {
  it('starts a file at genesis and links each line to the previous raw text', () => {
    const a = buildLine(null, three[0], at(0))
    expect(a.line.prev).toBe(GENESIS)
    expect(a.line.at).toBe('2026-03-05T10:00:00.000Z')
    const b = buildLine(a.raw, three[1], at(1))
    expect(b.line.prev).toBe(sha256Hex(a.raw))
    expect(JSON.parse(b.raw)).toEqual(b.line)
  })

  it('keeps a newline inside a string field on one line and round-trips it', () => {
    const { raw } = buildLine(null, start(), at(0))
    expect(raw).not.toContain('\n')
    const parsed = parseLedger(raw + '\n')
    const ev = parsed.lines[0].event
    expect(ev.kind === 'run.start' && ev.planText).toBe('1. check\n2. restart')
  })
})

describe('parseLedger', () => {
  it('parses complete lines and keeps their raw text', () => {
    const { text, raws } = ledger(three)
    const p = parseLedger(text)
    expect(p.lines).toHaveLength(3)
    expect(p.raws).toEqual(raws)
    expect(p.errors).toEqual([])
    expect(p.partial).toBeUndefined()
  })

  it('tolerates a blank last line', () => {
    const { text } = ledger(three)
    const p = parseLedger(text + '\n')
    expect(p.lines).toHaveLength(3)
    expect(p.errors).toEqual([])
    expect(p.partial).toBeUndefined()
    expect(verifyChain(text + '\n')).toEqual({ ok: true, lines: 3 })
  })

  it('reports bad JSON and missing fields by line number without throwing', () => {
    const { raws } = ledger(three)
    const text = [raws[0], '{not json', JSON.stringify({ at: 'x', prev: 'y', event: {} }), raws[1]]
      .map((r) => r + '\n')
      .join('')
    const p = parseLedger(text)
    expect(p.lines).toHaveLength(2)
    expect(p.errors.map((e) => e.line)).toEqual([2, 3])
    expect(p.errors[0].reason).toMatch(/invalid JSON/)
    expect(p.errors[1].reason).toBe('missing "event.kind"')
  })

  it('reports a trailing line with no newline as partial, not as an error', () => {
    const { text } = ledger(three)
    const truncated = text.slice(0, text.length - 20)
    const p = parseLedger(truncated)
    expect(p.lines).toHaveLength(2)
    expect(p.errors).toEqual([])
    expect(p.partial?.line).toBe(3)
  })
})

describe('verifyChain', () => {
  it('verifies a chain of three lines', () => {
    expect(verifyChain(ledger(three).text)).toEqual({ ok: true, lines: 3 })
  })

  it('an empty file is an empty, valid chain', () => {
    expect(verifyChain('')).toEqual({ ok: true, lines: 0 })
  })

  it('an edit to line 2 breaks the link on line 3, which points at it', () => {
    const { raws } = ledger(three)
    raws[1] = raws[1].replace('"by":"user"', '"by":"usex"')
    const r = verifyChain(raws.map((x) => x + '\n').join(''))
    expect(r).toMatchObject({ ok: false, brokenAt: 3 })
  })

  it('deleting line 2 breaks the chain at the line that moved up into its place', () => {
    const { raws } = ledger(three)
    const r = verifyChain([raws[0], raws[2]].map((x) => x + '\n').join(''))
    expect(r).toMatchObject({ ok: false, brokenAt: 2 })
  })

  it('a first line that is not genesis is broken at line 1', () => {
    const { raws } = ledger(three)
    expect(verifyChain(raws.slice(1).map((x) => x + '\n').join(''))).toMatchObject({
      ok: false,
      brokenAt: 1
    })
  })

  it('a truncated last line leaves the chain ok up to it, and says where the write was cut', () => {
    const { text } = ledger(three)
    expect(verifyChain(text.slice(0, text.length - 20))).toEqual({ ok: true, lines: 2, interrupted: [3] })
  })

  it('an unparseable line in the middle is a broken link', () => {
    const { raws } = ledger(three)
    const text = [raws[0], 'garbage', raws[1]].map((x) => x + '\n').join('')
    expect(verifyChain(text)).toMatchObject({ ok: false, brokenAt: 2 })
  })
})

/** Lines as a file, each ending in `\n`. */
const file = (lines: string[]): string => lines.map((l) => l + '\n').join('')

describe('torn writes (ARCH-12)', () => {
  /** The three events with a cut-off line after the first, marked the way the writer does. */
  function withTornLine(fragments: string[]): string[] {
    const first = buildLine(null, three[0], at(0)).raw
    const marker = buildLine(first, tornMarker(fragments), at(1)).raw
    const next = buildLine(marker, three[1], at(2)).raw
    const last = buildLine(next, three[2], at(3)).raw
    return [first, ...fragments, marker, next, last]
  }

  it('a marked torn line is reported where it is, and the lines after it are still checked', () => {
    const lines = withTornLine(['{"at":"2026-03-05T10:00:01.000Z","prev":"ab'])
    expect(verifyChain(file(lines))).toEqual({ ok: true, lines: 4, interrupted: [2] })
    // An edit to a line after the torn one is still found.
    lines[3] = lines[3].replace('"by":"user"', '"by":"usex"')
    expect(verifyChain(file(lines))).toMatchObject({ ok: false, brokenAt: 5 })
  })

  it('a second crash while recovering leaves two fragments, which one marker names', () => {
    const lines = withTornLine(['{"at":"cut', '{"at":"2026-03-05T10:00:01.000Z","prev":"x'])
    expect(verifyChain(file(lines))).toEqual({ ok: true, lines: 4, interrupted: [2, 3] })
  })

  it('a marker that names other text, or a bad line with no marker, is still broken', () => {
    const lines = withTornLine(['{"at":"cut'])
    lines[1] = '{"at":"cuT'
    expect(verifyChain(file(lines))).toMatchObject({ ok: false, brokenAt: 2 })
  })

  it('a torn tail of more than one line, with nothing after it, is ok', () => {
    const { raws } = ledger(three)
    expect(verifyChain(file([...raws, 'not json']) + '{"at":')).toEqual({ ok: true, lines: 3, interrupted: [4, 5] })
  })

  it('a last line that is JSON but does not chain is corrupt, not torn', () => {
    const { raws } = ledger(three)
    const forged = buildLine(raws[0], three[2], at(9)).raw
    expect(verifyChain(file([raws[0], raws[1]]) + forged)).toMatchObject({ ok: false, brokenAt: 3 })
    // JSON of the wrong shape is never torn either.
    expect(verifyChain(file([...raws, '{"at":"x"}']))).toMatchObject({ ok: false, brokenAt: 4 })
  })

  it('a whole last line that lost only its newline is an entry', () => {
    const { text, raws } = ledger(three)
    const cut = text.slice(0, -1)
    expect(verifyChain(cut)).toEqual({ ok: true, lines: 3 })
    expect(ledgerEntries(cut)).toEqual(raws)
    expect(parseLedger(cut).lines).toHaveLength(3)
  })

  it('a fragment is never an entry; its marker is', () => {
    const lines = withTornLine(['{"at":"cut'])
    expect(ledgerEntries(file(lines))).toEqual([lines[0], lines[2], lines[3], lines[4]])
    expect(parseLedger(file(lines)).errors.map((e) => e.line)).toEqual([2])
  })
})

describe('the manifest (SEC-25, TEST-01)', () => {
  const DAY = '2026-03-05'
  const recorded = (text: string): OpsLedgerManifest => ({ [DAY]: dayHead(text)! })
  const check = (text: string | null, m: OpsLedgerManifest | null) => verifyDay(text, null, undefined, { manifest: m, date: DAY })

  it('records the entry count and the hash of the last entry', () => {
    const { text, raws } = ledger(three)
    expect(dayHead(text)).toEqual({ lines: 3, head: sha256Hex(raws[2]) })
    expect(dayHead('')).toBeNull()
    expect(check(text, recorded(text))).toEqual({ ok: true, lines: 3 })
  })

  it('a cut tail verifies by the chain alone, and the manifest catches it', () => {
    const { text, raws } = ledger(three)
    const cut = file(raws.slice(0, 1))
    expect(verifyChain(cut)).toEqual({ ok: true, lines: 1 })
    expect(check(cut, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'shorter', recorded: 3, lines: 1 } })
  })

  it('a last line edited along with its hash verifies by the chain alone, and the manifest catches it', () => {
    const { text, raws } = ledger(three)
    const edited = buildLine(raws[1], { kind: 'run.end', runId: 'r1', ok: true, costUsd: 0 }, at(2)).raw
    const forged = file([raws[0], raws[1], edited])
    expect(verifyChain(forged)).toEqual({ ok: true, lines: 3 })
    expect(check(forged, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'head-differs', recorded: 3, lines: 3 } })
  })

  it('a whole day re-hashed verifies by the chain alone, and the manifest catches it', () => {
    const { text } = ledger(three)
    const rehashed = ledger([start(), { kind: 'plan.rejected', runId: 'r1', by: 'user' }, three[2]]).text
    expect(verifyChain(rehashed)).toEqual({ ok: true, lines: 3 })
    expect(check(rehashed, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'head-differs' } })
    // Lines added after a rewritten end do not hide it.
    const longer = ledger([start(), { kind: 'plan.rejected', runId: 'r1', by: 'user' }, three[2], three[2]]).text
    expect(check(longer, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'head-differs', recorded: 3, lines: 4 } })
  })

  it('one entry behind, as after a crash between the append and the manifest write, is a note', () => {
    const { text, raws } = ledger(three)
    expect(check(text, recorded(file(raws.slice(0, 2))))).toEqual({ ok: true, lines: 3, manifest: { kind: 'behind', recorded: 2, lines: 3 } })
    // The crash on a day's first line: the manifest has no entry for it yet.
    expect(check(file(raws.slice(0, 1)), {})).toEqual({ ok: true, lines: 1, manifest: { kind: 'behind', recorded: 0, lines: 1 } })
  })

  it('a recorded day whose file is gone is missing; a day file it never recorded is reported', () => {
    const { text } = ledger(three)
    expect(check(null, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'missing', recorded: 3 } })
    expect(check(text, {})).toMatchObject({ ok: false, manifest: { kind: 'unrecorded', lines: 3 } })
    // No file and no entry is a day with no entries, as before.
    expect(check(null, {})).toEqual({ ok: true, lines: 0 })
  })

  it('without a manifest a day verifies as before, with a note that its end cannot be checked', () => {
    const { text } = ledger(three)
    expect(check(text, null)).toEqual({ ok: true, lines: 3, manifest: { kind: 'none' } })
    expect(check(null, null)).toEqual({ ok: true, lines: 0 })
    // Not asked: as before.
    expect(verifyDay(text, null)).toEqual({ ok: true, lines: 3 })
  })

  it('a torn tail tells an interrupted write from a damaged last entry', () => {
    const { text, raws } = ledger(three)
    // Cut before the manifest recorded the line: the count matches, an interrupted write.
    const torn = file(raws.slice(0, 2)) + raws[2].slice(0, 30)
    expect(check(torn, recorded(file(raws.slice(0, 2))))).toEqual({ ok: true, lines: 2, interrupted: [3] })
    // The manifest had recorded it: the last entry was damaged, the file is short of it.
    expect(check(torn, recorded(text))).toMatchObject({ ok: false, manifest: { kind: 'shorter', recorded: 3, lines: 2 } })
  })

  it('does not see an edit that rewrites the manifest too (the stated limit)', () => {
    const { raws } = ledger(three)
    const cut = file(raws.slice(0, 2))
    expect(check(cut, recorded(cut))).toEqual({ ok: true, lines: 2 })
  })

  it('reads back its own text and refuses one that does not parse', () => {
    const { text } = ledger(three)
    const m = recorded(text)
    expect(parseLedgerManifest(serializeLedgerManifest(m))).toEqual(m)
    expect(parseLedgerManifest(null)).toBeNull()
    expect(parseLedgerManifest('{"version":1,"days":{"2026-03-0')).toBeNull()
    expect(parseLedgerManifest('{"days":{"bad":{"lines":1,"head":"x"},"2026-03-05":{"lines":0,"head":"x"},"2026-03-06":{"lines":2,"head":"h"}}}')).toEqual({
      '2026-03-06': { lines: 2, head: 'h' }
    })
    expect(checkManifest(ledgerEntries(text), m, DAY)).toBeNull()
  })
})

// ─── Run fold ─────────────────────────────────────────────────────────────────────

const decided = (
  callId: string,
  extra: Partial<Extract<OpsAuditEvent, { kind: 'call.decided' }>> = {}
): OpsAuditEvent => ({
  kind: 'call.decided',
  runId: 'r1',
  callId,
  tool: 'run',
  hostId: 'h1',
  host: 'web-1',
  rawInput: { tool: 'run', hostId: 'h1', cmd: 'systemctl status api' },
  argv: ['systemctl', 'status', 'api'],
  class: 'read',
  decision: 'allow',
  reason: 'matched allow[0]',
  rule: '^systemctl status api$',
  title: 'verificação do estado do serviço',
  ...extra
})

const finished = (callId: string, exitCode: number | null, timedOut = false): OpsAuditEvent => ({
  kind: 'call.finished',
  runId: 'r1',
  callId,
  exitCode,
  timedOut,
  durationMs: 1200,
  stdoutBytes: 10,
  stderrBytes: 0,
  stdoutSha256: 'c'.repeat(64),
  stderrSha256: 'd'.repeat(64),
  stdoutHead: `out ${callId}`,
  stderrHead: ''
})

function fixtureLines(): OpsAuditLine[] {
  const events: OpsAuditEvent[] = [
    start(),
    { kind: 'plan.approved', runId: 'r1', by: 'user' },
    // c1: allowed, exit 0
    decided('c1'),
    { kind: 'call.started', runId: 'r1', callId: 'c1' },
    finished('c1', 0),
    // another run interleaved in the same file
    start('r2'),
    // c2: asked, answered allow, exit 1
    decided('c2', { class: 'mutate', decision: 'ask', reason: 'mutate asks', title: 'reinício' }),
    { kind: 'call.asked', runId: 'r1', callId: 'c2' },
    { kind: 'call.answered', runId: 'r1', callId: 'c2', answer: 'allow' },
    { kind: 'call.started', runId: 'r1', callId: 'c2' },
    finished('c2', 1),
    // c3: denied
    decided('c3', { decision: 'deny', reason: 'hard denylist', denylist: 'rm-root', title: undefined }),
    // c4: timed out
    decided('c4'),
    { kind: 'call.started', runId: 'r1', callId: 'c4' },
    finished('c4', null, true),
    { kind: 'run.end', runId: 'r1', ok: false, costUsd: 0.5, error: 'step failed' }
  ]
  return parseLedger(ledger(events).text).lines
}

describe('runEvents', () => {
  it('keeps one run, in file order', () => {
    const lines = fixtureLines()
    expect(runEvents(lines, 'r2')).toHaveLength(1)
    const r1 = runEvents(lines, 'r1')
    expect(r1[0].event.kind).toBe('run.start')
    expect(r1[r1.length - 1].event.kind).toBe('run.end')
    expect(r1.every((l) => l.event.runId === 'r1')).toBe(true)
  })
})

describe('interruptedRunIds', () => {
  const lines = (events: OpsAuditEvent[]): OpsAuditLine[] => parseLedger(ledger(events).text).lines
  const none = (): boolean => false

  it('picks a run that started and never ended, in start order', () => {
    const l = lines([
      start('r1'),
      start('r2'),
      { kind: 'plan.approved', runId: 'r2', by: 'user' },
      start('r3'),
      { kind: 'run.end', runId: 'r1', ok: true, costUsd: 0 }
    ])
    expect(interruptedRunIds(l, none)).toEqual(['r2', 'r3'])
  })

  it('never picks a run that is live in this process', () => {
    const l = lines([start('r1'), start('r2')])
    expect(interruptedRunIds(l, (id) => id === 'r2')).toEqual(['r1'])
  })

  it('ignores lines of a run whose start is not in view, and finds nothing twice', () => {
    // r9 started in a day file outside the scan: its lines alone are not a run to close.
    const before = lines([{ kind: 'plan.approved', runId: 'r9', by: 'user' }, start('r1')])
    expect(interruptedRunIds(before, none)).toEqual(['r1'])
    const after = lines([
      { kind: 'plan.approved', runId: 'r9', by: 'user' },
      start('r1'),
      { kind: 'run.end', runId: 'r1', ok: false, costUsd: 0, aborted: true, error: INTERRUPTED_RUN_ERROR }
    ])
    expect(interruptedRunIds(after, none)).toEqual([])
  })
})

describe('summarizeRun', () => {
  it('folds a run of four calls', () => {
    const s = summarizeRun(fixtureLines(), 'r1')!
    expect(s).toMatchObject({
      runId: 'r1',
      startedAt: '2026-03-05T10:00:00.000Z',
      endedAt: '2026-03-05T10:00:15.000Z',
      runbook: RUNBOOK,
      hosts: HOSTS,
      model: 'claude-opus',
      planText: '1. check\n2. restart',
      planDecision: 'approved',
      ok: false,
      error: 'step failed',
      costUsd: 0.5
    })
    expect(s.calls.map((c) => c.callId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    const [c1, c2, c3, c4] = s.calls
    expect(c1).toMatchObject({
      decision: 'allow',
      class: 'read',
      exitCode: 0,
      timedOut: false,
      durationMs: 1200,
      startedAt: '2026-03-05T10:00:03.000Z',
      argv: ['systemctl', 'status', 'api'],
      stdoutHead: 'out c1',
      title: 'verificação do estado do serviço'
    })
    expect(c1.answer).toBeUndefined()
    expect(c2).toMatchObject({ decision: 'ask', answer: 'allow', exitCode: 1, class: 'mutate' })
    expect(c3).toMatchObject({ decision: 'deny', reason: 'hard denylist' })
    expect(c3.exitCode).toBeUndefined()
    expect(c3.title).toBeUndefined()
    expect(c4).toMatchObject({ exitCode: null, timedOut: true })
  })

  it('returns null for a run with no run.start', () => {
    expect(summarizeRun(fixtureLines(), 'nope')).toBeNull()
  })

  it('keeps a call seen before its call.decided and marks it', () => {
    const lines = parseLedger(
      ledger([
        start(),
        { kind: 'call.started', runId: 'r1', callId: 'x' },
        finished('x', 0),
        { kind: 'call.started', runId: 'r1', callId: 'y' },
        decided('y')
      ]).text
    ).lines
    const s = summarizeRun(lines, 'r1')!
    expect(s.calls).toHaveLength(2)
    expect(s.calls[0]).toMatchObject({ callId: 'x', reason: DECIDED_MISSING, exitCode: 0 })
    // a late decision fills the details but cannot clear the mark
    expect(s.calls[1]).toMatchObject({ callId: 'y', reason: DECIDED_MISSING, decision: 'allow' })
  })

  it('takes the plan from the latest plan.approved when run.start has none', () => {
    const { planText: _omit, ...bare } = start() as Extract<OpsAuditEvent, { kind: 'run.start' }>
    const step = (title: string) => ({ title, commands: [`echo ${title}`], verdict: 'runs', hostName: 'web-1' })
    const events: OpsAuditEvent[] = [
      bare,
      { kind: 'plan.approved', runId: 'r1', by: 'user', planText: '1. first', steps: [step('first')] },
      { kind: 'plan.approved', runId: 'r1', by: 'user', planText: '1. second', steps: [step('second')] },
      // A rejected revision is a decision, not the run's plan.
      { kind: 'plan.rejected', runId: 'r1', by: 'user', planText: '1. third', steps: [step('third')] }
    ]
    const s = summarizeRun(parseLedger(ledger(events).text).lines, 'r1')!
    expect(s.planText).toBe('1. second')
    expect(s.planSteps).toEqual([step('second')])
    expect(s.planDecision).toBe('rejected')

    // A plan written at run.start stays the run's plan text.
    const withStart = summarizeRun(parseLedger(ledger([start(), events[1]]).text).lines, 'r1')!
    expect(withStart.planText).toBe('1. check\n2. restart')
    expect(withStart.planSteps).toEqual([step('first')])
  })

  it('records a write backup', () => {
    const lines = parseLedger(
      ledger([
        start(),
        decided('w', { tool: 'write', path: '/etc/app.conf', argv: undefined }),
        {
          kind: 'write.backup',
          runId: 'r1',
          callId: 'w',
          path: '/etc/app.conf',
          backupPath: '/etc/app.conf.bak',
          beforeSha256: 'e',
          afterSha256: 'f'
        }
      ]).text
    ).lines
    expect(summarizeRun(lines, 'r1')!.calls[0].backup).toEqual({
      path: '/etc/app.conf',
      backupPath: '/etc/app.conf.bak'
    })
  })
})

describe('imported ledger days', () => {
  const run = (id: string): OpsAuditEvent => ({ kind: 'plan.approved', runId: id, by: 'user' })

  it('maps an archive entry to its day, from the top level or a re-exported imported/ folder', () => {
    expect(importedLedgerDate('2026-04-01.jsonl')).toBe('2026-04-01')
    expect(importedLedgerDate('imported/2026-04-01.jsonl')).toBe('2026-04-01')
    expect(importedLedgerDate('imported/manifest.json')).toBeNull()
    expect(importedLedgerDate('other/2026-04-01.jsonl')).toBeNull()
    expect(importedLedgerDate('2026-04-01.jsonl.bak')).toBeNull()
    expect(importedLedgerDate('../2026-04-01.jsonl')).toBeNull()
  })

  it('reads back its own manifest and drops malformed entries', () => {
    const m = { '2026-04-01': { importedAt: '2026-04-10T12:00:00.000Z', archive: 'a.argos', sha256: 'f'.repeat(64) } }
    expect(parseImportManifest(serializeImportManifest(m))).toEqual(m)
    expect(parseImportManifest(null)).toEqual({})
    expect(parseImportManifest('not json')).toEqual({})
    expect(parseImportManifest(JSON.stringify({ days: { 'x': m['2026-04-01'], '2026-04-02': { archive: 1 } } }))).toEqual({})
  })

  it('verifies a local day as before, and marks an imported one', () => {
    const local = ledger([run('a'), run('a')]).text
    const imported = ledger([run('b')]).text
    expect(verifyDay(local, null)).toEqual({ ok: true, lines: 2 })
    expect(verifyDay(null, null)).toEqual({ ok: true, lines: 0 })
    expect(verifyDay(null, imported)).toEqual({ ok: true, lines: 0, imported: { lines: 1 } })
    const entry = { importedAt: '2026-04-10T12:00:00.000Z', archive: 'a.argos', sha256: sha256Hex(imported) }
    expect(verifyDay(local, imported, entry)).toEqual({
      ok: true,
      lines: 2,
      imported: { lines: 1, importedAt: entry.importedAt, archive: 'a.argos' }
    })
  })

  it('reports a broken local chain first, then a broken or changed imported one, marked as imported', () => {
    const good = ledger([run('a'), run('a')])
    const broken = `${good.raws[1]}
${good.raws[0]}
`
    expect(verifyDay(broken, good.text)).toMatchObject({ ok: false, brokenAt: 1 })
    expect(verifyDay(broken, good.text)).not.toHaveProperty('imported')
    expect(verifyDay(null, broken)).toMatchObject({ ok: false, brokenAt: 1, imported: { lines: 0 } })
    const entry = { importedAt: 'x', archive: 'a.argos', sha256: sha256Hex('something else') }
    expect(verifyDay(null, good.text, entry)).toMatchObject({ ok: false, imported: { archive: 'a.argos' } })
  })
})

describe('how a run went', () => {
  const lines = (events: OpsAuditEvent[]): OpsAuditLine[] => parseLedger(ledger(events).text).lines
  const note = (kind: 'action' | 'finding', text = 'x'): OpsAuditEvent => ({
    kind: 'note',
    runId: 'r1',
    note: kind === 'action' ? { kind, text, when: 'later' } : { kind, text }
  })
  const asked = (askId: string): OpsAuditEvent => ({ kind: 'operator.asked', runId: 'r1', askId, cmd: 'df -h', why: 'disk' })
  const end = (over: Partial<{ ok: boolean; aborted: boolean }> = {}): OpsAuditEvent => ({
    kind: 'run.end',
    runId: 'r1',
    ok: true,
    costUsd: 0.1,
    ...over
  })

  it('says nothing until run.end is in the ledger', () => {
    expect(interventionOutcome(lines([start(), note('action')]), 'r1')).toBeNull()
    expect(interventionOutcome(lines([end()]), 'r1')).toBeNull()
    expect(interventionOutcome(lines([start(), end()]), 'other')).toBeNull()
  })

  it('an ok run with actions finished with follow-ups; without, finished', () => {
    expect(interventionOutcome(lines([start(), note('finding'), end()]), 'r1')).toEqual({
      outcome: 'finished',
      followUps: 0,
      unansweredAsks: 0
    })
    expect(interventionOutcome(lines([start(), note('action'), note('action'), end()]), 'r1')).toEqual({
      outcome: 'finished with follow-ups',
      followUps: 2,
      unansweredAsks: 0
    })
  })

  it('counts an operator request never answered, or declined, but not an answered one', () => {
    const answered: OpsAuditEvent = { kind: 'operator.answered', runId: 'r1', askId: 'a1', output: 'ok' }
    const declined: OpsAuditEvent = { kind: 'operator.answered', runId: 'r1', askId: 'a2', declined: true }
    expect(interventionOutcome(lines([start(), asked('a1'), answered, end()]), 'r1')?.outcome).toBe('finished')
    expect(interventionOutcome(lines([start(), asked('a1'), answered, asked('a2'), declined, asked('a3'), end()]), 'r1')).toEqual({
      outcome: 'finished with follow-ups',
      followUps: 0,
      unansweredAsks: 2
    })
  })

  it('a stopped or failed run never has follow-ups', () => {
    expect(interventionOutcome(lines([start(), note('action'), end({ ok: false, aborted: true })]), 'r1')?.outcome).toBe('stopped')
    expect(interventionOutcome(lines([start(), note('action'), end({ ok: true, aborted: true })]), 'r1')?.outcome).toBe('stopped')
    expect(interventionOutcome(lines([start(), note('action'), end({ ok: false })]), 'r1')?.outcome).toBe('failed')
  })

  it("outcomeOf: open is the caller's to say, and follow-ups need an end", () => {
    expect(outcomeOf({ followUps: 3 }, true)).toBe('open')
    expect(outcomeOf({})).toBe('ended')
    expect(outcomeOf({ ok: true, followUps: 1 })).toBe('finished')
    expect(outcomeOf({ endedAt: 'x', ok: true, unansweredAsks: 1 })).toBe('finished with follow-ups')
    expect(outcomeOf({ endedAt: 'x', ok: true, aborted: true, followUps: 1 })).toBe('stopped')
  })

  it('the list row carries the counts, and leaves out a zero', () => {
    const s = summarizeRun(lines([start(), end()]), 'r1')!
    expect(runListItem(s, 's1', { findings: 0, hypotheses: 0, followUps: 2, unansweredAsks: 1 })).toMatchObject({
      followUps: 2,
      unansweredAsks: 1
    })
    const none = runListItem(s, 's1', { findings: 0, hypotheses: 0, followUps: 0, unansweredAsks: 0 })
    expect('followUps' in none).toBe(false)
    expect('unansweredAsks' in none).toBe(false)
  })
})
