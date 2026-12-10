import { describe, expect, it, vi } from 'vitest'

// config.ts imports electron; the policy only needs the default model and the
// provider of a model id.
const cfg = vi.hoisted(() => ({ defaultModel: 'claude-sonnet-5-5' }))
vi.mock('./config', () => ({
  getConfig: () => cfg,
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

  it('mcp-ask loads only the read-only built-ins and approves the MCP servers', () => {
    const p = resolvePolicy({ profile: 'mcp-ask', mcpServerNames: ['gitlab'] })
    expect(p.tools).toEqual(['Read', 'Grep', 'Glob'])
    for (const t of MUTATING) expect(p.tools).not.toContain(t)
    expect(p.allowedTools).toContain('mcp__gitlab')
  })

  it('the tools restriction reaches the SDK options for both profiles', () => {
    expect(buildClaudeSdkOptions(engineReq(resolvePolicy({ profile: 'headless-reasoning' }))).tools).toEqual([])
    expect(buildClaudeSdkOptions(engineReq(resolvePolicy({ profile: 'mcp-ask' }))).tools).toEqual([
      'Read',
      'Grep',
      'Glob'
    ])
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
    expect(resolvePolicy({ profile: 'mcp-ask', mcpServerNames: ['gitlab'] })).toEqual({
      model: 'claude-sonnet-5-5',
      settingSources: ['project', 'local'],
      tools: ['Read', 'Grep', 'Glob'],
      allowedTools: ['mcp__gitlab', 'Read', 'Grep', 'Glob'],
      maxTurns: 15,
      strictMcpConfig: true,
      persistSession: false
    })
  })

  it('a spread policy keeps the account connectors out and leaves no session file', () => {
    for (const profile of ['headless-reasoning', 'mcp-ask'] as const) {
      const opts = buildClaudeSdkOptions(engineReq(resolvePolicy({ profile })))
      expect(opts.strictMcpConfig).toBe(true)
      expect(opts.persistSession).toBe(false)
    }
  })

  it('clamps headless-reasoning to the cheap tier', () => {
    expect(resolvePolicy({ profile: 'headless-reasoning', requestedModel: 'claude-opus-5-5' }).model).toBe(
      'claude-sonnet-5-5'
    )
  })
})
