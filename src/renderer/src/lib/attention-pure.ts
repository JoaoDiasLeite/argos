import type { WaitReason } from '../../../shared/wait-reason'
import { sessionIdFromTerminalId } from './terminal-id'

interface AttentionSources {
  /** Argos's own approval queue: the chats with a request in it. */
  approvals: readonly { appSessionId: string }[]
  /** What each terminal's CLI said it waits for. */
  terminals: ReadonlyMap<string, WaitReason>
  /** Claude Code's session registry. */
  live: readonly { sessionId: string; waiting?: WaitReason }[]
  chats: readonly { id: string; claudeSessionId?: string; terminalSessionId?: string }[]
}

/**
 * Which chats need the user, and why. Three sources, the most direct one winning: a request
 * in Argos's own queue, what the CLI said through its terminal, and the registry. The last
 * is what covers Claude Code on Windows, where its terminal cannot be told that Argos takes
 * status reports (main/terminal-status-pure.ts).
 */
export function attentionReasons({ approvals, terminals, live, chats }: AttentionSources): Map<string, WaitReason> {
  const out = new Map<string, WaitReason>()
  const waiting = new Map<string, WaitReason>()
  for (const l of live) if (l.waiting) waiting.set(l.sessionId, l.waiting)
  if (waiting.size) {
    for (const c of chats) {
      const reason = waiting.get(c.claudeSessionId || c.terminalSessionId || '')
      if (reason) out.set(c.id, reason)
    }
  }
  for (const [terminalId, reason] of terminals) {
    const id = sessionIdFromTerminalId(terminalId)
    if (id) out.set(id, reason)
  }
  for (const r of approvals) out.set(r.appSessionId, 'permission')
  return out
}
