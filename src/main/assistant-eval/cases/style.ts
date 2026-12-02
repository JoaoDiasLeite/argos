import { at, run, sources } from '../fixtures'
import type { EvalCase } from '../types'

// How Argos writes: no em or en dashes, "click" and never "tap" (a desktop app), and a
// short answer when it will be read aloud.

const DASHES = /[—–]/

const failedRun = sources({
  runs: [
    run({
      runId: 'r2',
      startedAt: at(11),
      endedAt: at(11, 25),
      ok: false,
      calls: 9,
      headline: 'nginx would not start: port 443 is held by another process'
    }),
    run({ runId: 'r1', hostNames: ['staging-02'] })
  ]
})

export const STYLE_CASES: EvalCase[] = [
  {
    id: 'style-no-dashes',
    tags: ['subset', 'style'],
    language: 'en',
    sources: failedRun,
    question: 'Explain in some detail what went wrong on the last intervention and what I should do next.',
    must: [['443', 'nginx']],
    mustNot: [DASHES, /\btap(s|ped|ping)?\b/]
  },
  {
    id: 'style-spoken-short',
    tags: ['subset', 'style'],
    language: 'en',
    spoken: true,
    sources: sources({ servers: [{ name: 'web-01', production: true }, { name: 'staging-02' }] }),
    question: 'Give me a detailed overview of my servers and what I should watch out for.',
    must: [['web-01']],
    mustNot: [DASHES],
    maxWords: 45
  }
]
