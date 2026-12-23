import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ApprovalRequest, OpsIntervention, OpsOperatorRequest, OpsRunbookInfo, SshHostPublic } from '../types'
import ChatTerminal from '../components/ChatTerminal'
import ActivityColumn, { type RunOnServer } from '../components/ActivityColumn'
import RemoteTerminal from '../components/RemoteTerminal'
import { useLabs } from '../hooks/useLabs'
import { operatorTerminalId, runOnServerHostId } from './ops/run-on-server-pure'
import OpsHandoverDialog from '../components/OpsHandoverDialog'
import { useOpsEvents } from '../hooks/useOpsEvents'
import { foldOpsEvents, splitRuns, touchedHosts, unreachableNotices, type OpsRun } from '../lib/ops-timeline'
import { opsTerminalIdFor, type OpsTerminalProvider, type OpsTerminalSessionResult } from '../lib/ops-terminal'
import { reattachesLiveRun } from '../lib/ops-running'
import { interventionLabel, type OpsLabelInfo } from '../lib/intervention-label'
import { samePath, useBaseRunbook, useBuiltinRunbook } from '../lib/builtin-runbook'
import { useSshHostNames } from '../lib/ssh-host-names'
import InterventionTag from '../components/InterventionTag'
import { plural } from '../../../shared/i18n'
import { useLanguage, useT } from '../i18n'
import './OpsWorkspace.css'

/**
 * One intervention's workspace (Servers → Ops → Start intervention; board D2 of
 * docs/INTERVENTIONS_PLAN.md): the embedded terminal, where the CLI runs with the ops MCP
 * relay in its config, beside the activity column. Always Claude Code: it is the only CLI
 * that takes --disallowedTools, so the only one whose own shell and file tools Argos can
 * switch off.
 *
 * A terminal ops session is one run per CLI launch. The pty outlives this component like
 * every embedded terminal does, so coming back to the workspace reattaches to the CLI that
 * is still running instead of starting a second run; only a pty that is gone gets a fresh
 * `opsTerminalSession`.
 */

type Launched = Extract<OpsTerminalSessionResult, { ok: true }>

const PROVIDER: OpsTerminalProvider = 'claude'


// What main issued for each live ops terminal, kept for this app run so a remount reattaches
// with the same launch instead of asking for a new run. Dropped when the pty ends.
const launches = new Map<string, Launched>()

// STATUS_CONTROL_C_EXIT, as signed and unsigned: a pty we killed ourselves. Same filter as
// ChatTerminal's exit handler.
const KILLED_EXIT_CODES = new Set([-1073741510, 3221225786])

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p

type TermState =
  | { kind: 'starting' }
  // `prompt`: the task, typed into a CLI this mount launched; a reattached CLI already has it.
  | { kind: 'ready'; launch: Launched; key: number; prompt?: string }
  | { kind: 'error'; error: string }
  // The exited terminal stays on screen (its scrollback is the record of what happened)
  // with the launch it had, so ChatTerminal's own Restart can never bring the CLI back
  // without the relay config. Its token belongs to a run that is over; main drops it.
  // `stopped`: ended from here (Stop), not by the CLI exiting on its own.
  | { kind: 'exited'; code: number; launch: Launched; key: number; stopped?: boolean }

type HostDot = 'checking' | 'ok' | 'error'

const PANEL_OPEN_KEY = 'argos.ops.side-panel'

/** The operator's own terminal on an ask's server, opened by their click on the ask's card. */
interface ServerTerminal {
  requestId: string
  hostId: string
  /** The command for its line (never sent); absent when it was not safe to type. */
  prefill?: string
}

const clock = (iso: string | undefined, locale: string | undefined): string => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

type Recheck = 'checking' | 'ok' | 'down'

/**
 * A server the run lost mid-intervention, said to the operator where they work (the model
 * is told in the call's result, and an OS notification goes out as it happens): what
 * dropped, the command whose outcome is unknown when it could change the server, and a
 * check of the connection on request. It goes once a later call reaches the server again.
 */
function UnreachableNotice({
  notice,
  onReachable
}: {
  notice: { hostId: string; host: string; at: string; interrupted?: string }
  onReachable: (hostId: string, ok: boolean) => void
}) {
  const t = useT()
  const [check, setCheck] = useState<Recheck | null>(null)
  // A new drop of the same server starts from no check.
  useEffect(() => setCheck(null), [notice.hostId, notice.at])
  const recheck = (): void => {
    setCheck('checking')
    window.electronAPI
      .sshTest(notice.hostId, true)
      .then((r) => r.ok)
      .catch(() => false)
      .then((ok) => {
        setCheck(ok ? 'ok' : 'down')
        onReachable(notice.hostId, ok)
      })
  }
  return (
    <div className="ops-ws-down" role="alert">
      <div className="ops-ws-down-text">
        <strong>{t('ops.workspace.unreachable.title', { host: notice.host })}</strong>
        <span>{t('ops.workspace.unreachable.body')}</span>
        {notice.interrupted && (
          <span>
            {t('ops.workspace.unreachable.unknown', { what: notice.interrupted })}
          </span>
        )}
        {check === 'down' && <span>{t('ops.workspace.unreachable.stillDown')}</span>}
        {check === 'ok' && <span>{t('ops.workspace.unreachable.back', { host: notice.host })}</span>}
      </div>
      <button type="button" className="ops-ws-btn" disabled={check === 'checking'} onClick={recheck}>
        {check === 'checking' ? t('ops.workspace.unreachable.checking') : t('ops.workspace.unreachable.check')}
      </button>
    </div>
  )
}

/** A ticking clock while `on`, for the header's elapsed time. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(id)
  }, [on])
  return now
}

/** "12 min" while it runs, or how the run ended. */
function runTime(run: OpsRun, now: number, t: ReturnType<typeof useT>, locale: string | undefined): string {
  if (run.ended) return run.ended.aborted ? t('sessions.activity.run.stopped') : t('sessions.activity.run.finished', { time: clock(run.endedAt, locale) })
  const started = new Date(run.startedAt).getTime()
  if (Number.isNaN(started)) return ''
  const min = Math.max(0, Math.floor((now - started) / 60_000))
  if (min < 1) return t('ops.workspace.runningLess')
  return min < 60 ? t('ops.workspace.runningMin', { n: min }) : t('ops.workspace.runningHours', { h: Math.floor(min / 60), m: min % 60 })
}

interface Props {
  intervention: OpsIntervention
  onBack: () => void
  /** Which ops terminal the workspace has on screen, so App can route that run's
   *  approvals here. */
  onTerminalVisible?: (terminalId: string | null) => void
  /** This terminal's CLI is up. Its end is not reported here: the workspace may be gone by
   *  then, so App listens for the exit itself. */
  onRunning?: (terminalId: string) => void
  /** The approval waiting on this terminal's run, if any (App owns the queue). */
  waiting?: ApprovalRequest
  onDecide?: (allow: boolean, skipSteps?: number[]) => void
  /** Deny the waiting approval and stop the run. */
  onStop?: () => void
  /** The intervention was ended from here: its run is stopped and its CLI closed, so App
   *  stops counting it. Stop and Deny and stop keep the workspace on screen until the
   *  operator leaves (`leave` is always false from here; the tab's × is App's own). */
  onEnded?: (terminalId: string, leave: boolean) => void
  /** The tabs of the running interventions, at the top like the Remote/WSL sessions'. */
  tabs?: ReactNode
  /** The model's open ask_operator requests (App owns them, like the approvals, so one
   *  that arrives while this workspace is not mounted waits for it). */
  operatorRequests?: OpsOperatorRequest[]
  onOperatorAnswer?: (requestId: string, output: string | null) => void
  /** "Hand over to a runbook": the diagnosis on screen has ended and this intervention,
   *  whose run is already open, follows it; App opens it in its own tab. */
  onHandover?: (next: OpsIntervention) => void
  /** What the tab's name needs and only this workspace learns: the hosts an open
   *  intervention reached, and whether its runbook changes servers. */
  onLabelInfo?: (terminalId: string, info: OpsLabelInfo) => void
}

export default function OpsWorkspace({
  intervention,
  onBack,
  onTerminalVisible,
  onRunning,
  waiting,
  onDecide,
  onStop,
  onEnded,
  tabs,
  operatorRequests,
  onOperatorAnswer,
  onHandover,
  onLabelInfo
}: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const { runbookPath, scope } = intervention
  const [info, setInfo] = useState<OpsRunbookInfo | null>(null)
  const [hostDot, setHostDot] = useState<HostDot>('checking')
  const [term, setTerm] = useState<TermState>({ kind: 'starting' })
  const [handoverOpen, setHandoverOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PANEL_OPEN_KEY) !== '0'
    } catch {
      return true
    }
  })
  const togglePanel = (): void =>
    setPanelOpen((o) => {
      try {
        localStorage.setItem(PANEL_OPEN_KEY, o ? '0' : '1')
      } catch {
        // A remembered panel is a convenience.
      }
      return !o
    })

  const terminalId = opsTerminalIdFor(intervention)
  const keyRef = useRef(0)
  // Bumped by every start, so an answer to a superseded one (Retomar pressed twice) is
  // dropped instead of overwriting the newer state.
  const startSeqRef = useRef(0)
  // The latest intervention, for `start` without making it a dependency (a new object
  // with the same fields is the same terminal).
  const interventionRef = useRef(intervention)
  interventionRef.current = intervention

  // ── The runbook, and the locked host's connection ──
  const lockedHostId = scope.kind === 'host' ? scope.hostId : undefined
  useEffect(() => {
    let cancelled = false
    setInfo(null)
    // A runbook added to the base is shown as the run sees it: the merge.
    window.electronAPI
      .opsLoadRunbook(runbookPath, intervention.onBase ? { onBase: true } : undefined)
      .then((r) => !cancelled && setInfo(r))
      .catch((e) => !cancelled && setInfo({ ok: false, error: e instanceof Error ? e.message : String(e) }))
    return () => {
      cancelled = true
    }
  }, [runbookPath, intervention.onBase])

  useEffect(() => {
    if (!lockedHostId) return
    let cancelled = false
    setHostDot('checking')
    window.electronAPI
      .sshTest(lockedHostId)
      .then((r) => !cancelled && setHostDot(r.ok ? 'ok' : 'error'))
      .catch(() => !cancelled && setHostDot('error'))
    return () => {
      cancelled = true
    }
  }, [lockedHostId])

  // ── The terminal ──
  /** `fresh`: a new run on purpose (Retomar after an exit) — the old pty, if any,
   *  is ended first. Otherwise a live pty is reattached to as it is. A fresh start drops the
   *  links the intervention was opened with (resumesRunId, relatedRunIds); `resumesRunId`
   *  makes it a resume of that run instead. */
  const start = useCallback(
    async (fresh: boolean, opts?: { resumesRunId?: string }) => {
      const seq = ++startSeqRef.current
      setTerm({ kind: 'starting' })
      try {
        if (fresh) {
          launches.delete(terminalId)
          await window.electronAPI.terminalKill(terminalId)
        } else {
          const alive = (await window.electronAPI.terminalList()).some((x) => x.id === terminalId)
          if (seq !== startSeqRef.current) return
          const known = launches.get(terminalId)
          if (alive && known) {
            setTerm({ kind: 'ready', launch: known, key: ++keyRef.current })
            return
          }
          // Alive but nothing remembered (the renderer reloaded): when main still runs this
          // terminal's intervention, ask for its session again with the intervention main
          // holds, which hands back the same launch, and reattach as above. Only a reply
          // for that same run counts.
          if (alive) {
            const live = (await window.electronAPI.opsLiveInterventions()).find((l) => l.terminalId === terminalId)
            if (seq !== startSeqRef.current) return
            if (live) {
              const res = await window.electronAPI.opsTerminalSession(terminalId, live.intervention)
              if (seq !== startSeqRef.current) return
              if (reattachesLiveRun(live, res)) {
                launches.set(terminalId, res)
                setTerm({ kind: 'ready', launch: res, key: ++keyRef.current })
                return
              }
            }
          }
          // Otherwise end it and start a new run, rather than hold a terminal whose Restart
          // would come back ungated.
          launches.delete(terminalId)
          if (alive) await window.electronAPI.terminalKill(terminalId)
        }
        const base = interventionRef.current
        const iv: OpsIntervention = fresh ? { ...base, resumesRunId: opts?.resumesRunId, relatedRunIds: undefined } : base
        const res = await window.electronAPI.opsTerminalSession(terminalId, iv)
        if (seq !== startSeqRef.current) return
        if (!res.ok) {
          setTerm({ kind: 'error', error: res.error })
          return
        }
        launches.set(terminalId, res)
        setTerm({ kind: 'ready', launch: res, key: ++keyRef.current, prompt: res.initialPrompt })
      } catch (e) {
        if (seq === startSeqRef.current) setTerm({ kind: 'error', error: e instanceof Error ? e.message : String(e) })
      }
    },
    [terminalId]
  )

  useEffect(() => {
    void start(false)
  }, [start])

  useEffect(() => {
    return window.electronAPI.onTerminalExit((e) => {
      if (e.id !== terminalId || KILLED_EXIT_CODES.has(e.exitCode)) return
      launches.delete(terminalId)
      setTerm((prev) =>
        prev.kind === 'ready' ? { kind: 'exited', code: e.exitCode, launch: prev.launch, key: prev.key } : prev
      )
    })
  }, [terminalId])

  useEffect(() => {
    if (term.kind === 'ready') onRunning?.(terminalId)
  }, [term.kind, terminalId, onRunning])


  /** Stop ends the intervention, not just the run: a CLI left up after its run is over can
   *  only start a run that does nothing, yet it keeps the intervention counted as running on
   *  the rail and in the tabs. It leaves the terminal's scrollback and the activity on screen
   *  until the operator leaves (the tab's × closes the workspace too). */
  const endIntervention = async (denyFirst?: () => void) => {
    startSeqRef.current++
    launches.delete(terminalId)
    denyFirst?.()
    // Stop first, so the ledger records the run as stopped by the operator rather than as
    // a terminal that went away.
    await window.electronAPI.opsStop(terminalId).catch(() => undefined)
    await window.electronAPI.terminalKill(terminalId).catch(() => undefined)
    setTerm((prev) =>
      prev.kind === 'ready' ? { kind: 'exited', code: 0, launch: prev.launch, key: prev.key, stopped: true } : prev
    )
    onEnded?.(terminalId, false)
  }

  /**
   * "Hand over to a runbook", confirmed. Opening the intervention's run is what logs
   * run.handover in this diagnosis and ends it as finished (main, handOverParent), so it
   * comes first: a refusal (a runbook that does not load, a host that does not answer)
   * leaves the diagnosis running and is shown in the dialog. Then this CLI is closed the
   * way Stop closes it, and the intervention's workspace reattaches to the run just opened.
   */
  const handOver = async (next: OpsIntervention): Promise<string | null> => {
    const res = await window.electronAPI.opsTerminalSession(opsTerminalIdFor(next), next)
    if (!res.ok) return res.error
    startSeqRef.current++
    launches.delete(terminalId)
    await window.electronAPI.terminalKill(terminalId).catch(() => undefined)
    setHandoverOpen(false)
    onEnded?.(terminalId, false)
    onHandover?.(next)
    return null
  }

  // Approvals for this terminal's run are answered in the activity column.
  useEffect(() => {
    if (!onTerminalVisible) return
    onTerminalVisible(terminalId)
    return () => onTerminalVisible(null)
  }, [terminalId, onTerminalVisible])
  const mine = waiting?.appSessionId === terminalId && waiting.ops && onDecide ? waiting : undefined

  // ── "Run on the server" on an ask_operator card ──
  // The operator's own remote terminal on the ask's server, in a column beside the CLI. It
  // opens only from a click on the card (main logs it first and names the server and the
  // command), with the experimental features on and the server a saved one; otherwise the
  // card has no such button. The shell rides the server's pooled connection, so an open
  // session or the run's own connection is reused rather than logging in again.
  const labs = useLabs()
  const askCount = operatorRequests?.length ?? 0
  const [savedHosts, setSavedHosts] = useState<SshHostPublic[] | null>(null)
  useEffect(() => {
    if (!labs || askCount === 0) return
    let cancelled = false
    window.electronAPI
      .sshList()
      .then((list) => !cancelled && setSavedHosts(list))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [labs, askCount])
  const savedHostIds = useMemo(() => (savedHosts ? new Set(savedHosts.map((h) => h.id)) : null), [savedHosts])
  const [serverTerm, setServerTerm] = useState<ServerTerminal | null>(null)
  const serverTermRef = useRef(serverTerm)
  serverTermRef.current = serverTerm
  const runOnServer: RunOnServer | undefined = labs
    ? {
        serverFor: (req) => {
          const hostId = runOnServerHostId(req, { labs, lockedHostId, savedHostIds })
          return hostId ? (savedHosts?.find((h) => h.id === hostId)?.name ?? req.hostName ?? hostId) : null
        },
        open: async (req) => {
          // Already open for this request: a second click opens nothing new and logs nothing.
          const shown = serverTermRef.current
          if (shown?.requestId === req.requestId) return { ok: true, typed: shown.prefill !== undefined }
          const r = await window.electronAPI.opsOperatorTerminal(terminalId, req.askId)
          if (!r.ok) return r
          setServerTerm({ requestId: req.requestId, hostId: r.hostId, ...(r.prefill !== null ? { prefill: r.prefill } : {}) })
          return { ok: true, typed: r.prefill !== null }
        }
      }
    : undefined
  const serverTermHost = serverTerm ? savedHosts?.find((h) => h.id === serverTerm.hostId) : undefined

  // ── The runs of this terminal ──
  const { events, loading } = useOpsEvents(terminalId)
  const launch = term.kind === 'ready' || term.kind === 'exited' ? term.launch : undefined
  const { current, earlier } = useMemo(
    // Until a launch is known there is no current run, only earlier ones.
    () => splitRuns(foldOpsEvents(events), launch?.runId ?? ''),
    [events, launch?.runId]
  )

  const downNotices = useMemo(() => (current ? unreachableNotices(current) : []), [current])
  // The locked server's dot follows what the run found, not only the probe at mount.
  const downKey = downNotices.map((n) => `${n.hostId}@${n.at}`).join('\n')
  useEffect(() => {
    if (lockedHostId && downKey.split('\n').some((k) => k.startsWith(`${lockedHostId}@`))) setHostDot('error')
  }, [downKey, lockedHostId])
  const onRecheck = useCallback(
    (hostId: string, ok: boolean) => {
      if (hostId === lockedHostId) setHostDot(ok ? 'ok' : 'error')
    },
    [lockedHostId]
  )

  // The last run of this terminal, which Retomar continues: the launch's, else the newest seen.
  const lastRunId = launch?.runId ?? current?.runId ?? earlier[0]?.runId

  // ── Header ──
  const running = !!current && !current.ended
  const now = useNow(running)
  const stateText = current ? runTime(current, now, t, locale) : ''
  // Stopping closes the CLI and refuses what is pending, so the first click only arms the button
  // (it disarms by itself after a few seconds); the second one stops.
  const [stopArmed, setStopArmed] = useState(false)
  useEffect(() => {
    if (!stopArmed) return
    const timer = setTimeout(() => setStopArmed(false), 4000)
    return () => clearTimeout(timer)
  }, [stopArmed])
  const stopDisabled = onEnded ? !running && term.kind !== 'ready' : !running
  const okInfo = info?.ok ? info : undefined
  const name = okInfo?.name ?? baseName(runbookPath)
  const lockedHost = lockedHostId ? okInfo?.hosts.find((h) => h.id === lockedHostId) : undefined
  const sshNames = useSshHostNames(lockedHostId ? [lockedHostId] : [])
  const touched = current ? touchedHosts(current) : []
  const builtin = samePath(runbookPath, useBuiltinRunbook())
  const isBase = samePath(runbookPath, useBaseRunbook())
  const mutates = okInfo ? okInfo.summary.mutates > 0 : undefined
  // Named by its server, with the mode as a tag, the same way as its tab.
  const label = interventionLabel(
    {
      runbook: name,
      builtin,
      base: isBase,
      server:
        scope.kind === 'host'
          ? { kind: 'host', name: (lockedHostId ? sshNames[lockedHostId] : undefined) ?? lockedHost?.name }
          : { kind: 'open', reached: touched },
      mutates,
      task: intervention.task,
      ticket: intervention.ticket,
      client: intervention.client
    },
    t
  )
  const touchedKey = touched.join('\n')
  useEffect(() => {
    onLabelInfo?.(terminalId, { reached: touchedKey ? touchedKey.split('\n') : [], ...(mutates === undefined ? {} : { mutates }) })
  }, [onLabelInfo, terminalId, touchedKey, mutates])
  const policyLine =
    okInfo && !builtin
      ? t('ops.workspace.policyLine', {
          access: okInfo.summary.mutates === 0 ? t('ops.workspace.readOnly') : t('ops.workspace.canChange'),
          strict: okInfo.strict ? t('ops.workspace.strict') : t('ops.workspace.notStrict')
        })
      : ''

  return (
    <div className="view ops-ws">
      {tabs}
      <div className="ops-ws-header">
        <button className="ops-ws-back" onClick={onBack} title={t('ops.workspace.back')} aria-label={t('ops.workspace.back')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <div className="ops-ws-ident">
          <div className="ops-ws-title-row">
            {scope.kind === 'host' ? (
              <span className="ops-ws-name" title={label.tooltip}>
                <span className={`ops-ws-dot ${hostDot}`} aria-hidden="true" />
                <span className="ops-ws-name-text">{label.title}</span>
              </span>
            ) : (
              <span className="ops-ws-name" title={touched.length ? t('ops.workspace.reached', { hosts: touched.join(', ') }) : t('ops.report.anyServer')}>
                <span className="ops-ws-dot open" aria-hidden="true" />
                <span className="ops-ws-name-text">{label.title}</span>
              </span>
            )}
            <InterventionTag
              label={label}
              text={builtin ? `${label.tag} · ${t('ops.label.readOnly')}` : label.tag}
              title={runbookPath}
            />
            {stateText && <span className="ops-ws-meta">{stateText}</span>}
            {intervention.client && <span className="ops-ws-chip" title={t('ops.label.tipClient', { name: intervention.client })}>{intervention.client}</span>}
            {intervention.ticket && <span className="ops-ws-chip" title={t('ops.label.tipTicket', { ticket: intervention.ticket })}>{intervention.ticket}</span>}
            {policyLine && <span className="ops-ws-meta">{policyLine}</span>}
            {info && !info.ok && (
              <span className="ops-ws-bad" title={(info.errors ?? []).join('\n')}>
                {info.error}
              </span>
            )}
            {okInfo && okInfo.warnings.length > 0 && (
              <span className="ops-ws-warn" title={okInfo.warnings.join('\n')}>
                {plural(t, 'ops.workspace.warnings', okInfo.warnings.length)}
              </span>
            )}
          </div>
          {intervention.task && (
            <div className="ops-ws-task" title={intervention.task}>
              {intervention.task}
            </div>
          )}
        </div>
        <div className="ops-ws-spacer" />
        {term.kind === 'exited' ? (
          // Once the CLI is gone the one thing left to do here is pick it up again: Stop
          // turns into Resume, which continues this terminal's last run.
          <button
            className="ops-ws-btn resume"
            onClick={() => void start(true, { resumesRunId: lastRunId })}
            title={
              term.stopped || !term.code
                ? t('ops.workspace.resumeTitle')
                : `${t('ops.workspace.exitedCode', { code: term.code })} · ${t('ops.workspace.resumeTitle')}`
            }
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4v16l13-8z" />
            </svg>
            {t('ops.workspace.resume')}
          </button>
        ) : (
          <button
            className={`ops-ws-btn stop${stopArmed ? ' armed' : ''}`}
            disabled={stopDisabled}
            onClick={() => {
              if (!stopArmed) {
                setStopArmed(true)
                return
              }
              setStopArmed(false)
              if (onEnded) void endIntervention()
              else void window.electronAPI.opsStop(terminalId)
            }}
            onBlur={() => setStopArmed(false)}
            title={onEnded ? t('sessions.activity.run.endTitle') : t('sessions.activity.run.stopTitle')}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
            {stopArmed ? t('sessions.activity.run.stopConfirm') : t('sessions.activity.run.stop')}
          </button>
        )}
        <button
          type="button"
          className={`ops-ws-icon${panelOpen ? ' on' : ''}`}
          aria-pressed={panelOpen}
          aria-label={t('ops.workspace.togglePanel')}
          title={t('ops.workspace.togglePanel')}
          onClick={togglePanel}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </svg>
        </button>
      </div>

      {downNotices.map((n) => (
        <UnreachableNotice key={n.hostId} notice={n} onReachable={onRecheck} />
      ))}

      <div className="ops-ws-body">
        <div className="ops-ws-main">
          {term.kind === 'starting' && <div className="ops-ws-state">{t('ops.workspace.starting')}</div>}
          {term.kind === 'error' && (
            <div className="ops-ws-state bad" role="alert">
              <span>{term.error}</span>
              <button className="ops-ws-btn" onClick={() => void start(false)}>
                {t('common.retry')}
              </button>
            </div>
          )}
          {(term.kind === 'ready' || term.kind === 'exited') && (
            <ChatTerminal
              key={`${terminalId}:${term.key}`}
              terminalId={terminalId}
              cwd={runbookPath}
              provider={PROVIDER}
              autoLaunchCli
              active
              ops={{ env: term.launch.env, mcpConfigPath: term.launch.mcpConfigPath }}
              bare
              resumeSessionId={term.launch.resumeSessionId}
              pinSessionId={term.launch.pinSessionId}
              initialPrompt={term.kind === 'ready' ? term.prompt : undefined}
            />
          )}
        </div>
        {serverTerm && labs && (
          <div className="ops-ws-server-term" aria-label={t('ops.workspace.serverTerminal', { host: serverTermHost?.name ?? serverTerm.hostId })}>
            <div className="ops-ws-server-term-head">{t('ops.workspace.serverTerminal', { host: serverTermHost?.name ?? serverTerm.hostId })}</div>
            <RemoteTerminal
              key={serverTerm.requestId}
              terminalId={operatorTerminalId(serverTerm.requestId)}
              hostId={serverTerm.hostId}
              active
              onClose={() => setServerTerm(null)}
              secrets={serverTermHost ?? null}
              prefill={serverTerm.prefill}
            />
          </div>
        )}
        <ActivityColumn
          terminalId={terminalId}
          runbookPath={runbookPath}
          current={current}
          earlier={earlier}
          loading={loading}
          waiting={mine}
          onDecide={onDecide}
          onDenyStop={onStop ? () => void endIntervention(onStop) : undefined}
          operatorRequests={operatorRequests}
          onOperatorAnswer={onOperatorAnswer}
          runOnServer={runOnServer}
          collapsed={!panelOpen}
          serverLabel={label.title}
          modeLabel={builtin ? `${label.tag} · ${t('ops.label.readOnly')}` : label.tag}
          onHandover={onHandover && current?.planRequired === false ? () => setHandoverOpen(true) : undefined}
          handoverDisabled={term.kind === 'starting'}
        />
      </div>

      {handoverOpen && current && (
        <OpsHandoverDialog
          intervention={intervention}
          run={current}
          hostName={lockedHost?.name}
          onCancel={() => setHandoverOpen(false)}
          onConfirm={handOver}
        />
      )}
    </div>
  )
}
