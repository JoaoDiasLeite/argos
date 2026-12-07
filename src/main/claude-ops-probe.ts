/**
 * Whether the Claude Code an ops terminal is about to launch takes `--tools`, the
 * allowlist an ops launch depends on (claudeOpsFlags). Asked of the CLI itself through
 * `claude --help`, not inferred from a version number.
 *
 * Only a yes is remembered, per binary and its modified time: a CLI that said no is asked
 * again at the next ops launch, so updating Claude Code is enough to get past the refusal
 * without restarting Argos.
 */
import { systemExe } from './local-exe'
import { spawn } from 'child_process'
import * as fs from 'fs'
import { claudeHelpHasToolsFlag } from './terminal-ops-pure'

const HELP_TIMEOUT_MS = 15_000

/** Runs `$CLAUDE_BIN --help` with `env` and gives back what it printed, or null. */
export type HelpRunner = (env: Record<string, string>) => Promise<string | null>

/**
 * Through the same shell family the terminal launches it with, reading the binary from
 * CLAUDE_BIN so no path is ever spliced into a command line: cmd.exe on Windows (npm's
 * claude.cmd shim needs one; `/s` and the outer quotes keep the inner ones), and on macOS
 * a login shell, where Homebrew's PATH comes from.
 */
const runHelp: HelpRunner = (env) =>
  new Promise((resolve) => {
    const win = process.platform === 'win32'
    const child = win
      ? spawn(systemExe('cmd.exe'), ['/d', '/s', '/c', '""%CLAUDE_BIN%" --help"'], { env, windowsHide: true, windowsVerbatimArguments: true })
      : spawn(process.env.SHELL || '/bin/sh', [...(process.platform === 'darwin' ? ['-l'] : []), '-c', '"$CLAUDE_BIN" --help'], { env })
    let out = ''
    let done = false
    const finish = (v: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      // Killing cmd.exe would leave the claude under it running; taskkill takes the tree.
      if (win && child.pid) spawn(systemExe('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {})
      else child.kill()
      finish(null)
    }, HELP_TIMEOUT_MS)
    child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.on('error', () => finish(null))
    child.on('close', () => finish(out))
  })

const supported = new Set<string>()

/** The binary and, when it is a file, its modified time: an update changes the key. */
function cacheKey(bin: string): string {
  try {
    return `${bin}|${fs.statSync(bin).mtimeMs}`
  } catch {
    return bin // a bare name found on PATH
  }
}

/**
 * True when the CLI at `bin` lists `--tools` in its help. False when it does not, and
 * also when it cannot be asked (missing, broken, timed out): an ops launch is refused
 * rather than started on a CLI nobody could check.
 */
export async function claudeSupportsOpsTools(bin: string, env: Record<string, string>, run: HelpRunner = runHelp): Promise<boolean> {
  const key = cacheKey(bin)
  if (supported.has(key)) return true
  const help = await run({ ...env, CLAUDE_BIN: bin }).catch(() => null)
  if (!help || !claudeHelpHasToolsFlag(help)) return false
  supported.add(key)
  return true
}

/** Tests only. */
export function _resetClaudeOpsProbe(): void {
  supported.clear()
}
