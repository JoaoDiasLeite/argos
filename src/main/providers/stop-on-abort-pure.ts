import { stopChildTree, type StoppableChild } from '../wsl-oneshot-pure'

/** What stopTreeOnAbort needs of a child process: a fake stands in for it in tests. */
export interface AbortableChild extends StoppableChild {
  once(event: 'close', listener: () => void): unknown
}

/**
 * Ties a CLI's process to the run's abort signal: when the signal aborts (or already has),
 * the child and everything it started stop. On Windows an npm CLI runs as node.exe over a
 * script that starts the real program (or relaunches itself), and ending node.exe alone
 * would leave that one going, so the whole tree is taken (see stopChildTree). The listener
 * is dropped once the child closes, so a signal that outlives the run holds nothing.
 */
export function stopTreeOnAbort(
  child: AbortableChild,
  signal: AbortSignal,
  platform: NodeJS.Platform,
  taskkill: (args: string[]) => void
): void {
  const stop = (): void => stopChildTree(child, platform, taskkill)
  if (signal.aborted) {
    stop()
    return
  }
  signal.addEventListener('abort', stop, { once: true })
  child.once('close', () => signal.removeEventListener('abort', stop))
}
