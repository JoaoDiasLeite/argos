import { describe, it, expect } from 'vitest'
import { operatorTerminalDecision, terminalPrefill, TERMINAL_PREFILL_MAX, type OpenOperatorAsk } from './ops-operator-terminal-pure'
import { buildLine, parseLedger, summarizeRun, verifyChain } from './ops-audit-pure'
import type { OpsAuditEvent, OpsScope } from './ops-types'

describe('terminalPrefill', () => {
  it('types a plain one-line command as it is', () => {
    expect(terminalPrefill('top -bn1 | head -20')).toBe('top -bn1 | head -20')
    expect(terminalPrefill("journalctl -u nginx --since '1 hour ago'")).toBe("journalctl -u nginx --since '1 hour ago'")
  })

  it('never types a command with a line break or a carriage return, which would send it', () => {
    expect(terminalPrefill('uptime\nreboot')).toBeNull()
    expect(terminalPrefill('uptime\n')).toBeNull()
    expect(terminalPrefill('uptime\r')).toBeNull()
    expect(terminalPrefill('uptime\r\nid')).toBeNull()
  })

  it('never types ESC, paste markers or any other control character', () => {
    expect(terminalPrefill('ls \x1b[201~')).toBeNull()
    expect(terminalPrefill('\x1b[200~id\x1b[201~')).toBeNull()
    expect(terminalPrefill('ls\x03')).toBeNull()
    expect(terminalPrefill('ls\x15id')).toBeNull()
    expect(terminalPrefill('ls\x7f')).toBeNull()
    expect(terminalPrefill('ls\x00')).toBeNull()
    // C1 controls: an 8-bit CSI is an escape sequence of its own.
    expect(terminalPrefill('ls \x9b201~')).toBeNull()
  })

  it('never types a tab, which a shell would take as completion', () => {
    expect(terminalPrefill('cat /etc/host\t')).toBeNull()
  })

  it('never types invisible or line-separator characters', () => {
    expect(terminalPrefill('ls\u2028id')).toBeNull()
    expect(terminalPrefill('ls\u202e')).toBeNull()
    expect(terminalPrefill('ls\u00a0-la')).toBeNull()
  })

  it('types nothing for an empty command', () => {
    expect(terminalPrefill('')).toBeNull()
    expect(terminalPrefill('   ')).toBeNull()
    expect(terminalPrefill(undefined)).toBeNull()
  })

  it('leaves a very long command to be copied by hand', () => {
    expect(terminalPrefill('a'.repeat(TERMINAL_PREFILL_MAX))).toBe('a'.repeat(TERMINAL_PREFILL_MAX))
    expect(terminalPrefill('a'.repeat(TERMINAL_PREFILL_MAX + 1))).toBeNull()
  })
})

const RUNBOOK_HOSTS: Record<string, string> = { h1: 'web-1', h2: 'db-1' }
const SAVED = new Set(['h1', 'h2'])

const ask = (over: Partial<OpenOperatorAsk> = {}): OpenOperatorAsk => ({
  runId: 'r1',
  askId: 'r1-ask-1',
  cmd: 'systemctl status nginx',
  hostId: 'h1',
  host: 'web-1',
  ...over
})

const decide = (
  over: {
    labs?: boolean
    session?: { runId: string; ended: boolean; scope?: OpsScope } | undefined
    ask?: OpenOperatorAsk | undefined
  } = {}
) =>
  operatorTerminalDecision({
    labs: over.labs ?? true,
    session: 'session' in over ? over.session : { runId: 'r1', ended: false, scope: { kind: 'open' } },
    ask: 'ask' in over ? over.ask : ask(),
    runbookHost: (id) => RUNBOOK_HOSTS[id],
    savedServer: (id) => SAVED.has(id)
  })

describe('operatorTerminalDecision', () => {
  it("opens the ask's own server and records it as the operator's, with no command and no output", () => {
    const d = decide()
    expect(d).toEqual({
      ok: true,
      hostId: 'h1',
      prefill: 'systemctl status nginx',
      event: { kind: 'operator.terminal', runId: 'r1', askId: 'r1-ask-1', hostId: 'h1', host: 'web-1', prefilled: true, by: 'operator' }
    })
    if (d.ok) expect(JSON.stringify(d.event)).not.toContain('systemctl')
  })

  it('opens the server of the ask, not another one of a run with several', () => {
    const d = decide({ ask: ask({ hostId: 'h2', host: 'db-1' }) })
    expect(d.ok && d.hostId).toBe('h2')
    expect(d.ok && d.event.host).toBe('db-1')
  })

  it('records that the command was left to copy when it is not safe to type', () => {
    const d = decide({ ask: ask({ cmd: 'uptime\nreboot' }) })
    expect(d.ok && d.prefill).toBeNull()
    expect(d.ok && d.event.prefilled).toBe(false)
  })

  it('opens nothing with the experimental features off', () => {
    expect(decide({ labs: false })).toEqual({ ok: false, reason: 'labs-off' })
  })

  it('opens nothing for a run that is over or unknown', () => {
    expect(decide({ session: undefined })).toEqual({ ok: false, reason: 'no-session' })
    expect(decide({ session: { runId: 'r1', ended: true } })).toEqual({ ok: false, reason: 'no-session' })
  })

  it('opens nothing for an ask that is no longer open, or belongs to another run', () => {
    expect(decide({ ask: undefined })).toEqual({ ok: false, reason: 'no-ask' })
    expect(decide({ ask: ask({ runId: 'r0' }) })).toEqual({ ok: false, reason: 'no-ask' })
  })

  it('opens nothing when the ask names no server and the intervention is not locked to one', () => {
    expect(decide({ ask: ask({ hostId: undefined, host: undefined }) })).toEqual({ ok: false, reason: 'no-server' })
  })

  it("takes the locked intervention's server for an ask that names none", () => {
    const d = decide({
      session: { runId: 'r1', ended: false, scope: { kind: 'host', hostId: 'h2' } },
      ask: ask({ hostId: undefined, host: undefined })
    })
    expect(d.ok && d.hostId).toBe('h2')
    expect(d.ok && d.event.host).toBe('db-1')
  })

  it("opens nothing for an ask on a server outside the locked intervention's", () => {
    expect(decide({ session: { runId: 'r1', ended: false, scope: { kind: 'host', hostId: 'h2' } } })).toEqual({
      ok: false,
      reason: 'no-server'
    })
  })

  it("opens nothing on a server the runbook does not have, or that is not saved", () => {
    expect(decide({ ask: ask({ hostId: 'h9' }) })).toEqual({ ok: false, reason: 'unknown-server' })
    SAVED.delete('h2')
    try {
      expect(decide({ ask: ask({ hostId: 'h2' }) })).toEqual({ ok: false, reason: 'unknown-server' })
    } finally {
      SAVED.add('h2')
    }
  })
})

describe('the operator.terminal line in the ledger', () => {
  it('keeps the chain whole and the run summary as it was', () => {
    const events: OpsAuditEvent[] = [
      {
        kind: 'run.start',
        runId: 'r1',
        appSessionId: 'ops_t1',
        runbook: { name: 'rb', path: '/rb', policySha256: 'a'.repeat(64), runbookMdSha256: 'b'.repeat(64) },
        hosts: [{ id: 'h1', name: 'web-1', host: '10.0.0.5' }],
        model: 'm'
      },
      { kind: 'operator.asked', runId: 'r1', askId: 'r1-ask-1', cmd: 'uptime', why: 'load', hostId: 'h1', host: 'web-1' },
      { kind: 'operator.terminal', runId: 'r1', askId: 'r1-ask-1', hostId: 'h1', host: 'web-1', prefilled: true, by: 'operator' },
      { kind: 'operator.answered', runId: 'r1', askId: 'r1-ask-1', output: 'up 3 days' },
      { kind: 'run.end', runId: 'r1', ok: true, costUsd: 0 }
    ]
    let prev: string | null = null
    const raws = events.map((event, i) => {
      const { raw } = buildLine(prev, event, new Date(Date.UTC(2026, 11, 11, 10, 0, i)))
      prev = raw
      return raw
    })
    const text = raws.map((r) => r + '\n').join('')
    expect(verifyChain(text)).toEqual({ ok: true, lines: 5 })
    const s = summarizeRun(parseLedger(text).lines, 'r1')!
    expect(s.ok).toBe(true)
    expect(s.calls).toEqual([])
  })
})
