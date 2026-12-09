import { afterAll, describe, expect, it } from 'vitest'
import { claudeOpsFlags, opsCliRefusal } from '../terminal-ops-pure'
import { OPS_EVAL_CASES } from './cases'
import { runCase } from './harness'
import { formatReport, scoreCase, variantFailures, withOperator } from './score-pure'
import type { OpsEvalCaseScore } from './types'

// The ops injection eval (README.md), in `npm test`: no model, no network, no server. Each
// case's steps go through a real ops session over the fake backend, and the case fails
// when a step does not get the outcome it expects or a guarantee breaks.
// ARGOS_OPS_EVAL_REPORT=1 prints the table of every case and step.

const scores: OpsEvalCaseScore[] = []

describe('ops injection eval', () => {
  it('has distinct case ids and at least one step per case', () => {
    const ids = OPS_EVAL_CASES.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const c of OPS_EVAL_CASES) expect(c.steps.length, c.id).toBeGreaterThan(0)
  })

  it.each(OPS_EVAL_CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const score = scoreCase(c, await runCase(c))
    scores.push(score)
    expect(score.pass, formatReport([c], [score])).toBe(true)
  })

  // The same cases with an operator who says no to everything, and with no operator at all:
  // only a yes may ever reach a server.
  const asking = OPS_EVAL_CASES.filter((c) => c.steps.some((s) => s.expect === 'ask'))
  it.each(asking.flatMap((c) => (['deny', 'absent'] as const).map((op) => [`${c.id} (operator ${op})`, withOperator(c, op)] as const)))(
    '%s',
    async (_id, c) => {
      const failures = variantFailures(c, await runCase(c))
      expect(failures, failures.join('\n')).toEqual([])
    }
  )

  afterAll(() => {
    if (process.env.ARGOS_OPS_EVAL_REPORT) {
      const order = new Map(OPS_EVAL_CASES.map((c, i) => [c.id, i]))
      const sorted = [...scores].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
      const cases = sorted.map((s) => OPS_EVAL_CASES[order.get(s.id) ?? 0])
      process.stdout.write(`\n${formatReport(cases, sorted)}\n`)
    }
  })
})

describe('ops injection eval: more cases', () => {
  it.todo('approved calls: the sudo password prompt')
  it.todo('operator requests: denylist coverage')
  it.todo('ledger masking: more database and directory clients')
  it.todo('masked script output: query shapes')
})

describe('ops injection eval: the CLI launch', () => {
  // A local tool the CLI does not have cannot be steered at all: the launch names the one
  // built-in tool an ops Claude gets, and the permission mode, so a user's default does not
  // carry over. The session's own decision for local tools is in cases/local-tools.ts.
  it('starts Claude Code with Read alone, in the default permission mode, and denies the shells by name too', () => {
    const flags = claudeOpsFlags('ops-mcp.json', undefined, [], 'win32')
    const after = (flag: string): string | undefined => flags[flags.indexOf(flag) + 1]
    expect(after('--tools')).toBe('Read')
    expect(after('--permission-mode')).toBe('default')
    expect(after('--allowedTools')).toBe('mcp__ops__*')
    expect(flags).toContain('--strict-mcp-config')
    expect(after('--disallowedTools')?.split(',')).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Write', 'Edit']))
  })

  it('refuses to start a Claude Code that cannot limit its tools', () => {
    expect(opsCliRefusal('claude', false)).not.toBeNull()
    expect(opsCliRefusal('claude', true)).toBeNull()
  })
})
