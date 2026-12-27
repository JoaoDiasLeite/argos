import type { ChatPopoutSpec, Session } from '../types'
import { sessionProvider, terminalAccount, type AccountDefaults } from './account-scope'
import { chatTerminalId } from './terminal-id'

/**
 * Whether a chat still has to be asked where it runs before its terminal starts (the setup
 * pane in Chat). A chat from before 2.0 (an SDK chat, its transcript exported at startup)
 * always is until its first terminal: it has a folder, but opening it must not spawn a CLI.
 */
export function needsSetup(session: Session): boolean {
  const archivedOnly = !!session.archivedTranscript && !session.hasTerminalActivity
  const knowsWhereItRuns =
    !!session.projectPath || !!session.remoteHostId || !!session.wslDistro || !!session.hasTerminalActivity
  return archivedOnly || !knowsWhereItRuns
}

/**
 * What a chat's own window is given: exactly what a pane gives its ChatTerminal, so if the pty
 * is not running it starts the same CLI, under the same account, in the same place.
 */
export function popoutSpec(session: Session, defaults: AccountDefaults): ChatPopoutSpec {
  const provider = sessionProvider(session)
  return {
    sessionId: session.id,
    name: session.name,
    terminalId: chatTerminalId(session.id),
    provider,
    cwd: session.projectPath,
    accountId: terminalAccount(session, provider, defaults),
    wslDistro: session.wslDistro,
    remoteHostId: session.remoteHostId,
    resumeSessionId: provider === 'gemini' ? session.agyConversationId : session.claudeSessionId,
    pinSessionId: session.terminalSessionId
  }
}

/**
 * What a chat's record gains when its window starts a terminal no pane ever showed: the id its
 * conversation is created under and the marks a pane leaves on its first launch (Chat's
 * backfill and `onActive`). Null when it already has them.
 */
export function firstLaunchPatch(session: Session, newId: () => string, now: number): Partial<Session> | null {
  const patch: Partial<Session> = {
    ...(!session.claudeSessionId && !session.terminalSessionId ? { terminalSessionId: newId() } : {}),
    ...(!session.hasTerminalActivity ? { hasTerminalActivity: true } : {}),
    ...(!session.terminalStartedAt ? { terminalStartedAt: now } : {})
  }
  return Object.keys(patch).length > 0 ? patch : null
}
