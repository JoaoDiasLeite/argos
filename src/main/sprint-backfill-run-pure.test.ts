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
  CANCEL_REASON,
  TIMEOUT_REASON,
  HeadlessRuns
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
    await expect(withTimeout(Promise.resolve('done'), abort, 1000)).resolves.toEqual({ status: 'done', value: 'done' })
    expect(abort.signal.aborted).toBe(false)
  })

  it('aborts and reads as timed out when the work hangs past the bound', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const hung = new Promise<string>(() => {})
    const res = withTimeout(hung, abort, 5000)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(res).resolves.toEqual({ status: 'timed-out' })
    expect(abort.signal.aborted).toBe(true)
    expect(abort.signal.reason).toBe(TIMEOUT_REASON)
  })

  it('reads as cancelled at once when the controller was already stopped', async () => {
    const abort = new AbortController()
    abort.abort(CANCEL_REASON)
    await expect(withTimeout(new Promise<string>(() => {}), abort, 60_000)).resolves.toEqual({ status: 'cancelled' })
  })

  it('reads as cancelled when the user stops a hanging run, before the bound', async () => {
    vi.useFakeTimers()
    const abort = new AbortController()
    const res = withTimeout(new Promise<string>(() => {}), abort, 60_000)
    abort.abort(CANCEL_REASON)
    await expect(res).resolves.toEqual({ status: 'cancelled' })
  })

  it('reads as cancelled, not as an error, when the work fails because it was stopped', async () => {
    const abort = new AbortController()
    // A fake engine: it throws as soon as its controller is aborted, as a killed process does.
    const work = new Promise<string>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const res = withTimeout(work, abort, 60_000)
    abort.abort(CANCEL_REASON)
    await expect(res).resolves.toEqual({ status: 'cancelled' })
  })

  it('keeps an answer that came before the stop', async () => {
    const abort = new AbortController()
    const res = await withTimeout(Promise.resolve('done'), abort, 60_000)
    abort.abort(CANCEL_REASON)
    expect(res).toEqual({ status: 'done', value: 'done' })
  })

  it('passes a rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), new AbortController(), 1000)).rejects.toThrow('boom')
  })
})

describe('HeadlessRuns', () => {
  it('a cancel stops the run it names, with the user reason', () => {
    const runs = new HeadlessRuns()
    const { abort } = runs.start('a')
    expect(runs.cancel('a')).toBe(true)
    expect(abort.signal.aborted).toBe(true)
    expect(abort.signal.reason).toBe(CANCEL_REASON)
  })

  it('a cancel never reaches another run', () => {
    const runs = new HeadlessRuns()
    const a = runs.start('a')
    const b = runs.start('b')
    runs.cancel('a')
    expect(a.abort.signal.aborted).toBe(true)
    expect(b.abort.signal.aborted).toBe(false)
  })

  it('a cancel for a run already over, or unknown, does nothing', () => {
    const runs = new HeadlessRuns()
    const { abort, end } = runs.start('a')
    end()
    expect(runs.cancel('a')).toBe(false)
    expect(runs.cancel('nope')).toBe(false)
    expect(abort.signal.aborted).toBe(false)
    expect(runs.size).toBe(0)
  })

  it('run: a cancel sent before the work first awaits anything still stops it', async () => {
    const runs = new HeadlessRuns()
    let seen: AbortSignal | undefined
    const done = runs.run('a', async (abort) => {
      seen = abort.signal
      await Promise.resolve()
      return abort.signal.aborted ? 'stopped' : 'ran'
    })
    expect(runs.cancel('a')).toBe(true)
    await expect(done).resolves.toBe('stopped')
    expect(seen?.reason).toBe(CANCEL_REASON)
  })

  it('run: forgets the run once it answers, and once it throws', async () => {
    const runs = new HeadlessRuns()
    await expect(runs.run('a', async () => 'ok')).resolves.toBe('ok')
    expect(runs.size).toBe(0)
    expect(runs.cancel('a')).toBe(false)
    await expect(runs.run('b', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(runs.size).toBe(0)
    expect(runs.cancel('b')).toBe(false)
  })

  it('a run with no id is bounded but not kept', () => {
    const runs = new HeadlessRuns()
    const { abort, end } = runs.start()
    expect(runs.size).toBe(0)
    end()
    expect(abort.signal.aborted).toBe(false)
  })

  it('the bound and a cancel race: the first one decides', async () => {
    vi.useFakeTimers()
    try {
      const runs = new HeadlessRuns()
      const { abort } = runs.start('a')
      const res = withTimeout(new Promise<string>(() => {}), abort, 5000)
      await vi.advanceTimersByTimeAsync(5000)
      // A cancel after the bound changes nothing about how the run ended.
      runs.cancel('a')
      await expect(res).resolves.toEqual({ status: 'timed-out' })
    } finally {
      vi.useRealTimers()
    }
  })
})
