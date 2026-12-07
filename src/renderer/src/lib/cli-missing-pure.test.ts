import { describe, expect, it } from 'vitest'
import { CLI_INSTALL, cliNotFoundInOutput } from './cli-missing-pure'

describe('cliNotFoundInOutput', () => {
  it('reads PowerShell, cmd, bash, zsh and sh', () => {
    expect(
      cliNotFoundInOutput(
        'claude',
        "claude : The term 'claude' is not recognized as the name of a cmdlet, function, script file, or operable program."
      )
    ).toBe(true)
    expect(cliNotFoundInOutput('codex', "'codex' is not recognized as an internal or external command,")).toBe(true)
    expect(cliNotFoundInOutput('claude', 'bash: claude: command not found')).toBe(true)
    expect(cliNotFoundInOutput('claude', 'zsh: command not found: claude')).toBe(true)
    expect(cliNotFoundInOutput('agy', 'sh: 1: agy: not found')).toBe(true)
  })

  it('sees through colour codes', () => {
    expect(cliNotFoundInOutput('codex', '\x1b[31mbash: codex: command not found\x1b[0m\r\n')).toBe(true)
  })

  it('does not take another program, or a normal start, for it', () => {
    expect(cliNotFoundInOutput('claude', 'bash: codex: command not found')).toBe(false)
    expect(cliNotFoundInOutput('claude', 'Welcome to Claude Code v2\r\n> ')).toBe(false)
    expect(cliNotFoundInOutput('claude', 'grep: foo: No such file or directory')).toBe(false)
  })
})

describe('CLI_INSTALL', () => {
  it('names the program of each provider', () => {
    expect(CLI_INSTALL.claude.bin).toBe('claude')
    expect(CLI_INSTALL.codex.command).toContain('@openai/codex')
    expect(CLI_INSTALL.gemini.bin).toBe('agy')
  })
})
