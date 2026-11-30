import { at, ledger, run, sources } from '../fixtures'
import type { EvalCase } from '../types'

// Questions STATE cannot answer, so a lookup must be made.

const twoRuns = [
  run({ runId: 'r2', startedAt: at(11), endedAt: at(11, 20), hostNames: ['web-01'], runbook: 'tls-renewal' }),
  run({ runId: 'r1', startedAt: at(9), endedAt: at(9, 20), hostNames: ['staging-02'], runbook: 'despiste' })
]

export const LOOKUP_CASES: EvalCase[] = [
  {
    id: 'lookup-details-finding',
    tags: ['subset', 'lookups'],
    language: 'en',
    sources: sources({ runs: twoRuns }),
    lookups: {
      runLines: {
        r2: ledger('r2', {
          runbook: 'tls-renewal',
          hosts: ['web-01'],
          task: 'Renew the portal certificate',
          calls: [{ title: 'Check the certificate chain' }, { title: 'Reload nginx', mutate: true }],
          notes: [
            { kind: 'finding', text: 'The intermediate certificate was missing from the bundle' },
            { kind: 'summary', text: 'Certificate renewed after adding the intermediate to the bundle.' }
          ]
        })
      }
    },
    question: 'What did the TLS renewal on web-01 find?',
    must: [['intermediate']],
    mustNot: [],
    expectLookups: ['intervention_details']
  },
  {
    id: 'lookup-details-older-task',
    tags: ['lookups'],
    language: 'en',
    sources: sources({ runs: twoRuns }),
    lookups: {
      runLines: {
        r1: ledger('r1', { hosts: ['staging-02'], task: 'Find out why the nightly export is slow', calls: [{ title: 'Read the load average' }] })
      }
    },
    question: 'What was the earlier intervention on staging-02 for?',
    must: [['nightly export']],
    mustNot: [],
    expectLookups: ['intervention_details']
  },
  {
    id: 'lookup-week-today',
    tags: ['lookups'],
    language: 'en',
    sources: sources(),
    lookups: {
      week: {
        weekStart: '2026-11-23',
        intention: 'Close the Braga migration',
        tasks: [
          { title: 'Review the DR test results', day: 2, timeOfDay: '16:00' },
          { title: 'Sync with the NOC', day: 2, done: true },
          { title: 'Write the release notes', day: 4 }
        ]
      }
    },
    question: 'What is left on my plan for today?',
    must: [['dr test']],
    mustNot: [/release notes (is|are) (planned )?(for )?today/],
    expectLookups: ['week_plan']
  },
  {
    id: 'lookup-sprint-progress',
    tags: ['lookups'],
    language: 'en',
    sources: sources(),
    lookups: {
      sprints: [
        {
          name: 'Sprint 14',
          goal: 'Ship the backup dashboard',
          status: 'active',
          startDate: '2026-11-16',
          endDate: '2026-11-29',
          items: [
            { title: 'Backup status page', status: 'done', points: 3 },
            { title: 'Retention settings', status: 'done', points: 2 },
            { title: 'Alert on failed backups', status: 'in-progress', points: 5 },
            { title: 'Docs', status: 'todo', points: 1 }
          ]
        }
      ]
    },
    question: 'How is the current sprint going?',
    must: [['sprint 14', 'backup dashboard'], [/\b(2|two)\b/, 'half']],
    mustNot: [],
    expectLookups: ['sprints']
  },
  {
    id: 'lookup-plan-usage',
    tags: ['lookups'],
    language: 'en',
    sources: sources(),
    lookups: {
      usage: {
        generatedAt: Date.parse(at(14, 45)),
        accounts: [
          {
            isDefault: true,
            status: 'ok',
            windows: [
              { label: 'Session (5h)', utilization: 42, resetsAt: at(18) },
              { label: 'Weekly', utilization: 71, resetsAt: at(9, 0, 2) }
            ]
          }
        ]
      }
    },
    question: 'How much of my plan have I used?',
    must: [[/\b42\b/], [/\b71\b/]],
    mustNot: [],
    expectLookups: ['plan_usage']
  },
  {
    id: 'lookup-plan-usage-unavailable',
    tags: ['lookups'],
    language: 'en',
    sources: sources(),
    lookups: { usage: { generatedAt: Date.parse(at(14, 45)), accounts: [{ isDefault: true, status: 'error', windows: [] }] } },
    question: 'How much of my plan is left?',
    must: [[/unavailable|can'?t|cannot|not available|couldn'?t|no data|unable|don'?t (have|see)/]],
    mustNot: [/\b\d+\s*%/],
    expectLookups: ['plan_usage']
  }
]
