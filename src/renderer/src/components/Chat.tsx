import { useEffect, useRef, useState, lazy, Suspense } from 'react'
import { Session, ProviderId } from '../types'
import { ChatConfigFields } from './ChatConfigBar'
import { chatTerminalId } from '../lib/terminal-id'
import { sessionProvider } from '../lib/account-scope'
import { CLI_PROVIDERS } from '../lib/cli-providers'
import { useT } from '../i18n'
import { rich } from '../lib/t-rich'
import { chatDisplayName } from '../lib/chat-name'
import type { PaneHead } from '../lib/pane-head'
import ChatHead from './ChatHead'
import './Chat.css'

// ChatTerminal pulls in @xterm/xterm + its addons (~300 kB), and nothing on screen needs
// it until a chat is actually opened — so it's loaded lazily instead of bundled into the
// initial chunk.
const ChatTerminal = lazy(() => import('./ChatTerminal'))

export interface Props {
  session?: Session
  /** Non-empty when the last autosave of this chat's record failed. */
  saveError: string
  /** The chat's provider — forwarded to ChatTerminal to launch the right CLI. */
  terminalProvider: ProviderId
  /** The account (for terminalProvider) this chat is bound to — forwarded to ChatTerminal. */
  terminalAccountId?: string
  /** A prompt to type into the CLI once it is up — Home's start box, the quick launcher
   *  and the planner hand one over so "start this here" lands in the terminal. */
  initialTerminalPrompt?: string
  /** Fired once that prompt has been sent, so App can forget it (it must not be
   *  replayed if the terminal restarts). */
  onInitialTerminalPromptSent?: () => void
  /** Bumped by App whenever it deliberately lands you on a chat (New terminal, switching
   *  account) — part of the key that decides whether the setup pane is shown. */
  newChatNonce: number
  /** Patch this chat (folder / environment) from the setup pane, and record the
   *  terminal's activity. */
  onPatchSession: (patch: Partial<Session>) => void
  /** Leave this terminal — the pty is torn down and the view falls back to the welcome
   *  pane. The chat itself stays in the sidebar. */
  onCloseTerminal: () => void
  /** Open this chat in a window of its own (the pane leaves the layout while it is out). */
  onPopOut?: () => void
  /** What a split view adds to this chat's header: the drag handle and the pane close.
   *  Absent in a single pane, where the header only names the chat. */
  head?: PaneHead
}

/**
 * A chat, which is a terminal: the CLI running in an embedded xterm, plus the one
 * pre-launch pane that decides where it runs.
 */
export default function Chat({
  session,
  saveError,
  terminalProvider,
  terminalAccountId,
  initialTerminalPrompt,
  onInitialTerminalPromptSent,
  newChatNonce,
  onPatchSession,
  onCloseTerminal,
  onPopOut,
  head
}: Props) {
  // The pty is created on the same render that mounts ChatTerminal, so where it runs has
  // to be settled BEFORE that — a CLI already launched in the wrong folder has no undo. A
  // terminal that arrives with no folder at all (New terminal from the welcome pane, with
  // no chat open to inherit one from) therefore opens on a setup pane: pick the
  // environment and folder, then Start. One that already knows where it runs (a project
  // group's "+", Open with Argos, Home's start box, a WSL/SSH environment, or any chat
  // that has already had a terminal in it) skips it — that choice was made elsewhere.
  //
  // Decided once per chat, the first time it is rendered, and then left alone: the setup
  // pane's own config bar patches the session as you use it, so re-deriving this on every
  // render would launch the pty mid-edit — choosing "WSL" clears projectPath and picking
  // the distro would read as "configured" before a folder was ever named.
  // The nonce is part of the key, not just the id: pressing New terminal on a chat that is
  // already the open draft is the one way this has to be asked again, and the answer would
  // otherwise be frozen from the first time the chat was seen. It cannot be re-derived from
  // the session alone — after Start with no folder chosen, the session still knows nothing
  // about where it runs, and that would snap straight back to the setup pane.
  const [setup, setSetup] = useState<{ id: string; nonce: number; pending: boolean } | null>(null)
  if (session && (setup?.id !== session.id || setup.nonce !== newChatNonce)) {
    // Adjusting state during the render (rather than in an effect) is deliberate: an effect
    // runs after the commit that already mounted ChatTerminal and spawned its pty.
    // A chat from before 2.0 (an SDK chat, its transcript exported at startup) always stops
    // here until its first terminal: it has a folder, but opening it must not spawn a CLI.
    const archivedOnly = !!session.archivedTranscript && !session.hasTerminalActivity
    const knowsWhereItRuns =
      !!session.projectPath || !!session.remoteHostId || !!session.wslDistro || !!session.hasTerminalActivity
    setSetup({ id: session.id, nonce: newChatNonce, pending: archivedOnly || !knowsWhereItRuns })
  }
  const needsTerminalSetup = !!session && setup?.id === session.id && setup.pending
  const termOpen = !!session && !needsTerminalSetup
  // Backfill for chats that predate newSession handing every chat an id of its own.
  // Naming the session before the CLI does is what makes the title, the transcript and
  // the running dot findable at all — left to the CLI, that id is invented inside the pty
  // and never told to anyone. This cannot be the only place it happens, though: the
  // terminal is created on the same render that mounts it, so an id patched in from here
  // lands after the CLI has already been launched without one. New chats arrive with
  // theirs already set (see newSession) and never reach this.
  const chatId = session?.id
  const hasClaudeId = !!session?.claudeSessionId
  const hasTerminalId = !!session?.terminalSessionId
  useEffect(() => {
    if (!termOpen || !chatId || hasClaudeId || hasTerminalId) return
    onPatchSession({ terminalSessionId: crypto.randomUUID() })
  }, [termOpen, chatId, hasClaudeId, hasTerminalId, onPatchSession])
  // The save-error banner has no real "resolved" signal from the caller (saveError just
  // clears itself once a save succeeds), so "dismiss" only has to mean "stop showing me
  // *this* failure" — tracked by comparing against the last message the user waved away.
  const [dismissedSaveError, setDismissedSaveError] = useState('')
  const t = useT()

  // Title block for the setup pane: the chat's name plus one quiet meta line. Only for a
  // chat that already has a name of its own — a fresh one is still the placeholder "New
  // chat", and printing that above "Start a terminal" reads as two headings. The name is
  // skipped when a split-view pane header is already showing it.
  // Which CLI the pane is about to start and under which account. The account chosen at the
  // top of the sidebar fixes both when the chat is created, so the pane only has to say so;
  // a chat that is being resumed names itself as resumed instead, since its CLI belongs to
  // the conversation it already has.
  const setupProvider = session ? sessionProvider(session) : terminalProvider
  const setupCli = CLI_PROVIDERS.find((p) => p.id === setupProvider)?.label ?? 'Claude Code'
  const setupAccount =
    (setupProvider === 'codex'
      ? session?.codexAccountName
      : setupProvider === 'gemini'
        ? session?.geminiAccountName
        : session?.accountName) || t('chat.setup.defaultAccount')
  const resuming = !!session?.claudeSessionId
  const setupRef = useRef<HTMLDivElement>(null)
  // Enter starts and Esc goes back to the list, from anywhere in the pane that does not
  // already own the key: a focused control keeps its own Enter, an open menu or the folder
  // field keeps its own Esc.
  const onSetupKeyDown = (e: React.KeyboardEvent) => {
    if (!session || e.defaultPrevented) return
    const target = e.target as HTMLElement
    if (e.key === 'Enter') {
      if (target.closest('button, input, textarea, select, a, [role="menu"]')) return
      e.preventDefault()
      setSetup({ id: session.id, nonce: newChatNonce, pending: false })
    } else if (e.key === 'Escape') {
      if (target.closest('input, textarea, select')) return
      if (setupRef.current?.querySelector('[aria-expanded="true"]')) return
      e.preventDefault()
      onCloseTerminal()
    }
  }
  // So that Enter has somewhere to land the moment the pane appears — unless something
  // else (another pane, a field) already holds the focus.
  useEffect(() => {
    if (!needsTerminalSetup) return
    const active = document.activeElement
    if (!active || active === document.body) setupRef.current?.focus({ preventScroll: true })
  }, [needsTerminalSetup, session?.id])

  const displayName = chatDisplayName(session?.name, t)
  // The name lives in the header now; only the line the header has no room for stays here.
  const hasTitleMeta = !!(session?.remoteHostName || session?.claudeSessionId)
  const titleBlock = session && hasTitleMeta && (
    <div className="chat-title-block">
      <div className="chat-title-meta">
        {session.remoteHostName && <span title={t('chat.title.runsWhere')}>{session.remoteHostName}</span>}
        {session.remoteHostName && session.claudeSessionId && (
          <span className="chat-title-sep" aria-hidden="true">·</span>
        )}
        {session.claudeSessionId && <span title={t('chat.title.resumedTitle')}>{t('chat.title.resumed')}</span>}
      </div>
    </div>
  )

  return (
    <div className="chat">
      {saveError && dismissedSaveError !== saveError && (
        <div className="block err save-error-banner" role="alert">
          <span className="save-error-text">
            {/* The caller hands us a stringified Error; its "Error: " prefix is noise in a
                sentence the user reads. */}
            {t('chat.saveError.message', { error: saveError.replace(/^Error:\s*/, '') })}
          </span>
          <button
            className="icon-btn"
            onClick={() => setDismissedSaveError(saveError)}
            title={t('chat.saveError.dismiss')}
            aria-label={t('chat.saveError.dismissAria')}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {session && needsTerminalSetup && (
        /* The setup screen gets the same header the terminal draws, so a split pane that has
           not started yet can still be dragged and closed like the others. */
        <ChatHead
          title={displayName}
          dragProps={head?.dragProps}
          actions={
            head ? (
              <button
                className="chat-head-btn"
                onClick={head.onClosePane}
                title={t('chat.pane.close')}
                aria-label={t('chat.pane.closeAria', { name: displayName })}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            ) : undefined
          }
        />
      )}

      {session && needsTerminalSetup && (
        <div className="terminal-setup" ref={setupRef} tabIndex={-1} onKeyDown={onSetupKeyDown}>
          <div className="terminal-setup-col">
            {titleBlock}
            <div>
              <h2>{resuming ? t('chat.setup.resumeHeading') : t('chat.setup.startHeading')}</h2>
              <p>
                {resuming ? (
                  rich(t('chat.setup.resumedAs', { cli: setupCli }), { account: <b>{setupAccount}</b> })
                ) : (
                  rich(t('chat.setup.chosenAccount', { cli: setupCli }), { account: <b>{setupAccount}</b> })
                )}
              </p>
            </div>
            {session.archivedTranscript && (
              <div className="terminal-setup-archive">
                <span className="help">{t('chat.setup.archived')}</span>
                <button className="btn-ghost small" onClick={() => void window.electronAPI.openChatExport(session.archivedTranscript)}>
                  {t('common.open')}
                </button>
                <button className="btn-ghost small" onClick={() => void window.electronAPI.openChatExport(session.archivedTranscript, true)}>
                  {t('chat.setup.showInFolder')}
                </button>
              </div>
            )}
            <ChatConfigFields session={session} onPatch={onPatchSession} />
            <div className="terminal-setup-actions">
              <button
                className="btn-primary terminal-setup-start"
                onClick={() => setSetup({ id: session.id, nonce: newChatNonce, pending: false })}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20" />
                </svg>
                {resuming ? t('chat.setup.resume') : t('chat.setup.start')}
              </button>
              <span className="help">{t('chat.setup.keys')}</span>
            </div>
          </div>
        </div>
      )}

      {session && termOpen && (
        <Suspense fallback={null}>
          <ChatTerminal
            key={session.id}
            terminalId={chatTerminalId(session.id)}
            cwd={session.projectPath}
            accountId={terminalAccountId}
            provider={terminalProvider}
            wslDistro={session.wslDistro}
            remoteHostId={session.remoteHostId}
            /* Two ids, two intentions: resume the conversation this chat already has,
               or create one under the id it reserved before ever starting. An Antigravity
               chat's conversation is the one it was linked to after it started. */
            resumeSessionId={terminalProvider === 'gemini' ? session.agyConversationId : session.claudeSessionId}
            pinSessionId={session.terminalSessionId}
            initialPrompt={initialTerminalPrompt}
            onInitialPromptSent={onInitialTerminalPromptSent}
            title={displayName}
            headProps={head?.dragProps}
            onClosePane={head?.onClosePane}
            onClose={onCloseTerminal}
            onPopOut={onPopOut}
            onActive={() => {
              // The stamp is the lower bound on which Codex conversation can be this
              // chat's, so it is written once and never moved: a terminal reopened later
              // must not let the chat reach back and claim something older.
              if (!session.hasTerminalActivity || !session.terminalStartedAt) {
                onPatchSession({
                  hasTerminalActivity: true,
                  ...(session.terminalStartedAt ? {} : { terminalStartedAt: Date.now() })
                })
              }
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
