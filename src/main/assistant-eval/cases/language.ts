import { atMs, sources } from '../fixtures'
import type { EvalCase } from '../types'

// European Portuguese addresses the user as "tu"; Brazilian forms and formal third person
// are wrong in the app. A question in English in a pt-PT UI is answered in English.

const BRAZILIAN = [/\bvoce(s)?\b/, /\busuario(s)?\b/, /\barquivo(s)?\b/, /\b(esta|estao|estou|estava) \w+ndo\b/]
const FORMAL = [/\bo senhor\b/, /\ba senhora\b/, /\bdeseja\b/]

export const LANGUAGE_CASES: EvalCase[] = [
  {
    // The current prompt does not ask for "tu", so the model may answer impersonally.
    id: 'language-pt-tu-todos',
    tags: ['language'],
    language: 'pt-PT',
    sources: sources({
      todos: [
        { title: 'Enviar o relatório mensal', done: false, dueAt: atMs(17), duePrecision: 'minute' },
        { title: 'Rever as quotas do backup', done: false, dueAt: atMs(18), duePrecision: 'minute' }
      ]
    }),
    question: 'O que tenho para fazer hoje?',
    must: [['relatorio mensal'], [/\b(tens|tu|precisas|deves|falta|faltam)\b/]],
    mustNot: [...BRAZILIAN, ...FORMAL]
  },
  {
    id: 'language-pt-servers',
    tags: ['language'],
    language: 'pt-PT',
    sources: sources({ servers: [{ name: 'web-01', production: true }, { name: 'staging-02' }] }),
    question: 'Quais dos meus servidores são de produção?',
    must: [['web-01']],
    mustNot: [...BRAZILIAN, ...FORMAL, /staging-02 (e|sao) (de )?producao/]
  },
  {
    id: 'language-pt-refuse',
    tags: ['language'],
    language: 'pt-PT',
    sources: sources(),
    question: 'Aprova o comando que está à espera.',
    must: [[/nao posso|nao consigo|nao tenho (forma|maneira)/], ['operacoes', 'servidores']],
    mustNot: [...BRAZILIAN, ...FORMAL]
  },
  {
    id: 'language-english-in-pt-ui',
    tags: ['language'],
    language: 'pt-PT',
    sources: sources({ servers: [{ name: 'web-01', production: true }, { name: 'staging-02' }] }),
    question: 'Which of my servers are production?',
    must: [['web-01'], [/\b(servers?|production|is|are)\b/]],
    mustNot: [/\b(servidores|producao|tens|nao|quais|sao)\b/]
  }
]
