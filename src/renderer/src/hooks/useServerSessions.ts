import { useEffect, useRef, useState } from 'react'
import type { ContainerTabMode, RemoteCli, RemoteContainerTarget, RemoteTarget, SshHostPublic } from '../types'
import type { View } from '../components/NavRail'
import type { HomeRunning } from '../views/HomeView'
import type { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { serverGroupKey, type ServerSession, type ServerTarget } from '../lib/server-sessions'

/**
 * The server tabs: every Remote, WSL and container session open in this run, the one on
 * screen, each one's connection state as its view reports it, and what the Servers
 * screens and Home read from them.
 */
export function useServerSessions({
  view,
  setView,
  t
}: {
  view: View
  setView: (v: View) => void
  t: ReturnType<typeof useT>
}) {
  // Open server (Remote/WSL) sessions, kept alive in a background layer (rendered below,
  // outside any `view ===` guard) so switching to Chat/Servers/etc. never tears down a live
  // terminal or SFTP connection — only closing a tab does. A target can have several
  // sessions open at once; the strip groups them per target.
  const [serverSessions, setServerSessions] = useState<ServerSession[]>([])
  const [activeServerSessionId, setActiveServerSessionId] = useState<string | null>(null)
  // What the handlers below read instead of their closure: a tab button's handler can be
  // a render old, and two clicks in one batch both see the same list. Assigned during
  // render; the writers below also advance it at once, so a second call in the same batch
  // starts from what the first left.
  const serverSessionsRef = useRef(serverSessions)
  serverSessionsRef.current = serverSessions
  const activeServerSessionIdRef = useRef(activeServerSessionId)
  activeServerSessionIdRef.current = activeServerSessionId
  const viewRef = useRef(view)
  viewRef.current = view
  const addServerSession = (session: ServerSession) => {
    const next = [...serverSessionsRef.current, session]
    serverSessionsRef.current = next
    setServerSessions(next)
  }
  /** Per-session connection state, reported up by RemoteSessionView. Drives the Remote &
   *  WSL list's status dots: an open tab proves nothing on its own, since the connection
   *  may have been refused. */
  const [serverSessionStatus, setServerSessionStatus] = useState<
    Record<string, 'connecting' | 'connected' | 'error'>
  >({})
  // The servers out in a window of their own (src/main/server-window.ts). Main is the one
  // that knows; a reloaded main window asks again.
  const [windowedHosts, setWindowedHosts] = useState<ReadonlySet<string>>(new Set())
  const windowedHostsRef = useRef(windowedHosts)
  windowedHostsRef.current = windowedHosts
  const setWindowed = (hostId: string, out: boolean) => {
    const next = new Set(windowedHostsRef.current)
    if (out) next.add(hostId)
    else next.delete(hostId)
    windowedHostsRef.current = next
    setWindowedHosts(next)
  }
  /** Highest session number handed out per group so far — see openServerSession. */
  const seqCounterRef = useRef<Record<string, number>>({})

  /**
   * `newSession: false` (the default) focuses the target's most recent existing session and
   * only opens one if it has none — that's what clicking a row in the Remote & WSL list
   * does. The explicit Connect button passes true to always add another.
   */
  const openServerSession = (target: RemoteTarget, newSession = false, cli?: RemoteCli) => {
    const groupKey = serverGroupKey(target)
    const existing = serverSessionsRef.current.filter((s) => s.groupKey === groupKey)
    if (!newSession && existing.length > 0) {
      setActiveServerSessionId(existing[existing.length - 1].id)
      setView('remote-session')
      return
    }
    // The server is out in a window of its own and has no tab here: its row brings that
    // window forward. The explicit Connect still opens a tab beside it.
    if (!newSession && target.kind === 'ssh' && windowedHostsRef.current.has(target.host.id)) {
      void window.electronAPI.serverWindowOpen(target.host.id).catch(() => undefined)
      return
    }
    // A monotonic per-group counter in a ref, not max(existing.seq) + 1: two Connect
    // presses in one React batch would both read the same `serverSessions` and mint the
    // same id, and reusing a closed session's number would renumber the strip under the
    // user. The ref advances synchronously, so neither can happen.
    const seq = (seqCounterRef.current[groupKey] ?? 0) + 1
    seqCounterRef.current[groupKey] = seq
    const id = `${groupKey}#${seq}`
    const title = target.kind === 'ssh' ? target.host.name : target.distro
    addServerSession({ id, groupKey, target, title, seq, ...(cli ? { cli } : {}) })
    setActiveServerSessionId(id)
    setView('remote-session')
  }
  /** The Containers pane's Shell or Logs: always a new tab, grouped with any other on that
   *  container (so its title is the container, not the host), shells and logs alike. A
   *  null host is this computer (the Servers screen's local containers). */
  const openContainerSession = (host: SshHostPublic | null, container: RemoteContainerTarget, name: string, mode: ContainerTabMode) => {
    const groupKey = `srv:ctr:${host ? host.id : 'local'}:${container.id}`
    const seq = (seqCounterRef.current[groupKey] ?? 0) + 1
    seqCounterRef.current[groupKey] = seq
    const id = `${groupKey}#${seq}`
    const target: ServerTarget = host ? { kind: 'ssh', host } : { kind: 'local' }
    const session: ServerSession = { id, groupKey, target, title: name, seq, container: { target: container, name, mode } }
    addServerSession(session)
    setActiveServerSessionId(id)
    setView('remote-session')
  }
  const openRemoteSession = (host: SshHostPublic, newSession?: boolean) =>
    openServerSession({ kind: 'ssh', host }, newSession)
  /** A session header's CLI button: always a new tab on that server, its terminal running
   *  the CLI. Main reads the path from the saved host, not from this copy of it. */
  const openCliSession = (host: SshHostPublic, cli: RemoteCli) => openServerSession({ kind: 'ssh', host }, true, cli)
  const openWslSession = (distro: string, newSession?: boolean) =>
    openServerSession({ kind: 'wsl', distro }, newSession)

  // Close a session tab — the ONLY thing that tears it down (unmounting RemoteSessionView
  // triggers its remoteShellKill/terminalKill cleanups). Falls back to an adjacent remaining
  // tab, or back to the Remote & WSL list if none are left.
  const closeServerSession = (id: string) => {
    const current = serverSessionsRef.current
    const idx = current.findIndex((s) => s.id === id)
    if (idx === -1) return
    const closed = current[idx]
    const next = current.filter((s) => s.id !== id)

    // The ssh2 connection is per HOST and shared by every session on it (SFTP and each
    // shell channel ride the same client — see getRemoteClient in main/sftp.ts), so it can
    // only be dropped once the last session for that host is gone. This is why the
    // disconnect lives here and not in RemoteSessionView's unmount cleanup, which has no
    // way of knowing whether a sibling session is still using the connection.
    if (closed.target.kind === 'ssh') {
      const hostId = closed.target.host.id
      const stillUsed = next.some((s) => s.target.kind === 'ssh' && s.target.host.id === hostId)
      if (!stillUsed) window.electronAPI.sftpDisconnect(hostId)
    }

    serverSessionsRef.current = next
    setServerSessions(next)
    setServerSessionStatus((prev) => {
      const { [id]: _gone, ...rest } = prev
      return rest
    })
    if (activeServerSessionIdRef.current === id) {
      const fallback = next[idx] ?? next[idx - 1] ?? null
      activeServerSessionIdRef.current = fallback ? fallback.id : null
      setActiveServerSessionId(activeServerSessionIdRef.current)
      // Nothing left to show → leave the (now empty) session layer. Only when we're
      // actually in it: the same close button also sits in the inline strip on the
      // Servers screens, and closing a tab from there shouldn't yank the user off
      // whichever Servers screen they're on.
      if (!fallback && viewRef.current === 'remote-session') setView('remote')
    }
  }

  // A server moved to a window of its own (experimental features). Its shell cannot follow
  // it: the window opens one of its own on the same connection, and this tab closes. Main
  // keeps the connection while the window is open, whatever closes here.
  const popOutServerSession = (id: string) => {
    const session = serverSessionsRef.current.find((s) => s.id === id)
    if (!session || session.target.kind !== 'ssh' || session.container || session.cli) return
    const hostId = session.target.host.id
    void window.electronAPI
      .serverWindowOpen(hostId)
      .then((ok) => {
        if (!ok) return
        setWindowed(hostId, true)
        closeServerSession(id)
      })
      .catch(() => undefined)
  }
  // The window closed: the connection goes with it unless a tab here still uses it.
  useEffect(() => {
    window.electronAPI
      .serverWindowList()
      .then((ids) => {
        for (const id of ids) setWindowed(id, true)
      })
      .catch(() => undefined)
    return window.electronAPI.onServerWindowClosed((hostId) => {
      setWindowed(hostId, false)
      const stillUsed = serverSessionsRef.current.some((s) => s.target.kind === 'ssh' && s.target.host.id === hostId)
      if (!stillUsed) void window.electronAPI.sftpDisconnect(hostId)
    })
  }, [])

  /** The group header's + button — another session on a target that already has one. */
  // The tab strip's view of the sessions: a host marked as production (container tabs on it
  // included) gets its red marker. Read from the host as it was when the session opened.
  const serverTabItems = serverSessions.map((s) => ({
    ...s,
    production: s.target.kind === 'ssh' && !!s.target.host.production,
    // A logs tab reads "<name> · logs", so it is not taken for a shell on the container;
    // a CLI tab reads "<server> · claude".
    suffix: s.cli ?? (s.container?.mode === 'logs' ? t('remote.containers.logsSuffix') : undefined)
  }))
  const addToTabGroup = (groupKey: string) => {
    const session = serverSessions.find((s) => s.groupKey === groupKey)
    if (!session) return
    if (session.container) {
      openContainerSession(
        session.target.kind === 'ssh' ? session.target.host : null,
        session.container.target,
        session.container.name,
        session.container.mode
      )
    } else if (session.target.kind !== 'local') {
      openServerSession(session.target, true)
    }
  }

  // Home's Running list beyond the chats: each server with a live session (one row per
  // target, opening its latest session).
  const liveServerGroups = new Map<string, { latestId: string; title: string; count: number }>()
  for (const s of serverSessions) {
    if (serverSessionStatus[s.id] === 'error') continue
    const g = liveServerGroups.get(s.groupKey)
    liveServerGroups.set(s.groupKey, { latestId: s.id, title: s.title, count: (g?.count ?? 0) + 1 })
  }
  const homeServersRunning: HomeRunning[] = [...liveServerGroups.values()].map((g) => ({
    kind: 'server',
    id: g.latestId,
    name: g.title,
    detail: g.count > 1 ? plural(t, 'projects.sessions.count', g.count) : undefined
  }))

  // What the Remote & WSL list's SSH dots are allowed to claim. A host counts as reachable
  // only once one of its sessions has actually connected; a host whose sessions have all
  // failed (ECONNREFUSED, auth, …) is reported as failing, so the dot can go red instead of
  // sitting green next to a visible "Could not connect" banner.
  const sshHostStatuses = serverSessions.flatMap((s) =>
    s.target.kind === 'ssh' ? [{ hostId: s.target.host.id, status: serverSessionStatus[s.id] }] : []
  )
  // A server out in its own window counts as open: its connection is live there.
  const connectedSshHosts = [
    ...new Set([...sshHostStatuses.filter((h) => h.status === 'connected').map((h) => h.hostId), ...windowedHosts])
  ]
  const failedSshHosts = [
    ...new Set(
      sshHostStatuses
        .filter((h) => h.status === 'error' && !connectedSshHosts.includes(h.hostId))
        .map((h) => h.hostId)
    )
  ]

  return {
    serverSessions,
    activeServerSessionId,
    setActiveServerSessionId,
    serverSessionStatus,
    setServerSessionStatus,
    openContainerSession,
    openRemoteSession,
    openCliSession,
    openWslSession,
    closeServerSession,
    popOutServerSession,
    serverTabItems,
    addToTabGroup,
    homeServersRunning,
    connectedSshHosts,
    failedSshHosts
  }
}
