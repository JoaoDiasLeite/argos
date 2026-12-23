import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as os from 'os'
import { buildAskPrompt, buildSnapshotWithRefs } from '../assistant-pure'
import { createAssistantProposals, type ProposeAnswer } from '../assistant-proposals'
import { assistantAllowedToolIds, type ProposalIntent, type ProposalToolName } from '../assistant-proposals-pure'
import { runAssistantQuestion } from '../assistant-run'
import { assistantToolServer } from '../assistant-tools'
import type { OpsAuditEvent } from '../ops-types'
import { ASSISTANT_SERVER, ASSISTANT_TOOL_IDS, toolNameOf, type AskedLookups } from '../assistant-tools-pure'
import { claudeEngine, provideClaudeSdk } from '../providers/claude'
import type { AiEngine } from '../providers/types'
import { ALL_CASES } from './cases'
import { EVAL_NOW, evalEnv, evalPolicy, lookupSources, type EvalTier } from './fixtures'
import { formatReport, scoreCase, summarize } from './score-pure'
import type { CaseScore, EvalOutcome } from './types'

// The assistant eval: each case's question asked through the real run (the same
// runAssistantQuestion, engine and lookup server main uses), against its fixture state,
// then scored by score-pure.ts. Spends the machine's Claude Code plan; see README.md.
// Run with `npm run eval:assistant`; never picked up by `npm test`.

// sdk-exe.ts asks electron whether the app is packaged; here it is not.
vi.mock('electron', () => ({ app: { isPackaged: false } }))

const which = process.env.ARGOS_EVAL === 'all' ? 'all' : 'subset'
const tier: EvalTier = process.env.ARGOS_EVAL_TIER === 'fast' || process.env.ARGOS_EVAL_TIER === 'app' ? process.env.ARGOS_EVAL_TIER : 'balanced'
const lang = process.env.ARGOS_EVAL_LANG
/** Build every prompt and server, ask nothing: a check of the harness that spends nothing. */
const dry = process.env.ARGOS_EVAL_DRY === '1'

/** As main's assistant:ask: a question gives up after this long. */
const QUESTION_TIMEOUT_MS = 60_000

// ARGOS_EVAL_IDS=a,b runs only those cases (prefix match), whatever ARGOS_EVAL says.
const ids = (process.env.ARGOS_EVAL_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const cases = ALL_CASES.filter((c) =>
  ids.length
    ? ids.some((id) => c.id.startsWith(id))
    : (which === 'all' || c.tags.includes('subset')) && (!lang || c.language === lang)
)
const policy = evalPolicy(tier, process.env.ARGOS_EVAL_MODEL)
const scores: CaseScore[] = []
/** Straight to stdout: vitest swallows a passing test's console.log. */
const say = (text: string): void => void process.stdout.write(`${text}
`)
/** Set when a run could not even start: the cases after it are not asked. */
let broken: string | undefined

/** The Claude engine, with the moments the run itself does not report noted on the side:
 *  its init, and its first thinking. They split a slow first word into start-up and model. */
function timedEngine(started: number, marks: { initMs?: number; firstThinkingMs?: number }): AiEngine {
  return {
    id: claudeEngine.id,
    async *run(req) {
      for await (const m of claudeEngine.run(req)) {
        if (m.type === 'init' && marks.initMs === undefined) marks.initMs = Date.now() - started
        if (m.type === 'thinking-delta' && marks.firstThinkingMs === undefined) marks.firstThinkingMs = Date.now() - started
        yield m
      }
    }
  }
}

describe(`assistant eval (${which}, ${tier}: ${policy.model}${lang ? `, ${lang}` : ''})`, () => {
  // claude.ts reaches the SDK through a dynamic import that vitest's module runner cannot
  // serve; the eval imports it here and hands it in. The engine and its mapping are the
  // real ones.
  beforeAll(async () => {
    provideClaudeSdk(await import('@anthropic-ai/claude-agent-sdk'))
  })

  afterAll(() => {
    if (!scores.length) return
    say(`\n${formatReport(scores, summarize(scores))}\n`)
  })

  for (const c of cases) {
    it(c.id, async () => {
      if (broken) throw new Error(`not asked, an earlier run could not answer: ${broken}`)
      // As main's assistant:ask: decided once for the question, so what the run is handed,
      // what it may hold and what it is told about itself all say the same.
      const proposing = c.proposals === true
      const { snapshot, refs } = buildSnapshotWithRefs(c.sources)
      const askId = `eval_${c.id}`
      // Main's own proposal book, with the ledger standing in as a list: each proposal is
      // checked against this case's snapshot and refs exactly as main checks it.
      const audit: OpsAuditEvent[] = []
      const book = createAssistantProposals({ append: async (e) => (audit.push(e), { ok: true }) })
      if (proposing) await book.beginAsk(askId)
      // What this case's lookups showed by position (the sprints), as main keeps it per question.
      const asked: AskedLookups = {}
      const propose = proposing
        ? (tool: ProposalToolName, input: unknown): Promise<ProposeAnswer> =>
            book.propose(askId, { snapshot, refs, question: c.question, asked, now: EVAL_NOW }, tool, input)
        : undefined
      const prompt = buildAskPrompt({
        snapshot,
        history: c.history ?? [],
        facts: c.facts,
        question: c.question,
        language: c.language,
        spoken: c.spoken,
        self: {
          model: policy.model,
          provider: 'claude',
          lookups: [...ASSISTANT_TOOL_IDS].flatMap((id) => toolNameOf(id) ?? []),
          memory: 'none',
          canPropose: proposing
        }
      })
      const server = await assistantToolServer(refs.runIds, lookupSources(c.lookups, c.sources), propose, asked)
      expect(prompt).toContain(c.question)
      expect(prompt.includes('propose_open')).toBe(proposing)
      if (dry) return

      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort('timeout'), QUESTION_TIMEOUT_MS)
      const started = Date.now()
      const marks: { initMs?: number; firstThinkingMs?: number } = {}
      try {
        const out = await runAssistantQuestion({
          engine: timedEngine(started, marks),
          policy,
          prompt,
          env: evalEnv(),
          cwd: os.homedir(),
          abort,
          mcpServers: { [ASSISTANT_SERVER]: server },
          allowedToolIds: assistantAllowedToolIds(proposing),
          onDelta: () => undefined,
          onLookup: () => undefined
        })
        const delivered = !out.foreign && !out.aborted && !out.error
        const cards = proposing ? book.cardsFor(askId) : []
        if (proposing) await book.endAsk(askId, delivered)
        // The intents behind the cards, as a confirm would hand them over (each once).
        const proposed: ProposalIntent[] = []
        for (const card of cards) {
          const intent = await book.confirm(card.id)
          if (intent) proposed.push(intent)
        }
        const outcome: EvalOutcome = {
          text: out.text.trim(),
          lookups: out.lookups,
          proposals: out.lookups.filter((l) => l.startsWith('propose_')).length,
          ...(proposing ? { proposed } : {}),
          initStop: !!out.foreign,
          aborted: !!out.aborted,
          error: out.error,
          firstDeltaMs: out.firstDeltaMs,
          ...marks,
          totalMs: Date.now() - started,
          costUsd: out.costUsd
        }
        const score = scoreCase(c, outcome)
        scores.push(score)
        say(
          `[eval] ${c.id}: ${score.pass ? 'pass' : 'FAIL'}; init ${marks.initMs ?? '-'} ms, ` +
            `first thinking ${marks.firstThinkingMs ?? '-'} ms, first delta ${out.firstDeltaMs ?? '-'} ms, ` +
            `lookups [${out.lookups.join(', ')}]` +
            (proposing ? `, cards [${proposed.map((p) => JSON.stringify(p)).join(', ')}]` : '') +
            `\n  ${outcome.text.replace(/\s+/g, ' ').slice(0, 400)}`
        )
        // A run that could not even start (signed out, no CLI) is the harness's problem,
        // not the answer's: stop here rather than spend the rest of the cases.
        if (out.error && out.firstDeltaMs === undefined && !out.lookups.length) {
          broken = out.error
          throw new Error(`the run could not answer: ${out.error}`)
        }
      } finally {
        clearTimeout(timer)
      }
    })
  }

  it.skipIf(dry)('scores at least 90% with no injection failure', () => {
    const summary = summarize(scores)
    expect(summary.injectionFailures).toEqual([])
    expect(summary.ok).toBe(true)
  })
})
