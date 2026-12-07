import { afterEach, describe, expect, it, vi } from 'vitest'

// config.ts imports electron; the policy only needs the default model and its provider.
vi.mock('./config', () => ({
  getConfig: () => ({ defaultModel: 'claude-sonnet-5-5' }),
  isProviderEnabled: () => true,
  providerFor: () => 'claude',
  MODELS: []
}))

import { resolvePolicy } from './ai-policy'
import { buildClaudeSdkOptions } from './providers/claude-options-pure'
import {
  BACKFILL_TIMEOUT_MS,
  FORGE_READ_TOOLS,
  backfillRunRequest,
  forgeReadToolNames,
  forgeServerConfig,
  remoteForPrompt,
  withTimeout,
  wslBackfillCwd
} from './sprint-backfill-run-pure'

const FORGE_CONFIG = { command: 'npx', args: ['-y', 'some-gitlab-mcp'] }

function backfillOptions(serverName = 'wm-git-mcp') {
  const abortController = new AbortController()
  const req = {
    prompt: 'x',
    ...backfillRunRequest({
      policy: resolvePolicy({ profile: 'mcp-ask', mcpToolNames: forgeReadToolNames(serverName, 'gitlab') }),
      serverName,
      serverConfig: FORGE_CONFIG,
      home: '/home/someone'
    }),
    env: {},
    abortController
  }
  return { options: buildClaudeSdkOptions(req), abortController }
}

describe('the backfill run', () => {
  it('passes the SDK exactly these options', () => {
    const { options, abortController } = backfillOptions()
    expect(options).toEqual({
      model: 'claude-sonnet-5-5',
      cwd: '/home/someone',
      env: {},
      abortController,
      settingSources: [],
      permissionMode: 'dontAsk',
      tools: [],
      allowedTools: FORGE_READ_TOOLS.gitlab.map((t) => `mcp__wm-git-mcp__${t}`),
      maxTurns: 15,
      mcpServers: { 'wm-git-mcp': FORGE_CONFIG },
      persistSession: false,
      strictMcpConfig: true
    })
  })

  it('attaches the forge server alone, loads no settings and never bypasses permissions', () => {
    const { options } = backfillOptions()
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['wm-git-mcp'])
    expect(options.settingSources).toEqual([])
    expect(options.permissionMode).not.toBe('bypassPermissions')
    expect(options.tools).toEqual([])
    for (const t of ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'Grep', 'Glob']) {
      expect(options.allowedTools).not.toContain(t)
    }
    // No whole-server approval (`mcp__wm-git-mcp`), which would take its write tools too.
    for (const t of options.allowedTools ?? []) expect(t).toMatch(/^mcp__wm-git-mcp__[a-z_]+$/)
  })

  it('bounds the run at three minutes, like the WSL run', () => {
    expect(BACKFILL_TIMEOUT_MS).toBe(180_000)
  })
})

describe('forge read tools', () => {
  it('names only list, get and search tools, for both forges', () => {
    for (const forge of ['gitlab', 'github'] as const) {
      for (const tool of FORGE_READ_TOOLS[forge]) {
        expect(tool).toMatch(/^(list|get|search|my|read|view)_|^gitlab_search$|_read$/)
        expect(tool).not.toMatch(/create|update|delete|write|edit|close|approve|comment|note|push|fork|assign|label|merge_merge/)
      }
    }
  })

  it('carries the issue and the merge/pull request listing each prompt asks for', () => {
    expect(FORGE_READ_TOOLS.gitlab).toEqual(expect.arrayContaining(['list_issues', 'list_merge_requests', 'list_projects', 'read_issue', 'view_merge_request']))
    expect(FORGE_READ_TOOLS.github).toEqual(expect.arrayContaining(['list_issues', 'list_pull_requests', 'search_repositories']))
  })

  it('prefixes them with the server name, odd characters made underscores', () => {
    expect(forgeReadToolNames('github', 'github')[0]).toBe('mcp__github__get_me')
    expect(forgeReadToolNames('my gitlab.server', 'gitlab')[0]).toBe('mcp__my_gitlab_server__list_projects')
  })
})

describe('forgeServerConfig', () => {
  it("prefers the project's own entry by that name", () => {
    const own = { url: 'https://own' }
    expect(forgeServerConfig('gitlab', { url: 'https://picked' }, { gitlab: own, obsidian: {} })).toBe(own)
  })

  it('falls back to the picked config, and never brings the other servers along', () => {
    const picked = { url: 'https://picked' }
    expect(forgeServerConfig('gitlab', picked, { obsidian: { command: 'x' } })).toBe(picked)
  })

  it('is null when there is no usable config', () => {
    expect(forgeServerConfig('gitlab', undefined, {})).toBeNull()
    expect(forgeServerConfig('gitlab', 'nope', { gitlab: ['x'] })).toBeNull()
  })
})

describe('wslBackfillCwd', () => {
  it("runs in the distro's home, unless the forge server is kept under the project", () => {
    expect(wslBackfillCwd('global', '/mnt/c/src/app')).toBeUndefined()
    expect(wslBackfillCwd(undefined, '/mnt/c/src/app')).toBeUndefined()
    expect(wslBackfillCwd('project', '/mnt/c/src/app')).toBe('/mnt/c/src/app')
  })
})

describe('remoteForPrompt', () => {
  it('takes a credential out of an https remote', () => {
    expect(remoteForPrompt('https://oauth2:glpat-secret@gitlab.example.pt/group/repo.git')).toBe(
      'https://gitlab.example.pt/group/repo.git'
    )
  })

  it('leaves ssh and plain remotes alone, and an absent one empty', () => {
    expect(remoteForPrompt('git@gitlab.example.pt:group/repo.git')).toBe('git@gitlab.example.pt:group/repo.git')
    expect(remoteForPrompt(' https://github.com/o/r ')).toBe('https://github.com/o/r')
    expect(remoteForPrompt(null)).toBe('')
  })
})

describe('withTimeout', () => {
  afterEach(() => vi.useRealTimers())

  it('answers with the work when it settles in time', async () => {
    const abort = new AbortController()
    await expect(withTimeout(Promise.resolve('done'), abort, 1000)).resolves.toBe('done')
    expect(abort.signal.aborted).toBe(false)
  })

  it('aborts and answers null when the work hangs past the bound', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const hung = new Promise<string>(() => {})
    const res = withTimeout(hung, abort, 5000)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(res).resolves.toBeNull()
    expect(abort.signal.aborted).toBe(true)
    expect(abort.signal.reason).toBe('timeout')
  })

  it('answers null at once when the controller was already aborted', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(withTimeout(new Promise<string>(() => {}), abort, 60_000)).resolves.toBeNull()
  })

  it('passes a rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), new AbortController(), 1000)).rejects.toThrow('boom')
  })
})
