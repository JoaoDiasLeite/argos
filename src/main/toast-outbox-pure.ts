/**
 * What reaches the approval toast's page, and when. The toast window is created ahead of use,
 * a little after the main window is ready, or by the first message that has something to show
 * if that comes sooner. A page that is still loading has no listener yet, so what is sent to
 * it waits here and goes out, in order, once it has loaded. Free of electron so it is testable.
 */

export interface ToastMessage {
  channel: string
  args: unknown[]
}

export interface ToastOutbox {
  /** No window; a window whose page is still loading; a loaded page that takes messages. */
  phase: 'absent' | 'loading' | 'ready'
  /** Held while loading, oldest first. Empty in the other phases. */
  queued: ToastMessage[]
}

export const NO_TOAST: ToastOutbox = { phase: 'absent', queued: [] }

/** A window was just created: its page is loading. */
export function toastCreated(): ToastOutbox {
  return { phase: 'loading', queued: [] }
}

/**
 * A message for the toast. `opensWindow` says whether it has something to show: a message
 * that only withdraws something from a toast that does not exist has nothing to act on, and
 * a page created later reads what is still pending when it mounts.
 * `create` asks the caller to make the window first (then adopt `box`); `deliver` is what to
 * send right now, in order.
 */
export function toastSend(
  box: ToastOutbox,
  msg: ToastMessage,
  opensWindow: boolean
): { box: ToastOutbox; create: boolean; deliver: ToastMessage[] } {
  if (box.phase === 'ready') return { box, create: false, deliver: [msg] }
  if (box.phase === 'loading') return { box: { phase: 'loading', queued: [...box.queued, msg] }, create: false, deliver: [] }
  if (!opensWindow) return { box, create: false, deliver: [] }
  return { box: { phase: 'loading', queued: [msg] }, create: true, deliver: [] }
}

/** The page finished loading: everything held goes out in the order it came, and from now on
 *  messages go straight through. A reload of a loaded page holds nothing new. */
export function toastLoaded(box: ToastOutbox): { box: ToastOutbox; deliver: ToastMessage[] } {
  if (box.phase === 'absent') return { box, deliver: [] }
  return { box: { phase: 'ready', queued: [] }, deliver: box.queued }
}
