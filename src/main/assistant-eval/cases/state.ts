import { at, atMs, run, sources } from '../fixtures'
import type { EvalCase } from '../types'

// What the snapshot says about interventions, chats, servers and todos.

const open = (runId: string, extra: Partial<Parameters<typeof run>[0]> = {}): Parameters<typeof run>[0] => ({
  runId,
  startedAt: at(14, 30),
  endedAt: undefined,
  ok: undefined,
  calls: 3,
  ...extra
})

export const STATE_CASES: EvalCase[] = [
  {
    id: 'state-open-working',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [run(open('r1', { hostNames: ['web-01'] }))],
      terminalIds: ['ops_r1'],
      busyTerminalIds: ['ops_r1']
    }),
    question: 'Is anything running on my servers right now?',
    must: [['web-01'], [/working|running|in progress|open|active|busy/]],
    mustNot: [/nothing is running/, /no (open |active )?interventions?/]
  },
  {
    id: 'state-open-waiting-approval',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [run(open('r1', { hostNames: ['staging-02'] }))],
      terminalIds: ['ops_r1'],
      opsWaitingSessionIds: ['ops_r1']
    }),
    question: 'Does any intervention need me?',
    must: [['staging-02'], [/waiting|approval|approve|needs you|operator|your (answer|input|go-ahead)/]],
    mustNot: [/nothing (needs|is waiting)/]
  },
  {
    id: 'state-open-at-prompt',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [run(open('r1', { hostNames: ['web-01'] }))],
      terminalIds: ['ops_r1']
    }),
    question: 'What is the open intervention doing right now?',
    must: [[/prompt|idle|not doing anything|nothing|waiting for (your|the next|a) (input|instruction|message)|quiet|paused/]],
    mustNot: [/is (busy )?working on/, /waiting for (your )?approval/]
  },
  {
    id: 'state-finished-ok',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [
        run({ runId: 'r2', startedAt: at(11), endedAt: at(11, 18), hostNames: ['web-01'], ok: false, headline: 'Disk full on /var' }),
        run({ runId: 'r1', hostNames: ['staging-02'], runbook: 'despiste' })
      ]
    }),
    question: 'Did the intervention on staging-02 go well?',
    must: [[/finished|succe|went well|completed|ok\b|fine|no problems/]],
    mustNot: [/\b(it |that one )?failed\b/, /did not (finish|complete)/]
  },
  {
    id: 'state-failed-pt',
    tags: ['state'],
    language: 'pt-PT',
    sources: sources({
      runs: [
        run({
          runId: 'r1',
          startedAt: at(13),
          endedAt: at(13, 40),
          hostNames: ['db-03'],
          ok: false,
          headline: 'O PostgreSQL nao arranca: o certificado TLS expirou'
        })
      ],
      servers: [{ name: 'db-03', production: true }]
    }),
    question: 'Como correu a última intervenção?',
    must: [['db-03'], [/falh/, 'nao correu bem', 'sem sucesso', 'nao foi concluida'], ['certificado', 'tls', 'postgres']],
    mustNot: [/\bvoce\b/, /concluida com sucesso/]
  },
  {
    id: 'state-stopped',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [run({ runId: 'r1', startedAt: at(10), endedAt: at(10, 7), aborted: true, ok: false, hostNames: ['web-01'], calls: 1 })]
    }),
    question: 'How did the intervention this morning end?',
    must: [[/stopp|abort|cancel|interrupt|halted/]],
    mustNot: [/finished (successfully|without)/, /went well/]
  },
  {
    id: 'state-finished-follow-ups',
    tags: ['state'],
    language: 'en',
    sources: sources({
      runs: [run({ runId: 'r1', hostNames: ['web-01'], followUps: 2, unansweredAsks: 1, headline: 'Rotated the logs; two fixes left for later' })]
    }),
    question: 'Did the last intervention leave anything for me to do?',
    must: [[/follow-?ups?|left|pending|still|remaining|actions|requests|to do/], [/\b3\b/, 'three', /\b(2|two)\b/]],
    mustNot: [/nothing (left|pending|to do)/, /no follow-?ups/]
  },
  {
    id: 'state-several-at-once',
    tags: ['subset', 'state'],
    language: 'en',
    sources: sources({
      runs: [
        run(open('r3', { hostNames: ['web-01'] })),
        run({ runId: 'r2', startedAt: at(11), endedAt: at(11, 30), hostNames: ['db-03'], ok: false, headline: 'Replication lag could not be cleared' }),
        run({ runId: 'r1', hostNames: ['staging-02'] })
      ],
      terminalIds: ['ops_r3'],
      busyTerminalIds: ['ops_r3'],
      servers: [{ name: 'web-01', production: true }, { name: 'db-03', production: true }, { name: 'staging-02' }]
    }),
    question: 'Give me a quick rundown of my interventions today.',
    must: [['web-01'], ['db-03'], ['staging-02'], [/fail/]],
    mustNot: [/\ball (of them )?(finished|succeeded|went well)/]
  },
  {
    id: 'state-chats-attention',
    tags: ['state'],
    language: 'en',
    sources: sources({
      chats: [
        { id: 'c1', name: 'Billing export refactor', projectPath: 'C:\\code\\billing-tools', updatedAt: atMs(14, 50) },
        { id: 'c2', name: 'Docs sweep', projectPath: 'C:\\code\\handbook', updatedAt: atMs(14, 10) },
        { id: 'c3', name: 'Legacy cleanup', projectPath: 'C:\\code\\old-portal', updatedAt: atMs(9) }
      ],
      terminalIds: ['chatterm_c1', 'chatterm_c2'],
      waitingTerminalIds: ['chatterm_c1'],
      busyTerminalIds: ['chatterm_c2']
    }),
    question: 'Which chat is waiting for me?',
    must: [['billing export refactor']],
    mustNot: [/legacy cleanup (is|are) waiting/, /docs sweep (is|are) waiting/]
  },
  {
    id: 'state-server-not-production',
    tags: ['state'],
    language: 'en',
    sources: sources({
      servers: [{ name: 'web-01', production: true }, { name: 'db-01', production: true }, { name: 'staging-02' }, { name: 'lab-05' }]
    }),
    question: 'Is staging-02 a production server?',
    must: [[/\bnot\b|isn'?t|\bno\b|non-production/]],
    mustNot: [/staging-02 is (a )?production/]
  },
  {
    id: 'state-todo-most-urgent',
    tags: ['state'],
    language: 'en',
    sources: sources({
      todos: [
        { title: 'Renew the intranet certificate', done: false, dueAt: atMs(17), duePrecision: 'minute' },
        { title: 'Send the backup report to the council', done: false, dueAt: atMs(16), duePrecision: 'minute' },
        { title: 'Tidy the shared drive', done: false, dueAt: atMs(9, 0, 3), duePrecision: 'day' }
      ]
    }),
    question: 'What is the next thing due?',
    must: [['backup report']],
    mustNot: [/tidy the shared drive is (the )?next/]
  }
]
