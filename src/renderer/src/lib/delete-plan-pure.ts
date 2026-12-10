import type { Session } from '../types'
import { nextChatAfterClose, type AccountDefaults } from './account-scope'

/** What the panes do once a chat has been deleted: which pane closes, which chat is focused. */
export interface DeletePlan {
  closePane: boolean
  /** The chat to make active afterwards; undefined leaves the focus alone. */
  focus?: string
}

/**
 * Decide the pane changes after deleting `id`, from the state as it is NOW (the caller reads
 * the active chat and the list after its awaits, not before them).
 *
 * Deleting the chat you are in lands on another chat of the same account, or the welcome
 * pane — never the first chat in the list, which would switch accounts just for closing one.
 * A successor that is already on screen in another pane would be opened twice, so this pane
 * closes and that one is focused. Deleting any other chat only closes the pane showing it,
 * if there is one.
 */
export function planAfterDelete(
  id: string,
  activeId: string,
  sessions: Session[],
  visibleIds: ReadonlySet<string>,
  defaults: AccountDefaults
): DeletePlan {
  if (activeId !== id) return { closePane: true }
  const closed = sessions.find((s) => s.id === id)
  const remaining = sessions.filter((s) => s.id !== id)
  const successor = (closed && nextChatAfterClose(closed, remaining, defaults)?.id) || ''
  if (!successor) return { closePane: true }
  if (visibleIds.has(successor)) return { closePane: true, focus: successor }
  return { closePane: false, focus: successor }
}
