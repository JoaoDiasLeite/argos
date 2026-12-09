import { describe, expect, it } from 'vitest'
import { claudeHelpConfinesRun, decideForgeTextRun, providerDisplayName, type ForgeTextRunInput } from './forge-text-run-pure'
import { PROVIDER_IDS, type ProviderId } from '../shared/providers'

const MODEL: Record<ProviderId, string> = {
  claude: 'claude-opus-5-5',
  codex: 'gpt-5.6-sol',
  gemini: 'gemini-3.1-pro-preview'
}
const CLAUDE_MODEL = 'claude-sonnet-5-5'

function input(provider: ProviderId, over: Partial<ForgeTextRunInput> = {}): ForgeTextRunInput {
  return {
    model: MODEL[provider],
    provider,
    accountId: `${provider}-account`,
    place: 'local',
    claudeEnabled: true,
    claudeModel: CLAUDE_MODEL,
    ...over
  }
}

describe('decideForgeTextRun', () => {
  type Expected = 'as-asked' | 'on-claude' | 'no-claude' | 'wsl-cli'
  type Row = [ProviderId, 'local' | 'wsl', boolean, boolean | undefined, Expected]
  // Every combination of the inputs that decide, written out: provider, place, Claude Code
  // switched on, the distro CLI takes the confining flags (WSL only), outcome.
  const rows: Row[] = [
    ['claude', 'local', true, undefined, 'as-asked'],
    ['claude', 'local', false, undefined, 'as-asked'],
    ['claude', 'wsl', true, true, 'as-asked'],
    ['claude', 'wsl', true, false, 'wsl-cli'],
    ['claude', 'wsl', true, undefined, 'wsl-cli'],
    ['claude', 'wsl', false, true, 'as-asked'],
    ['claude', 'wsl', false, false, 'wsl-cli'],
    ['claude', 'wsl', false, undefined, 'wsl-cli'],
    ['codex', 'local', true, undefined, 'on-claude'],
    ['codex', 'local', false, undefined, 'no-claude'],
    ['codex', 'wsl', true, true, 'on-claude'],
    ['codex', 'wsl', true, false, 'wsl-cli'],
    ['codex', 'wsl', true, undefined, 'wsl-cli'],
    ['codex', 'wsl', false, true, 'no-claude'],
    ['codex', 'wsl', false, false, 'no-claude'],
    ['codex', 'wsl', false, undefined, 'no-claude'],
    ['gemini', 'local', true, undefined, 'on-claude'],
    ['gemini', 'local', false, undefined, 'no-claude'],
    ['gemini', 'wsl', true, true, 'on-claude'],
    ['gemini', 'wsl', true, false, 'wsl-cli'],
    ['gemini', 'wsl', true, undefined, 'wsl-cli'],
    ['gemini', 'wsl', false, true, 'no-claude'],
    ['gemini', 'wsl', false, false, 'no-claude'],
    ['gemini', 'wsl', false, undefined, 'no-claude']
  ]
  const table = rows.map(([provider, place, claudeEnabled, wslCliConfines, expected]) => ({
    provider,
    place,
    claudeEnabled,
    wslCliConfines,
    expected
  }))

  it('covers every provider, place and capability once', () => {
    expect(PROVIDER_IDS).toHaveLength(3)
    const keys = new Set(rows.map((r) => r.slice(0, 4).join('|')))
    expect(keys.size).toBe(rows.length)
    expect(rows).toHaveLength(PROVIDER_IDS.length * (2 + 2 * 3))
  })

  for (const row of table) {
    const name = `${row.provider}, ${row.place}, Claude Code ${row.claudeEnabled ? 'on' : 'off'}${
      row.place === 'wsl' ? `, distro CLI confines: ${String(row.wslCliConfines)}` : ''
    } -> ${row.expected}`
    it(name, () => {
      const d = decideForgeTextRun(
        input(row.provider, { place: row.place, claudeEnabled: row.claudeEnabled, wslCliConfines: row.wslCliConfines })
      )
      switch (row.expected) {
        case 'as-asked':
          expect(d).toEqual({ run: true, model: MODEL.claude, accountId: 'claude-account' })
          break
        case 'on-claude':
          // The other provider's account is not carried over to Claude Code.
          expect(d).toEqual({ run: true, model: CLAUDE_MODEL, movedFrom: row.provider })
          break
        case 'no-claude':
        case 'wsl-cli':
          expect(d).toEqual({ run: false, reason: row.expected, provider: row.provider })
          break
      }
    })
  }

  it('never runs on Codex or Antigravity, wherever and whatever is switched on', () => {
    for (const row of table) {
      const d = decideForgeTextRun(
        input(row.provider, { place: row.place, claudeEnabled: row.claudeEnabled, wslCliConfines: row.wslCliConfines })
      )
      if (d.run) expect(d.model.startsWith('claude-')).toBe(true)
    }
  })

  it('never runs in WSL unless the distro CLI was found to take the confining flags', () => {
    for (const row of table.filter((r) => r.place === 'wsl' && r.wslCliConfines !== true)) {
      const d = decideForgeTextRun(
        input(row.provider, { place: 'wsl', claudeEnabled: row.claudeEnabled, wslCliConfines: row.wslCliConfines })
      )
      expect(d.run).toBe(false)
    }
  })
})

describe('providerDisplayName', () => {
  it('names each provider as the app does', () => {
    expect(providerDisplayName('codex')).toBe('Codex')
    expect(providerDisplayName('gemini')).toBe('Antigravity')
    expect(providerDisplayName('claude')).toBe('Claude Code')
  })
})

// The lines that matter of `claude --help` from Claude Code 2.1.178.
const HELP = [
  'Usage: claude [options] [command] [prompt]',
  '  --allowedTools, --allowed-tools <tools...>',
  '                                        Comma or space-separated list of tool names to allow',
  '  --mcp-config <configs...>             Load MCP servers from JSON files or',
  '                                        strings (space-separated)',
  '  --permission-mode <mode>              Permission mode to use for the session',
  '                                        (choices: "acceptEdits", "auto",',
  '                                        "bypassPermissions", "default",',
  '                                        "dontAsk", "plan")',
  '  --setting-sources <sources>           Comma-separated list of setting sources',
  '                                        to load (user, project, local).',
  '  --strict-mcp-config                   Only use MCP servers from --mcp-config,',
  '                                        ignoring all other MCP configurations',
  '  --tools <tools...>                    Specify the list of available tools from'
].join('\n')

describe('claudeHelpConfinesRun', () => {
  it('accepts a CLI that lists every confining flag and the dontAsk mode', () => {
    expect(claudeHelpConfinesRun(HELP)).toBe(true)
  })

  it('refuses a CLI that lacks any one of them', () => {
    const drops = [
      '  --allowedTools, --allowed-tools <tools...>',
      '  --mcp-config <configs...>             Load MCP servers from JSON files or',
      '  --permission-mode <mode>              Permission mode to use for the session',
      '  --setting-sources <sources>           Comma-separated list of setting sources',
      '  --strict-mcp-config                   Only use MCP servers from --mcp-config,',
      '  --tools <tools...>                    Specify the list of available tools from'
    ]
    for (const line of drops) expect(claudeHelpConfinesRun(HELP.replace(line, '')), line).toBe(false)
    expect(claudeHelpConfinesRun(HELP.replace('"dontAsk", ', ''))).toBe(false)
  })

  it('does not take a flag named only in prose for the flag itself', () => {
    const prose = HELP.replace('  --strict-mcp-config                   Only use MCP servers from --mcp-config,', '')
      .replace('  --tools <tools...>', '  Use --strict-mcp-config and --tools <x> together.\n  --toolsx <tools...>')
    expect(claudeHelpConfinesRun(prose)).toBe(false)
  })

  it('refuses an empty or unreadable help', () => {
    expect(claudeHelpConfinesRun('')).toBe(false)
    expect(claudeHelpConfinesRun('claude: command not found')).toBe(false)
  })
})
