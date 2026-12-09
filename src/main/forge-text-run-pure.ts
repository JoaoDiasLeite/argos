/**
 * On what, and whether, a Planner task that hands a model text written on a forge may run.
 *
 * The sprint backfill reads issues and merge or pull requests, and the standup reads the
 * sprint board, whose items come from that backfill: text an outside contributor or a
 * client wrote. Whatever that text asks for, such a run holds only the read tools it needs
 * (the forge's read tools for the backfill, none for the standup), on every provider and
 * wherever it runs. Where that cannot be held, it does not run.
 *
 * - Claude Code, local: held by the SDK options (sprint-backfill-run-pure.ts, ai-policy.ts):
 *   no built-in tool, no settings file, only the servers passed in, only the tools named.
 * - Claude Code, in a WSL distro: held by the same flags on the distro's own CLI
 *   (wsl-oneshot-pure.ts), but only when that CLI lists every one of them in its help
 *   (claudeHelpConfinesRun). One that does not is refused, never run without them.
 * - Codex and Antigravity: as this app drives them, neither CLI offers a way to hold a run
 *   to named tools and to the servers it is handed, which is what the guarantee needs. So
 *   the task runs on Claude Code instead when it is switched on, and says so; otherwise it
 *   is refused.
 */
import type { ProviderId } from '../shared/providers'

export type RunPlace = 'local' | 'wsl'

export interface ForgeTextRunInput {
  /** The model the run was asked for (the request's, or the app's default). */
  model: string
  /** Its provider. */
  provider: ProviderId
  /** The account picked for that provider, if any. */
  accountId?: string
  place: RunPlace
  /** Claude Code is switched on in the app. */
  claudeEnabled: boolean
  /** WSL only: the distro's `claude --help` lists every flag a confined run needs. */
  wslCliConfines?: boolean
  /** The Claude model a run moved to Claude Code is asked for. */
  claudeModel: string
}

export type ForgeTextRunDecision =
  | {
      run: true
      model: string
      /** The account to run with: the one asked for, or none (Claude Code's default) when
       *  the run moved to Claude Code, since the one asked for belongs to another provider. */
      accountId?: string
      /** Set when the run moved to Claude Code from this provider. */
      movedFrom?: Exclude<ProviderId, 'claude'>
    }
  | {
      run: false
      /** `no-claude`: the provider cannot be held to reading and Claude Code is off.
       *  `wsl-cli`: the distro's Claude Code does not take the flags that confine it. */
      reason: 'no-claude' | 'wsl-cli'
      provider: ProviderId
    }

export function decideForgeTextRun(input: ForgeTextRunInput): ForgeTextRunDecision {
  const onClaude = input.provider === 'claude'
  if (!onClaude && !input.claudeEnabled) return { run: false, reason: 'no-claude', provider: input.provider }
  // A WSL run is always the distro's Claude Code, whatever was asked for, and only with
  // a CLI that confines it.
  if (input.place === 'wsl' && input.wslCliConfines !== true) return { run: false, reason: 'wsl-cli', provider: input.provider }
  if (onClaude) return { run: true, model: input.model, accountId: input.accountId }
  return { run: true, model: input.claudeModel, movedFrom: input.provider as Exclude<ProviderId, 'claude'> }
}

/** How the app names a provider to the user. */
export function providerDisplayName(provider: ProviderId): string {
  return provider === 'codex' ? 'Codex' : provider === 'gemini' ? 'Antigravity' : 'Claude Code'
}

/**
 * Does this `claude --help` list every flag a confined WSL backfill passes? Each is read
 * from its option's own line, as claudeHelpHasToolsFlag does, and `dontAsk` from the
 * permission mode's choices. A CLI missing any of them is not given the run.
 */
export function claudeHelpConfinesRun(help: string): boolean {
  const options = [
    /^[ \t]*--tools[ \t]+</m,
    /^[ \t]*--allowedTools\b/m,
    /^[ \t]*--mcp-config[ \t]+</m,
    /^[ \t]*--strict-mcp-config\b/m,
    /^[ \t]*--setting-sources[ \t]+</m,
    /^[ \t]*--permission-mode[ \t]+</m
  ]
  return options.every((re) => re.test(help)) && /"dontAsk"/.test(help)
}
