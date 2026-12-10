import { describe, expect, it, vi } from 'vitest'
import { mergeSavedSessions, runStartup, type StartupSteps } from './startup-pure'

type S = { id: string; name?: string }

function steps(over: Partial<StartupSteps<S, string[], { ui: string }>> = {}) {
  const log: string[] = []
  const base: StartupSteps<S, string[], { ui: string }> = {
    loadSessions: async () => [{ id: 'a' }],
    loadModels: async () => ['m'],
    loadConfig: async () => ({ ui: 'dark' }),
    applyModels: () => log.push('models'),
    applyConfig: () => log.push('config'),
    applySessions: () => log.push('sessions'),
    applyLayout: () => log.push('layout'),
    accountProbes: [],
    probes: [],
    accountWaitMs: 1000,
    onError: (step) => log.push(`error:${step}`),
    ...over
  }
  return { base, log }
}

const never = () => new Promise<void>(() => {})

describe('runStartup', () => {
  it('shows the chats, models and config before any probe answers', async () => {
    let release!: () => void
    const probe = vi.fn(() => new Promise<void>((r) => (release = r)))
    const { base, log } = steps({ probes: [probe], accountProbes: [never] })
    void runStartup(base)
    await vi.waitFor(() => expect(probe).toHaveBeenCalled())
    // Nothing has answered, and the window already has its chat list, models and theme.
    expect(log).toEqual(['models', 'config', 'sessions'])
    release()
  })

  it('restores the layout once the account reads are in, not before', async () => {
    let release!: () => void
    const { base, log } = steps({ accountProbes: [() => new Promise<void>((r) => (release = r))] })
    const done = runStartup(base)
    await vi.waitFor(() => expect(log).toContain('sessions'))
    expect(log).not.toContain('layout')
    release()
    await done
    expect(log).toEqual(['models', 'config', 'sessions', 'layout'])
  })

  it('does not hold the layout for the login status', async () => {
    const { base, log } = steps({ probes: [never] })
    void runStartup(base)
    await vi.waitFor(() => expect(log).toContain('layout'))
  })

  it('starts every read without waiting for the one before it', async () => {
    const started: string[] = []
    const { base } = steps({
      accountProbes: [() => (started.push('accounts'), never()), () => (started.push('providers'), never())],
      probes: [() => (started.push('auth'), never())]
    })
    void runStartup(base)
    await vi.waitFor(() => expect(started.sort()).toEqual(['accounts', 'auth', 'providers']))
  })

  it('reports a read that fails, still restores the layout and settles', async () => {
    const { base, log } = steps({
      accountProbes: [
        async () => {
          throw new Error('codex hung')
        }
      ]
    })
    await expect(runStartup(base)).resolves.toBeUndefined()
    expect(log).toEqual(['models', 'config', 'sessions', 'error:accounts 0', 'layout'])
  })

  it('restores the layout after a while when an account read never answers', async () => {
    const { base, log } = steps({ accountProbes: [never], accountWaitMs: 5 })
    await runStartup(base)
    expect(log).toEqual(['models', 'config', 'sessions', 'error:accounts', 'layout'])
  })

  it('still applies the rest when one of the first reads fails', async () => {
    const { base, log } = steps({
      loadConfig: async () => {
        throw new Error('no config')
      }
    })
    await runStartup(base)
    expect(log).toEqual(['models', 'error:config', 'sessions', 'layout'])
  })

  it('does not restore a layout over chats that could not be read', async () => {
    const applyLayout = vi.fn()
    const applySessions = vi.fn()
    const { base, log } = steps({
      applyLayout,
      applySessions,
      loadSessions: async () => {
        throw new Error('disk')
      }
    })
    await runStartup(base)
    expect(applySessions).not.toHaveBeenCalled()
    expect(applyLayout).not.toHaveBeenCalled()
    expect(log).toEqual(['models', 'config', 'error:sessions', 'error:layout'])
  })

  it('keeps going when applying one step throws', async () => {
    const { base, log } = steps({
      applyConfig: () => {
        throw new Error('bad prefs')
      }
    })
    await runStartup(base)
    expect(log).toEqual(['models', 'error:config', 'sessions', 'layout'])
  })
})

describe('mergeSavedSessions', () => {
  it('keeps a chat opened while the window was loading', () => {
    const early = { id: 'new' }
    const out = mergeSavedSessions([early], [{ id: 'a' }, { id: 'b' }])
    expect(out.map((s) => s.id)).toEqual(['new', 'a', 'b'])
  })

  it('prefers the copy in memory over a saved one with the same id', () => {
    const live = { id: 'a', name: 'patched' }
    const out = mergeSavedSessions([live], [{ id: 'a', name: 'on disk' }, { id: 'b' }])
    expect(out[0]).toBe(live)
    expect(out.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('takes the saved list as is when nothing was open', () => {
    expect(mergeSavedSessions([], [{ id: 'a' }]).map((s) => s.id)).toEqual(['a'])
  })

  it('returns the current list itself when nothing is added', () => {
    const cur = [{ id: 'a' }]
    expect(mergeSavedSessions(cur, [])).toBe(cur)
    expect(mergeSavedSessions(cur, [{ id: 'a' }])).toBe(cur)
  })
})
