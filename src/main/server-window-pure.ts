/**
 * The one shell a server's own window opens (server-window.ts), named by main: the window may
 * create this id and no other, and no shell of the main window (`remoteterm_…`, `wslterm_…`)
 * can carry it. Free of Electron so it is tested.
 */
export function serverWindowShellId(hostId: string): string {
  return `serverwin_${hostId}`
}
