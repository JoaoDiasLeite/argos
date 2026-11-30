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
 * - So does Codex, with `codex update`, whichever way it was installed (the Windows
 *   installer, the standalone binary in ~/.local/bin, npm). An older Codex without that
 *   command falls back to npm, when npm is how it got there.
 * - The Gemini CLI has no such command. It is reinstalled with npm, and only when npm is
 *   how it got there (`npm ls -g` lists the package); one installed another way is left
 *   alone and reported as skipped.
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
  /** The npm package a global install of it comes from; for a CLI with a `selfUpdate`, the
      way back when that command fails (a version from before it existed). */
  npmPackage?: string
  /** Its own update is built to run under a live session of it (Claude Code and agy update
      in the background of one), so a terminal running it does not hold the update back. */
  updatesWhileRunning?: true
}

/** The tools that can be updated. `agy` and `gemini` both belong to the gemini provider. */
export type UpdatableCli = 'claude' | 'codex' | 'agy' | 'gemini'

export const CLI_UPDATE_SPECS: Record<UpdatableCli, CliUpdateSpec> = {
  claude: { bin: 'claude', selfUpdate: 'claude update', updatesWhileRunning: true },
  // `codex update` replaces the binary, which a running codex.exe holds locked on Windows,
  // so a live Codex terminal still holds it back.
  codex: { bin: 'codex', selfUpdate: 'codex update', npmPackage: '@openai/codex' },
  agy: { bin: 'agy', selfUpdate: 'agy update', updatesWhileRunning: true },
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

/**
 * The version a command printed: `2.1.4`, `0.51.0-beta.2`. Read from the last line that
 * holds one, not the first. In a WSL distro the command runs in a login, interactive bash,
 * and whatever its startup files print ("Now using node v20.11.1") comes before the
 * command's own answer.
 */
export function parseVersion(output: string): string | undefined {
  const lines = output.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const hit = lines[i].match(/\d+\.\d+\.\d+[\w.-]*/)
    if (hit) return hit[0]
  }
  return undefined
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

/** The CLI's own background updater holds the lock: it is being taken care of. */
const inProgress = (output: string): boolean => /already in progress/i.test(output)

/** Brings one CLI up to date in one environment and says what happened. */
export async function updateCli(run: Runner, env: string, cli: UpdatableCli): Promise<CliUpdateResult> {
  const spec = CLI_UPDATE_SPECS[cli]
  const from = await readVersion(run, spec.bin)
  if (!from) return { env, cli, status: 'missing' }

  let update: RunOutput | undefined
  // When the CLI's own command fails and npm is tried instead, this is what it said: the
  // answer if npm cannot help either.
  let selfFailed: RunOutput | undefined
  if (spec.selfUpdate) {
    const self = await run(spec.selfUpdate, UPDATE_TIMEOUT_MS)
    if (self.ok || inProgress(self.output) || !spec.npmPackage) update = self
    else selfFailed = self
  }
  if (!update && spec.npmPackage) {
    const listed = await run(`npm ls -g --depth=0 ${spec.npmPackage}`, VERSION_TIMEOUT_MS)
    if (!listed.ok) {
      if (selfFailed) return { env, cli, status: 'failed', from, detail: lastLine(selfFailed.output) }
      return { env, cli, status: 'skipped', from }
    }
    // Ask the registry first: reinstalling a package that is already the newest would
    // download and rewrite it at every launch. When the registry cannot be asked, the
    // install is tried anyway and reports for itself.
    const latest = await run(`npm view ${spec.npmPackage} version`, VERSION_TIMEOUT_MS)
    if (latest.ok && parseVersion(latest.output) === from) return { env, cli, status: 'current', from, to: from }
    update = await run(`npm install -g ${spec.npmPackage}@latest`, UPDATE_TIMEOUT_MS)
  }
  if (!update) return { env, cli, status: 'skipped', from }
  if (!update.ok) {
    // The CLI's own background updater holds the lock: it is being taken care of.
    if (inProgress(update.output)) return { env, cli, status: 'current', from, to: from }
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
 * Whether `cli` should be left alone in `env` because a live terminal may be running it. A
 * gemini terminal runs `agy`, but counts for the Gemini CLI too: the two belong to one
 * provider, and holding it back is cheaper than guessing which one a terminal started.
 */
export function cliBusy(live: readonly LiveTerminal[], env: string, cli: UpdatableCli): boolean {
  // Claude Code and agy are built to update while they run (both do it in the background of
  // a live session), and their terminals stay alive for as long as the chat does, so holding
  // them back would mean they are never updated. The others have their files replaced
  // under the running process.
  if (CLI_UPDATE_SPECS[cli].updatesWhileRunning) return false
  // A distro's name is not case-sensitive, and a terminal opened on a share path carries
  // it as typed there.
  const here = env.toLowerCase()
  return live.some((t) => t.env.toLowerCase() === here && PROVIDER_CLIS[t.provider].includes(cli))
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
/** Which failures a run had, as one string: the same failures give the same string. */
export function failureSignature(results: readonly CliUpdateResult[]): string {
  return results
    .filter((r) => r.status === 'failed')
    .map((r) => `${r.env}:${r.cli}`)
    .sort()
    .join(',')
}

export function cliFailureNotice(results: readonly CliUpdateResult[]): CliFailureNotice | null {
  const failed = results.filter((r) => r.status === 'failed')
  if (failed.length === 0) return null
  if (failed.length > 1) return { key: 'cliUpdates.failed.many', params: { count: failed.length } }
  const { cli, env } = failed[0]
  if (env === 'local') return { key: 'cliUpdates.failed.singleLocal', params: { cli: CLI_LABELS[cli] } }
  return { key: 'cliUpdates.failed.single', params: { cli: CLI_LABELS[cli], env } }
}
