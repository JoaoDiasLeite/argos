/**
 * The main window's mount-time load, with its IPC and its state setters passed in so the
 * order it runs in can be tested without mounting anything.
 *
 * Three rules. What the window draws first (saved chats, models, theme) is read and
 * applied without waiting for anything slower: the login probes of the agent CLIs spawn
 * processes that can take seconds, and nothing in the chat list needs their answer. The
 * pane layout is the exception and waits for the account reads to settle, as it always
 * did: a restored pane starts its chat's CLI, and a chat bound to no account of its own
 * runs on its provider's default, which is only known once those reads are in. And no
 * single read failing leaves the app half started: each one is applied on its own, and a
 * probe that fails is reported and left behind (the layout is restored all the same).
 */
export interface StartupSteps<S, M, C> {
  loadSessions: () => Promise<S[]>
  loadModels: () => Promise<M>
  loadConfig: () => Promise<C>
  applyModels: (models: M) => void
  applyConfig: (config: C) => void
  /** The chat list. */
  applySessions: (saved: S[]) => void
  /** The pane layout, once `accountProbes` have settled. */
  applyLayout: (saved: S[]) => void
  /** The account reads the layout waits for, started together with `probes`. */
  accountProbes: (() => Promise<unknown>)[]
  /** Any other read (the login status), which nothing waits for. */
  probes: (() => Promise<unknown>)[]
  /** How long the layout waits for `accountProbes` at most: main times its CLI spawns out,
   *  but a read that never answers must not keep the panes away for good. */
  accountWaitMs: number
  onError: (step: string, error: unknown) => void
}

export async function runStartup<S, M, C>(steps: StartupSteps<S, M, C>): Promise<void> {
  const [sessions, models, config] = await Promise.allSettled([
    steps.loadSessions(),
    steps.loadModels(),
    steps.loadConfig()
  ])
  // Each applied on its own, in the order the window used to apply them (models, then the
  // prefs and the start view, then the chats), and none held back by another's failure. A
  // step that throws is reported like a read that failed.
  const apply = <T>(step: string, r: PromiseSettledResult<T>, fn: (value: T) => void) => {
    if (r.status === 'rejected') {
      steps.onError(step, r.reason)
      return
    }
    try {
      fn(r.value)
    } catch (e) {
      steps.onError(step, e)
    }
  }
  apply('models', models, steps.applyModels)
  apply('config', config, steps.applyConfig)
  apply('sessions', sessions, steps.applySessions)
  const run = (label: string) => (probe: () => Promise<unknown>, i: number) =>
    Promise.resolve()
      .then(probe)
      .catch((e) => steps.onError(`${label} ${i}`, e))
  const others = Promise.all(steps.probes.map(run('probe')))
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(steps.accountProbes.map(run('accounts'))),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        steps.onError('accounts', new Error(`no answer after ${steps.accountWaitMs} ms`))
        resolve()
      }, steps.accountWaitMs)
    })
  ])
  clearTimeout(timer)
  // Chats that could not be read are not restored as an empty list: restoring is also what
  // arms the layout's persistence, and an empty list would save an empty layout over the
  // one on disk.
  apply('layout', sessions, steps.applyLayout)
  await others
}

/**
 * The chat list once the saved chats arrive. A chat already in memory (a folder launch or a
 * New chat that came in while the window was still loading) stays, ahead of the saved
 * ones, and wins over a saved copy with the same id: the copy in memory is the newer one.
 * Returns `current` itself when nothing is added.
 */
export function mergeSavedSessions<S extends { id: string }>(current: S[], saved: readonly S[]): S[] {
  if (!saved.length) return current
  if (!current.length) return [...saved]
  const have = new Set(current.map((s) => s.id))
  const added = saved.filter((s) => !have.has(s.id))
  return added.length ? [...current, ...added] : current
}
