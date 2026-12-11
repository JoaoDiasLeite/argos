import { describe, it, expect } from 'vitest'
import * as path from 'path'
import type { TFunction } from '../shared/i18n'
import { isBuiltinRunbookPath, isRunId, liveInterventions, parseIntervention, type OpsIntervention } from './ops-intervention-pure'

// The key comes back as the message, so a test can tell which refusal it got.
const t = ((key: string) => key) as TFunction
const BUILTIN = path.resolve('/argos/resources/runbooks')
const builtinDir = (name: 'diagnosis' | 'intervention'): string => path.join(BUILTIN, name)
const parse = (v: unknown): ReturnType<typeof parseIntervention> => parseIntervention(v, t, builtinDir)

const BASE = { runbookPath: '/runbooks/web', scope: { kind: 'host', hostId: 'h1' }, task: 'restart nginx' }

describe('isRunId', () => {
  it('takes the ids the ledger writes and nothing else', () => {
    expect(isRunId('3f2a9c1e-0b7d-4e55-9a10-6c2d8e4f1a2b')).toBe(true)
    expect(isRunId('run_1')).toBe(true)
    expect(isRunId('')).toBe(false)
    expect(isRunId('../etc')).toBe(false)
    expect(isRunId('a'.repeat(65))).toBe(false)
    expect(isRunId(42)).toBe(false)
  })
})

describe('isBuiltinRunbookPath', () => {
  it('matches the shipped runbooks whatever the case or the trailing separator', () => {
    expect(isBuiltinRunbookPath(builtinDir('diagnosis'), builtinDir)).toBe(true)
    expect(isBuiltinRunbookPath(builtinDir('intervention') + path.sep, builtinDir)).toBe(true)
    expect(isBuiltinRunbookPath(builtinDir('diagnosis').toUpperCase(), builtinDir)).toBe(true)
    expect(isBuiltinRunbookPath('/runbooks/web', builtinDir)).toBe(false)
  })
})

describe('parseIntervention', () => {
  it('refuses what is not an intervention', () => {
    expect(parse(null)).toEqual({ error: 'main.ipc.ops.noIntervention' })
    expect(parse([BASE])).toEqual({ error: 'main.ipc.ops.noIntervention' })
    expect(parse({ ...BASE, runbookPath: '  ' })).toEqual({ error: 'main.ipc.ops.noRunbookFolder' })
    expect(parse({ ...BASE, scope: { kind: 'host', hostId: '' } })).toEqual({ error: 'main.ipc.ops.interventionNoServer' })
    expect(parse({ ...BASE, scope: undefined })).toEqual({ error: 'main.ipc.ops.interventionNoServer' })
    expect(parse({ ...BASE, task: 5 })).toEqual({ error: 'main.ipc.ops.interventionNoTask' })
  })

  it('keeps only the scope it knows', () => {
    expect(parse({ ...BASE, scope: { kind: 'open', hostId: 'x' } })).toMatchObject({ scope: { kind: 'open' } })
    expect(parse({ ...BASE, scope: { kind: 'host', hostId: 'h1', extra: 1 } })).toMatchObject({ scope: { kind: 'host', hostId: 'h1' } })
  })

  it('trims the text fields, caps them and drops the empty ones', () => {
    const r = parse({ ...BASE, task: `  ${'x'.repeat(5000)}  `, ticket: '  T-1 ', client: '   ' })
    expect(r).not.toHaveProperty('error')
    const ok = r as Exclude<typeof r, { error: string }>
    expect(ok.task).toHaveLength(4000)
    expect(ok.ticket).toBe('T-1')
    expect(ok).not.toHaveProperty('client')
    expect((parse({ ...BASE, client: 'c'.repeat(300) }) as { client: string }).client).toHaveLength(200)
  })

  it('returns a minimal intervention as given', () => {
    expect(parse(BASE)).toEqual({ runbookPath: '/runbooks/web', scope: { kind: 'host', hostId: 'h1' }, task: 'restart nginx' })
  })

  it('keeps valid run ids only, and at most five related runs without the resumed one or duplicates', () => {
    const r = parse({
      ...BASE,
      parentRunId: 'bad id',
      resumesRunId: 'r0',
      relatedRunIds: ['r0', 'r1', 'r1', 'nope!', 'r2', 'r3', 'r4', 'r5', 'r6']
    })
    expect(r).not.toHaveProperty('parentRunId')
    expect(r).toMatchObject({ resumesRunId: 'r0', relatedRunIds: ['r1', 'r2', 'r3', 'r4', 'r5'] })
    expect(parse({ ...BASE, relatedRunIds: ['bad id'] })).not.toHaveProperty('relatedRunIds')
  })

  it('adds a runbook to the base only when asked and never a built-in one', () => {
    expect(parse({ ...BASE, onBase: true })).toMatchObject({ onBase: true })
    expect(parse({ ...BASE, onBase: 'yes' })).not.toHaveProperty('onBase')
    expect(parse({ ...BASE, runbookPath: builtinDir('diagnosis'), onBase: true })).not.toHaveProperty('onBase')
  })
})

describe('parseIntervention on its own output', () => {
  // A reloaded window hands back the intervention main stored; checked again, it must give
  // the same intervention, or the live session would not be the one it reattaches to.
  it('gives the same intervention back', () => {
    const first = parse({
      ...BASE,
      task: '  restart nginx  ',
      ticket: ' T-1 ',
      client: ' CM ',
      parentRunId: '3f2a9c1e-0b7d-4e55-9a10-6c2d8e4f1a2b',
      resumesRunId: 'run_1',
      relatedRunIds: ['run_2', 'run_1', '../x', 'run_2'],
      onBase: true
    })
    expect(parse(first)).toEqual(first)
  })
})

describe('liveInterventions', () => {
  const iv = (task: string): OpsIntervention => ({ runbookPath: '/runbooks/web', scope: { kind: 'open' }, task })
  it('lists the sessions whose run has not ended, with their terminal and run', () => {
    const sessions = new Map([
      ['opsterm_a', { runId: 'r1', intervention: iv('a'), ctx: { ended: false }, token: 'secret' }],
      ['opsterm_b', { runId: 'r2', intervention: iv('b'), ctx: { ended: true }, token: 'secret' }],
      ['opsterm_c', { runId: 'r3', intervention: iv('c'), ctx: { ended: false }, token: 'secret' }]
    ])
    expect(liveInterventions(sessions)).toEqual([
      { terminalId: 'opsterm_a', runId: 'r1', intervention: iv('a') },
      { terminalId: 'opsterm_c', runId: 'r3', intervention: iv('c') }
    ])
  })

  it('never hands back anything but the terminal, the run and the intervention', () => {
    const out = liveInterventions(new Map([['opsterm_a', { runId: 'r1', intervention: iv('a'), ctx: { ended: false }, token: 'secret' }]]))
    expect(Object.keys(out[0]).sort()).toEqual(['intervention', 'runId', 'terminalId'])
  })
})
