import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ChatPopoutSpec, Session } from '../types'
import type { LayoutId } from '../lib/panes'

/**
 * Chats popped out into windows of their own, and the guards that keep every way of
 * opening a chat from giving one of them a pane here. Takes usePanes' own openers (the
 * unguarded ones) and returns the guarded `openInFocused` and `arrangePanes`.
 */
export function usePopouts({
  sessionsRef,
  openInFocusedPane,
  arrange,
  openInNewPane,
  closePane
}: {
  sessionsRef: MutableRefObject<Session[]>
  openInFocusedPane: (sessionId: string) => void
  arrange: (sessionId: string, order: string[], layout: LayoutId) => void
  openInNewPane: (sessionId: string) => void
  closePane: (sessionId: string) => void
}) {
  // Chats popped out into windows of their own (src/main/chat-popout.ts). Such a chat has no
  // pane here, and must not get one while it is out: two terminals on one pty would fight
  // over its size. So every way of opening a chat goes through the two guards below, which
  // bring its window forward instead.
  const [poppedOut, setPoppedOut] = useState<ReadonlySet<string>>(new Set())
  const poppedOutRef = useRef(poppedOut)
  poppedOutRef.current = poppedOut
  // Chats deleted this run. Deleting a popped-out chat closes its window, and that close
  // comes back as an ordinary 'popout:closed' — possibly before `sessions` (and so
  // sessionsRef) has caught up with the delete. This answers "is it gone?" at once.
  const deletedIdsRef = useRef(new Set<string>())
  const openInFocused = useCallback(
    (sessionId: string) => {
      if (sessionId && poppedOutRef.current.has(sessionId)) {
        void window.electronAPI.popoutFocus(sessionId)
        return
      }
      openInFocusedPane(sessionId)
    },
    [openInFocusedPane]
  )
  const arrangePanes = useCallback(
    (sessionId: string, order: string[], nextLayout: LayoutId) => {
      if (poppedOutRef.current.has(sessionId)) {
        void window.electronAPI.popoutFocus(sessionId)
        return
      }
      arrange(sessionId, order, nextLayout)
    },
    [arrange]
  )
  useEffect(() => {
    // A reloaded main window learns again which chats are out.
    window.electronAPI
      .popoutList()
      .then((ids) => setPoppedOut(new Set(ids)))
      .catch(() => undefined)
    // The window closed: the chat comes back as a pane, beside what is open — unless the
    // chat no longer exists (deleted while out, whichever of the delete and this event
    // lands first), which would leave a blank pane focused on a missing id.
    return window.electronAPI.onPopoutClosed((sessionId) => {
      setPoppedOut((prev) => {
        if (!prev.has(sessionId)) return prev
        const next = new Set(prev)
        next.delete(sessionId)
        return next
      })
      if (deletedIdsRef.current.has(sessionId)) return
      if (!sessionsRef.current.some((s) => s.id === sessionId)) return
      openInNewPane(sessionId)
    })
  }, [openInNewPane])
  const popOutChat = useCallback((spec: ChatPopoutSpec, atCursor = false) => {
    setPoppedOut((prev) => new Set(prev).add(spec.sessionId))
    closePane(spec.sessionId)
    void window.electronAPI.popoutOpen(spec, atCursor).then((ok) => {
      if (ok) return
      // Main refused it: nothing went out, so the pane comes straight back.
      setPoppedOut((prev) => {
        const next = new Set(prev)
        next.delete(spec.sessionId)
        return next
      })
      openInNewPane(spec.sessionId)
    })
  }, [closePane, openInNewPane])

  // Deleting a chat: remembered at once, so a 'popout:closed' that beats the delete to
  // `sessions` does not bring it back as a pane.
  const markDeleted = useCallback((id: string) => {
    deletedIdsRef.current.add(id)
  }, [])
  // A deleted chat that is out leaves the set now, not on its window's close round-trip.
  const forgetPopout = useCallback((id: string) => {
    if (poppedOutRef.current.has(id)) {
      const next = new Set(poppedOutRef.current)
      next.delete(id)
      poppedOutRef.current = next
      setPoppedOut((prev) => {
        const without = new Set(prev)
        without.delete(id)
        return without
      })
    }
  }, [])

  return { poppedOut, poppedOutRef, openInFocused, arrangePanes, popOutChat, markDeleted, forgetPopout }
}
