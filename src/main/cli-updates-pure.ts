/**
 * Keeping the agent CLIs current: which commands bring each one up to date, and how the
 * answer of a run is read. No electron and no child processes here, so it can be tested;
 * cli-updates.ts runs these lines on the machine and in each WSL distro.
 *
 * Every line below is a constant. Nothing a user typed, no path and no account name is
 * ever put into one, so they are safe to hand to a shell.
 *
 * - Claude Code updates itself: `claude update` works for the native installer and for
 *   an npm install alike.
 * - Codex and the Gemini CLI have no such command. They are reinstalled with npm, and only
 *   when npm is how they got there (`npm ls -g` lists the package); one installed another
 *   way (Homebrew, a downloaded binary) is left alone and reported as skipped.
 * - The `gemini` provider is two tools: Antigravity's `agy`, which a chat runs and which
 *   updates itself with `agy update`, and the Gemini CLI that background tasks use. `agy`
 *   also updates on its own while it runs, and answers "update already in progress" when
 *   asked meanwhile; that is its updater at work, not a failure.
 */
import type { ProviderId } from '../shared/providers'

export interface CliUpdateSpec {
  bin: string
  /** A command of the CLI's own that updates it in place. */
  selfUpdate?: string
  /** The npm package a global install of it comes from. */
  npmPackage?: string
}

/** The tools that can be updated. `agy` and `gemini` both belong to the gemini provider. */
export type UpdatableCli = 'claude' | 'codex' | 'agy' | 'gemini'

export const CLI_UPDATE_SPECS: Record<UpdatableCli, CliUpdateSpec> = {
  claude: { bin: 'claude', selfUpdate: 'claude update' },
  codex: { bin: 'codex', npmPackage: '@openai/codex' },
  agy: { bin: 'agy', selfUpdate: 'agy update' },
  gemini: { bin: 'gemini', npmPackage: '@google/gemini-cli' }
}

const PROVIDER_CLIS: Record<ProviderId, UpdatableCli[]> = {
  claude: ['claude'],
  codex: ['codex'],
  gemini: ['agy', 'gemini']
}

/** The tools behind the providers that are switched on, in provider order. */
export function clisFor(providers: readonly ProviderId[]): UpdatableCli[] {
  return providers.flatMap((p) => PROVIDER_CLIS[p])
}

export type CliUpdateStatus =
  /** A newer version was installed. */
  | 'updated'
  /** Already the newest. */
  | 'current'
  /** The CLI is not installed in this environment. */
  | 'missing'
  /** Installed some way this cannot update (not through npm). */
  | 'skipped'
  | 'failed'
  /** A terminal is running it in this environment, so it was left for the next run. */
  | 'busy'

export interface CliUpdateResult {
  /** 'local' for this machine, or a WSL distro's name. */
  env: string
  cli: UpdatableCli
  status: CliUpdateStatus
  /** The version before and after, where one could be read. */
  from?: string
  to?: string
  /** Why it failed: the last line the command printed. */
  detail?: string
}

/** What a command line gave back. `ok` is a zero exit. */
export interface RunOutput {
  ok: boolean
  output: string
}

/** Runs one command line in an environment. */
export type Runner = (line: string, timeoutMs: number) => Promise<RunOutput>

const VERSION_TIMEOUT_MS = 30_000
const UPDATE_TIMEOUT_MS = 5 * 60_000

/** The first thing in `output` that looks like a version: `2.1.4`, `0.51.0-beta.2`. */
export function parseVersion(output: string): string | undefined {
  return output.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0]
}

/** The last line with anything on it, cut to a length a settings row can show. */
export function lastLine(output: string): string | undefined {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1]
  return last ? last.slice(0, 200) : undefined
}

/** `<bin> --version`, or undefined when the CLI is not there or will not start. */
async function readVersion(run: Runner, bin: string): Promise<string | undefined> {
  const r = await run(`${bin} --version`, VERSION_TIMEOUT_MS)
  return r.ok ? parseVersion(r.output) : undefined
}

/** Brings one CLI up to date in one environment and says what happened. */
export async function updateCli(run: Runner, env: string, cli: UpdatableCli): Promise<CliUpdateResult> {
  const spec = CLI_UPDATE_SPECS[cli]
  const from = await readVersion(run, spec.bin)
  if (!from) return { env, cli, status: 'missing' }

  let update: RunOutput
  if (spec.selfUpdate) {
    update = await run(spec.selfUpdate, UPDATE_TIMEOUT_MS)
  } else if (spec.npmPackage) {
    const listed = await run(`npm ls -g --depth=0 ${spec.npmPackage}`, VERSION_TIMEOUT_MS)
    if (!listed.ok) return { env, cli, status: 'skipped', from }
    update = await run(`npm install -g ${spec.npmPackage}@latest`, UPDATE_TIMEOUT_MS)
  } else {
    return { env, cli, status: 'skipped', from }
  }
  if (!update.ok) {
    // The CLI's own background updater holds the lock: it is being taken care of.
    if (/already in progress/i.test(update.output)) return { env, cli, status: 'current', from, to: from }
    return { env, cli, status: 'failed', from, detail: lastLine(update.output) }
  }

  const to = (await readVersion(run, spec.bin)) ?? from
  return { env, cli, status: to === from ? 'current' : 'updated', from, to }
}

/** A provider with a live terminal in an environment ('local' or a WSL distro's name). */
export interface LiveTerminal {
  env: string
  provider: ProviderId
}

/**
 * Whether a live terminal may be running `cli` in `env`. A gemini terminal runs `agy`, but
 * counts for the Gemini CLI too: the two belong to one provider, and holding both back is
 * cheaper than guessing which one a terminal started.
 */
export function cliBusy(live: readonly LiveTerminal[], env: string, cli: UpdatableCli): boolean {
  return live.some((t) => t.env === env && PROVIDER_CLIS[t.provider].includes(cli))
}

/**
 * Every CLI in `clis`, one after another: two npm installs at once fight over its cache.
 * `isBusy` is asked right before each CLI rather than once up front, because a run can
 * take minutes and a terminal may open or close meanwhile. A busy CLI is not touched at
 * all; the next run picks it up.
 */
export async function updateEnv(
  run: Runner,
  env: string,
  clis: readonly UpdatableCli[],
  isBusy: (cli: UpdatableCli) => boolean = () => false
): Promise<CliUpdateResult[]> {
  const out: CliUpdateResult[] = []
  for (const cli of clis) {
    try {
      out.push(isBusy(cli) ? { env, cli, status: 'busy' } : await updateCli(run, env, cli))
    } catch (e) {
      out.push({ env, cli, status: 'failed', detail: e instanceof Error ? e.message : String(e) })
    }
  }
  return out
}

const CLI_LABELS: Record<UpdatableCli, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  gemini: 'Gemini CLI'
}

/** A message for the main process to translate: the key without the `main.` prefix, and its params. */
export interface CliFailureNotice {
  key: 'cliUpdates.failed.single' | 'cliUpdates.failed.singleLocal' | 'cliUpdates.failed.many'
  params: Record<string, string | number>
}

/**
 * What to tell the user after a launch-time run, or null when nothing failed. Only 'failed'
 * counts: a skipped, missing or current CLI needs nothing from them. One failure is named;
 * several are counted, since a toast has no room for a list (Settings has the rows).
 * 'local' gets its own key so "this machine" is a translated phrase, not a param.
 */
export function cliFailureNotice(results: readonly CliUpdateResult[]): CliFailureNotice | null {
  const failed = results.filter((r) => r.status === 'failed')
  if (failed.length === 0) return null
  if (failed.length > 1) return { key: 'cliUpdates.failed.many', params: { count: failed.length } }
  const { cli, env } = failed[0]
  if (env === 'local') return { key: 'cliUpdates.failed.singleLocal', params: { cli: CLI_LABELS[cli] } }
  return { key: 'cliUpdates.failed.single', params: { cli: CLI_LABELS[cli], env } }
}
