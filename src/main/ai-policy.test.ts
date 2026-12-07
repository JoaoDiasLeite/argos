import { describe, expect, it, vi } from 'vitest'

// config.ts imports electron; the policy only needs the default model and the
// provider of a model id.
const cfg = vi.hoisted(() => ({ defaultModel: 'claude-sonnet-5-5', claudeOn: true }))
vi.mock('./config', () => ({
  getConfig: () => cfg,
  isProviderEnabled: (id: string) => (id === 'claude' ? cfg.claudeOn : true),
  providerFor: (id: string | undefined) => (id?.startsWith('gpt-') ? 'codex' : id?.startsWith('gemini-') ? 'gemini' : 'claude'),
  // A slice of the bundled catalogue, in its order.
  MODELS: [
    { id: 'claude-opus-5-5', provider: 'claude' },
    { id: 'claude-sonnet-5-5', provider: 'claude' },
    { id: 'claude-haiku-4-5', provider: 'claude' },
    { id: 'gpt-6-sol', provider: 'codex' },
    { id: 'gpt-6-luna', provider: 'codex' },
    { id: 'gemini-3.1-pro-preview', provider: 'gemini' },
    { id: 'gemini-3-flash-preview', provider: 'gemini' }
  ]
}))

import { resolvePolicy } from './ai-policy'
import { buildClaudeSdkOptions } from './providers/claude-options-pure'
import type { EngineRequest } from './providers/types'

const MUTATING = ['Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch']

function engineReq(policy: ReturnType<typeof resolvePolicy>): EngineRequest {
  return {
    prompt: 'x',
    ...policy,
    cwd: '/tmp',
    env: {},
    abortController: new AbortController(),
    permissionMode: 'bypassPermissions'
  }
}

describe('resolvePolicy', () => {
  it('headless-reasoning loads no built-in tools at all', () => {
    const p = resolvePolicy({ profile: 'headless-reasoning' })
    expect(p.tools).toEqual([])
    expect(p.settingSources).toEqual([])
  })

  it('mcp-ask loads no built-in tool and no settings, and approves only the tools named', () => {
    const p = resolvePolicy({ profile: 'mcp-ask', mcpToolNames: ['mcp__gitlab__list_issues'] })
    expect(p.tools).toEqual([])
    for (const t of MUTATING) expect(p.allowedTools).not.toContain(t)
    expect(p.settingSources).toEqual([])
    expect(p.allowedTools).toEqual(['mcp__gitlab__list_issues'])
    // A whole server is never approved, even when the caller passes server names.
    expect(resolvePolicy({ profile: 'mcp-ask', mcpServerNames: ['gitlab'] }).allowedTools).toEqual([])
  })

  it('the tools restriction reaches the SDK options for both profiles', () => {
    expect(buildClaudeSdkOptions(engineReq(resolvePolicy({ profile: 'headless-reasoning' }))).tools).toEqual([])
    expect(buildClaudeSdkOptions(engineReq(resolvePolicy({ profile: 'mcp-ask' }))).tools).toEqual([])
  })

  it('assistant loads no built-in tool, approves only its own server and caps the turns', () => {
    const bare = resolvePolicy({ profile: 'assistant' })
    expect(bare.tools).toEqual([])
    expect(bare.allowedTools).toEqual([])
    expect(bare.settingSources).toEqual([])
    const withServer = resolvePolicy({ profile: 'assistant', mcpServerNames: ['argos'], requestedModel: 'claude-opus-5-5' })
    expect(withServer.tools).toEqual([])
    expect(withServer.allowedTools).toEqual(['mcp__argos'])
    expect(withServer.maxTurns).toBe(6)
    expect(withServer.model).toBe('claude-sonnet-5-5')
    expect(buildClaudeSdkOptions(engineReq(withServer)).tools).toEqual([])
  })

  it('each profile resolves to exactly this policy', () => {
    expect(resolvePolicy({ profile: 'headless-reasoning' })).toEqual({
      model: 'claude-sonnet-5-5',
      settingSources: [],
      tools: [],
      allowedTools: [],
      maxTurns: 2,
      strictMcpConfig: true,
      persistSession: false
    })
    expect(resolvePolicy({ profile: 'mcp-ask', mcpToolNames: ['mcp__gitlab__get_issue'] })).toEqual({
      model: 'claude-sonnet-5-5',
      settingSources: [],
      tools: [],
      allowedTools: ['mcp__gitlab__get_issue'],
      maxTurns: 15,
      strictMcpConfig: true,
      persistSession: false
    })
    expect(resolvePolicy({ profile: 'assistant', mcpServerNames: ['argos'] })).toEqual({
      model: 'claude-sonnet-5-5',
      settingSources: [],
      tools: [],
      allowedTools: ['mcp__argos'],
      maxTurns: 6,
      strictMcpConfig: true,
      persistSession: false
    })
  })

  it('a spread policy keeps the account connectors out and leaves no session file', () => {
    for (const profile of ['headless-reasoning', 'mcp-ask', 'assistant'] as const) {
      const opts = buildClaudeSdkOptions(engineReq(resolvePolicy({ profile })))
      expect(opts.strictMcpConfig).toBe(true)
      expect(opts.persistSession).toBe(false)
    }
  })

  describe("the assistant's model tier", () => {
    const tierModel = (assistantTier: 'fast' | 'balanced' | 'app', defaultModel: string): string => {
      cfg.defaultModel = defaultModel
      try {
        return resolvePolicy({ profile: 'assistant', mcpServerNames: ['argos'], assistantTier }).model
      } finally {
        cfg.defaultModel = 'claude-sonnet-5-5'
      }
    }

    it.each([
      // tier, default model, resolved
      ['fast', 'claude-opus-5-5', 'claude-haiku-4-5'],
      ['balanced', 'claude-opus-5-5', 'claude-sonnet-5-5'],
      ['app', 'claude-opus-5-5', 'claude-opus-5-5'],
      ['fast', 'claude-fable-5-1', 'claude-haiku-4-5'],
      ['balanced', 'claude-haiku-4-5', 'claude-haiku-4-5'],
      ['app', 'claude-fable-5-1', 'claude-fable-5-1'],
      // Another provider's default: Argos still answers on Claude, and 'app' has no Claude
      // model to mean, so it is the cheap ceiling and never the flagship.
      ['fast', 'gpt-6-sol', 'claude-haiku-4-5'],
      ['balanced', 'gpt-6-astra', 'claude-sonnet-5-5'],
      ['app', 'gpt-6-astra', 'claude-sonnet-5-5'],
      ['fast', 'gemini-3.1-pro-preview', 'claude-haiku-4-5'],
      ['balanced', 'gemini-3.1-pro-preview', 'claude-sonnet-5-5'],
      ['app', 'gemini-3.1-pro-preview', 'claude-sonnet-5-5']
    ] as const)('%s on a %s default answers with %s', (tier, def, model) => {
      expect(tierModel(tier, def)).toBe(model)
    })

    it('stays on the default provider with Claude Code switched off, which the caller refuses', () => {
      cfg.claudeOn = false
      try {
        expect(tierModel('fast', 'gpt-6-sol')).toBe('gpt-6-luna')
        expect(tierModel('balanced', 'gpt-6-astra')).toBe('gpt-5.6-luna')
        expect(tierModel('app', 'gpt-6-astra')).toBe('gpt-6-astra')
        for (const tier of ['fast', 'balanced', 'app'] as const) {
          expect(tierModel(tier, 'gemini-3.1-pro-preview').startsWith('gemini-')).toBe(true)
        }
      } finally {
        cfg.claudeOn = true
      }
    })

    it('never moves the other profiles onto Claude', () => {
      cfg.defaultModel = 'gpt-6-astra'
      try {
        expect(resolvePolicy({ profile: 'headless-reasoning' }).model).toBe('gpt-5.6-luna')
        expect(resolvePolicy({ profile: 'mcp-ask' }).model).toBe('gpt-5.6-luna')
      } finally {
        cfg.defaultModel = 'claude-sonnet-5-5'
      }
    })

    it('is balanced when no tier is given', () => {
      expect(tierModel('balanced', 'claude-opus-5-5')).toBe(resolvePolicy({ profile: 'assistant', requestedModel: 'claude-opus-5-5' }).model)
    })
  })

  it('clamps headless-reasoning to the cheap tier', () => {
    expect(resolvePolicy({ profile: 'headless-reasoning', requestedModel: 'claude-opus-5-5' }).model).toBe(
      'claude-sonnet-5-5'
    )
  })
})
