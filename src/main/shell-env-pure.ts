import * as path from 'path'

/**
 * Pure helpers for reading the user's login-shell environment on macOS and Linux, and
 * for the flags a chat terminal's shell is started with. An app started
 * from Finder or the Dock gets launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin),
 * so the CLIs Argos spawns — claude, codex, gemini, agy, node for their shebangs, npx
 * for MCP servers — are not found. shell-env.ts runs the login shell once, and these
 * functions build its command line and read its output. No fs or process access here.
 */

/** Printed around the env dump, so whatever the rc files print is skipped. */
export const ENV_MARKER = '__ARGOS_SHELL_ENV_6d1f0c__'

/**
 * The command handed to `$SHELL -ilc`. Only external programs by absolute path, no
 * shell syntax beyond `;` and single quotes, so it reads the same in zsh, bash and fish.
 */
export function shellEnvCommand(): string {
  return `/usr/bin/printf '%s' '${ENV_MARKER}'; /usr/bin/env -0; /usr/bin/printf '%s' '${ENV_MARKER}'`
}

/**
 * The environment between the first and the last marker of `stdout`, as written by
 * `env -0` (NUL-separated NAME=value). Null when the markers are missing — the shell
 * failed, timed out, or `env -0` is not supported — or nothing parsed.
 */
export function parseEnvDump(stdout: string): Record<string, string> | null {
  const start = stdout.indexOf(ENV_MARKER)
  const end = stdout.lastIndexOf(ENV_MARKER)
  if (start < 0 || end <= start) return null
  const body = stdout.slice(start + ENV_MARKER.length, end)
  const env: Record<string, string> = {}
  let count = 0
  for (const entry of body.split('\0')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const name = entry.slice(0, eq)
    // A name with whitespace or a newline is junk, not an env var.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    env[name] = entry.slice(eq + 1)
    count++
  }
  return count > 0 ? env : null
}

function splitPath(value: string | undefined): string[] {
  return (value || '').split(':').filter(Boolean)
}

/**
 * `current` with the dirs of `shellPath` it lacks put in front, in the shell's order:
 * the login shell's PATH is what the user sees in Terminal, so it wins over launchd's.
 */
export function prependPathDirs(current: string | undefined, shellPath: string | undefined): string {
  const have = splitPath(current)
  const missing: string[] = []
  for (const dir of splitPath(shellPath)) {
    if (!have.includes(dir) && !missing.includes(dir)) missing.push(dir)
  }
  return [...missing, ...have].join(':')
}

/** `current` with any of `extra` it lacks appended — the existing PATH keeps priority. */
export function appendPathDirs(current: string | undefined, extra: string[]): string {
  const dirs = splitPath(current)
  for (const dir of extra) {
    if (dir && !dirs.includes(dir)) dirs.push(dir)
  }
  return dirs.join(':')
}

/**
 * Where CLIs usually live on a Mac when the login shell could not be read: Homebrew on
 * Apple Silicon and on Intel, Claude Code's native installer, and npm's documented
 * global prefix. The caller keeps only the ones that exist.
 */
export function darwinFallbackDirs(home: string): string[] {
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.posix.join(home, '.local', 'bin'),
    path.posix.join(home, '.npm-global', 'bin')
  ]
}

/**
 * The changes to apply to `current` from the login shell's `shellEnv`: PATH gains the
 * shell's missing dirs in front; SSH_AUTH_SOCK is taken only when unset. Nothing else is
 * copied — the app's own env is otherwise launchd's, and that is fine.
 */
export function shellEnvUpdates(
  current: Record<string, string | undefined>,
  shellEnv: Record<string, string>
): Record<string, string> {
  const updates: Record<string, string> = {}
  if (shellEnv.PATH) {
    const merged = prependPathDirs(current.PATH, shellEnv.PATH)
    if (merged !== (current.PATH || '')) updates.PATH = merged
  }
  if (!current.SSH_AUTH_SOCK && shellEnv.SSH_AUTH_SOCK) updates.SSH_AUTH_SOCK = shellEnv.SSH_AUTH_SOCK
  return updates
}

/** The shells whose startup flags Argos knows; anything else is run as it always was. */
export type ShellFamily = 'bash' | 'zsh' | 'fish' | 'other'

/** Which shell `shell` (a path or a bare name, as $SHELL holds) is. */
export function shellFamily(shell: string | undefined): ShellFamily {
  const name = path.posix.basename((shell || '').trim())
  return name === 'bash' || name === 'zsh' || name === 'fish' ? name : 'other'
}

/** The shell a local chat terminal runs: $SHELL, else each platform's default. */
export function unixShell(platform: NodeJS.Platform, envShell: string | undefined): string {
  // macOS has shipped zsh as the default shell since Catalina; bash stays the Linux default.
  return envShell || (platform === 'darwin' ? '/bin/zsh' : 'bash')
}

/**
 * The argv after `shell` that runs `command` (one line, built by Argos) as a chat
 * terminal's own process. The command is always the single argument after `-c`.
 *
 * macOS: a login shell, as Terminal.app starts one: .zprofile is where Homebrew's
 * shellenv (and often node's PATH) lives.
 * Linux, every shell: the plain `-c`. What nvm, fnm, volta and asdf add to PATH reaches
 * the chat through the environment instead (extendLinuxEnv merges it into Argos's own at
 * startup, and the pty inherits it). Not `-i`: an interactive bash or zsh would apply the
 * user's aliases and functions to the bare `codex` or `agy` of the launch line, ops
 * launches included, and run the whole rc (tmux autostart, update prompts) in the chat.
 * Not `-l`: a login bash runs /etc/profile, which on some distros sets PATH from scratch
 * and would drop what Argos merged into it.
 */
export function cliShellArgs(platform: NodeJS.Platform, _shell: string, command: string): string[] {
  if (platform === 'darwin') return ['-l', '-c', command]
  return ['-c', command]
}

/**
 * The shell and argv that print the user's environment for shellEnvCommand, run once
 * at startup with no terminal (stdin closed, stderr dropped), or null to skip the read.
 *
 * macOS: $SHELL when it is an absolute path, else zsh, with `-ilc`, as before.
 * Linux: only an absolute $SHELL that is bash, zsh or fish. Login and interactive, so
 * both the profile and the rc files run; the PATH they build is merged into Argos's,
 * never put in its place. nvm, fnm, volta and asdf write their PATH lines in ~/.bashrc
 * or ~/.zshrc, which only an interactive shell reads (Ubuntu's .bashrc returns at once
 * otherwise), the same reason wsl.ts runs `bash -lic`. The flags go as separate words, the
 * most conservative form for fish. An interactive shell without a terminal complains about
 * job control on stderr, which is dropped; the markers keep rc output out of the parse.
 */
export function shellEnvInvocation(
  platform: NodeJS.Platform,
  envShell: string | undefined
): { shell: string; args: string[] } | null {
  if (platform === 'darwin') {
    const shell = envShell && envShell.startsWith('/') ? envShell : '/bin/zsh'
    return { shell, args: ['-ilc', shellEnvCommand()] }
  }
  if (platform === 'linux' && envShell && envShell.startsWith('/') && shellFamily(envShell) !== 'other') {
    return { shell: envShell, args: ['-l', '-i', '-c', shellEnvCommand()] }
  }
  return null
}
