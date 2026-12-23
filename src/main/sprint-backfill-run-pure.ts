/**
 * How a sprint backfill run is confined, how long any headless model call may take, and
 * how the user stops one.
 *
 * Backfill hands a model text that third parties wrote (an outside contributor's issue, a
 * client's ticket), so whatever that text asks for, the run can only read the forge: one
 * MCP server attached, its read tools approved by name, every other tool denied without a
 * prompt, no settings file loaded and the user's home as the working folder, so neither
 * the project's `.claude` nor its CLAUDE.md comes along.
 */
import type { ResolvedPolicy } from './ai-policy'
import type { Forge } from './forge-pure'
import type { EngineRequest } from './providers/types'

/** A backfill loops over the forge's tools for a while; the WSL run has the same bound. */
export const BACKFILL_TIMEOUT_MS = 180_000
/** A planner draft can be long, and may carry an image. */
export const PLANNER_ASSIST_TIMEOUT_MS = 180_000
/** A standup is three short fields. */
export const STANDUP_TIMEOUT_MS = 120_000

/**
 * The read tools backfill may call, per forge. A forge's MCP servers come in several
 * implementations (GitLab's own and the community ones; GitHub's own and the older
 * reference one) that do not agree on names, so the list is the union of their
 * list/get/search tools for issues, merge or pull requests and projects, as known when
 * this was written. `wm-git-mcp`'s names (`read_issue`, `view_merge_request`) are the ones
 * its server lists; the others were not checked against a running server. A name a
 * server does not have approves nothing; a tool not listed here is denied, so a server
 * whose read tools are named otherwise returns nothing until they are added here.
 */
export const FORGE_READ_TOOLS: Record<Forge, readonly string[]> = {
  gitlab: [
    'list_projects',
    'get_project',
    'search_repositories',
    'list_group_projects',
    'list_issues',
    'my_issues',
    'get_issue',
    'read_issue',
    'list_merge_requests',
    'get_merge_request',
    'view_merge_request',
    'gitlab_search'
  ],
  github: [
    'get_me',
    'search_repositories',
    'list_issues',
    'get_issue',
    'issue_read',
    'search_issues',
    'list_pull_requests',
    'get_pull_request',
    'pull_request_read',
    'search_pull_requests'
  ]
}

/** The prefix Claude Code gives a server's tools. Characters outside [A-Za-z0-9_-] in the
 *  server's name are taken to become `_` (not checked against the CLI; the usual names,
 *  `gitlab`, `wm-git-mcp`, have none). */
function mcpToolPrefix(serverName: string): string {
  return `mcp__${serverName.replace(/[^A-Za-z0-9_-]/g, '_')}__`
}

/** The full tool names approved for a backfill against that server. */
export function forgeReadToolNames(serverName: string, forge: Forge): string[] {
  const prefix = mcpToolPrefix(serverName)
  return FORGE_READ_TOOLS[forge].map((tool) => prefix + tool)
}

/**
 * The forge server's config as the run attaches it: the project's own entry in
 * ~/.claude.json when it has one by that name (it overrides the global one, as before),
 * otherwise the config the server was picked with. Null when neither is an object, and the
 * caller then refuses rather than run with no forge.
 */
export function forgeServerConfig(
  serverName: string,
  pickedConfig: unknown,
  projectServers: Record<string, unknown>
): Record<string, unknown> | null {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const own = projectServers[serverName]
  if (isObject(own)) return own
  return isObject(pickedConfig) ? pickedConfig : null
}

/**
 * Everything of a local backfill run but the prompt, env and abort controller. `policy` is
 * `mcp-ask`, resolved with `forgeReadToolNames` for the same server.
 *
 * `dontAsk` rather than `bypassPermissions`: it runs the approved tools without a prompt
 * and denies every other one, where bypass would run any tool the attached server offers,
 * its write tools included. `default` would also do, but only because a headless run has
 * nobody to ask; `dontAsk` says the deny is meant.
 */
export function backfillRunRequest(input: {
  policy: ResolvedPolicy
  serverName: string
  serverConfig: Record<string, unknown>
  home: string
}): Omit<EngineRequest, 'prompt' | 'env' | 'abortController'> {
  return {
    ...input.policy,
    cwd: input.home,
    permissionMode: 'dontAsk',
    mcpServers: { [input.serverName]: input.serverConfig }
  }
}

/**
 * A git remote as the prompt may quote it: any `user:token@` in an https remote is taken
 * out, so a credential stored in the remote never reaches the model.
 */
export function remoteForPrompt(remote?: string | null): string {
  const r = (remote ?? '').trim()
  if (!r) return ''
  return r.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')
}

/** The abort reason of a run stopped at its bound, and of one the user stopped. */
export const TIMEOUT_REASON = 'timeout'
export const CANCEL_REASON = 'cancelled'

/** How a headless run ended: with its answer, at its bound, or stopped by the user. */
export type HeadlessOutcome<T> = { status: 'done'; value: T } | { status: 'timed-out' } | { status: 'cancelled' }

/** A run whose controller was aborted ended at its bound only when the bound aborted it;
 *  any other abort is the user's. */
function abortedOutcome(signal: AbortSignal): { status: 'timed-out' } | { status: 'cancelled' } {
  return signal.reason === TIMEOUT_REASON ? { status: 'timed-out' } : { status: 'cancelled' }
}

/**
 * Wait for `work`, but no longer than `ms` and no longer than the controller stays
 * unaborted: past the bound the controller is aborted (which stops the engine's child
 * process). Whichever comes first decides the outcome, so an answer that arrived before a
 * cancel is still the answer, and work that ends because it was stopped reads as stopped.
 * An engine that ignores the abort cannot hold the caller either. Shaped like the ops "?"
 * explanation's race.
 */
export async function withTimeout<T>(work: Promise<T>, abort: AbortController, ms: number): Promise<HeadlessOutcome<T>> {
  // Lost to the bound or a cancel, its later rejection is nobody's to handle.
  work.catch(() => {})
  if (abort.signal.aborted) return abortedOutcome(abort.signal)
  const timer = setTimeout(() => abort.abort(TIMEOUT_REASON), ms)
  const aborted = new Promise<{ status: 'timed-out' } | { status: 'cancelled' }>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve(abortedOutcome(abort.signal)), { once: true })
  })
  try {
    return await Promise.race([work.then((value) => ({ status: 'done' as const, value })), aborted])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The headless runs in flight that the user may stop, by the id the window gave each. A
 * run is registered before its handler first waits on anything, so a cancel sent right
 * after the request (IPC keeps a window's messages in order) always finds it, even while
 * the run is still looking for its forge server or reading git. A cancel names one run:
 * it never reaches another, of the same kind or not, and one for a run already over does
 * nothing.
 */
export class HeadlessRuns {
  private readonly runs = new Map<string, AbortController>()

  /** A controller for a new run, kept under `runId` when there is one; `end` forgets it. */
  start(runId?: string): { abort: AbortController; end: () => void } {
    const abort = new AbortController()
    if (!runId) return { abort, end: () => {} }
    this.runs.set(runId, abort)
    return {
      abort,
      end: () => {
        if (this.runs.get(runId) === abort) this.runs.delete(runId)
      }
    }
  }

  /**
   * Run `work` as the run `runId`: registered before `work` is even called, so before it
   * first awaits anything, and forgotten once it answers or throws.
   */
  async run<R>(runId: string | undefined, work: (abort: AbortController) => Promise<R>): Promise<R> {
    const { abort, end } = this.start(runId)
    try {
      return await work(abort)
    } finally {
      end()
    }
  }

  /** Stop the run under `runId`. False when there is none (unknown, or already over). */
  cancel(runId: string): boolean {
    const abort = this.runs.get(runId)
    if (!abort) return false
    this.runs.delete(runId)
    abort.abort(CANCEL_REASON)
    return true
  }

  /** How many runs are in flight (for tests). */
  get size(): number {
    return this.runs.size
  }
}
