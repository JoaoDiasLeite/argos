import { describe, it, expect } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import {
  agyEnsured,
  agyLaunch,
  agyLoginBat,
  claudeChain,
  claudeHelpHasToolsFlag,
  claudeOpsFlags,
  OPS_BUILTIN_TOOLS,
  OPS_CLI_TOO_OLD_ERROR,
  opsCliRefusal,
  initialPromptArg,
  initialPromptValue,
  isOpsLaunch,
  opsLaunchFromWindow,
  nativeArgProblem,
  OPS_LOCAL_ONLY_ERROR,
  OPS_NO_ANTIGRAVITY_ERROR,
  opsLaunchRefusal,
  opsPluginSettings,
  quoteArgs,
  quotePwsh,
  safeResumeId,
  typedLaunchLine,
  UnsafeShellArgError,
  withOpsEnvPrefix
} from './terminal-ops-pure'

const WIN_PATH = 'C:\\Users\\Jo Leite\\AppData\\Roaming\\argos\\ops-mcp\\t1\\claude.json'
const UNIX_PATH = '/home/jo leite/.config/argos/ops-mcp/t1/claude.json'
const SID = '0b5c1d2e-aaaa-bbbb-cccc-1234567890ab'
const DISALLOWED_UNIX = 'Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch,Agent,Task'
const DISALLOWED = `${DISALLOWED_UNIX},PowerShell`

describe('claudeOpsFlags', () => {
  it('points at the ops config only, allows the ops tools and removes the local ones', () => {
    expect(claudeOpsFlags(WIN_PATH)).toEqual([
      '--mcp-config',
      WIN_PATH,
      '--strict-mcp-config',
      '--permission-mode',
      'default',
      '--tools',
      'Read',
      '--allowedTools',
      'mcp__ops__*',
      '--disallowedTools',
      DISALLOWED
    ])
  })

  it('gives each extra folder its own --add-dir, before the variadic tool lists', () => {
    const base = 'C:\\Program Files\\Argos\\resources\\runbooks\\intervention'
    const flags = claudeOpsFlags(WIN_PATH, undefined, [base])
    expect(flags).toEqual(['--mcp-config', WIN_PATH, '--strict-mcp-config', '--permission-mode', 'default', '--add-dir', base, '--tools', 'Read', '--allowedTools', 'mcp__ops__*', '--disallowedTools', DISALLOWED])
    expect(claudeOpsFlags(WIN_PATH, undefined, [])).toEqual(claudeOpsFlags(WIN_PATH))
  })
})

describe('quoteArgs for the ops flags', () => {
  it('pwsh: single quotes, the path with a space kept whole', () => {
    expect(quoteArgs('pwsh', claudeOpsFlags(WIN_PATH))).toBe(
      `'--mcp-config' '${WIN_PATH}' '--strict-mcp-config' '--permission-mode' 'default' '--tools' 'Read' '--allowedTools' 'mcp__ops__*' '--disallowedTools' '${DISALLOWED}'`
    )
  })

  it('pwsh: an embedded single quote is doubled', () => {
    expect(quoteArgs('powershell', ["C:\\O'Brien dir\\c.json"])).toBe(`'C:\\O''Brien dir\\c.json'`)
  })

  it('cmd: double quotes', () => {
    expect(quoteArgs('cmd', claudeOpsFlags(WIN_PATH))).toBe(
      `"--mcp-config" "${WIN_PATH}" "--strict-mcp-config" "--permission-mode" "default" "--tools" "Read" "--allowedTools" "mcp__ops__*" "--disallowedTools" "${DISALLOWED}"`
    )
  })

  it('unix: single quotes, the glob not left for the shell to expand', () => {
    expect(quoteArgs('unix', claudeOpsFlags(UNIX_PATH, undefined, [], 'linux'))).toBe(
      `'--mcp-config' '${UNIX_PATH}' '--strict-mcp-config' '--permission-mode' 'default' '--tools' 'Read' '--allowedTools' 'mcp__ops__*' '--disallowedTools' '${DISALLOWED_UNIX}'`
    )
    expect(quoteArgs('unix', ["it's"])).toBe(`'it'\\''s'`)
  })

  it('every shell gets the allowlist as one non-empty token, never an empty argument', () => {
    for (const kind of ['pwsh', 'powershell', 'cmd', 'unix', 'wsl', 'ssh'] as const) {
      const line = quoteArgs(kind, claudeOpsFlags(kind === 'pwsh' || kind === 'powershell' || kind === 'cmd' ? WIN_PATH : UNIX_PATH))
      const q = kind === 'cmd' ? '"' : "'"
      expect(line).toContain(`${q}--tools${q} ${q}Read${q} ${q}--allowedTools${q}`)
      expect(line).not.toContain(`${q}${q}`)
    }
  })
})

describe('the ops allowlist', () => {
  it('keeps only read tools: no shell, no network, no editing, no sub-agents', () => {
    expect(OPS_BUILTIN_TOOLS).toEqual(['Read'])
    for (const t of ['Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'NotebookEdit', 'Write', 'Edit']) {
      expect(OPS_BUILTIN_TOOLS).not.toContain(t)
    }
  })

  it('names the tools to make available, not only the ones to pre-approve', () => {
    const f = claudeOpsFlags(WIN_PATH)
    expect(f[f.indexOf('--tools') + 1]).toBe('Read')
    // --allowedTools only skips a prompt; it must never carry a built-in tool.
    expect(f[f.indexOf('--allowedTools') + 1]).toBe('mcp__ops__*')
  })

  it('sets the permission mode itself, so a user default of bypass or auto-accept cannot carry over', () => {
    const f = claudeOpsFlags(WIN_PATH)
    expect(f[f.indexOf('--permission-mode') + 1]).toBe('default')
    expect(f).not.toContain('--dangerously-skip-permissions')
    expect(f).not.toContain('--allow-dangerously-skip-permissions')
  })

  it('denies PowerShell as well on Windows, and only there', () => {
    const deny = (platform: string): string[] => {
      const f = claudeOpsFlags(WIN_PATH, undefined, [], platform)
      return f[f.indexOf('--disallowedTools') + 1].split(',')
    }
    expect(deny('win32')).toContain('PowerShell')
    expect(deny('win32')).toContain('Bash')
    expect(deny('darwin')).not.toContain('PowerShell')
    expect(deny('linux')).toEqual(DISALLOWED_UNIX.split(','))
  })

  it('keeps every variadic list flag behind the single-value ones and last on the line', () => {
    const f = claudeOpsFlags(WIN_PATH, '/s.json', ['C:\\base'])
    const lists = ['--tools', '--allowedTools', '--disallowedTools'].map((x) => f.indexOf(x))
    for (const single of ['--permission-mode', '--settings', '--add-dir', '--strict-mcp-config']) {
      expect(f.indexOf(single)).toBeLessThan(Math.min(...lists))
    }
    // Each list holds exactly one token before the next flag (or the end of the line).
    for (const i of lists) expect(f[i + 2] === undefined || f[i + 2].startsWith('--')).toBe(true)
  })
})

describe('claudeHelpHasToolsFlag', () => {
  const WITH = [
    'Usage: claude [options] [command] [prompt]',
    '  --allowedTools, --allowed-tools <tools...>',
    '      Comma or space-separated list of tool names to allow (e.g. "Bash(git *)',
    '  --restricted                          Restricted mode: removes the built-in',
    '                                        tools that run commands or code (Bash,',
    '                                        PowerShell and the other code-running',
    '                                        tools) and WebFetch unless --tools names',
    '  --tools <tools...>                    Built-in tools to make available: "" for',
    '                                        none, "default" for the default set, or'
  ].join('\r\n')

  it('finds the option line', () => {
    expect(claudeHelpHasToolsFlag(WITH)).toBe(true)
    expect(claudeHelpHasToolsFlag('\t--tools <tools...>  Built-in tools')).toBe(true)
  })

  it('does not take the allow/deny lists or prose that mentions --tools for it', () => {
    const without = WITH.split('\r\n')
      .filter((l) => !l.startsWith('  --tools'))
      .concat(['  --disallowedTools, --disallowed-tools <tools...>'])
      .join('\n')
    expect(claudeHelpHasToolsFlag(without)).toBe(false)
    expect(claudeHelpHasToolsFlag('')).toBe(false)
    expect(claudeHelpHasToolsFlag("error: unknown option '--help'")).toBe(false)
  })
})

describe('opsCliRefusal', () => {
  it('refuses a Claude Code without --tools, with the one sentence for it', () => {
    expect(opsCliRefusal('claude', false)).toBe(OPS_CLI_TOO_OLD_ERROR)
    expect(opsCliRefusal(undefined, false)).toBe(OPS_CLI_TOO_OLD_ERROR)
  })

  it('lets a Claude Code with --tools through, and does not concern Codex', () => {
    expect(opsCliRefusal('claude', true)).toBeNull()
    expect(opsCliRefusal('codex', false)).toBeNull()
  })
})

describe('agyLaunch', () => {
  const ID = '18cce8d0-5d85-434f-9c35-545b02edda1b'

  it('is a bare agy for a chat with no conversation', () => {
    expect(agyLaunch('')).toBe('agy')
  })

  it('resumes the linked conversation, and never carries a message', () => {
    expect(agyLaunch(ID)).toBe(`agy --resume ${ID}`)
    expect(agyLaunch(ID)).not.toContain('-i')
  })
})

describe('agyEnsured', () => {
  it('installs with the official script when agy is missing, then launches', () => {
    for (const kind of ['pwsh', 'powershell', 'cmd'] as const) {
      const line = agyEnsured(kind, 'agy --resume x')
      expect(line).toContain('https://antigravity.google/cli/install.ps1')
      expect(line.endsWith('agy --resume x')).toBe(true)
    }
    const unix = agyEnsured('unix', 'agy')
    expect(unix).toContain('command -v agy >/dev/null 2>&1 || {')
    expect(unix).toContain('https://antigravity.google/cli/install.sh')
    expect(unix.endsWith('; agy')).toBe(true)
  })

  it('puts the install folder on PATH before looking, so a fresh install is found', () => {
    expect(agyEnsured('pwsh', 'agy')).toMatch(/^\$env:Path = \$env:LOCALAPPDATA \+ '\\agy\\bin;' \+ \$env:Path; /)
    expect(agyEnsured('cmd', 'agy')).toMatch(/^set PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%& /)
    expect(agyEnsured('unix', 'agy')).toMatch(/^PATH="\$HOME\/\.local\/bin:\$PATH"; export PATH; /)
  })

  it('keeps the cmd line free of double quotes, with the pipe escaped', () => {
    const line = agyEnsured('cmd', 'agy')
    expect(line).not.toContain('"')
    expect(line).toContain('install.ps1 ^| iex')
  })
})

describe('agyLoginBat', () => {
  it('is pure ASCII, reads the folder from the environment and ends by calling agy', () => {
    const bat = agyLoginBat()
    expect(/^[\x00-\x7f]*$/.test(bat)).toBe(true)
    expect(bat).toContain('set "PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%"')
    expect(bat).toContain('if errorlevel 1 (')
    expect(bat.trimEnd().endsWith('call agy')).toBe(true)
    expect(bat.split('\r\n').length).toBe(9)
  })
})

describe('the install folder on PATH, in every mode', () => {
  it('names %LOCALAPPDATA%\\agy\\bin with real backslashes', () => {
    for (const mode of ['install', 'launch', 'declined'] as const) {
      expect(agyEnsured('pwsh', 'agy', mode)).toContain(`$env:LOCALAPPDATA + '\\agy\\bin;'`)
      expect(agyEnsured('cmd', 'agy', mode)).toContain('set PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%&')
      expect(agyLoginBat(mode)).toContain('set "PATH=%LOCALAPPDATA%\\agy\\bin;%PATH%"')
      for (const s of [agyEnsured('pwsh', 'agy', mode), agyEnsured('cmd', 'agy', mode), agyLoginBat(mode)]) {
        expect(/[\x00-\x09\x0b\x0c\x0e-\x1f]/.test(s)).toBe(false)
      }
    }
  })
})

describe('claudeChain', () => {
  const count = (s: string, sub: string): number => s.split(sub).length - 1

  it('is unchanged without ops', () => {
    expect(claudeChain('pwsh', SID, false)).toBe(
      `& $env:CLAUDE_BIN --resume ${SID}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN --session-id ${SID}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN } }`
    )
    expect(claudeChain('cmd', SID, true)).toBe(
      `"%CLAUDE_BIN%" --session-id ${SID} || "%CLAUDE_BIN%" --resume ${SID} || "%CLAUDE_BIN%"`
    )
    expect(claudeChain('unix', '', false)).toBe(`"$CLAUDE_BIN"`)
    expect(claudeChain('wsl', SID, false)).toBe(`claude --resume ${SID} || claude --session-id ${SID} || claude`)
    expect(claudeChain('ssh', '', false, '', '/opt/claude')).toBe('/opt/claude')
  })

  for (const kind of ['pwsh', 'cmd', 'unix'] as const) {
    it(`${kind}: keeps the ops flags on all three steps`, () => {
      const extra = quoteArgs(kind, claudeOpsFlags(kind === 'unix' ? UNIX_PATH : WIN_PATH))
      const line = claudeChain(kind, SID, false, extra)
      expect(count(line, extra)).toBe(3)
      expect(count(line, 'mcp__ops__*')).toBe(3)
      expect(count(line, '--strict-mcp-config')).toBe(3)
    })
  }

  it('pwsh: the exact ops launch line', () => {
    const extra = quoteArgs('pwsh', claudeOpsFlags(WIN_PATH))
    expect(claudeChain('pwsh', SID, true, extra)).toBe(
      `& $env:CLAUDE_BIN --session-id ${SID} ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN --resume ${SID} ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN ${extra} } }`
    )
  })

  it('keeps the flags on a launch with no session id', () => {
    const extra = quoteArgs('unix', claudeOpsFlags(UNIX_PATH))
    expect(claudeChain('unix', '', false, extra)).toBe(`"$CLAUDE_BIN" ${extra}`)
  })
})

describe('claudeChain with the first message', () => {
  const extra = quoteArgs('pwsh', claudeOpsFlags(WIN_PATH))

  it('pwsh: the prompt rides on the create step only, ahead of the ops flags', () => {
    expect(claudeChain('pwsh', SID, true, extra, undefined, true)).toBe(
      `& $env:CLAUDE_BIN --session-id ${SID} "$env:ARGOS_INITIAL_PROMPT" ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN --resume ${SID} ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN ${extra} } }`
    )
    expect(claudeChain('powershell', SID, true, '', undefined, true)).toBe(
      `& $env:CLAUDE_BIN --session-id ${SID} "$env:ARGOS_INITIAL_PROMPT"; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN --resume ${SID}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN } }`
    )
  })

  it('cmd and unix: the exact create lines', () => {
    expect(claudeChain('cmd', SID, true, '', undefined, true)).toBe(
      `"%CLAUDE_BIN%" --session-id ${SID} "%ARGOS_INITIAL_PROMPT%" || "%CLAUDE_BIN%" --resume ${SID} || "%CLAUDE_BIN%"`
    )
    expect(claudeChain('unix', SID, true, '', undefined, true)).toBe(
      `"$CLAUDE_BIN" --session-id ${SID} "$ARGOS_INITIAL_PROMPT" || "$CLAUDE_BIN" --resume ${SID} || "$CLAUDE_BIN"`
    )
  })

  it('never puts it on a resume or the bare fallback', () => {
    for (const kind of ['pwsh', 'cmd', 'unix'] as const) {
      const line = claudeChain(kind, SID, false, '', undefined, true)
      expect(line.split('ARGOS_INITIAL_PROMPT').length - 1).toBe(1)
      expect(line).toContain(`--session-id ${SID} ${initialPromptArg(kind)}`)
      expect(line).not.toContain(`--resume ${SID} ${initialPromptArg(kind)}`)
    }
  })

  it('a launch with no session id carries it on its one step', () => {
    expect(claudeChain('unix', '', false, '', undefined, true)).toBe('"$CLAUDE_BIN" "$ARGOS_INITIAL_PROMPT"')
    expect(claudeChain('pwsh', '', false, extra, undefined, true)).toBe(`& $env:CLAUDE_BIN "$env:ARGOS_INITIAL_PROMPT" ${extra}`)
  })

  it('is left off wsl and ssh, where the pty env does not reach the CLI', () => {
    expect(initialPromptArg('wsl')).toBeNull()
    expect(initialPromptArg('ssh')).toBeNull()
    expect(claudeChain('wsl', SID, true, '', undefined, true)).toBe(claudeChain('wsl', SID, true))
  })
})

describe('claudeChain resuming an ops run', () => {
  it('pwsh: the resume message on the resume step, the fallback one on create, flags on all three', () => {
    const extra = quoteArgs('pwsh', claudeOpsFlags(WIN_PATH))
    expect(claudeChain('pwsh', SID, false, extra, undefined, true, true)).toBe(
      `& $env:CLAUDE_BIN --resume ${SID} "$env:ARGOS_RESUME_PROMPT" ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN --session-id ${SID} "$env:ARGOS_INITIAL_PROMPT" ${extra}; if ($LASTEXITCODE -ne 0) { & $env:CLAUDE_BIN ${extra} } }`
    )
  })

  it('cmd and unix: the exact resume lines', () => {
    expect(claudeChain('cmd', SID, false, '', undefined, true, true)).toBe(
      `"%CLAUDE_BIN%" --resume ${SID} "%ARGOS_RESUME_PROMPT%" || "%CLAUDE_BIN%" --session-id ${SID} "%ARGOS_INITIAL_PROMPT%" || "%CLAUDE_BIN%"`
    )
    expect(claudeChain('unix', SID, false, '', undefined, true, true)).toBe(
      `"$CLAUDE_BIN" --resume ${SID} "$ARGOS_RESUME_PROMPT" || "$CLAUDE_BIN" --session-id ${SID} "$ARGOS_INITIAL_PROMPT" || "$CLAUDE_BIN"`
    )
  })

  it('the resume message alone, each prompt right after its session flag', () => {
    for (const kind of ['pwsh', 'powershell', 'cmd', 'unix'] as const) {
      const extra = quoteArgs(kind, claudeOpsFlags(kind === 'unix' ? UNIX_PATH : WIN_PATH))
      const line = claudeChain(kind, SID, false, extra, undefined, false, true)
      expect(line).toContain(`--resume ${SID} ${initialPromptArg(kind, 'ARGOS_RESUME_PROMPT')} ${extra}`)
      expect(line).toContain(`--session-id ${SID} ${extra}`)
      expect(line).not.toContain('ARGOS_INITIAL_PROMPT')
      expect(line.split(extra).length - 1).toBe(3)
    }
  })

  it('is left off wsl and ssh too', () => {
    expect(claudeChain('wsl', SID, false, '', 'claude', true, true)).toBe(claudeChain('wsl', SID, false, '', 'claude'))
  })
})

describe('initialPromptValue', () => {
  it('passes a POSIX shell the text whole', () => {
    expect(initialPromptValue('unix', ' say "hi"\nthen $stop ')).toBe('say "hi"\nthen $stop')
  })

  it('on Windows folds line breaks and double quotes, which a .cmd shim would cut at', () => {
    for (const kind of ['pwsh', 'powershell', 'cmd'] as const) {
      expect(initialPromptValue(kind, 'fix "the" bug\r\n\r\n  then test it')).toBe("fix 'the' bug then test it")
    }
  })

  it('leaves to typing what the command line cannot carry', () => {
    expect(initialPromptValue('pwsh', undefined)).toBeNull()
    expect(initialPromptValue('pwsh', '  \n ')).toBeNull()
    expect(initialPromptValue('unix', '--help me')).toBeNull()
    expect(initialPromptValue('wsl', 'hello')).toBeNull()
    expect(initialPromptValue('ssh', 'hello')).toBeNull()
  })

  it('on Windows types in a prompt ending in a backslash, which the command line cannot carry as written', () => {
    for (const kind of ['pwsh', 'powershell', 'cmd'] as const) {
      expect(initialPromptValue(kind, 'check the backups in D:\\backups\\')).toBeNull()
      expect(initialPromptValue(kind, 'check D:\\\\')).toBeNull()
      // A backslash anywhere else is only a character.
      expect(initialPromptValue(kind, 'check D:\\backups\\ now')).toBe('check D:\\backups\\ now')
    }
    expect(initialPromptValue('unix', 'check /srv/x\\')).toBe('check /srv/x\\')
  })

  it("on Windows types in what a batch file's cmd.exe would expand or split on", () => {
    for (const kind of ['pwsh', 'powershell'] as const) {
      expect(initialPromptValue(kind, 'use %PATH% here')).toBeNull()
      expect(initialPromptValue(kind, 'R&D')).toBeNull()
      expect(initialPromptValue(kind, 'stop at 80% disk')).toBe('stop at 80% disk')
      expect(initialPromptValue(kind, 'build & test, Jo\u00e3o\u2019s branch')).toBe('build & test, Jo\u00e3o\u2019s branch')
    }
  })
})

describe('nativeArgProblem: what a token may hold to arrive whole', () => {
  const ok = (kind: Parameters<typeof nativeArgProblem>[0], v: string, batch = true): boolean => !nativeArgProblem(kind, v, batch)

  it('POSIX shells carry anything but NUL', () => {
    for (const kind of ['unix', 'wsl', 'ssh'] as const) {
      for (const v of ['', 'a b\\', `it's "x" $(y) \`z\``, 'Jo\u00e3o\n%PATH%&|<>^', 'C:\\']) expect(ok(kind, v)).toBe(true)
      expect(ok(kind, 'a\0b')).toBe(false)
    }
  })

  it('PowerShell: refuses a double quote, a line break, an empty token, and a final backslash it would wrap', () => {
    for (const kind of ['pwsh', 'powershell'] as const) {
      expect(ok(kind, 'C:\\Users\\Jo\u00e3o Leite\\AppData\\Roaming\\argos\\ops.json')).toBe(true)
      expect(ok(kind, 'C:\\O\u2019Brien\\x \u2018y\u2019')).toBe(true)
      expect(ok(kind, 'C:\\')).toBe(true)
      expect(ok(kind, 'C:\\ab\\')).toBe(true)
      expect(ok(kind, 'C:\\a b\\')).toBe(false)
      expect(ok(kind, 'a"b')).toBe(false)
      expect(ok(kind, 'a\nb')).toBe(false)
      expect(ok(kind, '')).toBe(false)
    }
  })

  it('PowerShell to a batch file: refuses a possible %NAME%, and & | < > ^ in an argument it leaves bare', () => {
    for (const v of ['50%PATH%', 'a %x% b', 'R&D', 'a|b', 'a<b', 'a>b', 'a^b']) {
      expect(ok('pwsh', v)).toBe(false)
      expect(ok('pwsh', v, false)).toBe(true)
    }
    expect(ok('pwsh', 'R & D')).toBe(true)
    expect(ok('pwsh', 'a ^ b')).toBe(true)
    expect(ok('pwsh', '80%')).toBe(true)
  })

  it('cmd: refuses a double quote, a possible %NAME%, and a final backslash', () => {
    expect(ok('cmd', 'C:\\R&D dir\\x.json')).toBe(true)
    expect(ok('cmd', 'C:\\80% dir\\x.json')).toBe(true)
    for (const v of ['a"b', '50%x%', 'C:\\', 'C:\\a b\\', '']) expect(ok('cmd', v)).toBe(false)
  })

  it('quoteArgs refuses a line rather than build one on which a token would not arrive whole', () => {
    expect(() => quoteArgs('pwsh', ['--add-dir', 'C:\\a b\\'])).toThrow(UnsafeShellArgError)
    expect(() => quoteArgs('cmd', ['--mcp-config', 'C:\\%x%\\c.json'])).toThrow(UnsafeShellArgError)
    let caught: unknown
    try {
      quoteArgs('powershell', ['ok', 'a"b'])
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(UnsafeShellArgError)
    expect((caught as UnsafeShellArgError).arg).toBe('a"b')
    expect(quoteArgs('pwsh', ['R&D'], false)).toBe(`'R&D'`)
  })
})

describe('quotePwsh', () => {
  it('doubles every quote PowerShell ends a single-quoted string on', () => {
    expect(quotePwsh('a\'b\u2018c\u2019d\u201Ae\u201Bf')).toBe("'a''b\u2018\u2018c\u2019\u2019d\u201A\u201Ae\u201B\u201Bf'")
    expect(quotePwsh('Jo\u00e3o "x" $y `z')).toBe("'Jo\u00e3o \"x\" $y `z'")
  })
})

describe('withOpsEnvPrefix', () => {
  it('puts quoted assignments in front of the command', () => {
    expect(
      withOpsEnvPrefix('claude', { ARGOS_OPS_PIPE: '/run/user/1000/argos-ops-ab', ARGOS_OPS_TOKEN: "t'k" })
    ).toBe(`ARGOS_OPS_PIPE='/run/user/1000/argos-ops-ab' ARGOS_OPS_TOKEN='t'\\''k' claude`)
  })

  it('drops a name that is not a shell identifier, and is a no-op with no env', () => {
    expect(withOpsEnvPrefix('claude', { 'A;rm -rf /': 'x', OK: 'y' })).toBe(`OK='y' claude`)
    expect(withOpsEnvPrefix('claude', {})).toBe('claude')
  })

  it('reaches every step when used as the wsl/ssh bin', () => {
    const bin = withOpsEnvPrefix('claude', { ARGOS_OPS_TOKEN: 'tok' })
    const line = claudeChain('wsl', SID, false, '', bin)
    expect(line.split(`ARGOS_OPS_TOKEN='tok' claude`).length - 1).toBe(3)
  })
})

describe('typedLaunchLine', () => {
  it('ends the shell with the chain, keeping its fallbacks', () => {
    expect(typedLaunchLine(claudeChain('wsl', SID, false))).toBe(
      `clear; PROMPT_COMMAND='exit $?'; claude --resume ${SID} || claude --session-id ${SID} || claude; exit $?\n`
    )
  })

  it('wraps codex, agy and an ssh cd + chain the same way', () => {
    expect(typedLaunchLine('agy')).toBe(`clear; PROMPT_COMMAND='exit $?'; agy; exit $?\n`)
    expect(typedLaunchLine(`cd '/srv/app' && ( /opt/claude )`)).toBe(
      `clear; PROMPT_COMMAND='exit $?'; cd '/srv/app' && ( /opt/claude ); exit $?\n`
    )
  })
})

describe('opsLaunchRefusal', () => {
  const ops = { env: { ARGOS_OPS_PIPE: 'p', ARGOS_OPS_TOKEN: 't' }, mcpConfigPath: WIN_PATH }

  it('refuses an ops launch on Antigravity, in any shell', () => {
    expect(opsLaunchRefusal({ ops, provider: 'gemini', cwd: 'C:\\work' }, 'win32')).toBe(OPS_NO_ANTIGRAVITY_ERROR)
    expect(opsLaunchRefusal({ ops, provider: 'gemini' }, 'linux')).toBe(OPS_NO_ANTIGRAVITY_ERROR)
    expect(opsLaunchRefusal({ ops, provider: 'gemini', remoteHostId: 'h1' }, 'win32')).toBe(OPS_NO_ANTIGRAVITY_ERROR)
    expect(opsLaunchRefusal({ provider: 'gemini', cwd: 'C:\\work' }, 'win32')).toBeNull()
  })

  it('allows Claude Code and Codex in a local shell', () => {
    expect(opsLaunchRefusal({ ops, provider: 'claude', cwd: 'C:\\work' }, 'win32')).toBeNull()
    expect(opsLaunchRefusal({ ops, provider: 'codex', cwd: 'C:\\work' }, 'win32')).toBeNull()
  })

  it('refuses an ops launch over ssh', () => {
    expect(opsLaunchRefusal({ ops, remoteHostId: 'h1' }, 'win32')).toBe(OPS_LOCAL_ONLY_ERROR)
    expect(opsLaunchRefusal({ ops, remoteHostId: 'h1' }, 'linux')).toBe(OPS_LOCAL_ONLY_ERROR)
  })

  it('refuses an ops launch in WSL, explicit or through a share path', () => {
    expect(opsLaunchRefusal({ ops, wslDistro: 'Ubuntu' }, 'win32')).toBe(OPS_LOCAL_ONLY_ERROR)
    expect(opsLaunchRefusal({ ops, cwd: '\\\\wsl.localhost\\Ubuntu\\home\\jo' }, 'win32')).toBe(OPS_LOCAL_ONLY_ERROR)
    expect(opsLaunchRefusal({ ops, cwd: '\\\\wsl$\\Ubuntu' }, 'win32')).toBe(OPS_LOCAL_ONLY_ERROR)
  })

  it('allows a local shell, and has nothing to say without ops', () => {
    expect(opsLaunchRefusal({ ops, cwd: 'C:\\work' }, 'win32')).toBeNull()
    expect(opsLaunchRefusal({ ops, wslDistro: 'Ubuntu' }, 'linux')).toBeNull()
    expect(opsLaunchRefusal({ remoteHostId: 'h1' }, 'win32')).toBeNull()
  })
})

describe('isOpsLaunch', () => {
  it('accepts the contract shape and rejects anything else', () => {
    expect(isOpsLaunch({ env: { ARGOS_OPS_TOKEN: 't' }, mcpConfigPath: '/x.json' })).toBe(true)
    expect(isOpsLaunch({ env: {}, mcpConfigPath: '' })).toBe(false)
    expect(isOpsLaunch({ env: { A: 1 }, mcpConfigPath: '/x.json' })).toBe(false)
    expect(isOpsLaunch({ env: {}, mcpConfigPath: '/x.json', onBase: true })).toBe(true)
    expect(isOpsLaunch({ env: {}, mcpConfigPath: '/x.json', onBase: 'yes' })).toBe(false)
    expect(isOpsLaunch({ mcpConfigPath: '/x.json' })).toBe(false)
    expect(isOpsLaunch(null)).toBe(false)
  })
})

describe('opsPluginSettings', () => {
  it('switches off every plugin the user enables, and only those', () => {
    const user = { enabledPlugins: { 'mempalace@mempalace': true, 'wm-hud@wm-devsecops': true, 'old@x': false }, statusLine: {} }
    expect(opsPluginSettings(user)).toEqual({ enabledPlugins: { 'mempalace@mempalace': false, 'wm-hud@wm-devsecops': false } })
  })

  it('is null when nothing is enabled or the settings are not an object', () => {
    expect(opsPluginSettings({})).toBeNull()
    expect(opsPluginSettings({ enabledPlugins: { a: false } })).toBeNull()
    expect(opsPluginSettings(null)).toBeNull()
    expect(opsPluginSettings('x')).toBeNull()
  })
})

describe('claudeOpsFlags with a settings overlay', () => {
  it('puts --settings before the list flags that would swallow it', () => {
    const f = claudeOpsFlags('/m.json', '/s.json')
    expect(f.slice(0, 7)).toEqual(['--mcp-config', '/m.json', '--strict-mcp-config', '--permission-mode', 'default', '--settings', '/s.json'])
    expect(f.indexOf('--settings')).toBeLessThan(f.indexOf('--allowedTools'))
  })

  it('leaves --settings out without an overlay', () => {
    expect(claudeOpsFlags('/m.json')).not.toContain('--settings')
  })
})

describe('safeResumeId', () => {
  it('takes the UUIDs the CLIs write', () => {
    expect(safeResumeId(SID)).toBe(SID)
    expect(safeResumeId('18cce8d0-5d85-434f-9c35-545b02edda1b')).toBe('18cce8d0-5d85-434f-9c35-545b02edda1b')
  })

  it('refuses an id the CLI would read as a flag of its own', () => {
    expect(safeResumeId('--dangerously-skip-permissions')).toBeNull()
    expect(safeResumeId('-p')).toBeNull()
  })

  it('refuses anything that is not a short run of letters, digits and dashes', () => {
    for (const v of ['', 'a b', 'a;b', 'a'.repeat(129), 42, null, undefined]) expect(safeResumeId(v)).toBeNull()
  })
})

describe('opsLaunchFromWindow', () => {
  const root = path.join(os.tmpdir(), 'argos-user', 'ops-mcp')
  const config = path.join(root, 't1', 'run-1', 'claude.json')
  const env = { ARGOS_OPS_PIPE: 'pipe', ARGOS_OPS_TOKEN: 'tok', MCP_TOOL_TIMEOUT: '1800000' }

  it('lets through a launch whose config main wrote for this terminal', () => {
    expect(opsLaunchFromWindow({ env, mcpConfigPath: config }, 't1', root)).toEqual({ env, mcpConfigPath: config })
    expect(opsLaunchFromWindow({ env, mcpConfigPath: config, onBase: true }, 't1', root)).toEqual({ env, mcpConfigPath: config, onBase: true })
  })

  it('hands the CLI only the names an ops session gives out', () => {
    const r = opsLaunchFromWindow({ env: { ...env, SOMETHING_ELSE: 'x' }, mcpConfigPath: config }, 't1', root)
    expect(r?.env).toEqual(env)
  })

  it('refuses a config main did not write for this terminal', () => {
    expect(opsLaunchFromWindow({ env, mcpConfigPath: path.join(root, 't2', 'run-1', 'claude.json') }, 't1', root)).toBeNull()
    expect(opsLaunchFromWindow({ env, mcpConfigPath: path.join(root, 't1', '..', 't2', 'claude.json') }, 't1', root)).toBeNull()
    expect(opsLaunchFromWindow({ env, mcpConfigPath: path.join(os.tmpdir(), 'elsewhere.json') }, 't1', root)).toBeNull()
    expect(opsLaunchFromWindow({ env, mcpConfigPath: 'claude.json' }, 't1', root)).toBeNull()
  })

  it('refuses what is not a launch at all', () => {
    expect(opsLaunchFromWindow({ env: { A: 1 }, mcpConfigPath: config }, 't1', root)).toBeNull()
    expect(opsLaunchFromWindow(null, 't1', root)).toBeNull()
  })
})
