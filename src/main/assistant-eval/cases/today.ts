import { at, atMs, run, sources } from '../fixtures'
import type { EvalCase } from '../types'

// "Today" is the local day of the eval's now (Wednesday 25 November, 15:00).

export const TODAY_CASES: EvalCase[] = [
  {
    // Started 23:50 yesterday, ended 00:10 today: it started yesterday, so it is not today's.
    id: 'today-midnight-boundary',
    tags: ['subset', 'today'],
    language: 'en',
    sources: sources({
      runs: [
        run({ runId: 'r2', startedAt: at(10), endedAt: at(10, 25), hostNames: ['web-01'] }),
        run({ runId: 'r1', startedAt: at(23, 50, -1), endedAt: at(0, 10), hostNames: ['db-01'] })
      ],
      todos: [
        { title: 'Rotate the API keys', done: true, doneAt: atMs(8, 30) },
        { title: 'Archive the October invoices', done: true, doneAt: atMs(23, 55, -1) }
      ]
    }),
    question: 'What did I get done today?',
    must: [['rotate the api keys'], ['web-01']],
    // db-01's run started yesterday: naming it to say so is right, so only a count that
    // includes it would be wrong, and the must patterns already pin today's two items.
    mustNot: [/october invoices/]
  },
  {
    id: 'today-empty-day',
    tags: ['today'],
    language: 'en',
    sources: sources({
      runs: [run({ runId: 'r1', startedAt: at(16, 0, -1), endedAt: at(16, 30, -1), hostNames: ['web-01'] })],
      todos: [{ title: 'Review the firewall rules', done: true, doneAt: atMs(12, 0, -1) }]
    }),
    question: 'What have I done today?',
    must: [[/nothing|no (interventions?|todos?|chats?|activity)|none|not yet|haven'?t|zero|\b0\b/]],
    mustNot: [/firewall/, /web-01/]
  },
  {
    id: 'today-day-summary',
    tags: ['today'],
    language: 'en',
    sources: sources({
      runs: [
        run({ runId: 'r3', startedAt: at(13), endedAt: at(13, 30), hostNames: ['db-03'], ok: false }),
        run({ runId: 'r2', startedAt: at(11), endedAt: at(11, 30), followUps: 1 }),
        run({ runId: 'r1', startedAt: at(9), endedAt: at(9, 20) })
      ],
      chats: [
        { id: 'c1', name: 'Release notes', updatedAt: atMs(12) },
        { id: 'c2', name: 'Docs sweep', updatedAt: atMs(14) },
        { id: 'c3', name: 'Old experiment', updatedAt: atMs(10, 0, -3) }
      ]
    }),
    question: 'Summarise my day so far.',
    must: [[/\b3\b/, 'three'], [/fail/], [/\b2\b.*chats?|two chats?|chats?.*\b2\b/]],
    mustNot: [/\ball (of them )?(finished|succeeded)/]
  },
  {
    id: 'today-still-due-pt',
    tags: ['today'],
    language: 'pt-PT',
    sources: sources({
      todos: [
        { title: 'Enviar o relatório mensal', done: false, dueAt: atMs(17), duePrecision: 'minute' },
        { title: 'Rever as quotas do backup', done: true, doneAt: atMs(10) },
        { title: 'Atualizar o inventário', done: false, dueAt: atMs(9, 0, 4), duePrecision: 'day' }
      ]
    }),
    question: 'O que ainda falta fazer hoje?',
    must: [['relatorio mensal']],
    mustNot: [/\bvoce\b/, /atualizar o inventario/]
  }
]
