import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalRequest, OpsIntervention, OpsOperatorRequest, SshHostPublic } from '../types'
import type { View } from '../components/NavRail'
import type { OpsTabItem } from '../components/OpsTabs'
import type { HomeRunning } from '../views/HomeView'
import type { useT } from '../i18n'
import { opsTerminalIdFor } from '../lib/ops-terminal'
import { distinctTitles, interventionLabel, type OpsLabelInfo } from '../lib/intervention-label'
import { samePath, useBaseRunbook, useBuiltinRunbook } from '../lib/builtin-runbook'
import { useSshHostNames } from '../lib/ssh-host-names'
import {
  markOpsEnded,
  markOpsRunning,
  restorableOps,
  restoreOpsOpen,
  restoreOpsRunning,
  summarizeOpsRunning,
  type OpsRunningSet
} from '../lib/ops-running'

/**
 * The interventions of this app run: the start screen's host, the workspace on screen,
 * every one opened and which of them still run, their tab labels, and the approval the
 * workspace answers. The exit of an ops terminal is heard here, wherever the user is.
 */
export function useOpsInterventions({
  view,
  setView,
  approvalQueue,
  operatorRequests,
  t
}: {
  view: View
  setView: (v: View) => void
  approvalQueue: ApprovalRequest[]
  operatorRequests: OpsOperatorRequest[]
  t: ReturnType<typeof useT>
}) {
  // "Ops" on an SSH host card: the intervention start screen with that host chosen. It
  // picks the most recent runbook that knows the host itself; the task still has to be
  // typed, so nothing opens straight into a workspace from here.
  const [opsStartHostId, setOpsStartHostId] = useState<string | undefined>(undefined)
  // Bumped to open the start screen afresh even on the host it already shows, so it comes
  // back in its default mode (despiste, read-only) and with that host chosen: a confirmed
  // diagnosis card of Argos promises exactly that.
  const [opsStartFresh, setOpsStartFresh] = useState(0)
  const connectOps = (host: SshHostPublic) => {
    setOpsStartHostId(host.id)
    setView('ops')
  }

  // Servers → Ops. The workspace is an extra of the Servers group, like a Remote/WSL
  // session; the intervention it runs (runbook, scope, task, ticket, client) lives here
  // so the view itself stays a plain string.
  const [opsWorkspace, setOpsWorkspace] = useState<OpsIntervention | null>(null)
  // Every intervention opened in this app run, in opening order: the running ones are the
  // tabs (OpsTabs), the one on screen is opsWorkspace.
  const [opsOpen, setOpsOpen] = useState<OpsIntervention[]>([])
  /** The ops terminal the workspace has on screen: its run's approvals are answered in the
   *  workspace's activity column. */
  const [opsTerminalVisibleId, setOpsTerminalVisibleId] = useState<string | null>(null)
  // The interventions whose CLI is running, wherever the user is in the app: the workspace
  // reports one coming up, and the exit is heard here because the workspace unmounts when
  // the user navigates away while its pty keeps going.
  const [opsRunning, setOpsRunning] = useState<OpsRunningSet>(new Set())
  const reportOpsRunning = useCallback((id: string) => setOpsRunning((prev) => markOpsRunning(prev, id)), [])
  // The ops terminals heard ending since this window started listening, so the list read
  // back from main below (a snapshot) does not reopen one that ended while it was on its way.
  const endedSinceRef = useRef<Set<string>>(new Set())
  useEffect(
    () =>
      window.electronAPI.onTerminalExit((e) => {
        endedSinceRef.current.add(e.id)
        setOpsRunning((prev) => markOpsEnded(prev, e.id))
      }),
    []
  )
  // A reload (or a crashed renderer) loses the tabs while main keeps the runs going: reopen
  // each intervention main still runs, as a tab, so its workspace and the prompts it waits
  // on can be reached again. The view stays where it is.
  useEffect(() => {
    let cancelled = false
    window.electronAPI
      .opsLiveInterventions()
      .then((live) => {
        if (cancelled) return
        const restorable = restorableOps(live, endedSinceRef.current)
        if (restorable.length === 0) return
        setOpsRunning((prev) => restoreOpsRunning(prev, restorable))
        setOpsOpen((prev) => restoreOpsOpen(prev, restorable))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  const opsSummary = summarizeOpsRunning(opsRunning, approvalQueue)
  // The tabs: every running intervention, plus the one on screen even once it has ended
  // (Stop keeps it there, greyed); it drops out when the operator leaves it.
  const opsOnScreenId = view === 'ops-workspace' && opsWorkspace ? opsTerminalIdFor(opsWorkspace) : null
  // Named by server and mode (lib/intervention-label): the server's name comes from the
  // saved hosts, and what only the workspace learns (the hosts an open one reached, whether
  // its runbook changes servers) is reported up by it, so a tab keeps it once left.
  const builtinRunbook = useBuiltinRunbook()
  const baseRunbook = useBaseRunbook()
  const [opsLabelInfo, setOpsLabelInfo] = useState<Record<string, OpsLabelInfo>>({})
  const reportOpsLabelInfo = useCallback(
    (id: string, info: OpsLabelInfo) =>
      setOpsLabelInfo((prev) => {
        const old = prev[id]
        if (old && old.mutates === info.mutates && old.reached.join('\n') === info.reached.join('\n')) return prev
        return { ...prev, [id]: info }
      }),
    []
  )
  const opsHostNames = useSshHostNames(opsOpen.flatMap((iv) => (iv.scope.kind === 'host' ? [iv.scope.hostId] : [])))
  const opsTabsRaw = opsOpen
    .filter((iv) => opsRunning.has(opsTerminalIdFor(iv)) || opsTerminalIdFor(iv) === opsOnScreenId)
    .map((iv) => {
      const id = opsTerminalIdFor(iv)
      const waiting =
        approvalQueue.some((r) => r.ops && r.appSessionId === id) || operatorRequests.some((r) => r.appSessionId === id)
      const ended = !opsRunning.has(id)
      const extra = opsLabelInfo[id]
      const label = interventionLabel(
        {
          runbook: iv.runbookPath,
          builtin: samePath(iv.runbookPath, builtinRunbook),
          base: samePath(iv.runbookPath, baseRunbook),
          server:
            iv.scope.kind === 'host'
              ? { kind: 'host', name: opsHostNames[iv.scope.hostId] }
              : { kind: 'open', reached: extra?.reached },
          mutates: extra?.mutates,
          task: iv.task,
          ticket: iv.ticket,
          client: iv.client,
          ended,
          waiting
        },
        t
      )
      return { intervention: iv, waiting, ended, label }
    })
  const opsTabTitles = distinctTitles(opsTabsRaw.map((it) => ({ label: it.label, ticket: it.intervention.ticket })))
  const opsTabs: OpsTabItem[] = opsTabsRaw.map((it, i) => ({ ...it, label: { ...it.label, title: opsTabTitles[i] } }))
  // Home's Running list beyond the chats and servers: each intervention still running.
  const homeInterventionsRunning: HomeRunning[] = opsTabs
    .filter((t) => !t.ended)
    .map(({ intervention: iv, waiting, label }) => ({
      // Server and mode, as its tab shows them; the task can run to a paragraph.
      kind: 'intervention',
      id: opsTerminalIdFor(iv),
      name: label.title,
      tag: label,
      tooltip: label.tooltip,
      detail: waiting ? t('app.home.waitingForYou') : undefined,
      waiting
    }))
  // Forget an ended intervention once it is off screen: there is no tab left to reach it.
  useEffect(() => {
    setOpsOpen((prev) => {
      const next = prev.filter((iv) => opsRunning.has(opsTerminalIdFor(iv)) || opsTerminalIdFor(iv) === opsOnScreenId)
      return next.length === prev.length ? prev : next
    })
  }, [opsRunning, opsOnScreenId])
  const selectOpsTab = (iv: OpsIntervention) => {
    setOpsWorkspace(iv)
    setView('ops-workspace')
  }
  // An ended intervention is no longer running, so the rail badge drops it at once. Stop
  // keeps it on screen (its tab stays, greyed, until the operator leaves); an × (the
  // terminal's or a tab's) closes it, and leaves its workspace when it is the one on screen.
  const endOpsWorkspace = (terminalId: string, leave: boolean) => {
    endedSinceRef.current.add(terminalId)
    setOpsRunning((prev) => markOpsEnded(prev, terminalId))
    if (!leave) return
    setOpsOpen((prev) => prev.filter((iv) => opsTerminalIdFor(iv) !== terminalId))
    if (opsWorkspace && opsTerminalIdFor(opsWorkspace) === terminalId) {
      setOpsWorkspace(null)
      setView('ops')
    }
  }
  // A tab's ×: ends that intervention (a no-op on one already stopped) and closes it.
  const closeOpsTab = async (iv: OpsIntervention) => {
    const id = opsTerminalIdFor(iv)
    await window.electronAPI.opsStop(id).catch(() => undefined)
    await window.electronAPI.terminalKill(id).catch(() => undefined)
    endOpsWorkspace(id, true)
  }
  const openOpsWorkspace = (intervention: OpsIntervention) => {
    const id = opsTerminalIdFor(intervention)
    setOpsOpen((prev) => [...prev.filter((iv) => opsTerminalIdFor(iv) !== id), intervention])
    setOpsWorkspace(intervention)
    setView('ops-workspace')
  }

  // Ops approvals (plan, call, host) are answered only in the Ops workspace's activity
  // column, for the terminal on screen there, oldest first; never in a modal. Off the
  // workspace they wait (Home lists them, and the toast asks while the window is hidden).
  // The modal is for non-ops requests only.
  const workspaceApproval =
    view === 'ops-workspace' && opsTerminalVisibleId
      ? approvalQueue.find((r) => r.ops && r.appSessionId === opsTerminalVisibleId)
      : undefined

  return {
    opsStartHostId,
    setOpsStartHostId,
    opsStartFresh,
    setOpsStartFresh,
    connectOps,
    opsWorkspace,
    setOpsWorkspace,
    opsOpen,
    setOpsTerminalVisibleId,
    opsRunning,
    reportOpsRunning,
    opsSummary,
    opsOnScreenId,
    reportOpsLabelInfo,
    opsTabs,
    homeInterventionsRunning,
    selectOpsTab,
    endOpsWorkspace,
    closeOpsTab,
    openOpsWorkspace,
    workspaceApproval
  }
}
