import { describe, expect, it } from 'vitest'
import { oneShotCommand, oneShotStdin, shQuote, stopChildTree, wslExecArgs } from './wsl-oneshot-pure'

const PRELUDE =
  'cd "$HOME" && ARGOS_MCP_FILE=$(mktemp) && trap \'rm -f "$ARGOS_MCP_FILE"\' EXIT && ' +
  'IFS= read -r ARGOS_MCP_LINE && printf \'%s\' "$ARGOS_MCP_LINE" > "$ARGOS_MCP_FILE" && unset ARGOS_MCP_LINE && '
const CONFINED =
  "claude -p --output-format stream-json --verbose --permission-mode dontAsk --setting-sources= --strict-mcp-config" +
  ` --mcp-config "$ARGOS_MCP_FILE" --tools ''`

describe('oneShotCommand', () => {
  it('quotes the model and the allowed tools', () => {
    const cmd = oneShotCommand({ model: 'claude-sonnet-4-5', allowedTools: ['mcp__gitlab__list_issues', 'mcp__gitlab__read_issue'] })
    expect(cmd).toBe(
      `${PRELUDE}${CONFINED} --model 'claude-sonnet-4-5' --allowedTools 'mcp__gitlab__list_issues,mcp__gitlab__read_issue'; exit $?`
    )
  })

  it('holds the run to the server and tools it is given, with nothing of the distro', () => {
    const cmd = oneShotCommand({ allowedTools: ['mcp__gitlab__list_issues'] })
    // Only the server passed in, none of the distro's own.
    expect(cmd).toContain('--strict-mcp-config --mcp-config "$ARGOS_MCP_FILE"')
    // No settings file, so no hook or env of the distro's.
    expect(cmd).toContain('--setting-sources= ')
    // No built-in tool.
    expect(cmd).toContain("--tools ''")
    // Only the approved tools run; bypass would approve every tool of the server.
    expect(cmd).toContain('--permission-mode dontAsk')
    expect(cmd).not.toContain('bypassPermissions')
    // Always the distro's home, never a project folder.
    expect(cmd.startsWith('cd "$HOME" && ')).toBe(true)
  })

  it('keeps the server config off the command line: it arrives on stdin into a private file', () => {
    const cmd = oneShotCommand({})
    expect(cmd).toContain('ARGOS_MCP_FILE=$(mktemp)')
    expect(cmd).toContain("trap 'rm -f \"$ARGOS_MCP_FILE\"' EXIT")
    expect(cmd.indexOf('read -r')).toBeLessThan(cmd.indexOf('claude -p'))
  })

  it('keeps an MCP server name with shell characters as one word', () => {
    const cmd = oneShotCommand({ allowedTools: ["mcp__x; touch /tmp/p #'`$(id)`"] })
    expect(cmd).toContain(`--allowedTools ${shQuote("mcp__x; touch /tmp/p #'`$(id)`")}`)
    // Spelled out in a plain string: a template literal turns '\'' into ''' and hid the bug.
    expect(cmd.endsWith("'mcp__x; touch /tmp/p #'\\''`$(id)`'; exit $?")).toBe(true)
  })

  it("closes the quote, escapes the ' and reopens it", () => {
    expect(shQuote("a';id #")).toBe("'a'\\'';id #'")
  })

  it('keeps a model with spaces or a command substitution as one word', () => {
    expect(oneShotCommand({ model: 'x $(reboot)' })).toContain("--model 'x $(reboot)'")
  })

  it('keeps the account connectors out only when asked', () => {
    expect(oneShotCommand({ noAccountConnectors: true })).toBe(`${PRELUDE}ENABLE_CLAUDEAI_MCP_SERVERS=false ${CONFINED}; exit $?`)
    expect(oneShotCommand({})).not.toContain('ENABLE_CLAUDEAI_MCP_SERVERS')
  })
})

describe('wslExecArgs', () => {
  it('runs the program itself with its arguments as given, not a line for the default shell', () => {
    const cmd = oneShotCommand({ model: 'x $(id)' })
    const args = wslExecArgs('Ubuntu', ['bash', '-lic', cmd])
    expect(args).toEqual(['-d', 'Ubuntu', '-e', 'bash', '-lic', cmd])
    expect(args).not.toContain('--')
  })
})

describe('oneShotStdin', () => {
  it('puts the server config on the first line and the prompt after it', () => {
    const servers = { gitlab: { command: 'npx', env: { TOKEN: 'a\nb' } } }
    const stdin = oneShotStdin(servers, 'line one\nline two')
    const [first, ...rest] = stdin.split('\n')
    expect(JSON.parse(first)).toEqual({ mcpServers: servers })
    expect(rest.join('\n')).toBe('line one\nline two')
  })
})

describe('stopChildTree', () => {
  // A fake child: records whether it was killed directly.
  const fake = (pid?: number) => {
    const child = { pid, killed: false, kill: () => ((child.killed = true), true) }
    return child
  }

  it('takes the whole tree on Windows, by pid, forced', () => {
    const child = fake(4242)
    const calls: string[][] = []
    stopChildTree(child, 'win32', (args) => calls.push(args))
    expect(calls).toEqual([['/pid', '4242', '/T', '/F']])
    expect(child.killed).toBe(false)
  })

  it('kills the child itself elsewhere, and on Windows when it never got a pid', () => {
    const calls: string[][] = []
    const linux = fake(4242)
    stopChildTree(linux, 'linux', (args) => calls.push(args))
    const unstarted = fake(undefined)
    stopChildTree(unstarted, 'win32', (args) => calls.push(args))
    expect(calls).toEqual([])
    expect(linux.killed).toBe(true)
    expect(unstarted.killed).toBe(true)
  })
})
