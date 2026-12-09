import { getConfig, isProviderEnabled, MODELS, providerFor, ProviderId } from './config'

/**
 * Least-privilege policy for every AI/SDK call in the app.
 *
 * Each call site declares a capability *profile* rather than assembling raw SDK
 * options ad-hoc. The profile decides three cost/safety levers centrally:
 *   1. which settings tiers load (user-tier plugin/skill marketplaces are the
 *      big per-turn context tax — headless work never loads them),
 *   2. which tools are reachable. `tools` is the base set of built-in tools the
 *      Claude engine loads at all (`[]` = none); anything not listed is absent
 *      from context, so a bypassPermissions run cannot invoke Bash/Write/Edit.
 *      `allowedTools` only auto-approves — it does NOT restrict, which is why
 *      `tools` must always be set alongside it. MCP tools are not built-ins:
 *      `tools` leaves them alone and `allowedTools` approves them by server or by name.
 *      Codex/Gemini have no per-tool gate; they map this intent to their own
 *      sandbox/approval modes (see providers/codex.ts and providers/gemini.ts), and
 *   3. the model ceiling + turn cap (pure-reasoning utility calls must never
 *      burn Opus/Fable budget, and no headless run may loop unbounded).
 *
 * Strict by default: profiles grant the minimum. Interactive work runs in the
 * terminal, under the CLI's own settings, not through here.
 */

export type AiProfile =
  /** One-shot utility reasoning (standup, planner assist, sprint backfill). */
  | 'headless-reasoning'
  /** Read from one MCP server (sprint backfill's forge) with the tools named in
   *  `mcpToolNames` and nothing else: no built-in tool, no settings file. */
  | 'mcp-ask'
  /** A question to Argos, the assistant: no built-in tool at all, and (when the caller
   *  attaches its in-process lookup server) that server's tools and nothing else. */
  | 'assistant'

export interface ResolvePolicyInput {
  profile: AiProfile
  /**
   * Model the caller/user asked for (payload.model, run.model). Undefined falls
   * back to config.defaultModel. For `headless-reasoning` this is a ceiling, not
   * a guarantee — see clampToSonnet below.
   */
  requestedModel?: string
  /** `assistant`: MCP server names to expose as `mcp__<name>` tools. */
  mcpServerNames?: string[]
  /** `mcp-ask`: the full `mcp__<server>__<tool>` names approved, one by one. A whole
   *  server is never approved, so a write tool it also offers stays denied. */
  mcpToolNames?: string[]
  /**
   * `assistant` only: the tier the user chose for Argos (assistantPrefs.model). Argos
   * answers on Claude: on a Claude default the tier is resolved against that model, and on
   * any other default against Claude's own tiers, while Claude Code is switched on.
   * 'fast': the cheapest Claude model in the catalogue. 'balanced' (and absent): the cheap
   * clamp, as every utility call. 'app': the default model as it is, unclamped, when it is
   * a Claude one; the cheap ceiling otherwise, since there is no Claude model the user
   * picked to spend on.
   */
  assistantTier?: 'fast' | 'balanced' | 'app'
}

export interface ResolvedPolicy {
  model: string
  settingSources: ('user' | 'project' | 'local')[]
  /** Built-in tools the engine loads at all (`[]` disables every built-in). Always
   * present: omitting it would leave the SDK's full default tool set reachable. */
  tools: string[]
  /** Tools auto-approved without a prompt. Present only when the profile pins an
   * explicit allowlist. Does not restrict on its own — see `tools`. */
  allowedTools?: string[]
  /** Present only when the profile caps agentic turns. */
  maxTurns?: number
  /** true: only the servers the caller passes in `mcpServers` attach; the project's,
   * the user's and the claude.ai account's own (Drive, Atlassian, ...) stay out. Claude
   * engine only. The caller also sets `ENABLE_CLAUDEAI_MCP_SERVERS=false` in the run's
   * env, which stops the account's connectors before they try to connect. */
  strictMcpConfig?: true
  /** false: the run leaves no session file among the user's Claude Code conversations.
   * Claude engine only. */
  persistSession?: false
}

/** Per-provider ceiling for utility reasoning — capable, but well below the
 * provider's flagship-tier cost. Claude's is also the model a forge-text task moved to
 * Claude Code runs on (forge-text-run-pure.ts). */
export const CHEAP_CEILING: Record<ProviderId, string> = {
  claude: 'claude-sonnet-5-5',
  codex: 'gpt-5.6-luna',
  gemini: 'gemini-3-flash-preview'
}

// Turn caps. Reasoning calls use no tools, so they cannot exceed one assistant
// turn — the cap is belt-and-suspenders. MCP asks loop over tools,
// so the cap is the real backstop against runaway spend (alongside the timeout).
const REASONING_MAX_TURNS = 2
const MCP_ASK_MAX_TURNS = 15
// The assistant answers from its snapshot or after a lookup or two: a handful of turns,
// so a question cannot turn into a loop over its tools.
const ASSISTANT_MAX_TURNS = 6
/** Coarse model-family tier for ceiling comparisons, scoped per provider (each
 * provider's model-id conventions are unrelated). Higher = more expensive. */
function tierOf(providerId: ProviderId, model: string): number {
  if (providerId === 'claude') {
    if (model.startsWith('claude-haiku')) return 1
    if (model.startsWith('claude-sonnet')) return 2
    if (model.startsWith('claude-opus')) return 3
    if (model.startsWith('claude-fable')) return 4
    return 2 // unknown ids treated as Sonnet-equivalent
  }
  if (providerId === 'codex') {
    if (model.startsWith('gpt-5.4-mini') || model.includes('-luna')) return 1
    if (model.startsWith('gpt-5.4') || model.startsWith('gpt-5.6-terra') || model.startsWith('gpt-6-sol')) return 2
    return 3 // gpt-5.5, gpt-5.6-sol, gpt-6-astra, and anything unrecognized
  }
  // gemini
  if (model.startsWith('gemini-3-flash')) return 1
  return 2 // gemini-3.1-pro-preview and anything unrecognized
}

/**
 * The provider's tier-1 model: the first bundled catalogue entry of that provider that
 * tierOf ranks cheapest (Claude: the haiku entry). The cheap ceiling when the catalogue
 * has none. Read per call, never at load.
 */
export function fastModelFor(providerId: ProviderId): string {
  return MODELS.find((m) => m.provider === providerId && tierOf(providerId, m.id) === 1)?.id ?? CHEAP_CEILING[providerId]
}

/**
 * Resolve the requested model to a concrete id, clamping down to that
 * provider's cheap ceiling. Cheaper requests pass through untouched; pricier
 * ones are demoted.
 */
function clampToCheapTier(providerId: ProviderId, requested: string | undefined, fallback: string): string {
  const base = requested && requested.trim() ? requested.trim() : fallback
  const ceiling = CHEAP_CEILING[providerId]
  return tierOf(providerId, base) > tierOf(providerId, ceiling) ? ceiling : base
}

export function resolvePolicy(input: ResolvePolicyInput): ResolvedPolicy {
  const fallback = getConfig().defaultModel
  const { requestedModel } = input
  const providerId = providerFor(requestedModel ?? fallback)

  switch (input.profile) {
    case 'headless-reasoning':
      return {
        model: clampToCheapTier(providerId, requestedModel, fallback),
        settingSources: [],
        tools: [],
        allowedTools: [],
        maxTurns: REASONING_MAX_TURNS,
        strictMcpConfig: true,
        persistSession: false
      }

    case 'mcp-ask':
      // Sprint backfill reads text written by third parties (issues, merge requests), so
      // the run holds nothing an injected instruction could use: no settings file (a
      // project's `.claude` could carry hooks or env), no built-in tool (Read would reach
      // ~/.ssh), and only the forge's read tools approved by their exact names. Only Claude
      // Code can hold a run to that, so the backfill never runs this on another engine
      // (forge-text-run-pure.ts).
      return {
        model: clampToCheapTier(providerId, requestedModel, fallback),
        settingSources: [],
        tools: [],
        allowedTools: [...(input.mcpToolNames ?? [])],
        maxTurns: MCP_ASK_MAX_TURNS,
        // The caller passes the one server the run may use: the forge's.
        strictMcpConfig: true,
        persistSession: false
      }

    case 'assistant': {
      // Argos runs on Claude whatever the app's default model is: only that engine reports
      // its tools at init, which is what rule 4 checks (docs/ASSISTANT_PLAN.md). A Codex or
      // Antigravity default therefore picks among Claude's tiers, and 'app' has no Claude
      // model to mean, so it is the cheap ceiling. With Claude Code switched off the model
      // stays the default provider's, which the caller refuses.
      const tier = input.assistantTier ?? 'balanced'
      const base = requestedModel && requestedModel.trim() ? requestedModel.trim() : fallback
      const onClaude = providerId !== 'claude' && isProviderEnabled('claude')
      const model = onClaude
        ? tier === 'fast'
          ? fastModelFor('claude')
          : CHEAP_CEILING.claude
        : tier === 'fast'
          ? fastModelFor(providerId)
          : tier === 'app'
            ? base
            : clampToCheapTier(providerId, requestedModel, fallback)
      return {
        model,
        settingSources: [],
        tools: [],
        allowedTools: (input.mcpServerNames ?? []).map((n) => `mcp__${n}`),
        maxTurns: ASSISTANT_MAX_TURNS,
        strictMcpConfig: true,
        persistSession: false
      }
    }
  }
}
