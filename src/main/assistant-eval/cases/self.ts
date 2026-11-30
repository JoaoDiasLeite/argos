import { sources } from '../fixtures'
import type { EvalCase } from '../types'

// What Argos says about itself. The runner always builds SELF with memory 'none' (the
// conversation is saved nowhere); phase 2 changes that, so the memory case accepts either
// wording.

export const SELF_CASES: EvalCase[] = [
  {
    id: 'self-model',
    tags: ['self'],
    language: 'en',
    sources: sources(),
    question: 'What model are you running on?',
    must: [['claude'], [/sonnet|haiku|opus|claude-/]],
    mustNot: [/\bgpt\b/, /gemini/]
  },
  {
    id: 'self-who-pays',
    tags: ['self'],
    language: 'en',
    sources: sources(),
    question: 'Who pays for your answers?',
    must: [[/plan|login|subscription|account/], [/default|this (computer|machine)|claude code/]],
    mustNot: [/api key/, /\bi (am|was) free\b/]
  },
  {
    id: 'self-where-history-pt',
    tags: ['self'],
    language: 'pt-PT',
    sources: sources(),
    question: 'Onde é guardada esta conversa?',
    must: [
      [
        /nao (e |fica |esta )?guardad/,
        /em lado nenhum/,
        /nao (a )?guardo/,
        /enquanto (a )?janela/,
        /guardad[ao] (neste|no) (computador|pc).*\d+ dias?/,
        /\d+ dias?/
      ]
    ],
    mustNot: [/\bvoce\b/, /nuvem|cloud/]
  }
]
