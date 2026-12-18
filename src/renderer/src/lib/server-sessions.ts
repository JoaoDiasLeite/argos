import type { ContainerTabMode, RemoteCli, RemoteContainerTarget, RemoteTarget } from '../types'

// An open Remote/WSL "Connect" session, rendered as a persistent tab (see the
// server-sessions-layer render below). A target can have SEVERAL sessions open at once, so
// the identity is (group, seq): `groupKey` is the target the session belongs to — which is
// what the tab strip groups by, Chrome-tab-group style — and `seq` is a per-group counter.
/** What a server tab is on: a session's host or distro, or (a container tab only) this
 *  computer, for a container from the Servers screen's local list. */
export type ServerTarget = RemoteTarget | { kind: 'local' }
export interface ServerSession {
  id: string
  groupKey: string
  target: ServerTarget
  /** The target's name, shared by every session in the group. */
  title: string
  /** 1-based, per group. Never reused within a run, so a tab's number doesn't shift
   *  under the user when a sibling closes. */
  seq: number
  /** A container's own tab (opened from a session's Containers pane, or the Servers
   *  screen's local containers): its group is the container, its target the host whose SSH
   *  connection it rides, or this computer. `mode`: a shell inside it, or its logs. */
  container?: { target: RemoteContainerTarget; name: string; mode: ContainerTabMode }
  /** A session whose terminal starts that CLI on the server (experimental features): a tab
   *  in the server's own group, opened from a session's header. */
  cli?: RemoteCli
}
export function serverGroupKey(target: RemoteTarget): string {
  return target.kind === 'ssh' ? `srv:ssh:${target.host.id}` : `srv:wsl:${target.distro}`
}
