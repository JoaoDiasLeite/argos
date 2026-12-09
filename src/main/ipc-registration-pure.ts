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
