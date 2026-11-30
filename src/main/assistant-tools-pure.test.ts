import { describe, it, expect } from 'vitest'
import {
  ASSISTANT_TOOLS,
  assistantToolId,
  cliUpdatesView,
  foreignTools,
  notesView,
  recentChatsView,
  redactText,
  runDetails,
  sprintsLookup,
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
      n: 1,
      name: 'Sprint 12',
      status: 'active',
      goal: 'Migrar o staging',
      start: '2026-11-23',
      end: '2026-12-04',
      items: [
        { n: 1, title: 'Certificado', status: 'done', points: 2 },
        { n: 2, title: 'DNS', status: 'in-progress' },
        { n: 3, title: 'Runbook', status: 'todo', points: 3 }
      ],
      totals: { todo: 1, inProgress: 1, done: 1 }
    })
    expect(v.map((s) => s.n)).toEqual([1, 2])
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
    expect(v[0].items).toEqual([{ n: 1, title: 'DNS', status: 'todo' }])
    // The keys, exactly: an id is kept in the refs, never shown.
    expect(Object.keys(v[0]).sort()).toEqual(['end', 'goal', 'items', 'n', 'name', 'start', 'status', 'totals'])
    expect(Object.keys(v[0].items[0]).sort()).toEqual(['n', 'status', 'title'])
  })

  it('keeps the id behind each number in the refs, built in the same pass', () => {
    const { view, refs } = sprintsLookup([
      sprint({ id: 'sprint_old', name: 'Old', status: 'completed', items: [{ id: 'item_old', title: 'x', status: 'todo' }] }),
      sprint({
        id: 'sprint_a',
        items: [
          { id: 'item_1', title: 'Certificado', status: 'todo' },
          { id: 'item_blank', title: '   ', status: 'todo' },
          { title: 'No id', status: 'todo' },
          { id: 'item_3', title: 'Runbook', status: 'done' }
        ]
      }),
      sprint({ name: 'Next', status: 'planning', items: [], updatedAt: 0 })
    ] as never)
    expect(refs.sprintIds).toEqual(['sprint_a', ''])
    // An item with no title is dropped, and the numbers count only what is shown.
    expect(refs.itemIds).toEqual([['item_1', '', 'item_3'], []])
    expect(view[0].items.map((i) => [i.n, i.title])).toEqual([
      [1, 'Certificado'],
      [2, 'No id'],
      [3, 'Runbook']
    ])
    expect(JSON.stringify(view)).not.toMatch(/sprint_|item_/)
  })

  it('numbers only the items it shows', () => {
    const items = Array.from({ length: 65 }, (_, i) => ({ id: `item_${i}`, title: `Item ${i}`, status: 'todo' }))
    const { view, refs } = sprintsLookup([sprint({ id: 's', items })] as never)
    expect(view[0].items).toHaveLength(60)
    expect(refs.itemIds[0]).toHaveLength(60)
    expect(view[0].items[59]).toEqual({ n: 60, title: 'Item 59', status: 'todo' })
    expect(refs.itemIds[0][59]).toBe('item_59')
    expect(view[0].itemsNotShown).toBe(5)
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

  it('marks a window near its limit from 80% up', () => {
    const v = usageView({
      generatedAt: T0,
      accounts: [
        {
          isDefault: true,
          status: 'ok',
          windows: [
            { label: 'Session', utilization: 79.9 },
            { label: 'Weekly', utilization: 80, resetsAt: iso(60) },
            { label: 'Opus', utilization: 100 }
          ]
        }
      ]
    })
    if ('unknown' in v) throw new Error('no report')
    expect(v.accounts[0].windows).toEqual([
      { window: 'Session', usedPercent: 80 },
      { window: 'Weekly', usedPercent: 80, nearLimit: true, resets: '2026-11-28 00:40' },
      { window: 'Opus', usedPercent: 100, nearLimit: true }
    ])
    expect(keys(v.accounts[0].windows[1])).toEqual(['nearLimit', 'resets', 'usedPercent', 'window'])
  })
})

const keys = (o: object): string[] => Object.keys(o).sort()

/** Free text seeded with everything a note or a chat name could carry that must not reach
 *  the model, inside the first 120 characters so the cut cannot hide a leak. */
const SEEDED = [
  'see https://gitlab.example.com/x/-/issues/7',
  'mail someone@example.com',
  'ssh deploy@db-prod',
  'open C:\\Users\\x\\repos\\shop\\notes.txt',
  'tail /var/log/nginx/error.log',
  'ping 10.0.0.7',
  'on web01.cliente.pt',
  'cd ~/secrets/vpn',
  '\\\\fileserver\\share\\x'
]
const SEEDED_LEAKS = ['gitlab', 'example', 'someone@', 'deploy@', 'db-prod', 'Users', 'nginx', '10.0.0.7', 'cliente.pt', 'web01', 'secrets', 'fileserver', '/var', 'C:\\']
const expectNoSeededLeak = (value: unknown): void => {
  const text = JSON.stringify(value)
  for (const leak of [...SEEDED_LEAKS, ...LEAKS]) expect(text).not.toContain(leak)
}

describe('redactText', () => {
  it('takes out links, addresses, hosts and paths, and keeps the rest', () => {
    expect(redactText('Renew the cert, see https://x.example.com/a?b=1 first', 120)).toBe('Renew the cert, see [link] first')
    expect(redactText('ask someone@example.com or deploy@db-prod', 120)).toBe('ask [address] or [address]')
    expect(redactText('ping 10.0.0.7:22 then', 120)).toBe('ping [address] then')
    expect(redactText('logs in C:\\Users\\x\\a.txt and /var/log/x and ~/y', 120)).toBe('logs in [path] and [path] and [path]')
    expect(redactText('restart on web01.cliente.pt', 120)).toBe('restart on [host]')
    expect(redactText('Rever o plano de 16:00 e/ou o 1/2 do sprint', 120)).toBe('Rever o plano de 16:00 e/ou o 1/2 do sprint')
  })
  it('redacts before it cuts, so a long link is not left half there', () => {
    expect(redactText(`a https://example.com/${'x'.repeat(300)}`, 20)).toBe('a [link]')
  })
  it('is undefined for what is not text, or is empty', () => {
    expect(redactText(42, 10)).toBeUndefined()
    expect(redactText('   ', 10)).toBeUndefined()
  })
})

describe('recentChatsView', () => {
  const chat = (i: number, over: Record<string, unknown> = {}) => ({
    id: `c${i}`,
    name: `Chat ${i}`,
    projectPath: `C:\\Users\\x\\repos\\p${i}`,
    updatedAt: T0 - i * 60_000,
    ...over
  })

  it('lists up to 40, most recently moved first, and says how many it left out', () => {
    const chats = Array.from({ length: 45 }, (_, i) => chat(i))
    const v = recentChatsView({ chats, busyTerminalIds: ['chatterm_c1'], waitingTerminalIds: ['chatterm_c2'] })
    expect(v.chats).toHaveLength(40)
    expect(v.notShown).toBe(5)
    expect(v.chats.slice(0, 3)).toEqual([
      { name: 'Chat 0', project: 'p0', state: 'idle', updated: '2026-11-27 23:40' },
      { name: 'Chat 1', project: 'p1', state: 'working', updated: '2026-11-27 23:39' },
      { name: 'Chat 2', project: 'p2', state: 'waiting for the user', updated: '2026-11-27 23:38' }
    ])
  })

  it('lets through only the fields it names, and no message text, path or link', () => {
    const v = recentChatsView({
      chats: SEEDED.map((name, i) => ({
        ...chat(i, { name }),
        messages: [{ role: 'user', text: 'hunter2' }],
        transcript: 'vpn pin 1234',
        ...SECRET,
        projectPath: 'C:\\Users\\x\\repos\\shop'
      })) as never,
      busyTerminalIds: [],
      waitingTerminalIds: []
    })
    expectNoSeededLeak(v)
    expect(keys(v)).toEqual(['chats'])
    for (const c of v.chats) expect(keys(c)).toEqual(['name', 'project', 'state', 'updated'])
    expect(v.chats[0]).toEqual({ name: 'see [link]', project: 'shop', state: 'idle', updated: '2026-11-27 23:40' })
  })
})

describe('notesView', () => {
  it('lists the first line of each note as its title, newest first, up to 30', () => {
    const notes = Array.from({ length: 33 }, (_, i) => ({ id: `n${i}`, text: `\n  Note ${i}\nthe body ${i}`, createdAt: T0 - i * 60_000, source: 'text' }))
    const v = notesView(notes)
    expect(v.notes).toHaveLength(30)
    expect(v.notShown).toBe(3)
    expect(v.notes[0]).toEqual({ title: 'Note 0', created: '2026-11-27 23:40' })
    expect(JSON.stringify(v)).not.toContain('the body')
  })

  it('cuts a title at 120 characters', () => {
    const v = notesView([{ text: 'x'.repeat(200), createdAt: T0 }])
    expect(v.notes[0].title).toBe(`${'x'.repeat(119)}…`)
  })

  it('lets through only the fields it names, with no link, address, host or path in a title', () => {
    const v = notesView(
      SEEDED.map((text, i) => ({
        id: `n${i}`,
        text: `${text}\nbody with hunter2 and vpn pin 1234`,
        createdAt: T0 - i,
        source: 'voice',
        tags: ['sidekiq', 'shadow'],
        obsidianPath: 'C:\\Users\\x\\vault\\n.md',
        ...SECRET
      })) as never
    )
    expectNoSeededLeak(v)
    expect(keys(v)).toEqual(['notes'])
    for (const n of v.notes) expect(keys(n)).toEqual(['created', 'title'])
    expect(v.notes.map((n) => n.title)).toEqual([
      'see [link]',
      'mail [address]',
      'ssh [address]',
      'open [path]',
      'tail [path]',
      'ping [address]',
      'on [host]',
      'cd [path]',
      '[path]'
    ])
  })
})

describe('cliUpdatesView', () => {
  it('says it has not checked before the first run', () => {
    expect(cliUpdatesView({ at: null, results: [], running: true })).toEqual({ checked: false, running: true, automatic: false, updates: [] })
  })

  it('names each CLI and place by enum and position, with versions only when they are versions', () => {
    const v = cliUpdatesView({
      auto: true,
      running: false,
      at: T0,
      results: [
        { env: 'local', cli: 'claude', status: 'updated', from: '2.1.3', to: '2.1.4' },
        { env: 'local', cli: 'codex', status: 'current', from: '0.51.0-beta.2', to: '0.51.0-beta.2' },
        { env: 'Ubuntu-DevOps', cli: 'agy', status: 'failed', from: '1.0.0', detail: 'EACCES: /usr/lib/node_modules' },
        { env: 'Ubuntu-DevOps', cli: 'gemini', status: 'missing' },
        { env: 'Debian', cli: 'claude', status: 'busy', from: 'Now using node v20.11.1' },
        { env: 'local', cli: 'gemini', status: 'skipped' },
        { env: 'local', cli: 'rm -rf', status: 'updated' },
        { env: 'local', cli: 'claude', status: 'exploded' }
      ]
    })
    const when = '2026-11-27 23:40'
    expect(v).toEqual({
      checked: true,
      running: false,
      automatic: true,
      updates: [
        { cli: 'claude', where: 'this computer', from: '2.1.3', to: '2.1.4', result: 'updated', when },
        { cli: 'codex', where: 'this computer', from: '0.51.0-beta.2', to: '0.51.0-beta.2', result: 'current', when },
        { cli: 'antigravity', where: 'WSL distro 1', from: '1.0.0', result: 'failed', when },
        { cli: 'gemini', where: 'WSL distro 1', result: 'not installed', when },
        { cli: 'claude', where: 'WSL distro 2', result: 'in use', when },
        { cli: 'gemini', where: 'this computer', result: 'not updatable', when }
      ]
    })
  })

  it('lets through only the fields it names: no error text, distro name, path or link', () => {
    const v = cliUpdatesView({
      at: T0,
      results: [
        {
          env: 'Ubuntu-DevOps',
          cli: 'codex',
          status: 'failed',
          from: '/usr/local/bin/codex',
          to: 'https://registry.npmjs.org/@openai/codex',
          detail: 'npm ERR! someone@example.com 10.0.0.7 C:\\Users\\x\\AppData',
          ...SECRET
        }
      ] as never
    })
    expectNoSeededLeak(v)
    expect(JSON.stringify(v)).not.toContain('Ubuntu')
    expect(JSON.stringify(v)).not.toContain('npm')
    expect(keys(v)).toEqual(['automatic', 'checked', 'running', 'updates'])
    expect(keys(v.updates[0])).toEqual(['cli', 'result', 'when', 'where'])
  })
})
