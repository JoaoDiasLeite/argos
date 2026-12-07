/**
 * Whether quitting Argos has to ask first, and what it says (PROD-13, ARCH-01). Every quit
 * path (tray Quit, Cmd+Q, a window close that quits, the updater's "install now", the
 * relaunch after an import) asks the same question in index.ts; the decision and the text
 * live here, free of Electron, so they are tested without showing a dialog.
 */
import { plural, type TFunction } from '../shared/i18n'

/**
 * What a quit does now.
 * - 'proceed': nothing is live (or it was already settled): quit as before.
 * - 'ask': an intervention or a working chat would be cut off: confirm first.
 * - 'drain': quit without asking, but end the live interventions properly first (their
 *   run.end logged, their uploads swept) before the terminals and SSH sessions go.
 */
export type QuitDecision = 'proceed' | 'ask' | 'drain'

export function quitDecision(opts: {
  liveRuns: number
  busyChats: number
  /** The operator already said "quit" to this quit. */
  confirmed: boolean
  /** The OS is shutting down or logging out: a dialog would only hold that up. */
  systemShutdown?: boolean
}): QuitDecision {
  if (opts.liveRuns === 0 && opts.busyChats === 0) return 'proceed'
  if (opts.confirmed || opts.systemShutdown) return opts.liveRuns > 0 ? 'drain' : 'proceed'
  return 'ask'
}

/** How many server names the dialog lists before it says how many more there are. */
export const QUIT_SERVERS_SHOWN = 3

/**
 * The servers one live run is working on: the locked host of a host-scoped run, the hosts
 * the operator allowed so far in an open one. An open run that has touched none yet is
 * named by its runbook instead, so the dialog never says "running on" nothing.
 */
export function liveRunServers(run: {
  runbook: string
  hosts: readonly { id: string; name: string }[]
  scopeHostId?: string
  approvedHostIds: readonly string[]
}): string[] {
  const ids = run.scopeHostId !== undefined ? [run.scopeHostId] : run.approvedHostIds
  const names = ids.map((id) => run.hosts.find((h) => h.id === id)?.name ?? id)
  return names.length ? names : [run.runbook]
}

/** Names once each, at most QUIT_SERVERS_SHOWN, then "+N". */
function serverList(runs: readonly (readonly string[])[]): string {
  const names = [...new Set(runs.flat())]
  const shown = names.slice(0, QUIT_SERVERS_SHOWN).join(', ')
  return names.length > QUIT_SERVERS_SHOWN ? `${shown}, +${names.length - QUIT_SERVERS_SHOWN}` : shown
}

export interface QuitConfirmText {
  title: string
  message: string
  detail: string
  /** buttons[0] is "stay": the default and what Esc or closing the dialog answers. */
  buttons: [stay: string, quit: string]
}

/** The confirm a quit shows, in the app's language. `runs` holds each live run's servers. */
export function quitConfirmText(t: TFunction, runs: readonly (readonly string[])[], busyChats: number): QuitConfirmText {
  const lines: string[] = []
  if (runs.length) lines.push(plural(t, 'main.quitGuard.runs', runs.length, { servers: serverList(runs) }))
  if (busyChats) lines.push(plural(t, 'main.quitGuard.chats', busyChats))
  return {
    title: t('main.quitGuard.title'),
    message: lines.join('\n'),
    detail: t(runs.length ? 'main.quitGuard.detailRuns' : 'main.quitGuard.detailChats'),
    buttons: [t('main.quitGuard.stay'), t('main.quitGuard.quit')]
  }
}
