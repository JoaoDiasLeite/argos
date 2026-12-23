// The command line of a headless `claude -p` inside a WSL distro. It is handed to
// `bash -lic` as one string, so every value that does not come from this file is quoted:
// the model comes from settings and the tool names include an MCP server's name, which is
// whatever the distro's MCP config calls it.

/** POSIX single-quote: safe for any byte but NUL. */
export function shQuote(s: string): string {
  // `'\\''` in a template literal is the four characters ' \ ' ' (close, escaped quote,
  // reopen); `'\''` would be three quotes and let the rest of the value out of the quoting.
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * wsl.exe's arguments to run `argv` in `distro` exactly as given. `-e` hands the program its
 * arguments one by one. `--` would not: it passes the rest of the line to the distro's
 * default shell, which reads it once more before the program it names sees it.
 */
export function wslExecArgs(distro: string, argv: string[]): string[] {
  return ['-d', distro, '-e', ...argv]
}

export interface OneShotOptions {
  model?: string
  /** The MCP tools approved, by full name. Every other tool is denied. */
  allowedTools?: string[]
  /** true: the signed-in claude.ai account's connectors (Drive, Atlassian, ...) stay out of
   *  the run. Set as an env prefix, which a Windows-side env would not reach through wsl.exe,
   *  and which an older CLI in the distro ignores rather than rejects. */
  noAccountConnectors?: boolean
}

/**
 * The run reads text third parties wrote, so it holds the servers and tools it is given and
 * nothing else, as the local SDK run does:
 * - `--mcp-config` with the one server it is handed, and `--strict-mcp-config`, so the
 *   distro's own servers (user, project and plugin ones) are not attached;
 * - `--setting-sources=` (empty, spelled as the SDK spells it), so no settings file of
 *   the distro, and no hook or env in one, is loaded;
 * - `--tools ''`, no built-in tool at all;
 * - `--permission-mode dontAsk`: the tools in `--allowedTools` run, every other one is
 *   denied. Under bypassPermissions `--allowedTools` would restrict nothing.
 * - the distro's $HOME, never a project folder.
 *
 * The server's config holds its credentials, so it never goes on a command line, where
 * other processes could read it: runWslOneShot writes it as the first line of stdin, and
 * the command copies that line into a file only the user can read (mktemp makes it 0600),
 * hands the CLI that file, and removes it when the shell exits. The rest of stdin is the
 * prompt.
 */
export function oneShotCommand(opts: OneShotOptions): string {
  const flags = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'dontAsk',
    '--setting-sources=',
    '--strict-mcp-config',
    '--mcp-config',
    '"$ARGOS_MCP_FILE"',
    '--tools',
    "''"
  ]
  if (opts.model) flags.push('--model', shQuote(opts.model))
  if (opts.allowedTools?.length) flags.push('--allowedTools', shQuote(opts.allowedTools.join(',')))
  const env = opts.noAccountConnectors ? 'ENABLE_CLAUDEAI_MCP_SERVERS=false ' : ''
  return (
    'cd "$HOME" && ARGOS_MCP_FILE=$(mktemp) && trap \'rm -f "$ARGOS_MCP_FILE"\' EXIT && ' +
    'IFS= read -r ARGOS_MCP_LINE && printf \'%s\' "$ARGOS_MCP_LINE" > "$ARGOS_MCP_FILE" && unset ARGOS_MCP_LINE && ' +
    `${env}claude ${flags.join(' ')}; exit $?`
  )
}

/** What runWslOneShot writes to the command's stdin: the server config on one line, then the prompt. */
export function oneShotStdin(mcpServers: Record<string, unknown>, prompt: string): string {
  // JSON.stringify escapes any line break inside a value, so the config is one line.
  return `${JSON.stringify({ mcpServers })}\n${prompt}`
}

/** What stopChildTree needs of a child process: a fake stands in for it in tests. */
export interface StoppableChild {
  pid?: number
  kill(): boolean
}

/**
 * Stop a child and whatever it started. On Windows the child is wsl.exe (or cmd.exe), and
 * killing it alone would leave what runs under it going, so taskkill takes the whole tree,
 * as the CLI updates and the help probe do. Elsewhere a plain kill.
 */
export function stopChildTree(
  child: StoppableChild,
  platform: NodeJS.Platform,
  taskkill: (args: string[]) => void
): void {
  if (platform === 'win32' && child.pid) taskkill(['/pid', String(child.pid), '/T', '/F'])
  else child.kill()
}
