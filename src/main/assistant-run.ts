import type { AiEngine } from './providers/types'
import type { ResolvedPolicy } from './ai-policy'
import { foreignTools, toolNameOf } from './assistant-tools-pure'
import { proposalToolNameOf } from './assistant-proposals-pure'

// One question to Argos, the assistant (labs), run to its answer: the engine started under
// the assistant's fences, its stream folded into text, and the check at init that makes
// "it cannot act" true. No electron here, and nothing read from the app: the caller hands
// in the engine, the policy, the prompt and the servers, so the eval and the tests can run
// a question the same way main does. The timeout and what a stop means to the view stay
// with the caller (assistant-ipc.ts).

export interface AssistantRunInput {
  engine: AiEngine
  policy: ResolvedPolicy
  prompt: string
  env: Record<string, string | undefined>
  cwd: string
  /** Aborting it stops the question; the run gives up at once even if the engine does not. */
  abort: AbortController
  /** Argos's lookup server, keyed by name. Absent: the run holds no server at all. */
  mcpServers?: Record<string, unknown>
  /** The tool ids the run may start with; anything else stops it at init. */
  allowedToolIds: ReadonlySet<string>
  /** Each piece of the answer as it arrives. */
  onDelta(text: string): void
  /** A lookup began: what was said before it is void. The lookup's short name, or null. */
  onLookup(tool: string | null): void
}

export interface AssistantRunOutput {
  /** The answer, untrimmed: what came after the last lookup. */
  text: string
  costUsd: number
  /** Why the question failed, for the log. Absent when it did not. */
  error?: string
  /** The engine's code for the failure, when it gave one (Claude: 'authentication_failed',
   *  'rate_limit', ...). For classifyAskError, beside `error`. */
  errorCode?: string
  /** The tools the run started with that it must not hold; set only when it was stopped for them. */
  foreign?: string[]
  /** Every tool call the run made, in order, by short name: its lookups, and its proposals
   *  (propose_*). The engine's own name for one this build does not know. */
  lookups: string[]
  /** Milliseconds from the start to the first piece of the answer, when one came. */
  firstDeltaMs?: number
  /** True when the abort ended it (a stop or a timeout, or the foreign-tool check). */
  aborted?: boolean
}

/** What a run stopped at init is told it failed for. */
export const FOREIGN_TOOLS_ERROR = 'the run started with tools it must not have'

export async function runAssistantQuestion(i: AssistantRunInput): Promise<AssistantRunOutput> {
  const { abort } = i
  const started = Date.now()
  const lookups: string[] = []
  let firstDeltaMs: number | undefined
  let foreign: string[] | undefined

  // An engine that ignores the abort must not hold the question past the timeout or a stop.
  const aborted = new Promise<null>((resolve) => {
    if (abort.signal.aborted) resolve(null)
    else abort.signal.addEventListener('abort', () => resolve(null), { once: true })
  })

  const run = (async (): Promise<AssistantRunOutput> => {
    let text = ''
    let costUsd = 0
    let error: string | undefined
    let errorCode: string | undefined
    try {
      const stream = i.engine.run({
        prompt: i.prompt,
        ...i.policy,
        cwd: i.cwd,
        // The account's claude.ai connectors (Drive, Atlassian, ...) are not Argos's to hand
        // to this run. They attach by themselves when they connect before the run starts,
        // which is some of the time; told not to here, and by strictMcpConfig below. The
        // check at init stays as the backstop for whichever way one still gets in.
        env: { ...i.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
        abortController: abort,
        permissionMode: 'bypassPermissions',
        persistSession: false,
        strictMcpConfig: true,
        // The answer streams to the view as it is written, not in one piece at the end of
        // the turn. Thinking is not streamed on: the run ignores thinking deltas.
        includePartialMessages: true,
        // An empty set when there are no lookups: strict then means no server at all.
        ...(i.mcpServers ? { mcpServers: i.mcpServers } : {})
      })
      for await (const message of stream) {
        if (abort.signal.aborted) break
        if (message.type === 'init') {
          // The run has permissions bypassed, so what it may do is exactly the tools it
          // holds. Anything but Argos's own lookups, and it is stopped before it can take
          // a turn: this is what makes "it cannot act" true, whatever the prompt says.
          const found = foreignTools(message.tools, i.allowedToolIds)
          if (found.length) {
            foreign = found
            abort.abort('foreign-tools')
            break
          }
        } else if (message.type === 'tool-use') {
          // A proposal is not a lookup: what was said around it stays the answer, and the
          // view is not told anything is being looked up. It is only recorded.
          const proposal = proposalToolNameOf(message.name)
          if (proposal) {
            lookups.push(proposal)
            continue
          }
          // Whatever it said before looking something up is not the answer: start over,
          // and let the caller say what is being looked up.
          text = ''
          const tool = toolNameOf(message.name)
          lookups.push(tool ?? message.name)
          i.onLookup(tool)
        } else if (message.type === 'text-delta') {
          if (firstDeltaMs === undefined) firstDeltaMs = Date.now() - started
          text += message.text
          i.onDelta(message.text)
        } else if (message.type === 'result') {
          costUsd = message.costUsd
          if (message.isError) {
            error = message.errorText || 'model error'
            if (message.errorCode) errorCode = message.errorCode
          }
        } else if (message.type === 'error') {
          error = message.message
        }
      }
    } catch (err: unknown) {
      error = err instanceof Error ? err.message : String(err)
    }
    return { text, costUsd, error, ...(errorCode ? { errorCode } : {}), lookups, firstDeltaMs }
  })()

  const out = await Promise.race([run, aborted])
  // Stopped for its tools: an error, not a stop the user asked for.
  if (foreign) return { text: '', costUsd: 0, error: FOREIGN_TOOLS_ERROR, foreign, lookups, firstDeltaMs, aborted: true }
  if (!out || abort.signal.aborted) return { text: out?.text ?? '', costUsd: out?.costUsd ?? 0, lookups, firstDeltaMs, aborted: true }
  return out
}
