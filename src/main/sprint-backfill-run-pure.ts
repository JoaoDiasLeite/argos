/**
 * How a sprint backfill run is confined, and how long any headless model call may take.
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
 * Where a WSL backfill runs. The distro's `claude -p` attaches a server kept under a
 * project's key in its ~/.claude.json only when it runs in that project, so a
 * project-scoped forge server keeps the project folder; any other runs in the distro's
 * $HOME (undefined), where the project's .claude settings are not loaded.
 */
export function wslBackfillCwd(scope: string | undefined, projectCwd: string | undefined): string | undefined {
  return scope === 'project' ? projectCwd : undefined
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

/**
 * Wait for `work`, but no longer than `ms`: past that the controller is aborted (which
 * stops the engine's child process) and the answer is null. An engine that ignores the
 * abort cannot hold the caller either. Shaped like the ops "?" explanation's race.
 */
export async function withTimeout<T>(work: Promise<T>, abort: AbortController, ms: number): Promise<T | null> {
  const timer = setTimeout(() => abort.abort('timeout'), ms)
  const aborted = new Promise<null>((resolve) => {
    if (abort.signal.aborted) resolve(null)
    else abort.signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  // Lost to the timeout, its later rejection is nobody's to handle.
  work.catch(() => {})
  try {
    return await Promise.race([work, aborted])
  } finally {
    clearTimeout(timer)
  }
}
