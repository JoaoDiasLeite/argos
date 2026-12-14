/**
 * The pure half of launching a CLI in an ops terminal (OPS_AGENT_PLAN.md §9, batch 5b):
 * the flags that put Claude Code behind the ops MCP server, the per-shell quoting they
 * travel through, and the rule for which terminals may carry an ops launch at all.
 *
 * Nothing here touches node-pty, the filesystem or Electron, so all of it is testable
 * as plain strings. terminal.ts does the spawning.
 */
import * as path from 'path'
import { isStrictlyInside } from './path-contain-pure'

export type ShellKind = 'pwsh' | 'powershell' | 'cmd' | 'unix' | 'wsl' | 'ssh'

/** What main hands a terminal so the CLI in it talks to the ops gate. */
export interface OpsTerminalLaunch {
  /** Inherited by the pty, so the relay the CLI spawns can reach Argos. */
  env: Record<string, string> // ARGOS_OPS_PIPE, ARGOS_OPS_TOKEN
  /** Claude: a JSON file for --mcp-config. Codex: a complete config.toml. Gemini: a settings JSON. */
  mcpConfigPath: string
  /** The intervention runs a runbook added to the base intervention: the CLI also gets the
   *  base's folder (--add-dir) so it reads the base's RUNBOOK.md without a prompt. Only a
   *  flag: main works the folder out itself, the renderer never names one. */
  onBase?: boolean
}

/**
 * The only built-in tool an ops Claude has (`--tools`, an allowlist): Read. Everything
 * else, a shell of any kind included and any tool a newer CLI adds, is simply not there,
 * so the only way the model can touch a server is through mcp__ops__*, which main gates.
 * MCP tools are not built-in, so `--tools` leaves the ops server's alone.
 *
 * Read is what the first message asks for (RUNBOOK.md, and policy.json to check how a
 * command must be spelled, which also names every script). It runs no code and reaches
 * no network. Not Glob or Grep: nothing in the flow needs them, and a name a CLI build
 * does not have is one more way for the launch to break.
 */
export const OPS_BUILTIN_TOOLS = ['Read']

/**
 * The permission mode an ops Claude starts in, named on the command line so a user's own
 * `defaultMode` (auto-accept, bypass) cannot carry over into it. `default` rather than
 * `manual`, the name newer CLIs list: they still take `default` (measured on 2.1.336),
 * and older ones know no other name.
 */
export const OPS_PERMISSION_MODE = 'default'

/**
 * A second lock behind OPS_BUILTIN_TOOLS: Claude Code's own tools that act on this
 * machine or the network, denied by name. The allowlist already leaves them out; this
 * list only matters should a CLI ever widen `--tools`.
 */
export const OPS_DISALLOWED_TOOLS = [
  'Bash',
  // Not MultiEdit: current CLIs no longer have it and warn on every launch that the rule
  // "matches no known tool". On an older CLI that still does, a deny on Edit covers every
  // built-in tool that edits files, MultiEdit included.
  'Edit',
  'Write',
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task'
]

/** The Windows-only shell tool, denied there. Not named elsewhere: a deny rule for a tool
 *  the CLI does not have warns on every launch ("matches no known tool"). */
const OPS_DISALLOWED_WINDOWS_TOOLS = ['PowerShell']

/**
 * The argv Claude Code needs to run as an ops client: only the ops server's MCP config
 * (`--strict-mcp-config` ignores the user's and the project's own servers), an explicit
 * permission mode, only the read tools of OPS_BUILTIN_TOOLS, the ops tools allowed
 * without a CLI prompt (main asks instead), and the local tools denied as well.
 * `platform` is where the CLI runs (process.platform). Unquoted — quote with quoteArgs
 * for the shell it goes through.
 */
export function claudeOpsFlags(mcpConfigPath: string, settingsPath?: string, addDirs: string[] = [], platform = 'win32'): string[] {
  const denied = platform === 'win32' ? [...OPS_DISALLOWED_TOOLS, ...OPS_DISALLOWED_WINDOWS_TOOLS] : OPS_DISALLOWED_TOOLS
  return [
    '--mcp-config',
    mcpConfigPath,
    '--strict-mcp-config',
    '--permission-mode',
    OPS_PERMISSION_MODE,
    // Before the three list flags below, which would take it as one more tool name.
    ...(settingsPath ? ['--settings', settingsPath] : []),
    // The base intervention's folder, for its RUNBOOK.md. --add-dir is variadic too, so
    // each folder gets its own flag and the next token is always another flag.
    ...addDirs.flatMap((dir) => ['--add-dir', dir]),
    // One comma-separated token, never an empty one: `--tools ""` would not survive
    // Windows PowerShell 5.1, which drops an empty argument to a native command.
    '--tools',
    OPS_BUILTIN_TOOLS.join(','),
    '--allowedTools',
    'mcp__ops__*',
    '--disallowedTools',
    denied.join(',')
  ]
}

/**
 * Does this `claude --help` text list the `--tools` option? Read from the option's own
 * line, so `--allowed-tools`, `--disallowedTools` and prose that mentions `--tools` (the
 * `--restricted` paragraph) do not count.
 */
export function claudeHelpHasToolsFlag(help: string): boolean {
  return /^[ \t]*--tools[ \t]+</m.test(help)
}

export const OPS_CLI_TOO_OLD_ERROR = 'This Claude Code cannot limit its own tools; update Claude Code to open an ops terminal.'

/**
 * Why an ops launch of `provider` cannot go ahead on this CLI, or null. Claude Code must
 * take `--tools` (claudeHelpHasToolsFlag): without the allowlist its own shell tools
 * would reach a server outside the gate, so an older one is refused, never launched with
 * the denylist alone. Codex finds its ops server another way and is not concerned.
 */
export function opsCliRefusal(provider: string | undefined, hasToolsFlag: boolean): string | null {
  if ((provider ?? 'claude') !== 'claude') return null
  return hasToolsFlag ? null : OPS_CLI_TOO_OLD_ERROR
}

/** The extra settings file of an ops terminal, beside its MCP config. */
export const OPS_SETTINGS_FILE = 'ops-settings.json'

/**
 * The `--settings` overlay of an ops terminal: every plugin the user's settings enable,
 * switched off. A plugin's hooks run local commands on every turn, outside the ops gate
 * (and a broken one prints its error into every reply); its MCP servers are already
 * left out by --strict-mcp-config. Only plugins: the user's own hooks and status line
 * stay, since `disableAllHooks` would take the status line and Argos's own Notification
 * hook with them. `--settings` merges key by key, so naming each plugin is what turns it
 * off. Null when nothing is enabled, so no overlay is written.
 */
export function opsPluginSettings(userSettings: unknown): { enabledPlugins: Record<string, false> } | null {
  const enabled =
    userSettings && typeof userSettings === 'object' ? (userSettings as { enabledPlugins?: unknown }).enabledPlugins : undefined
  if (!enabled || typeof enabled !== 'object') return null
  const off: Record<string, false> = {}
  for (const [id, on] of Object.entries(enabled as Record<string, unknown>)) if (on) off[id] = false
  return Object.keys(off).length ? { enabledPlugins: off } : null
}

/**
 * One token for a PowerShell command line: single quotes, embedded ones doubled. PowerShell
 * also ends a single-quoted string on the typographic ones (‘ ’ ‚ ‛), so those are doubled
 * too: a profile path with a ’ in it must stay one string.
 */
export function quotePwsh(token: string): string {
  return `'${token.replace(/['‘’‚‛]/g, (c) => c + c)}'`
}

/** One token for a cmd.exe command line. Only safe for a token nativeArgProblem lets through. */
export function quoteCmd(token: string): string {
  return `"${token}"`
}

/** One token for a POSIX shell command line. */
export function quoteUnix(token: string): string {
  return `'${token.replace(/'/g, `'\\''`)}'`
}

/**
 * Whether `token` may not reach a program whole as one argument through `kind`'s shell.
 * Quoting for the shell is only the first step on Windows; the program then splits its own
 * command line again, and there is no spelling that survives every path:
 * - Windows PowerShell 5.1 hands a native program each argument wrapped in `"…"` when it
 *   holds whitespace, and bare otherwise, escaping nothing. So an embedded `"`, or a `\` at
 *   the end of a wrapped argument, does not survive as written. An empty argument is dropped.
 * - `batchTarget`: the program may be a batch file (npm's claude.cmd), which cmd.exe
 *   reads once more. It expands a defined `%NAME%` anywhere, and takes `& | < > ^` in a
 *   bare argument as its own syntax.
 * - cmd.exe (quoteCmd) wraps every argument in `"…"`, and expands a defined `%NAME%` in it.
 * A control character other than a tab never belongs on a command line. POSIX quoting holds any byte but
 * NUL, so the unix kinds only refuse that.
 */
export function nativeArgProblem(kind: ShellKind, token: string, batchTarget = true): boolean {
  if (kind !== 'pwsh' && kind !== 'powershell' && kind !== 'cmd') return token.includes('\0')
  if (!token || /["\x00-\x08\x0a-\x1f\x7f]/.test(token)) return true
  if (kind === 'cmd') return mayExpand(token) || token.endsWith('\\')
  if (/\s/.test(token) && token.endsWith('\\')) return true
  return batchTarget && (mayExpand(token) || (!/[ \t]/.test(token) && /[&|<>^]/.test(token)))
}

/** Whether cmd.exe could read part of `token` as a `%NAME%` to expand: it takes two `%`.
 *  A lone one ("80%") stays as it is. */
function mayExpand(token: string): boolean {
  return token.indexOf('%') !== token.lastIndexOf('%')
}

/** Thrown by quoteArgs for a token that cannot be passed whole (nativeArgProblem). */
export class UnsafeShellArgError extends Error {
  constructor(readonly arg: string) {
    super(`This value cannot be passed safely on a command line: ${arg}`)
    this.name = 'UnsafeShellArgError'
  }
}

/**
 * Quote every token for `kind`'s shell and join them with spaces. wsl and ssh end in a
 * POSIX shell on the far side, so they quote as unix. Throws UnsafeShellArgError rather
 * than build a line on which a token would not arrive as it is (see nativeArgProblem).
 */
export function quoteArgs(kind: ShellKind, args: string[], batchTarget = true): string {
  const bad = args.find((a) => nativeArgProblem(kind, a, batchTarget))
  if (bad !== undefined) throw new UnsafeShellArgError(bad)
  const q = kind === 'pwsh' || kind === 'powershell' ? quotePwsh : kind === 'cmd' ? quoteCmd : quoteUnix
  return args.map(q).join(' ')
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * `K='v' K2='v' cmd` — env assignments that reach a CLI started on the far side of a
 * shell we only type into (wsl, ssh), where the pty's own environment does not follow.
 * A name that is not a valid shell identifier is dropped, never spliced in.
 */
export function withOpsEnvPrefix(cmd: string, env: Record<string, string>): string {
  const parts = Object.entries(env)
    .filter(([k]) => ENV_NAME_RE.test(k))
    .map(([k, v]) => `${k}=${quoteUnix(String(v))}`)
  return parts.length ? `${parts.join(' ')} ${cmd}` : cmd
}

/**
 * The Claude Code launch chain for `kind`, without any screen-clear prefix or line
 * terminator: resume-or-create pinned to `sessionId`, then a bare launch for a CLI too
 * old to know `--session-id`. `extra` (already quoted for `kind`) is appended to every
 * step, so a fallback can never start a Claude without the ops restrictions. `bin` is
 * the claude command for wsl/ssh (the remote path, possibly env-prefixed); the other kinds use their own CLAUDE_BIN reference.
 *
 * `withPrompt` hands the chat's first message to the step that CREATES the session, as
 * Claude Code's positional prompt (see initialPromptArg). Only that step: a --resume must
 * not be given the task a second time, and the bare fallback also runs after a session
 * that ended with an error, where it would do the same. It goes straight after the
 * session flag, ahead of `extra`, because --tools, --allowedTools and --disallowedTools are
 * variadic and would swallow a positional that followed them.
 *
 * `withResumePrompt` is the one exception: a resumed ops intervention
 * (INTERVENTION_HISTORY_PLAN §4) is a new run inside an old conversation and has to be
 * told so. Its message, read from RESUME_PROMPT_ENV, rides on the --resume step in the
 * same place; the create step keeps its own (INITIAL_PROMPT_ENV, there the variant for a
 * model that remembers nothing), and the bare fallback still gets neither.
 */
export function claudeChain(
  kind: ShellKind,
  sessionId: string,
  createFirst: boolean,
  extra = '',
  bin?: string,
  withPrompt = false,
  withResumePrompt = false
): string {
  const arg = withPrompt ? initialPromptArg(kind) : null
  const p = arg ? ` ${arg}` : ''
  const resumeArg = withResumePrompt ? initialPromptArg(kind, RESUME_PROMPT_ENV) : null
  const create = `--session-id ${sessionId}${p}`
  const resume = `--resume ${sessionId}${resumeArg ? ` ${resumeArg}` : ''}`
  const [first, second] = createFirst ? [create, resume] : [resume, create]
  const x = extra ? ` ${extra}` : ''
  if (kind === 'pwsh' || kind === 'powershell') {
    const b = '& $env:CLAUDE_BIN'
    return sessionId
      ? `${b} ${first}${x}; if ($LASTEXITCODE -ne 0) { ${b} ${second}${x}; if ($LASTEXITCODE -ne 0) { ${b}${x} } }`
      : `${b}${p}${x}`
  }
  const b = kind === 'cmd' ? '"%CLAUDE_BIN%"' : kind === 'wsl' || kind === 'ssh' ? bin || 'claude' : '"$CLAUDE_BIN"'
  return sessionId ? `${b} ${first}${x} || ${b} ${second}${x} || ${b}${x}` : `${b}${p}${x}`
}

/**
 * A CLI session id that may go bare on a launch line (`--resume <id>`, `--session-id <id>`):
 * only the characters of the UUIDs Claude Code, Codex and Antigravity use, and never a
 * leading `-`, which the CLI would read as a flag of its own (`--dangerously-skip-permissions`
 * from an imported chat record). null for anything else.
 */
export function safeResumeId(v: unknown): string | null {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(v) ? v : null
}

/**
 * Antigravity's launch line for a local shell: `agy`, resuming the conversation this chat
 * is linked to when it has one.
 *
 * No fallback chain, unlike claudeChain: an interactive `agy --resume <id>` whose
 * conversation is gone prints a warning and carries on as a new session (measured on agy
 * 1.5.23), so there is no failed step to recover from.
 *
 * The chat's first message is still typed in, not given as `-i`, although agy would
 * submit that itself: agy leaves an `-i` prompt out of its history.jsonl, which is how a
 * chat finds the conversation it started (agy-thread-link-pure.ts). A chat started that
 * way would have nothing placing its own conversation, and would claim the next one
 * started in its folder instead. `resumeId` must already be checked (safeResumeId): it
 * goes on the line bare.
 */
export function agyLaunch(resumeId: string): string {
  return resumeId ? `agy --resume ${resumeId}` : 'agy'
}

/** Antigravity's own installers (antigravity.google/docs, "Download and install"). They ask
 *  nothing, need no admin rights and check the download against a SHA-512. */
export const AGY_INSTALL_PS1 = 'irm https://antigravity.google/cli/install.ps1 | iex'
export const AGY_INSTALL_SH = 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
const AGY_INSTALLING = 'Antigravity CLI not found. Installing it from antigravity.google...'
/** What a refused install leaves on screen, above the shell's own "not found". It starts
 *  like AGY_INSTALLING on purpose: the renderer holds a chat's first message while either
 *  is on screen (HOLD_PROMPT_RE), so it is not typed into a shell with no CLI. */
const AGY_DECLINED = 'Antigravity CLI not found. It was not installed. Install it from https://antigravity.google/docs and open this again.'

/** How a line for `agy` treats a machine without it. `install`: run Google's installer
 *  (only once the user agreed: agy-install-pure.ts). `launch`: Argos found `agy`, no
 *  installer in the line. `declined`: the user said no, say how to install and let the shell
 *  show its own error. */
export type AgyLineMode = 'install' | 'launch' | 'declined'

/**
 * `launch` (an agyLaunch line) for a local shell, behind a check that installs Antigravity
 * when `agy` is not there: a machine without it only answered "'agy' is not recognized".
 * Local shells only. A WSL distro and an SSH host keep the bare line: installing software
 * over a hop is not something a chat does on its own.
 *
 * The installer's folder goes on PATH first, for this shell alone. The installer adds it
 * to the user's PATH, but Argos and every shell it starts still carry the PATH from before
 * the install, so without this the `agy` right after a good install would fail the same.
 *
 * A good install clears the screen before the launch. The notice is what holds a chat's
 * first message back in the renderer (HOLD_PROMPT_RE in ChatTerminal.tsx), so that it is
 * not typed into the installer; a failed install leaves it, and the error, on screen. In
 * PowerShell the installer is run inside this very shell and throws when it fails, hence
 * the try: without it the shell would end there.
 *
 * Every line is a constant apart from `launch`. The cmd one holds no double quote on
 * purpose: node-pty escapes those as `\"` on the way to `cmd /c`, which cmd does not read
 * as a quote. That is also why its pipe is `^|` (inside the parentheses, to PowerShell).
 */
export function agyEnsured(
  kind: 'pwsh' | 'powershell' | 'cmd' | 'unix',
  launch: string,
  mode: AgyLineMode = 'install'
): string {
  if (mode !== 'install') {
    // The installer's folder still goes first on PATH: an `agy` installed since this
    // process started is there, and not yet on the PATH the shell inherited.
    const note = mode === 'declined' ? AGY_DECLINED : ''
    if (kind === 'pwsh' || kind === 'powershell') {
      return `$env:Path = $env:LOCALAPPDATA + '\\agy\\bin;' + $env:Path; ${note ? `Write-Host '${note}'; ` : ''}${launch}`
    }
    if (kind === 'cmd') return `set PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%& ${note ? `echo ${note}& ` : ''}${launch}`
    return `PATH="$HOME/.local/bin:$PATH"; export PATH; ${note ? `echo '${note}'; ` : ''}${launch}`
  }
  if (kind === 'pwsh' || kind === 'powershell') {
    return (
      `$env:Path = $env:LOCALAPPDATA + '\\agy\\bin;' + $env:Path; ` +
      `if (-not (Get-Command agy -ErrorAction SilentlyContinue)) { Write-Host '${AGY_INSTALLING}'; try { ${AGY_INSTALL_PS1}; Clear-Host } catch { Write-Host $_ } }; ` +
      launch
    )
  }
  if (kind === 'cmd') {
    return (
      `set PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%& ` +
      `(where agy >nul 2>nul || (echo ${AGY_INSTALLING}& ` +
      `powershell -NoProfile -ExecutionPolicy Bypass -Command ${AGY_INSTALL_PS1.replace('|', '^|')} && cls)) & ` +
      launch
    )
  }
  return (
    `PATH="$HOME/.local/bin:$PATH"; export PATH; ` +
    `command -v agy >/dev/null 2>&1 || { echo '${AGY_INSTALLING}'; ${AGY_INSTALL_SH} && clear; }; ` +
    launch
  )
}

/**
 * The batch file behind the Antigravity sign-in window on Windows: the same check as
 * agyEnsured, written as a file, where double quotes are safe. Pure ASCII, and the folder
 * comes from the environment at run time, never written into the script: cmd reads a .bat
 * in the OEM codepage, which corrupts an accented profile path.
 */
export function agyLoginBat(mode: AgyLineMode = 'install'): string {
  if (mode !== 'install') {
    return [
      '@echo off',
      'set "PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%"',
      ...(mode === 'declined' ? [`echo ${AGY_DECLINED}`] : []),
      'call agy',
      ''
    ].join('\r\n')
  }
  return [
    '@echo off',
    'set "PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%"',
    'where agy >nul 2>nul',
    'if errorlevel 1 (',
    `echo ${AGY_INSTALLING}`,
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${AGY_INSTALL_PS1}"`,
    ')',
    'call agy',
    ''
  ].join('\r\n')
}

/**
 * The whole line typed into a wsl/ssh chat's interactive shell to start its CLI: clear the
 * screen, run `body`, and then end the shell with the CLI's own status. A chat terminal is
 * the CLI and nothing else, so when the CLI ends the pty has to end with it (and the
 * renderer show its exited state), never fall back to the shell's prompt — which is what
 * a local terminal does too, where the CLI is the pty's own process.
 *
 * `exit $?` alone is not enough: an interactive bash abandons the rest of a command line
 * when a step in it dies of SIGINT, and would land on its prompt. PROMPT_COMMAND runs
 * before any prompt is drawn, so that path ends the shell too, with the 130 it got.
 * `body` keeps its `||` fallbacks: only the line's end is the shell's end.
 */
export function typedLaunchLine(body: string): string {
  return `clear; PROMPT_COMMAND='exit $?'; ${body}; exit $?\n`
}

/** The pty env variable that carries a chat's first message onto Claude Code's command line. */
export const INITIAL_PROMPT_ENV = 'ARGOS_INITIAL_PROMPT'

/** The pty env variable that carries a resumed ops run's message onto the --resume step. */
export const RESUME_PROMPT_ENV = 'ARGOS_RESUME_PROMPT'

/**
 * How `kind`'s shell spells INITIAL_PROMPT_ENV as one argument, or null where the pty's
 * env does not reach the CLI (wsl, ssh: the launch is typed into a shell across a hop),
 * which keep typing the prompt in instead. A variable expansion rather than the text
 * itself, so free text never has to survive a shell's quoting rules.
 */
export function initialPromptArg(kind: ShellKind, name: string = INITIAL_PROMPT_ENV): string | null {
  if (kind === 'pwsh' || kind === 'powershell') return `"$env:${name}"`
  if (kind === 'cmd') return `"%${name}%"`
  if (kind === 'unix') return `"$${name}"`
  return null
}

/**
 * The value to put in INITIAL_PROMPT_ENV for `kind`, or null when the prompt should be
 * typed in instead (the shell cannot carry it, or there is nothing to send).
 *
 * A POSIX shell passes the value through whole. On Windows the expansion is not the end
 * of it: CLAUDE_BIN may be npm's claude.cmd, a batch file cmd.exe re-reads, where a line
 * break ends the command (the rest of the prompt is lost) and an embedded `"` closes the
 * argument early — and Windows PowerShell 5.1 does not escape one for a native command
 * either. So there line breaks become spaces and double quotes single ones: the model
 * reads the same request and the argument stays whole. Anything else that would not reach
 * the CLI as one argument, exactly as written (nativeArgProblem), is typed in instead, as
 * is a prompt that starts with `-`, which would be read as a flag.
 */
export function initialPromptValue(kind: ShellKind, prompt: string | undefined): string | null {
  if (!prompt || !initialPromptArg(kind)) return null
  let v = prompt.trim()
  if (kind !== 'unix') v = v.replace(/\s*[\r\n]+\s*/g, ' ').replace(/"/g, "'")
  if (!v || v.startsWith('-')) return null
  if (kind !== 'unix' && nativeArgProblem(kind, v)) return null
  return v
}

/**
 * Recognise a WSL share path — \\wsl.localhost\<distro>\rest or \\wsl$\<distro>\rest.
 * A local chat pointed at one still opens its terminal inside that distro.
 */
export function parseWslUnc(p?: string): { distro: string; linuxPath: string } | null {
  if (!p) return null
  const m = p.match(/^\\\\wsl(?:\.localhost|\$)\\([^\\]+)\\?(.*)$/i)
  if (!m) return null
  return { distro: m[1], linuxPath: '/' + m[2].replace(/\\/g, '/') }
}

export const OPS_LOCAL_ONLY_ERROR = 'Ops terminals run in a local shell in this version.'

export const OPS_NO_ANTIGRAVITY_ERROR = 'Ops terminals cannot run on Antigravity.'

/**
 * Why an ops launch cannot go ahead in the terminal these options describe, or null.
 *
 * Never on Antigravity. `agy` reads MCP servers from its own `mcp_config.json` and from
 * nowhere a single launch can point it at: it ignores GEMINI_CLI_SYSTEM_SETTINGS_PATH
 * (measured on agy 1.5.23: a server named there never started, the same one in
 * mcp_config.json did) and its `--settings` flag rejects `mcpServers`. An ops terminal
 * there would be an agent with its own shell and no ops server.
 *
 * Local shells only in this phase. The relay the CLI spawns has to reach Argos over
 * ARGOS_OPS_PIPE, and on Windows that is a named pipe: a WSL distro cannot open a
 * Windows named pipe, and an SSH box would need the relay running on the server, which
 * the plan rules out. The same test createTerminal uses to pick the shell decides it:
 * a remote host, an explicit distro, or (on Windows) a folder on a WSL share.
 */
export function opsLaunchRefusal(
  opts: { ops?: unknown; provider?: string; remoteHostId?: string; wslDistro?: string; cwd?: string },
  platform: string
): string | null {
  if (!opts.ops) return null
  if (opts.provider === 'gemini') return OPS_NO_ANTIGRAVITY_ERROR
  if (opts.remoteHostId) return OPS_LOCAL_ONLY_ERROR
  if (platform === 'win32' && (opts.wslDistro || parseWslUnc(opts.cwd))) return OPS_LOCAL_ONLY_ERROR
  return null
}

/** Is this a usable ops launch? Anything else is treated as no ops at all by the caller
 *  — which then refuses, rather than starting an ungated CLI under an ops chat. */
export function isOpsLaunch(v: unknown): v is OpsTerminalLaunch {
  if (!v || typeof v !== 'object') return false
  const o = v as { env?: unknown; mcpConfigPath?: unknown; onBase?: unknown }
  if (typeof o.mcpConfigPath !== 'string' || !o.mcpConfigPath) return false
  if (o.onBase !== undefined && typeof o.onBase !== 'boolean') return false
  if (!o.env || typeof o.env !== 'object') return false
  return Object.values(o.env as Record<string, unknown>).every((x) => typeof x === 'string')
}

/** The env an ops session hands its terminal's CLI (ops-ipc.ts): where Argos listens, the
 *  run's token, and how long an MCP call may take. */
const OPS_LAUNCH_ENV_NAMES: ReadonlySet<string> = new Set(['ARGOS_OPS_PIPE', 'ARGOS_OPS_TOKEN', 'MCP_TOOL_TIMEOUT'])

/**
 * The ops launch a window relays for terminal `terminalId`, as main lets it through: its
 * config must be one main wrote for that terminal (under `opsRoot/<terminalId>/`), and of
 * its env only the names an ops session hands out reach the CLI. Null for anything that
 * is not such a launch, which the caller refuses rather than start a CLI without the gate.
 */
export function opsLaunchFromWindow(raw: unknown, terminalId: string, opsRoot: string): OpsTerminalLaunch | null {
  if (!isOpsLaunch(raw)) return null
  if (!isStrictlyInside(path.join(opsRoot, terminalId), raw.mcpConfigPath)) return null
  const env = Object.fromEntries(Object.entries(raw.env).filter(([k]) => OPS_LAUNCH_ENV_NAMES.has(k)))
  return { env, mcpConfigPath: raw.mcpConfigPath, ...(raw.onBase !== undefined ? { onBase: raw.onBase } : {}) }
}
