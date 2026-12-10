import { useCallback, useRef } from 'react'

/**
 * A function whose identity never changes and which always runs the latest `fn` given.
 *
 * For a handler handed to a memoised child (the chat list): a new function on every App
 * render would re-render that child each time, and a `useCallback` over the handler's own
 * dependencies would re-render it whenever any of them moved. The ref is assigned during
 * render, the pattern App already uses for createSessionRef and the palette's actions, so
 * no effect is added and none moves.
 */
export function useLatestCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn)
  ref.current = fn
  return useCallback((...args: A) => ref.current(...args), [])
}
