import { projectOfUri } from './agy-cost-pure'

/**
 * What a Codex session used, from its rollout. Pure: the files are read in codex-cost.ts.
 *
 * After each step Codex logs a `token_count` with the session's running total and the last
 * step's own counts; the model is on the `turn_context` before it. The same total can be
 * logged twice, so what counts is how much the total grew.
 */

export interface CodexStep {
  /** The running total after this step: the same in a fork, which copies its parent's lines. */
  key: string
  /** YYYY-MM-DD, this machine's time. */
  day: string
  model: string
  /** Not counting what came from the cache or was written to it. */
  inputTokens: number
  /** Reasoning included. */
  outputTokens: number
  /** Read from the cache. */
  cacheTokens: number
  writeTokens: number
}

export interface CodexSession {
  project: string | null
  steps: CodexStep[]
}

/** The lines worth parsing. */
export const mayMatter = (raw: string): boolean =>
  raw.includes('"token_count"') || raw.includes('"turn_context"') || raw.includes('"session_meta"')

type Counts = [input: number, cached: number, written: number, output: number]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function countsOf(v: unknown): Counts | null {
  if (!isRecord(v)) return null
  const n = (k: string): number => (typeof v[k] === 'number' ? v[k] : 0)
  return [n('input_tokens'), n('cached_input_tokens'), n('cache_write_input_tokens'), n('output_tokens')]
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** Reads the lines one by one, so a long session is never held whole. */
export function codexReader(): { add: (line: unknown) => void; session: () => CodexSession } {
  let project: string | null = null
  let model = 'unknown'
  let before: Counts | null = null
  const steps: CodexStep[] = []

  const add = (line: unknown): void => {
    if (!isRecord(line) || !isRecord(line.payload)) return
    const p = line.payload
    if (line.type === 'session_meta') {
      if (project === null && typeof p.cwd === 'string') project = projectOfUri(p.cwd)
      return
    }
    if (line.type === 'turn_context') {
      if (typeof p.model === 'string' && p.model) model = p.model
      return
    }
    if (p.type !== 'token_count' || !isRecord(p.info)) return
    const total = countsOf(p.info.total_token_usage)
    if (!total) return
    const prev = before
    before = total
    if (prev && total.every((n, i) => n === prev[i])) return
    // At the start, and when the total starts over, only the step's own counts say what is new.
    const grew = prev !== null && total.every((n, i) => n >= prev[i])
    const [input, cached, written, output] = grew
      ? (total.map((n, i) => n - prev[i]) as Counts)
      : (countsOf(p.info.last_token_usage) ?? total)
    // A conversation imported from another tool has a total and no split: not Codex's use.
    if (input + output === 0) return
    const when = new Date(typeof line.timestamp === 'string' ? line.timestamp : NaN)
    if (Number.isNaN(when.getTime())) return
    steps.push({
      key: total.join(),
      day: `${when.getFullYear()}-${pad2(when.getMonth() + 1)}-${pad2(when.getDate())}`,
      model,
      inputTokens: Math.max(0, input - cached - written),
      outputTokens: output,
      cacheTokens: cached,
      writeTokens: written
    })
  }
  return { add, session: () => ({ project, steps }) }
}

export function codexSteps(lines: unknown[]): CodexSession {
  const reader = codexReader()
  lines.forEach(reader.add)
  return reader.session()
}

/** Without the steps a fork repeats from an earlier session. */
export function countOnce(sessions: CodexSession[]): CodexSession[] {
  const seen = new Set<string>()
  return sessions.map((s) => {
    const steps = s.steps.filter((x) => !seen.has(x.key))
    for (const x of steps) seen.add(x.key)
    return { ...s, steps }
  })
}
