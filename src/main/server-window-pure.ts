/**
 * The rules of a server's own window (server-window.ts) that go beyond which channel it may
 * call (window-trust-pure.ts): the one shell it opens, and what a connect asked from it may
 * do. Free of Electron so it is tested.
 */

/**
 * The one shell a server's window opens, named by main: the window may create this id and no
 * other, and no shell of the main window (`remoteterm_…`, `wslterm_…`) can carry it.
 */
export function serverWindowShellId(hostId: string): string {
  return `serverwin_${hostId}`
}

/**
 * The shells opened by server windows, by id, each with the window (`W`, its web contents)
 * that opened it. Their output, exit and prompt hints go to that window and to no other, and
 * the window may write to, resize or end only these. A shell of the main window is never
 * listed and travels as before.
 */
export class WindowShells<W> {
  private readonly owners = new Map<string, W>()

  /**
   * A shell is being created. `windowHost` is the server the calling window is bound to,
   * null for any window that is not a server's. A server window gets the login shell of its
   * own server under its own id: no other id, and never a container's shell or logs. False
   * when the create is refused. A create from another window takes the id back.
   */
  claim(sender: W, windowHost: string | null, id: unknown, container: unknown, logs: unknown): boolean {
    if (!windowHost) {
      if (typeof id === 'string') this.owners.delete(id)
      return true
    }
    if (id !== serverWindowShellId(windowHost) || container !== undefined || logs !== undefined) return false
    this.owners.set(id, sender)
    return true
  }

  /** Whether the caller may write to, resize or end that shell: a server window, only its own. */
  mayUse(sender: W, fromServerWindow: boolean, id: unknown): boolean {
    if (!fromServerWindow) return true
    return typeof id === 'string' && this.owners.get(id) === sender
  }

  /** The window a shell's events go to, or undefined for a shell of the main window. */
  ownerOf(id: string): W | undefined {
    return this.owners.get(id)
  }

  /** The shell ended or was closed by its window. */
  release(id: unknown): void {
    if (typeof id === 'string') this.owners.delete(id)
  }

  /** A window closed: its shells, forgotten here and handed back to be ended. */
  releaseOwnedBy(sender: W): string[] {
    const ids = [...this.owners].filter(([, owner]) => owner === sender).map(([id]) => id)
    for (const id of ids) this.owners.delete(id)
    return ids
  }
}

/**
 * Whether a connect asks to bring the server's VPN up first: outright, and from the main
 * window, where the button is. A server's own window, like any other, gets a plain connect.
 * The caller still holds it to the experimental features.
 */
export function connectBringsVpnUp(fromMainWindow: boolean, opts: unknown): boolean {
  return fromMainWindow && !!opts && typeof opts === 'object' && (opts as { vpnUp?: unknown }).vpnUp === true
}
