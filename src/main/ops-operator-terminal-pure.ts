/**
 * "Run on the server" on an ask_operator card: the operator opens their own terminal on the
 * ask's server, with the command typed on its line and never sent. These are the decisions
 * main takes on that click, kept free of Electron so they are tested: whether the click may
 * open a terminal at all, which server it is, the ledger line that records it, and whether
 * the command may be typed in.
 *
 * Nothing here runs anything. The terminal is the user's own remote shell, with its own
 * key and secret prompts; the gate, the policy and the ask itself are unchanged, and the
 * output still comes back through the card.
 */
import { badCharReason } from './ops-gate-pure'
import type { OpsAuditEvent, OpsScope } from './ops-types'

/** Longer than this, the command is not typed in: the operator copies it instead. A line
 *  that long is unreadable on one terminal line, so reviewing it there is not real review. */
export const TERMINAL_PREFILL_MAX = 1000

/**
 * The command to type on the terminal's line, or null when it must not be typed and the
 * operator copies it by hand. It comes from the model, so anything that could act without
 * the operator's Enter is refused outright rather than cleaned: a line break or carriage
 * return (which would send it), a tab (completion), ESC and every other control character
 * (escape and paste sequences), C1 controls, invisible and line-separator characters, and
 * malformed unicode. Bracketed paste is not relied on.
 */
export function terminalPrefill(cmd: unknown): string | null {
  if (typeof cmd !== 'string') return null
  if (cmd.trim() === '' || cmd.length > TERMINAL_PREFILL_MAX) return null
  if (badCharReason(cmd, 'cmd')) return null
  return cmd
}

/** An ask the run is still waiting on, as main keeps it for this click. */
export interface OpenOperatorAsk {
  runId: string
  askId: string
  cmd: string
  hostId?: string
  host?: string
}

export type OperatorTerminalEvent = Extract<OpsAuditEvent, { kind: 'operator.terminal' }>

export type OperatorTerminalRefusal = 'labs-off' | 'no-session' | 'no-ask' | 'no-server' | 'unknown-server'

export type OperatorTerminalDecision =
  | { ok: true; hostId: string; prefill: string | null; event: OperatorTerminalEvent }
  | { ok: false; reason: OperatorTerminalRefusal }

/**
 * Whether the operator's click may open a terminal for this ask, and on which server.
 *
 * The server is the ask's own. An ask that names none is taken as the intervention's server
 * only when the intervention is locked to one; an ask that names a server outside a locked
 * intervention's, or one that is not a saved server (or not one of the runbook's), opens
 * nothing. The ask must still be open on this run, so a card answered, declined or stopped
 * meanwhile opens nothing either.
 */
export function operatorTerminalDecision(input: {
  labs: boolean
  session: { runId: string; ended: boolean; scope?: OpsScope } | undefined
  ask: OpenOperatorAsk | undefined
  /** The runbook's name for a host id, or undefined when the runbook has no such host. */
  runbookHost: (hostId: string) => string | undefined
  /** Whether a saved server has this id: the terminal opens on it. */
  savedServer: (hostId: string) => boolean
}): OperatorTerminalDecision {
  const { labs, session, ask } = input
  if (!labs) return { ok: false, reason: 'labs-off' }
  if (!session || session.ended) return { ok: false, reason: 'no-session' }
  if (!ask || ask.runId !== session.runId) return { ok: false, reason: 'no-ask' }
  const locked = session.scope?.kind === 'host' ? session.scope.hostId : undefined
  const hostId = ask.hostId ?? locked
  if (!hostId || (locked !== undefined && hostId !== locked)) return { ok: false, reason: 'no-server' }
  const name = input.runbookHost(hostId)
  if (name === undefined || !input.savedServer(hostId)) return { ok: false, reason: 'unknown-server' }
  const prefill = terminalPrefill(ask.cmd)
  return {
    ok: true,
    hostId,
    prefill,
    event: {
      kind: 'operator.terminal',
      runId: session.runId,
      askId: ask.askId,
      hostId,
      host: ask.host ?? name,
      prefilled: prefill !== null,
      by: 'operator'
    }
  }
}
