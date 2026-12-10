import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import {
  appendPathDirs,
  darwinFallbackDirs,
  parseEnvDump,
  shellEnvInvocation,
  shellEnvUpdates
} from './shell-env-pure'

/**
 * macOS: give this process the PATH the user's own Terminal has. An app started from
 * Finder or the Dock inherits launchd's minimal PATH, so a bare `codex`, `gemini`, `agy`,
 * an npm-installed `claude` (whose shebang needs `node`) and MCP servers run through
 * `npx` are all "command not found". Linux has extendLinuxPath (linux-desktop.ts) for
 * the same problem, and extendLinuxEnv below for what only the user's rc files set up;
 * Windows needs neither.
 */

const SHELL_TIMEOUT_MS = 4000

/** Sync half: the usual install dirs that exist, appended. Cheap, safe to call first. */
export function extendDarwinPathStatic(): void {
  if (process.platform !== 'darwin') return
  try {
    const dirs = darwinFallbackDirs(os.homedir()).filter((d) => {
      try {
        return fs.statSync(d).isDirectory()
      } catch {
        return false
      }
    })
    process.env.PATH = appendPathDirs(process.env.PATH, dirs)
  } catch {
    /* never fail startup over PATH */
  }
}

/** Run the login shell once and return its stdout, or '' on any failure or timeout. */
function readLoginShellOutput(): Promise<string> {
  return new Promise((resolve) => {
    const invocation = shellEnvInvocation(process.platform, process.env.SHELL)
    if (!invocation) {
      resolve('')
      return
    }
    // Linux: in a session of its own, with no controlling terminal, so an interactive
    // shell cannot take over the terminal Argos was started from (it would stop Argos's
    // own shell job). macOS keeps the spawn it always had.
    const detached = process.platform === 'linux'
    let out = ''
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(out)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(invocation.shell, invocation.args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        // Keep oh-my-zsh and friends from updating or attaching tmux on this throwaway run.
        env: { ...process.env, DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTART: 'false' },
        detached
      })
    } catch {
      resolve('')
      return
    }
    const timer = setTimeout(() => {
      try {
        // Detached, the shell leads its own process group: take whatever its rc started too.
        if (detached && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      out = ''
      finish()
    }, SHELL_TIMEOUT_MS)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      // An rc file that floods stdout should not grow this without bound.
      if (out.length < 4 * 1024 * 1024) out += chunk
    })
    child.on('error', () => {
      out = ''
      finish()
    })
    child.on('close', finish)
  })
}

let darwinEnvPromise: Promise<void> | null = null

/**
 * Async half: read the login shell's environment once (`$SHELL -ilc`, 4 s cap) and
 * merge its PATH (missing dirs in front) and SSH_AUTH_SOCK (only when unset) into
 * process.env. Memoised, never rejects, a no-op off macOS. Also applies the static
 * fallback dirs, so a failed or slow shell still leaves Homebrew and ~/.local/bin on PATH.
 */
export function extendDarwinEnv(): Promise<void> {
  if (process.platform !== 'darwin') return Promise.resolve()
  if (darwinEnvPromise) return darwinEnvPromise
  darwinEnvPromise = (async () => {
    try {
      const env = parseEnvDump(await readLoginShellOutput())
      if (env) Object.assign(process.env, shellEnvUpdates(process.env, env))
    } catch {
      /* keep launchd's env */
    }
    extendDarwinPathStatic()
  })()
  return darwinEnvPromise
}

let linuxEnvPromise: Promise<void> | null = null

/**
 * Linux twin of extendDarwinEnv: a desktop launcher, an autostart entry or an AppImage
 * hands Argos the session's PATH, without what ~/.bashrc or ~/.zshrc add (nvm, fnm,
 * volta, asdf). Read once from the user's bash, zsh or fish (see shellEnvInvocation;
 * any other shell is left alone), same 4 s cap, PATH merged, never replaced, so the
 * static dirs of extendLinuxPath stay. Memoised, never rejects, a no-op off Linux.
 */
export function extendLinuxEnv(): Promise<void> {
  if (process.platform !== 'linux') return Promise.resolve()
  if (linuxEnvPromise) return linuxEnvPromise
  linuxEnvPromise = (async () => {
    try {
      const env = parseEnvDump(await readLoginShellOutput())
      if (env) Object.assign(process.env, shellEnvUpdates(process.env, env))
    } catch {
      /* keep the session's env */
    }
  })()
  return linuxEnvPromise
}
