/**
 * Runs the agent CLI updates (cli-updates-pure.ts) on this machine and in each WSL distro
 * Argos already reads chats from, in the background.
 *
 * One install of a CLI serves every account in its environment (accounts differ by config
 * folder, not by binary), so updating per environment covers them all. SSH hosts are left
 * out on purpose: installing software on a server is an intervention, and those go through
 * a runbook, not a background task.
 */
import { spawn } from 'child_process'
import { systemExe } from './local-exe'
import { getConfig, isProviderEnabled } from './config'
import { getWslClaudeRoots, getWslCodexHomes } from './wsl'
import { PROVIDER_IDS } from '../shared/providers'
import { liveTerminalEnvs } from './terminal'
import { clisFor, cliBusy, cliVersions, updateEnv, type CliUpdateResult, type Runner, type UpdatableCli } from './cli-updates-pure'

export interface CliUpdatesState {
  /** Whether updates run on their own when Argos opens. */
  auto: boolean
  running: boolean
  /** When the last run ended, or null before the first. */
  at: number | null
  results: CliUpdateResult[]
}

let running: Promise<CliUpdatesState> | null = null
let at: number | null = null
let results: CliUpdateResult[] = []

export function cliUpdatesState(): CliUpdatesState {
  return { auto: getConfig().updateClis === true, running: running !== null, at, results }
}

/** Runs `command args` and gathers what it printed; never rejects. */
function capture(command: string, args: string[], timeoutMs: number): ReturnType<Runner> {
  return new Promise((resolve) => {
    let output = ''
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok, output })
    }
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => {
      // On Windows the child is cmd.exe or wsl.exe and killing it leaves the npm under it
      // running, into the next CLI's install. taskkill takes the whole tree.
      if (process.platform === 'win32' && child.pid) {
        spawn(systemExe('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      } else {
        child.kill()
      }
      output += '\ntimed out'
      finish(false)
    }, timeoutMs)
    child.stdout?.on('data', (d: Buffer) => (output += d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => (output += d.toString('utf8')))
    child.on('error', (e) => {
      output += `\n${e.message}`
      finish(false)
    })
    child.on('close', (code) => finish(code === 0))
  })
}

// Through a shell, because on Windows npm and an npm-installed CLI are `.cmd` shims that
// only cmd.exe can launch. The lines are constants (see cli-updates-pure.ts).
const localRunner: Runner = (line, timeoutMs) =>
  process.platform === 'win32'
    ? capture(systemExe('cmd.exe'), ['/d', '/s', '/c', line], timeoutMs)
    : capture('/bin/sh', ['-c', line], timeoutMs)

// A login, interactive bash, the same as every other command Argos runs in a distro: nvm
// and the like put node, npm and the CLIs on PATH from the shell's startup files.
const wslRunner =
  (distro: string): Runner =>
  (line, timeoutMs) =>
    capture(systemExe('wsl.exe'), ['-d', distro, '--', 'bash', '-lic', line], timeoutMs)

/** The distros Argos reads Claude Code or Codex chats from; hidden ones are not among them. */
async function wslDistros(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const [claude, codex] = await Promise.all([getWslClaudeRoots().catch(() => []), getWslCodexHomes().catch(() => [])])
  return [...new Set([...claude.map((r) => r.distro), ...codex.map((h) => h.distro)])]
}

// A CLI a chat terminal is running (or starting, as restored panes do at launch) is left
// for the next run: its files should not be replaced under it. Read afresh for each CLI.
const busyIn =
  (env: string) =>
  (cli: UpdatableCli): boolean =>
    cliBusy(liveTerminalEnvs(), env, cli)

/** The versions on this machine of the CLIs that are switched on. Installs nothing. */
export function localCliVersions(): ReturnType<typeof cliVersions> {
  return cliVersions(localRunner, clisFor(PROVIDER_IDS.filter(isProviderEnabled)))
}

/** The run in flight, when there is one, and otherwise things as they stand. Starts nothing. */
export function awaitCliUpdates(): Promise<CliUpdatesState> {
  return running ?? Promise.resolve(cliUpdatesState())
}

/**
 * Updates the CLIs that are switched on, in every environment at once. A second call while
 * one is in flight joins it rather than starting two installs of the same package.
 */
export function runCliUpdates(): Promise<CliUpdatesState> {
  if (running) return running
  const clis = clisFor(PROVIDER_IDS.filter(isProviderEnabled))
  running = (async () => {
    try {
      const distros = await wslDistros()
      const perEnv = await Promise.all([
        updateEnv(localRunner, 'local', clis, busyIn('local')),
        ...distros.map((d) => updateEnv(wslRunner(d), d, clis, busyIn(d)))
      ])
      results = perEnv.flat()
    } catch (e) {
      console.warn('[argos] agent CLI update failed:', e)
    } finally {
      at = Date.now()
      running = null
    }
    return cliUpdatesState()
  })()
  return running
}
