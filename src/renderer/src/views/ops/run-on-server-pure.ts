/**
 * "Run on the server" on an ask_operator card, as the workspace decides it: whether the card
 * shows the button, and the id of the terminal it opens. Main decides again on the click
 * (ops-operator-terminal-pure.ts), with its own copy of the ask; this only keeps the button
 * away from a card whose terminal could not open, so the card stays as it was.
 */

/**
 * The server the card's terminal would open on, or null for no button: the experimental
 * features are off, the ask names no server (and the intervention is not locked to one), it
 * names one outside a locked intervention's, or the server is not a saved one (or the saved
 * servers are not known yet).
 */
export function runOnServerHostId(
  req: { hostId?: string },
  opts: { labs: boolean; lockedHostId?: string; savedHostIds: ReadonlySet<string> | null }
): string | null {
  if (!opts.labs || !opts.savedHostIds) return null
  const hostId = req.hostId ?? opts.lockedHostId
  if (!hostId) return null
  if (opts.lockedHostId !== undefined && hostId !== opts.lockedHostId) return null
  return opts.savedHostIds.has(hostId) ? hostId : null
}

/**
 * The remote shell id of the terminal opened for one ask: a channel of its own, so it never
 * joins (nor, when the drawer closes, ends) a Servers tab's shell on the same server, and a
 * fresh login shell whose line holds only the command. Within the ids main accepts.
 */
export function operatorTerminalId(requestId: string): string {
  return `opsask_${requestId.replace(/[^A-Za-z0-9_-]/g, '-')}`.slice(0, 128)
}
