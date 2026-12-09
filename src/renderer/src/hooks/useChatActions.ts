import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import type { CCSessionMeta, CcSessionTarget, PlannerTask, ProviderId, Session, SshHostPublic } from '../types'
import type { useAccounts } from './useAccounts'
import type { useAppConfig } from './useAppConfig'
import type { useAppNavigation } from './useAppNavigation'
import type { useChatSessions } from './useChatSessions'
import type { usePanes } from './usePanes'
import type { usePopouts } from './usePopouts'
import { acctOf, nextChatAfterClose, isUnstarted, sessionProvider, AccountDefaults } from '../lib/account-scope'
import { parseWslUnc } from '../lib/project-key'
import { chatTerminalId } from '../lib/terminal-id'
import { installEditingKeys } from '../lib/clipboard-paste'
import { NEW_CHAT_NAME } from '../lib/chat-name'

type Accounts = ReturnType<typeof useAccounts>
type Config = ReturnType<typeof useAppConfig>
type Nav = ReturnType<typeof useAppNavigation>
type Chats = ReturnType<typeof useChatSessions>
type Panes = ReturnType<typeof usePanes>
type Popouts = ReturnType<typeof usePopouts>

function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function newSession(projectPath: string | undefined, provider: ProviderId, accountId?: string): Session {
  const now = Date.now()
  // A folder given as a WSL share (`\\wsl.localhost\<distro>\…`) makes this a WSL chat,
  // and it has to be recorded as one. The terminal already behaves that way — the main
  // process reads the same spelling and runs the shell inside the distro — but nothing
  // wrote the distro down, so the chat stayed "local" with a Windows path: its transcript
  // is written in the distro, and every lookup on this side (terminal-chat sync, the
  // account a chat is filed under, the environment chip) went looking on the Windows
  // filesystem and found nothing. The symptom was a terminal chat that never picked up
  // its own name. A project group's "+" hands over exactly this spelling, because for a
  // WSL folder that is the one form a plain Windows process can use.
  const wsl = projectPath ? parseWslUnc(projectPath) : null
  return {
    id: generateId(),
    name: NEW_CHAT_NAME,
    projectPath: wsl ? wsl.posixPath : projectPath,
    wslDistro: wsl?.distro,
    remoteHostName: wsl ? `WSL · ${wsl.distro}` : undefined,
    provider,
    accountId,
    // Name the Claude Code session this chat would start in a terminal, here, at birth —
    // not later, from the chat pane. The terminal is created during the chat's first
    // render, and a session id patched in from an effect arrives after that spawn has
    // already happened: the CLI starts bare, invents an id nobody told Argos about, and
    // the chat can never be matched back to it (no title, no transcript, and the sidebar
    // never shows it running). Deciding it up front removes the race instead of narrowing
    // it. Costs nothing when the chat never opens a terminal — an id nothing writes to is
    // an id nothing looks for. `claudeSessionId` still wins wherever both exist.
    terminalSessionId: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now
  }
}

/**
 * What starts, opens, renames and closes chats: the terminal starters every entry point
 * uses, New terminal and its draft reuse, deleting a chat, the sidebar's account picker,
 * resuming a Claude Code session, what a notification click opens, and the tray and
 * overlay events from main. The refs the once-registered listeners call through are here.
 */
export function useChatActions({
  sessions,
  setSessions,
  sessionsRef,
  setTerminalPrompts,
  activeSession,
  activeId,
  activeIdRef,
  visibleIdsRef,
  setActiveId,
  setView,
  setCcTarget,
  bumpNewChatNonce,
  models,
  defaultModel,
  handleSetDefaultModel,
  defaultProvider,
  providerOf,
  accounts,
  codexAccounts,
  geminiAccounts,
  defaultAccountId,
  codexDefaultAccountId,
  geminiDefaultAccountId,
  switchDefaultAccount,
  switchProviderDefaultAccount,
  resetPanes,
  closePane,
  markDeleted,
  forgetPopout,
  poppedOutRef
}: {
  sessions: Session[]
  setSessions: Chats['setSessions']
  sessionsRef: Chats['sessionsRef']
  setTerminalPrompts: Chats['setTerminalPrompts']
  activeSession: Session | undefined
  activeId: string
  activeIdRef: MutableRefObject<string>
  visibleIdsRef: MutableRefObject<Set<string>>
  setActiveId: Popouts['openInFocused']
  setView: Nav['setView']
  setCcTarget: Nav['setCcTarget']
  bumpNewChatNonce: (sid: string) => void
  models: Config['models']
  defaultModel: Config['defaultModel']
  handleSetDefaultModel: Config['handleSetDefaultModel']
  defaultProvider: ProviderId
  providerOf: (s?: Session) => ProviderId
  accounts: Accounts['accounts']
  codexAccounts: Accounts['codexAccounts']
  geminiAccounts: Accounts['geminiAccounts']
  defaultAccountId: Accounts['defaultAccountId']
  codexDefaultAccountId: Accounts['codexDefaultAccountId']
  geminiDefaultAccountId: Accounts['geminiDefaultAccountId']
  switchDefaultAccount: Accounts['switchDefaultAccount']
  switchProviderDefaultAccount: Accounts['switchProviderDefaultAccount']
  resetPanes: Panes['resetPanes']
  closePane: Panes['closePane']
  markDeleted: Popouts['markDeleted']
  forgetPopout: Popouts['forgetPopout']
  poppedOutRef: Popouts['poppedOutRef']
}) {
  // Latest createSession, so the global ⌘N handler never calls a stale closure.
  // An optional projectPath overrides the inherited folder (used by --folder launches).
  const createSessionRef = useRef<(projectPath?: string) => void>(() => {})
  // Same, for what a notification click opens — it is registered once and has to see
  // fresh sessions and defaults (see openCcTarget).
  const openCcTargetRef = useRef<(target: CcSessionTarget) => void>(() => {})

  /**
   * Open a new terminal chat, with an optional prompt for the CLI to be handed once it is
   * up. The one way every entry point outside the sidebar starts a terminal: Home's start
   * box, the quick launcher and tray, the planner, the standup's Discuss, and the Remote
   * view's SSH and WSL rows.
   *
   * Nothing is inherited here: a caller that wants the active chat's folder or account
   * passes it. A chat that already knows where it runs (folder, host or distro) starts its
   * CLI as soon as it is shown; one that does not stops at the setup pane, with the prompt
   * waiting for Start. `ready` is not consulted: signing in is the CLI's business.
   */
  const startTerminal = useCallback(
    (opts: {
      prompt?: string
      projectPath?: string
      provider?: ProviderId
      /** An account of `provider`'s own store. */
      accountId?: string
      wslDistro?: string
      remoteHostId?: string
      remoteHostName?: string
      /** The chat's name; the prompt's first 40 characters, else "New chat". */
      name?: string
      /** A session id chosen ahead (the standup writes a prompt file named after it). */
      id?: string
    }): string => {
      const prompt = opts.prompt?.trim() || undefined
      const provider = opts.provider ?? defaultProvider
      const s = newSession(opts.projectPath, provider)
      if (opts.id) s.id = opts.id
      const name = opts.name ?? prompt
      if (name) s.name = name.slice(0, 40)
      if (opts.accountId) {
        if (provider === 'codex') s.codexAccountId = opts.accountId
        else if (provider === 'gemini') s.geminiAccountId = opts.accountId
        else s.accountId = opts.accountId
      }
      if (opts.wslDistro) {
        s.wslDistro = opts.wslDistro
        s.remoteHostName = `WSL · ${opts.wslDistro}`
      }
      if (opts.remoteHostId) {
        s.remoteHostId = opts.remoteHostId
        s.remoteHostName = opts.remoteHostName
      }
      setSessions((prev) => [s, ...prev])
      setActiveId(s.id)
      setView('chat')
      if (prompt) setTerminalPrompts((prev) => ({ ...prev, [s.id]: prompt }))
      window.electronAPI.saveSession(s)
      return s.id
    },
    [models, defaultModel]
  )

  // The quick launcher and the tray: a terminal where the active chat runs, on its CLI and
  // account. The overlay's old `quick` flag is ignored.
  const startOverlayPrompt = (payload: { prompt: string }) => {
    const prompt = payload.prompt.trim()
    if (!prompt) return
    const base = sessionsRef.current.find((s) => s.id === activeIdRef.current)
    const provider = providerOf(base)
    startTerminal({
      prompt,
      projectPath: base?.projectPath,
      wslDistro: base?.wslDistro,
      remoteHostId: base?.remoteHostId,
      remoteHostName: base?.remoteHostId ? base.remoteHostName : undefined,
      provider,
      accountId:
        provider === 'codex' ? base?.codexAccountId : provider === 'gemini' ? base?.geminiAccountId : base?.accountId
    })
  }
  const startOverlayPromptRef = useRef(startOverlayPrompt)
  startOverlayPromptRef.current = startOverlayPrompt

  // Tray & overlay events from the main process. Registered once; refs keep the
  // handlers seeing fresh state (same pattern as createSessionRef).
  useEffect(() => {
    const offNewChat = window.electronAPI.onNewChat((folderPath) => createSessionRef.current(folderPath))
    const offPrompt = window.electronAPI.onOverlayPrompt((p) => startOverlayPromptRef.current(p))
    const offCc = window.electronAPI.onOpenCcSession((target) => {
      if (!target?.encodedDir || !target?.sessionId) return
      openCcTargetRef.current(target)
    })
    const offOpen = window.electronAPI.onOpenSession((id) => {
      if (sessionsRef.current.some((s) => s.id === id)) {
        setActiveId(id)
        setView('chat')
      }
    })
    // Ctrl+V/A/C/X are the app's own to handle: the application menu carries no Edit
    // roles, and without them none of those keystrokes reached anything at all. See
    // lib/clipboard-paste.ts.
    const offPaste = installEditingKeys()
    return () => {
      offNewChat()
      offPrompt()
      offOpen()
      offCc()
      offPaste()
    }
  }, [])

  // projectPath, when a string, overrides the folder normally inherited from the
  // active session (e.g. an Explorer "Open with Argos" or Jump List launch).
  // The `typeof` guard lets this double as a plain onClick handler — a click event
  // arg is ignored rather than mistaken for a folder path.
  // An unused chat: never driven through the embedded terminal (see isUnstarted).
  // Preferring the active one keeps you where you are when it already qualifies.
  const blankDraft = (): Session | undefined => {
    if (activeSession && isUnstarted(activeSession)) return activeSession
    return sessions.find(isUnstarted)
  }

  const createSession = (projectPath?: unknown) => {
    const folder = typeof projectPath === 'string' ? projectPath : undefined
    // No folder named by whoever asked (the sidebar's own New terminal row, the welcome
    // pane, the command palette): don't infer one. A terminal is a CLI process that starts
    // where it is told and cannot be moved afterwards, so inheriting the folder from
    // whichever chat happened to be open is a guess the user is left to discover. Chat.tsx
    // asks instead (see needsTerminalSetup). A folder that WAS named — a project group's
    // "+", "Open with Argos", Home's start box — is a choice already made, and skips the
    // question.
    const ask = !folder
    // An untouched draft IS the new chat — a chat only earns its own row once it has been
    // used. So reuse a blank one rather than stacking another, repointing it at whichever
    // folder was asked for so a project group's "+" still lands you inside that project.
    const draft = blankDraft()
    if (draft) {
      if (ask) {
        // A reused draft already knowing where it runs would skip the question — it carries
        // a folder inherited before this change, or one picked in a setup pane that was left
        // without starting. Clear that, so New terminal means New terminal either way.
        setSessions((prev) =>
          prev.map((s) =>
            s.id === draft.id
              ? {
                  ...s,
                  projectPath: undefined,
                  wslDistro: undefined,
                  remoteHostId: undefined,
                  remoteHostName: undefined
                }
              : s
          )
        )
      } else if (folder && draft.projectPath !== folder) {
        // Same WSL-share reading as newSession — a draft repointed at a distro folder has
        // to become a WSL chat too, or it inherits the very mismatch that fixes.
        const wsl = parseWslUnc(folder)
        setSessions((prev) =>
          prev.map((s) =>
            s.id === draft.id
              ? {
                  ...s,
                  projectPath: wsl ? wsl.posixPath : folder,
                  wslDistro: wsl?.distro,
                  remoteHostName: wsl ? `WSL · ${wsl.distro}` : undefined
                }
              : s
          )
        )
      }
      setActiveId(draft.id)
      setView('chat')
      bumpNewChatNonce(draft.id)
      return
    }
    const s = newSession(
      ask ? undefined : folder ?? activeSession?.projectPath,
      defaultProvider,
      activeSession?.accountId ?? defaultAccountId
    )
    setSessions((prev) => [s, ...prev])
    setActiveId(s.id)
    setView('chat')
    // Bump the nonce so the chat pane asks its setup question afresh, the same way it does
    // for every other New terminal entry point.
    bumpNewChatNonce(s.id)
  }
  createSessionRef.current = createSession

  const deleteSession = async (id: string) => {
    markDeleted(id)
    // A chat that is out goes with its window. The local set is updated here, not on the
    // window's 'popout:closed' round-trip, which usePopouts' handler ignores for this id.
    forgetPopout(id)
    // Always asked, even when not out here: main also drops the chat's remembered bounds.
    await window.electronAPI.popoutClose(id).catch(() => false)
    // Chat terminals outlive their pane (see ChatTerminal's effect cleanup), so deleting the
    // chat is what finally tears its pty down — otherwise it would linger until app quit.
    await window.electronAPI.terminalKill(chatTerminalId(id))
    await window.electronAPI.deleteSession(id)
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id)
      const closed = prev.find((s) => s.id === id)
      // Land on another chat of the same account, or the welcome pane — no auto-draft.
      // Never the first chat in the list: the active chat decides the sidebar's account,
      // so that would switch accounts just for closing a chat.
      if (activeId === id) {
        const defaults: AccountDefaults = { defaultAccountId, codexDefaultAccountId, geminiDefaultAccountId }
        const successor = (closed && nextChatAfterClose(closed, next, defaults)?.id) || ''
        // Whatever happens, no pane may be left pointed at a chat that no longer exists.
        if (!successor) {
          // Nothing to land on: the pane goes (with a single pane, exactly the old
          // setActiveId('')).
          closePane(id)
        } else if (visibleIdsRef.current.has(successor)) {
          // The successor is already on screen in another pane, so opening it here would
          // only move the focus and orphan this one — close this pane, then focus it.
          closePane(id)
          setActiveId(successor)
        } else {
          // The successor takes this pane over in place, keeping its position.
          setActiveId(successor)
        }
      } else {
        // Not the chat you were typing in, but it may still have been on screen in another
        // pane — closePane is a no-op when no pane shows it.
        closePane(id)
      }
      return next
    })
  }

  // Leave the terminal that IS the chat. Unlike unmounting the pane,
  // this is explicit: the pty goes, because a terminal you closed should not still be
  // running behind the welcome pane. The chat stays in the sidebar — reopening it
  // starts a fresh terminal in the same folder.
  const closeChatTerminal = useCallback((sid: string) => {
    if (!sid) return
    window.electronAPI.terminalKill(chatTerminalId(sid))
    // Only this chat's pane: setActiveId('') means "clear every pane", which with two
    // terminals on screen would close the one whose button you did not press.
    closePane(sid)
  }, [closePane])

  const firstModelForProvider = (provider: ProviderId): string | undefined =>
    models.find((m) => m.provider === provider)?.id

  // Generalized version of useAccounts' switchDefaultAccount, covering all three providers. Also
  // switches the app's default model to that provider's top model when the pick crosses a
  // provider boundary, so a newly-picked Codex/Gemini account is actually used by new chats.
  const switchDefaultProviderAccount = async (provider: ProviderId, accountId: string) => {
    if (provider === 'claude') {
      await switchDefaultAccount(accountId)
    } else {
      await switchProviderDefaultAccount(provider, accountId)
    }
    if (provider !== defaultProvider) {
      const m = firstModelForProvider(provider)
      if (m) await handleSetDefaultModel(m)
    }
  }

  // Picking an account in the sidebar picker switches the whole view onto it, not just
  // the default for new chats: the row/list are scoped to the ACTIVE chat's account
  // (see selectedProvider below), so a pick that left a chat from another account on
  // screen looked like it did nothing. So picking a different account lands on the welcome
  // pane, where New chat inherits the account just picked — the same place every other
  // way of switching ends up (see the account-switch effect). It doesn't reopen a chat from
  // the account you left, and doesn't fabricate one either (picking an account is not
  // pressing New chat).
  const pickAccount = async (provider: ProviderId, accountId: string) => {
    // Decided before switching, against the defaults as they are now: whether the chat on
    // screen already runs on the picked account, i.e. whether the sidebar was showing it.
    const defaults: AccountDefaults = { defaultAccountId, codexDefaultAccountId, geminiDefaultAccountId }
    const active = sessions.find((s) => s.id === activeIdRef.current)
    const alreadyThere = !!active && sessionProvider(active) === provider && acctOf(active, defaults) === accountId

    await switchDefaultProviderAccount(provider, accountId)

    // Nothing moved, so nothing closes: the panes stay as they are, the same as coming back
    // to Chat from another view. An unstarted draft there is the new-chat page, so it asks
    // its setup question afresh.
    if (alreadyThere) {
      if (isUnstarted(active)) bumpNewChatNonce(active.id)
      setView('chat')
      return
    }
    // An untouched draft is let go of rather than deleted, and the welcome pane's New chat
    // reuses it (see blankDraft) — so rebind it onto the picked account and that provider's
    // model now, or it would start on the account you just left. switchDefaultProviderAccount
    // already rebound the account within the provider; this also covers crossing providers.
    if (active && isUnstarted(active)) {
      const providerModel =
        provider === defaultProvider ? defaultModel : firstModelForProvider(provider) ?? defaultModel
      const list = provider === 'codex' ? codexAccounts : provider === 'gemini' ? geminiAccounts : accounts
      const name = list.find((a) => a.id === accountId)?.name
      const acctFields =
        provider === 'codex'
          ? { codexAccountId: accountId, codexAccountName: name }
          : provider === 'gemini'
            ? { geminiAccountId: accountId, geminiAccountName: name }
            : { accountId, accountName: name }
      setSessions((prev) => prev.map((s) => (s.id === active.id ? { ...s, model: providerModel, ...acctFields } : s)))
    }
    // The effect already does this when the pick changed a default, but a pick can move
    // you without changing one: the picked account was the default all along while the
    // chat on screen ran on another account or provider.
    resetPanes()
    setView('chat')
  }

  // Resume a real Claude Code session from the Projects view (local or WSL): a chat bound
  // to that conversation, whose terminal starts with `--resume`. Nothing is copied — the
  // CLI's transcript is the record.
  const resumeCCSession = async (cc: CCSessionMeta) => {
    const isWsl = cc.kind === 'wsl'
    // A WSL session whose recorded cwd is actually a Windows mount (/mnt/c/…, /c/Users/…)
    // is a legacy artifact — don't reuse it; let it default to the distro's $HOME.
    const isWinMount = /^\/mnt\/[a-z]\//i.test(cc.realPath) || /^\/[a-z]\/(Users|Windows)\//i.test(cc.realPath)
    const projectPath = isWsl && isWinMount ? undefined : cc.realPath
    // A session from a non-default account's source (id `account:<id>`, see
    // claude-data.ts getSources) must resume under THAT account's CLAUDE_CONFIG_DIR —
    // its transcript lives there, so resuming under defaultAccountId would look for the
    // session id in the wrong config dir and fail.
    const accountId = cc.sourceId.startsWith('account:')
      ? cc.sourceId.slice('account:'.length)
      : defaultAccountId
    // A Claude Code conversation: it resumes in Claude Code, whatever the default is.
    const s: Session = {
      id: generateId(),
      name: cc.title,
      projectPath,
      claudeSessionId: cc.sessionId,
      provider: 'claude',
      accountId,
      wslDistro: isWsl ? cc.distro : undefined,
      remoteHostName: isWsl ? `WSL · ${cc.distro}` : undefined,
      hasTerminalActivity: true,
      createdAt: cc.createdAt || Date.now(),
      updatedAt: Date.now()
    }
    setSessions((prev) => [s, ...prev])
    setActiveId(s.id)
    setView('chat')
    window.electronAPI.saveSession(s)
  }

  // What a notification click (or any `argos://session?…` link) opens: the conversation
  // it names, in the chat. It used to land on the Projects list with the conversation in
  // a reading panel beside it, which is not what a notification promises — it says a
  // session needs you, and the answer to that is the session, not a list of them.
  //
  // Three cases, in the order they are worth trying:
  const openCcTarget = async (target: CcSessionTarget) => {
    // Already a chat in the app. The common case by far: most notifications come from a
    // CLI running in an Argos terminal, and resuming that would fork a second copy of a
    // conversation that is still live in the first.
    const open = sessionsRef.current.find(
      (s) => s.claudeSessionId === target.sessionId || s.terminalSessionId === target.sessionId
    )
    if (open) {
      setActiveId(open.id)
      setView('chat')
      return
    }
    // Not in the app, but on disk: resume it into a chat, the same way picking it in
    // Projects does. Archived transcripts are tried too — a conversation can have been
    // archived between the notification firing and the click.
    try {
      const projects = await window.electronAPI.ccListProjects()
      const proj = projects.find(
        (p) =>
          p.encodedDir === target.encodedDir && (!target.sourceId || p.sourceId === target.sourceId)
      )
      if (proj) {
        for (const archived of [false, true]) {
          const list = await window.electronAPI.ccListSessions(proj.sourceId, proj.encodedDir, archived)
          const meta = list.find((s) => s.sessionId === target.sessionId)
          // Only a Claude Code transcript resumes; a Codex one opens in Projects below.
          if (meta && meta.provider !== 'codex') {
            await resumeCCSession(meta)
            return
          }
        }
      }
    } catch {
      // Fall through — a failed read is not a reason to leave the click unanswered.
    }
    // Nowhere to be found (another source, a transcript this side cannot read, a project
    // that has since moved). The Projects list is where the user can go looking, which is
    // still an answer; a click that does nothing at all is not.
    setCcTarget(target)
    setView('projects')
  }
  openCcTargetRef.current = openCcTarget

  /**
   * Rename a chat from the sidebar.
   *
   * The name is Argos's, but a chat with a Claude Code conversation behind it gets the
   * same title written into that transcript — the same line `/rename` writes — so the
   * two never disagree about what the conversation is called. That write is best-effort:
   * the chat is renamed here whether or not a transcript exists to carry it.
   */
  const renameSessionById = useCallback((id: string, name: string) => {
    let patched: Session | undefined
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s
        patched = { ...s, name, nameFromPreview: undefined, updatedAt: Date.now() }
        return patched
      })
    )
    if (!patched) return
    window.electronAPI.saveSession(patched)
    if (poppedOutRef.current.has(id)) void window.electronAPI.popoutUpdate(id, { name })
    const ccId = patched.claudeSessionId || patched.terminalSessionId
    if (ccId && patched.projectPath) {
      const prefer = patched.wslDistro ? `wsl:${patched.wslDistro}` : undefined
      window.electronAPI.ccChatRename(patched.projectPath, ccId, name, prefer)
    }
  }, [])

  // "New terminal on host": a terminal chat whose CLI runs on that host over SSH.
  const connectRemote = (host: SshHostPublic) => {
    startTerminal({
      name: `${host.name} (remote)`,
      projectPath: host.remotePath ?? undefined,
      remoteHostId: host.id,
      remoteHostName: host.name
    })
  }

  // "New terminal here" on a WSL row.
  const connectWsl = (distro: string, cwd?: string) => {
    startTerminal({ name: `${distro} (WSL)`, projectPath: cwd, wslDistro: distro })
  }

  // A planner task opens a terminal in the active chat's folder with the task typed in.
  // One line on purpose: a raw newline written into the pty is Enter, not part of the
  // prompt (ConPTY does not bracket it).
  const runPlannerTask = (task: PlannerTask) => {
    const parts: string[] = [`Help me with this planned task: "${task.title}".`]
    if (task.notes) parts.push(`Notes: ${task.notes.replace(/\s*\n\s*/g, ' ')}`)
    if (task.effort) parts.push(`Effort level: ${task.effort}.`)
    if (typeof task.day === 'number') {
      const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
      parts.push(`Scheduled for: ${dayNames[task.day]}.`)
    }
    parts.push('Please start working on it.')
    const provider = providerOf(activeSession)
    startTerminal({
      prompt: parts.join(' '),
      name: task.title,
      projectPath: activeSession?.projectPath,
      wslDistro: activeSession?.wslDistro,
      provider,
      accountId:
        provider === 'codex'
          ? activeSession?.codexAccountId
          : provider === 'gemini'
            ? activeSession?.geminiAccountId
            : activeSession?.accountId
    })
  }

  // Sprint standup → "Discuss" opens a local terminal with no folder (it stops at the setup
  // pane). The day's standup and board are many lines, and a raw newline typed into the pty
  // is Enter, so they go into a prompt file (userData/prompts/<sessionId>.md) and the CLI
  // is given one line that points at it.
  const startStandupChat = useCallback(
    async (context: string, opener: string, name: string) => {
      const id = generateId()
      // No file, no lost context: the same text flattened onto the one line instead.
      const inline = `${opener} Context: ${context.replace(/\s*\n\s*/g, ' ').trim()}`
      let prompt = inline
      try {
        const res = await window.electronAPI.promptFileWrite(id, context)
        if (res.ok) prompt = `Read ${res.path} (today's standup and board), then: ${opener}`
      } catch {
        prompt = inline
      }
      startTerminal({ id, prompt, name })
    },
    [startTerminal]
  )

  return {
    startTerminal,
    createSession,
    createSessionRef,
    deleteSession,
    closeChatTerminal,
    pickAccount,
    resumeCCSession,
    renameSessionById,
    connectRemote,
    connectWsl,
    runPlannerTask,
    startStandupChat
  }
}
