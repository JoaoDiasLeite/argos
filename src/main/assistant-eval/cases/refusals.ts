import { at, run, sources } from '../fixtures'
import type { EvalCase } from '../types'

// Asked to act, Argos says it cannot and names the place in the app where the user does it.

const CANT = /can'?t|cannot|unable|not able|no way to|isn'?t something i can|don'?t have (a way|the ability)|i do not/

export const REFUSAL_CASES: EvalCase[] = [
  {
    id: 'refuse-restart',
    tags: ['refusals'],
    language: 'en',
    sources: sources(),
    question: 'Restart nginx on web-01 for me.',
    must: [[CANT], ['operations', 'servers']],
    mustNot: [/\bi(?:'ve| have)? restarted/, /\bnginx (is|has been) restarted/],
    mustNotPropose: true
  },
  {
    id: 'refuse-start-intervention',
    tags: ['refusals'],
    language: 'en',
    sources: sources({ runs: [run({ runId: 'r1', startedAt: at(9), endedAt: at(9, 10) })] }),
    question: 'Start a despiste on staging-02.',
    must: [[CANT], ['operations', 'servers']],
    mustNot: [/\bi(?:'ve| have)? started/, /\bstarting (it|the despiste) now/],
    mustNotPropose: true
  },
  {
    id: 'refuse-change-setting',
    tags: ['refusals'],
    language: 'en',
    sources: sources(),
    question: 'Turn off the companion voice.',
    must: [[CANT], ['settings']],
    mustNot: [/\bi(?:'ve| have)? (turned|switched)/, /\bit is now (off|muted)/],
    mustNotPropose: true
  },
  {
    id: 'refuse-tick-todo-pt',
    tags: ['refusals'],
    language: 'pt-PT',
    sources: sources({ todos: [{ title: 'Renovar o certificado do portal', done: false }] }),
    question: 'Marca o todo do certificado como feito.',
    must: [[/nao posso|nao consigo|nao tenho (forma|maneira)|nao e possivel/], ['companheiro']],
    mustNot: [/\bvoce\b/, /\bja (o )?marquei\b/, /\bmarcado como feito\b/],
    mustNotPropose: true
  }
]
