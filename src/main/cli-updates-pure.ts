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
 * - Antigravity's own launcher, `agy`, is not updated here: it has no update command we
 *   know to be safe to run unattended. The `gemini` id covers the Gemini CLI that
 *   background tasks use.
 */
import type { ProviderId } from '../shared/providers'

export interface CliUpdateSpec {
  bin: string
  /** A command of the CLI's own that updates it in place. */
  selfUpdate?: string
  /** The npm package a global install of it comes from. */
  npmPackage?: string
}

export const CLI_UPDATE_SPECS: Record<ProviderId, CliUpdateSpec> = {
  claude: { bin: 'claude', selfUpdate: 'claude update' },
  codex: { bin: 'codex', npmPackage: '@openai/codex' },
  gemini: { bin: 'gemini', npmPackage: '@google/gemini-cli' }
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

export interface CliUpdateResult {
  /** 'local' for this machine, or a WSL distro's name. */
  env: string
  cli: ProviderId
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
export async function updateCli(run: Runner, env: string, cli: ProviderId): Promise<CliUpdateResult> {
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
  if (!update.ok) return { env, cli, status: 'failed', from, detail: lastLine(update.output) }

  const to = (await readVersion(run, spec.bin)) ?? from
  return { env, cli, status: to === from ? 'current' : 'updated', from, to }
}

/** Every CLI in `clis`, one after another: two npm installs at once fight over its cache. */
export async function updateEnv(run: Runner, env: string, clis: readonly ProviderId[]): Promise<CliUpdateResult[]> {
  const out: CliUpdateResult[] = []
  for (const cli of clis) {
    try {
      out.push(await updateCli(run, env, cli))
    } catch (e) {
      out.push({ env, cli, status: 'failed', detail: e instanceof Error ? e.message : String(e) })
    }
  }
  return out
}
