/**
 * Whether this process registers main's IPC handlers (ARCH-04). The Notification hook's
 * roles (relay, show, abort) and the ops MCP relay launch the whole app bundle, open no
 * window and exit as soon as their one job is done: no renderer exists to call a handler,
 * so registering them, and the sinks set with them, is only startup cost.
 */
import type { NotifyMode } from './notify-hook-pure'

export function registersIpc(notifyMode: NotifyMode | null, opsMcpMode: boolean): boolean {
  return notifyMode === null && !opsMcpMode
}

/**
 * What whenReady does in this process:
 *  - `ops-relay`, `hook`: their one job, from the top of index.ts and the hook block; no window;
 *  - `duplicate`: a second launch of the app that lost the single-instance lock. It handed its
 *    argv to the running one and is quitting; it must not touch userData, open a window or a
 *    tray, or write to the registry on the way out;
 *  - `app`: the app itself, the only role that gets the startup and its error net.
 * `gotLock` is only asked for in the app's own launches (the hook roles do their own lock).
 */
export type StartupRole = 'ops-relay' | 'hook' | 'duplicate' | 'app'

export function startupRole(notifyMode: NotifyMode | null, opsMcpMode: boolean, gotLock: boolean): StartupRole {
  if (opsMcpMode) return 'ops-relay'
  if (notifyMode) return 'hook'
  return gotLock ? 'app' : 'duplicate'
}
