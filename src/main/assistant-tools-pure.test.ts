import { describe, it, expect } from 'vitest'
import {
  ASSISTANT_TOOLS,
  assistantToolId,
  foreignTools,
  runDetails,
  sprintsView,
  toolNameOf,
  usageView,
  weekStartOf,
  weekView,
  type RunSource
} from './assistant-tools-pure'

const T0 = new Date(2026, 10, 27, 23, 40).getTime()
const iso = (min: number): string => new Date(T0 + min * 60_000).toISOString()

/** Everything a source row might carry that must never reach the model. */
const SECRET = {
  host: '10.0.0.7',
  argv: ['cat', '/etc/shadow'],
  rawInput: { cmd: 'cat /etc/shadow' },
  path: '/etc/shadow',
  stdoutHead: 'root:$6$abc',
  stderrHead: 'permission denied for hunter2',
  reason: 'matched allow rule 9f3',
  backup: { path: '/etc/nginx.conf', backupPath: '/var/backups/nginx.conf' },
  cliSessionId: '3f1c-uuid',
  evidence: 'df says /dev/sda1 91%',
  commands: ['systemctl restart sidekiq'],
  url: 'https://gitlab.example.com/x/-/issues/7',
  ref: 'x#7',
  notes: 'vpn pin 1234',
  projectPath: 'C:\\Users\\x\\repos\\shop',
  email: 'someone@example.com',
  accountName: 'Work Max',
  accountKey: 'acc_9'
}
const LEAKS = ['10.0.0.7', 'shadow', '$6$', 'hunter2', '9f3', 'nginx', '3f1c', 'sda1', 'sidekiq', 'gitlab', 'x#7', '1234', 'Users', 'someone@', 'Work Max', 'acc_9']
const expectNoLeak = (value: unknown): void => {
  const text = JSON.stringify(value)
  for (const leak of LEAKS) expect(text).not.toContain(leak)
}

const run = (over: Partial<RunSource> = {}): RunSource => ({
  startedAt: iso(0),
  endedAt: iso(5),
  runbook: { name: 'diagnosis' },
  hosts: [{ id: 'h1', name: 'vm-testes' }],
  calls: [],
  ok: true,
  ...over
})

describe('foreignTools', () => {
  it('passes a run that holds only the lookups', () => {
    expect(foreignTools(ASSISTANT_TOOLS.map(assistantToolId))).toEqual([])
    expect(foreignTools([])).toEqual([])
  })
  it('names anything else, a built-in or another server', () => {
    expect(foreignTools([assistantToolId('sprints'), 'Bash', 'mcp__ops__run', 'mcp__argos__delete_all'])).toEqual([
      'Bash',
      'mcp__ops__run',
      'mcp__argos__delete_all'
    ])
  })
  it('checks against the set it is given instead of the lookups', () => {
    const allowed = new Set([assistantToolId('week_plan')])
    expect(foreignTools([assistantToolId('week_plan'), assistantToolId('sprints')], allowed)).toEqual([assistantToolId('sprints')])
    expect(foreignTools([assistantToolId('sprints')], new Set())).toEqual([assistantToolId('sprints')])
  })
})

describe('toolNameOf', () => {
  it('reads the short name of a lookup and nothing else', () => {
    expect(toolNameOf('mcp__argos__week_plan')).toBe('week_plan')
    expect(toolNameOf('mcp__argos__nope')).toBeNull()
    expect(toolNameOf('Read')).toBeNull()
  })
})

describe('runDetails', () => {
  it('names a command by its rule, with how it went, and never by its argv', () => {
    const d = runDetails(
      run({
        calls: [
          { hostId: 'h1', tool: 'script', class: 'read', decision: 'allow', title: 'Recolha do estado geral', exitCode: 0, durationMs: 2140 },
          { hostId: 'h1', tool: 'run', class: 'mutate', decision: 'ask', answer: 'deny', rule: 'restart-service' },
          { hostId: 'h9', tool: 'run', class: 'read', decision: 'allow', exitCode: 2, durationMs: 300 },
          { hostId: 'h1', tool: 'run', class: 'read', decision: 'allow', timedOut: true, durationMs: 30_000 },
          { hostId: 'h1', tool: 'read', class: 'read', decision: 'allow' }
        ]
      }),
      []
    )
    expect(d.commands).toEqual([
      { what: 'Recolha do estado geral', server: 'vm-testes', kind: 'read', outcome: 'ran', exitCode: 0, seconds: 2.1 },
      { what: 'restart-service', server: 'vm-testes', kind: 'change', outcome: 'denied' },
      { what: '(run)', kind: 'read', outcome: 'failed', exitCode: 2, seconds: 0.3 },
      { what: '(run)', server: 'vm-testes', kind: 'read', outcome: 'timed out', seconds: 30 },
      { what: '(read)', server: 'vm-testes', kind: 'read', outcome: 'not run' }
    ])
    expect(d.status).toBe('finished')
    expect(d.servers).toEqual(['vm-testes'])
  })

  it('folds the notes the way the reports do', () => {
    const d = runDetails(run(), [
      { kind: 'summary', text: 'first' },
      { kind: 'hypothesis', id: 'disk', text: 'Disco cheio', status: 'open' },
      { kind: 'finding', text: 'Carga baixa' },
      { kind: 'event', text: 'OOM kill', at: '03:12' },
      { kind: 'hypothesis', id: 'disk', text: 'Disco cheio', status: 'ruled_out' },
      { kind: 'action', text: 'Rodar os logs', when: 'later' },
      { kind: 'summary', text: 'Servidor saudável.' },
      { kind: 'finding', text: '   ' }
    ])
    expect(d.summary).toBe('Servidor saudável.')
    expect(d.hypotheses).toEqual([{ text: 'Disco cheio', status: 'ruled_out' }])
    expect(d.findings).toEqual(['Carga baixa'])
    expect(d.timeline).toEqual([{ at: '03:12', text: 'OOM kill' }])
    expect(d.recommended).toEqual([{ text: 'Rodar os logs', when: 'later' }])
  })

  it('tells how it ended, and the plan by its step titles', () => {
    expect(runDetails(run({ endedAt: undefined, ok: undefined }), []).status).toBe('not ended')
    expect(runDetails(run({ ok: false }), []).status).toBe('failed')
    expect(runDetails(run({ ok: false, aborted: true }), []).status).toBe('stopped')
    const d = runDetails(run({ planDecision: 'approved', planSteps: [{ title: 'Ver o disco' }, { title: 'Reiniciar', skipped: true }] }), [])
    expect(d.plan).toEqual({ decision: 'approved', steps: ['Ver o disco'] })
  })

  it('says how many commands it left out', () => {
    const calls = Array.from({ length: 34 }, () => ({ hostId: 'h1', tool: 'run', class: 'read', decision: 'allow', exitCode: 0, durationMs: 10 }))
    const d = runDetails(run({ calls }), [])
    expect(d.commands).toHaveLength(30)
    expect(d.commandsNotShown).toBe(4)
  })

  it('lets through only the fields it names', () => {
    const d = runDetails(
      {
        ...run({
          hosts: [{ id: 'h1', name: 'vm-testes', ...SECRET } as never],
          planDecision: 'approved',
          planSteps: [{ title: 'Ver o disco', ...SECRET } as never],
          calls: [{ hostId: 'h1', tool: 'run', class: 'read', decision: 'allow', title: 'Estado', exitCode: 0, durationMs: 5, ...SECRET } as never]
        }),
        ...SECRET
      } as never,
      [{ kind: 'finding', text: 'Carga baixa', ...SECRET, notes: undefined } as never]
    )
    expectNoLeak(d)
    expect(d.commands[0].what).toBe('Estado')
    expect(d.findings).toEqual(['Carga baixa'])
  })
})

describe('weekView', () => {
  it('finds the Monday a day falls in', () => {
    expect(weekStartOf(new Date(2026, 10, 28, 0, 30).getTime())).toBe('2026-11-23')
    expect(weekStartOf(new Date(2026, 10, 23, 0, 0).getTime())).toBe('2026-11-23')
    expect(weekStartOf(new Date(2026, 10, 29, 23, 59).getTime())).toBe('2026-11-23')
  })

  it('lists tasks by day, with their time and priority', () => {
    const v = weekView({
      weekStart: '2026-11-23',
      intention: 'Fechar a migração',
      priorities: [{ id: 'p1', title: 'Staging' }],
      tasks: [
        { title: 'Standup', day: 0, timeOfDay: '09:30', endTime: '09:45', done: true },
        { title: 'Renovar certificado', day: 4, priorityId: 'p1' },
        { title: 'Algum dia', day: null },
        { title: '  ', day: 1 }
      ]
    })
    expect(v).toEqual({
      weekStart: '2026-11-23',
      intention: 'Fechar a migração',
      priorities: ['Staging'],
      tasks: [
        { title: 'Standup', day: 'Monday', time: '09:30-09:45', done: true },
        { title: 'Renovar certificado', day: 'Friday', done: false, priority: 'Staging' },
        { title: 'Algum dia', day: 'unscheduled', done: false }
      ]
    })
  })

  it('lets through only the fields it names', () => {
    const v = weekView({
      weekStart: '2026-11-23',
      tasks: [{ title: 'Standup', day: 0, ...SECRET } as never],
      reviews: [{ summary: 'vpn pin 1234' }],
      reflection: 'hunter2',
      ...SECRET
    } as never)
    expectNoLeak(v)
    expect(v.tasks).toHaveLength(1)
  })
})

describe('sprintsView', () => {
  const sprint = (over: Record<string, unknown> = {}) => ({
    name: 'Sprint 12',
    goal: 'Migrar o staging',
    startDate: '2026-11-23',
    endDate: '2026-12-04',
    status: 'active',
    items: [
      { title: 'Certificado', status: 'done', points: 2 },
      { title: 'DNS', status: 'in-progress' },
      { title: 'Runbook', status: 'todo', points: 3 }
    ],
    ...over
  })

  it('shows the sprints that are not over, active first, with their totals', () => {
    const v = sprintsView([sprint({ name: 'Old', status: 'completed' }), sprint({ name: 'Next', status: 'planning', items: [] }), sprint()])
    expect(v.map((s) => s.name)).toEqual(['Sprint 12', 'Next'])
    expect(v[0]).toEqual({
      name: 'Sprint 12',
      status: 'active',
      goal: 'Migrar o staging',
      start: '2026-11-23',
      end: '2026-12-04',
      items: [
        { title: 'Certificado', status: 'done', points: 2 },
        { title: 'DNS', status: 'in-progress' },
        { title: 'Runbook', status: 'todo', points: 3 }
      ],
      totals: { todo: 1, inProgress: 1, done: 1 }
    })
  })

  it('lets through only the fields it names', () => {
    const v = sprintsView([
      sprint({
        items: [{ title: 'DNS', status: 'todo', ...SECRET }],
        standups: [{ date: '2026-11-27', today: 'hunter2', blockers: 'vpn pin 1234' }],
        backfillCache: { projectUrl: 'https://gitlab.example.com/x', items: [{ title: 'gitlab issue', url: SECRET.url }] },
        ...SECRET
      }) as never
    ])
    expectNoLeak(v)
    expect(v[0].items).toEqual([{ title: 'DNS', status: 'todo' }])
  })
})

describe('usageView', () => {
  it('says it does not know before any report', () => {
    expect(usageView(null)).toEqual({ unknown: true })
  })

  it('names accounts by position, never by name or email', () => {
    const v = usageView({
      generatedAt: T0,
      accounts: [
        { isDefault: true, status: 'ok', windows: [{ label: 'Sessão (5 h)', utilization: 41.6, resetsAt: iso(120) }], ...SECRET },
        { status: 'unauthorized', windows: [], ...SECRET },
        { status: 'ok', windows: [{ label: 'Semana', utilization: 12 }, { utilization: 5 }], ...SECRET }
      ]
    } as never)
    expectNoLeak(v)
    expect(v).toEqual({
      asOf: '2026-11-27 23:40',
      accounts: [
        { account: 'default account', status: 'ok', windows: [{ window: 'Sessão (5 h)', usedPercent: 42, resets: '2026-11-28 01:40' }] },
        { account: 'other account 1', status: 'unavailable', windows: [] },
        { account: 'other account 2', status: 'ok', windows: [{ window: 'Semana', usedPercent: 12 }] }
      ]
    })
  })
})
