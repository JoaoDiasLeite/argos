import { useEffect } from 'react'
import type { ChatPopoutSpec, Session } from '../types'
import type { AccountDefaults } from '../lib/account-scope'
import { firstLaunchPatch, needsSetup, popoutSpec } from '../lib/chat-launch'
import { useLatestCallback } from './useLatestCallback'

/**
 * A chat dragged out of the main window opens in a window of its own, where it was dropped.
 *
 * One listener for every place a chat can be dragged from (a sidebar row, a pane's header, a
 * pill of the pending bar): they all report the drag through `draggingSessionId`. On the
 * capture phase, because the source's own dragend handler clears that id.
 */
export function useDragOut({
  draggingSessionId,
  sessions,
  accounts,
  patchSession,
  popOutChat
}: {
  draggingSessionId: string | null
  sessions: Session[]
  accounts: AccountDefaults
  patchSession: (sid: string, patch: Partial<Session>) => void
  popOutChat: (spec: ChatPopoutSpec, atCursor?: boolean) => void
}): void {
  const onDragEnd = useLatestCallback(async (e: DragEvent) => {
    const session = sessions.find((s) => s.id === draggingSessionId)
    // Anything but 'none' means a pane took it.
    if (!session || e.dataTransfer?.dropEffect !== 'none') return
    // A chat with no folder yet has to be asked for one first, which only its pane does.
    if (needsSetup(session)) return
    if (!(await window.electronAPI.popoutCursorOutside())) return
    const patch = firstLaunchPatch(session, () => crypto.randomUUID(), Date.now())
    if (patch) patchSession(session.id, patch)
    popOutChat(popoutSpec({ ...session, ...patch }, accounts), true)
  })
  useEffect(() => {
    const listener = (e: DragEvent) => void onDragEnd(e)
    window.addEventListener('dragend', listener, true)
    return () => window.removeEventListener('dragend', listener, true)
  }, [onDragEnd])
}
