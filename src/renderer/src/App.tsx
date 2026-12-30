import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense, memo } from 'react'
import {
  Session,
  ProviderId,
  SshHostPublic
} from './types'
import Sidebar from './components/Sidebar'
import TitleBar from './components/TitleBar'
import ArgosMark from './components/ArgosMark'
import ResizeHandles from './components/ResizeHandles'
import PaneGrid from './components/PaneGrid'
import { SessionPaneApi } from './hooks/useSessionPane'
import NavRail, { View, VIEW_GROUPS, groupOwnsView, isRestorableView } from './components/NavRail'

import { SETTINGS_SECTIONS, settingsSectionLabel } from './lib/settings-sections'

import ServerTabs from './components/ServerTabs'
import ApprovalModal from './components/ApprovalModal'
import SecretPrompt from './components/SecretPrompt'
import { opsTerminalIdFor } from './lib/ops-terminal'
import OpsTabs from './components/OpsTabs'
import { unseenCount } from './lib/assistant-notices-pure'
import AssistantPresenceSync from './components/AssistantPresenceSync'
import PendingRuns from './components/PendingRuns'
import FileEditor from './components/FileEditor'
import { readLocalFile, writeLocalFile } from './lib/local-file-io'
import TextContextMenu from './components/TextContextMenu'
import CommandPalette, { CommandItem } from './components/CommandPalette'
import OnboardingModal from './components/OnboardingModal'
import AccountsModal from './components/AccountsModal'
import ShortcutsModal from './components/ShortcutsModal'
import { modLabel } from './lib/shortcuts'
import { IS_DARWIN } from './lib/platform'
import {
  provOf,
  sessionProvider
} from './lib/account-scope'
import { usePanes } from './hooks/usePanes'
import { useAppNavigation } from './hooks/useAppNavigation'
import { useOpsQueues } from './hooks/useOpsQueues'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import { useWindowChrome } from './hooks/useWindowChrome'
import { usePopouts } from './hooks/usePopouts'
import { useDragOut } from './hooks/useDragOut'
import { useChatSessions } from './hooks/useChatSessions'
import { useAccounts } from './hooks/useAccounts'
import { LAST_VIEW_KEY, useAppConfig } from './hooks/useAppConfig'
import { useTerminalActivity } from './hooks/useTerminalActivity'
import { useTerminalChatSync } from './hooks/useTerminalChatSync'
import { usePendingRuns } from './hooks/usePendingRuns'
import { useServerSessions } from './hooks/useServerSessions'
import { useOpsInterventions } from './hooks/useOpsInterventions'
import { useAssistantBridge } from './hooks/useAssistantBridge'
import { useHomeData } from './hooks/useHomeData'
import { useChatActions } from './hooks/useChatActions'
import { useLatestCallback } from './hooks/useLatestCallback'
import { interventionPaletteRows, serverPaletteRows } from './lib/palette-rows-pure'
import { SESSION_DRAG_TYPE, type DropPlan } from './lib/pane-drop'
// The secondary views below are only ever mounted once the user navigates away
// from the default 'chat' view, so they're loaded lazily (React.lazy) instead
// of statically imported. That keeps their code — and the vendor libraries
// they alone pull in — out of the initial renderer chunk. See the Suspense
// fallback (`ViewLoading`) rendered while each view's chunk is fetched.
import { useT } from './i18n'
import { useAssistant } from './hooks/useLabs'
import { chatDisplayName } from './lib/chat-name'
import { type MessageKey } from '../../shared/i18n'
import './styles/App.css'
// Pulled in directly (rather than left to each lazy view) so the `.view-loading`
// spinner below is styled even before any view chunk has finished loading.
import './views/views.css'

// The chat list, re-rendered only when one of its props changes: App renders for many
// things the list does not show (ops events, approvals, server tabs). Its handlers are
// passed stable (useLatestCallback) for that reason.
const MemoSidebar = memo(Sidebar)

const ProjectsView = lazy(() => import('./views/ProjectsView'))
const UsageView = lazy(() => import('./views/UsageView'))
const McpView = lazy(() => import('./views/McpView'))
const PlannerView = lazy(() => import('./views/PlannerView'))
const CompanionView = lazy(() => import('./views/CompanionView'))
const RemoteView = lazy(() => import('./views/RemoteView'))
const RemoteSessionView = lazy(() => import('./views/RemoteSessionView'))
const ContainerSessionView = lazy(() => import('./views/ContainerSessionView'))
const InterventionStart = lazy(() => import('./views/InterventionStart'))
const OpsWorkspace = lazy(() => import('./views/OpsWorkspace'))
const SettingsView = lazy(() => import('./views/SettingsView'))
const HomeView = lazy(() => import('./views/HomeView'))
const AssistantView = lazy(() => import('./views/AssistantView'))

/** Minimal, style-consistent fallback shown while a lazy view's chunk loads. */
function ViewLoading() {
  const t = useT()
  return (
    <div className="view-loading">
      <div className="view-spinner" />
      <div className="view-loading-text">{t('app.loading')}</div>
    </div>
  )
}

// Labels for the segmented sub-nav shown above a group's active view.
const MEMBER_LABELS: Record<string, MessageKey> = {
  mcp: 'app.views.mcp',
  // No WSL on macOS, so the view is just "Remote" there.
  remote: IS_DARWIN ? 'app.views.remoteMac' : 'app.views.remote',
  ops: 'app.views.ops'
}

export default function App() {
  const t = useT()
  // The assistant orb (labs + its own switch). Off, its view is unreachable: the rail hides
  // it, the palette leaves it out, and a deep link or a switch turned off mid-view lands on
  // Home (useAppNavigation's effect), once the switches are known: null until the config is read.
  const assistantGate = useAssistant()
  const assistantOn = assistantGate === true
  // Read from inside long-lived effects and intervals, which must not restart when the
  // language changes.
  const tRef = useRef(t)
  tRef.current = t
  // `focused`/`openInFocused` stand in for the old `activeId`/`setActiveId` state pair:
  // every one of setActiveId's call sites means "show me this chat", which is exactly
  // what openInFocused does (see lib/panes.ts for the exact semantics, including how
  // it treats an empty sessionId as "clear the panel").
  const {
    panes,
    layout,
    focused,
    sizes: paneSizes,
    openInFocused: openInFocusedPane,
    // Every "new pane" the user makes comes from a drop, which brings its own position and
    // layout (`arrangePanes`); `openInNewPane` is only how a popped-out chat comes back.
    openInNewPane,
    arrangePanes: arrangePanesHere,
    swapPanes,
    closePane,
    setFocus,
    setSizes,
    resetPanes,
    restore
  } = usePanes()
  const {
    sessions,
    setSessions,
    sessionsRef,
    saveError,
    terminalPrompts,
    setTerminalPrompts,
    clearTerminalPrompt,
    setSessionProject,
    patchSession,
    adoptSessionId
  } = useChatSessions(tRef, focused)

  const { poppedOut, poppedOutRef, openInFocused, arrangePanes, popOutChat, markDeleted, forgetPopout } = usePopouts({
    sessionsRef,
    openInFocusedPane,
    arrange: arrangePanesHere,
    openInNewPane,
    closePane
  })

  const activeId = focused
  const setActiveId = openInFocused
  // Focus and visibility are different questions. `activeId` answers "which chat am I
  // typing in" (sidebar scope, modals, the Files tab); `visibleIds` answers "which chats
  // can I see", which is the right question for unread, approvals and the pending bar —
  // a chat you are looking at but not typing in still counts as read. With a single pane
  // the two sets coincide, which is what makes this distinction a no-op for now.
  const visibleIds = useMemo(() => new Set(panes.map((p) => p.sessionId)), [panes])
  // A stable dependency for the effects below: `visibleIds` is a new Set whenever `panes`
  // changes identity, and React could not compare a Set anyway.
  const visibleKey = useMemo(() => [...visibleIds].sort().join('|'), [visibleIds])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'files' | 'sessions'>('sessions')
  const {
    view,
    setView,
    preSettingsView,
    settingsTarget,
    setSettingsTarget,
    ccTarget,
    setCcTarget,
    projectFocus,
    setProjectFocus,
    sidebarCollapsed,
    toggleSidebar,
    goToView
  } = useAppNavigation(assistantGate)
  // File opened from the sidebar's Files tab, shown in the FileEditor modal.
  const [openFilePath, setOpenFilePath] = useState<string | null>(null)
  // Bumped every time we deliberately land on a new chat — part of the key Chat uses to
  // decide whether to show its setup pane again (see Chat).
  // Per session, not one global counter: with several panes on screen a global bump would
  // reach every pane at once. The values come from a
  // single shared sequence so that landing on chat B right after chat A still reads as a
  // change to the pane that followed you there (see useSessionPane).
  const [newChatNonces, setNewChatNonces] = useState<Record<string, number>>({})
  const newChatNonceSeq = useRef(0)
  const bumpNewChatNonce = useCallback((sid: string) => {
    if (!sid) return
    newChatNonceSeq.current += 1
    const n = newChatNonceSeq.current
    setNewChatNonces((prev) => ({ ...prev, [sid]: n }))
  }, [])
  const {
    approvalQueue,
    approvalSinceRef,
    respondApprovalById,
    respondApprovalStopById,
    secretQueue,
    answerSecret,
    operatorRequests,
    answerOperator,
    opsRunsToday
  } = useOpsQueues()
  const [accountsOpen, setAccountsOpen] = useState(false)

  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  // The same mirror trick as activeIdRef, for the listeners registered once on mount that
  // have to ask "is this chat on screen?" rather than "is it the focused one?".
  const visibleIdsRef = useRef(visibleIds)
  visibleIdsRef.current = visibleIds
  // What is actually being read. The pane state outlives the chat view (the panes are
  // unmounted behind Home and Projects, but kept to come back to), so a chat in one is
  // "visible" there without anyone looking at it — unread asks this instead.
  // A popped-out chat has its own window, whatever this one shows, so it counts as seen too.
  const seenIds = useMemo(() => {
    const base = view === 'chat' ? visibleIds : new Set<string>()
    return poppedOut.size ? new Set([...base, ...poppedOut]) : base
  }, [view, visibleIds, poppedOut])
  const seenIdsRef = useRef(seenIds)
  seenIdsRef.current = seenIds
  const seenKey = useMemo(() => [...seenIds].sort().join('|'), [seenIds])
  // Mirror of panes for the pane-focus keyboard shortcuts, registered once on mount
  // (same pattern as sessionsRef/activeIdRef).
  const panesRef = useRef(panes)
  panesRef.current = panes


  const {
    accounts,
    codexAccounts,
    geminiAccounts,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    accountUsage,
    codexAccountUsage,
    geminiAccountUsage,
    refreshAccounts,
    refreshProviderAccounts,
    switchDefaultAccount,
    switchProviderDefaultAccount
  } = useAccounts({ resetPanes, setSessions, activeIdRef })
  const { auth, refreshAuth, models, defaultModel, ui, handleSetDefaultModel, handleSetProviderEnabled, updateUi } =
    useAppConfig({
      restore,
      setSessions,
      isPoppedOut: (id) => poppedOutRef.current.has(id),
      setView,
      refreshAccounts,
      refreshProviderAccounts
    })
  // Remember the view for "open where I left off". Not before the config has loaded:
  // the mount-time 'home' would overwrite the stored view before startup had read it.
  const uiLoaded = ui !== null
  useEffect(() => {
    if (!uiLoaded || !isRestorableView(view)) return
    try {
      localStorage.setItem(LAST_VIEW_KEY, view)
    } catch {
      // Storage unavailable: nothing to remember.
    }
  }, [view, uiLoaded])

  // Clear a chat's unread flag the moment it comes on screen, regardless of which of the
  // many setActiveId call sites got it there (sidebar click, opening from Projects, a
  // fork, …) — a single effect covers all of them instead of threading a "mark read" call
  // through every entry point. Visibility, not focus: a chat sitting in a pane you can see
  // has been read even while you type in the one beside it. Persists on its own: the
  // autosave in useChatSessions picks up the new object references.
  // Keyed on `seenKey`, since the Set itself is a fresh object on every render.
  useEffect(() => {
    const seen = seenIdsRef.current
    setSessions((prev) => {
      if (!prev.some((s) => s.unread && seen.has(s.id))) return prev
      return prev.map((s) => (s.unread && seen.has(s.id) ? { ...s, unread: false } : s))
    })
  }, [seenKey])

  const activeSession = sessions.find((s) => s.id === activeId)
  // The CLI a new chat starts on: the default model's provider (the model itself is for
  // background tasks; a terminal's CLI picks its own with /model). Also which account
  // store the sidebar's account picker is scoped to with no chat open.
  const defaultProvider: ProviderId = provOf(models, defaultModel)
  // Which CLI a session runs, or the default for no session. Callers that must agree —
  // the sidebar's scope and the embedded terminal — all read it here.
  const providerOf = (s?: Session): ProviderId => (s ? sessionProvider(s) : defaultProvider)
  // The open file belongs to the chat's project tree, so it goes stale the moment we point at
  // a different folder or leave the chat view (where the Files tab lives) entirely.
  const activeProjectPath = activeSession?.projectPath
  useEffect(() => {
    setOpenFilePath(null)
  }, [activeProjectPath, view])










  const {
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
  } = useChatActions({
    sessions,
    setSessions,
    sessionsRef,
    setTerminalPrompts,
    activeSession,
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
  })





  // The active chat's provider and that provider's account. Drives which CLI the embedded
  // terminal launches and under which account, and which account the sidebar row, its
  // usage badge and the session list are scoped to — so opening a chat bound to another
  // account moves the whole sidebar onto it rather than disagreeing with what's on screen.
  const activeChatProvider: ProviderId = providerOf(activeSession)
  const activeChatAccountId =
    activeChatProvider === 'codex'
      ? (activeSession?.codexAccountId ?? codexDefaultAccountId)
      : activeChatProvider === 'gemini'
        ? (activeSession?.geminiAccountId ?? geminiDefaultAccountId)
        : (activeSession?.accountId ?? defaultAccountId)

  useTerminalChatSync({
    sessionsRef,
    setSessions,
    seenIdsRef,
    poppedOutRef,
    activeId,
    visibleKey,
    codexDefaultAccountId
  })



  const { liveSessions, busyTerminalIds, displayRunningIds, attentionIds, attentionReasons } = useTerminalActivity({
    approvalQueue,
    sessions,
    sessionsRef,
    adoptSessionId
  })
  const { pendingRuns, dismissRun, markPendingRead } = usePendingRuns({
    t,
    sessions,
    setSessions,
    seenIds,
    seenIdsRef,
    seenKey,
    displayRunningIds,
    attentionIds,
    attentionReasons,
    accounts,
    codexAccounts,
    geminiAccounts,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    activeChatProvider,
    activeChatAccountId
  })

  const {
    homeAttention,
    homeRunning,
    homeRepos,
    homeRecentProjects,
    homeRecent,
    homeEarlier,
    homeStart,
    homeStartOptions,
    homePlan,
    onHomePickFolder,
    onHomeStart
  } = useHomeData({
    view,
    t,
    tRef,
    sessions,
    activeId,
    approvalQueue,
    approvalSinceRef,
    opsRunsToday,
    displayRunningIds,
    attentionIds,
    attentionReasons,
    liveSessions,
    defaultProvider,
    accounts,
    codexAccounts,
    geminiAccounts,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    accountUsage,
    codexAccountUsage,
    geminiAccountUsage,
    startTerminal
  })

  // Review an approval — the one kind of row Home's attention list holds.
  const onHomeAct = (id: string) => {
    const req = approvalQueue.find((r) => r.approvalId === id)
    // An ops request belongs to the workspace's terminal, not to a chat.
    if (req?.ops) {
      const iv = opsOpen.find((o) => opsTerminalIdFor(o) === req.appSessionId)
      if (iv) setOpsWorkspace(iv)
      setView(iv || opsWorkspace ? 'ops-workspace' : 'ops')
    } else if (req || attentionReasons.has(id)) {
      setActiveId(req?.appSessionId ?? id)
      setView('chat')
    }
  }

  const {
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
  } = useServerSessions({ view, setView, t })



  const {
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
  } = useOpsInterventions({ view, setView, approvalQueue, operatorRequests, t })
  const {
    assistantFocus,
    assistantWaiting,
    assistantLast,
    assistantIntervention,
    assistantNotices,
    openAssistantNotice,
    runAssistantIntent
  } = useAssistantBridge({
    t,
    assistantOn,
    sessions,
    seenIds,
    displayRunningIds,
    attentionIds,
    approvalQueue,
    operatorRequests,
    opsRunning,
    opsOpen,
    opsTabs,
    opsOnScreenId,
    selectOpsTab,
    setOpsStartHostId,
    setOpsStartFresh,
    setActiveId,
    setView,
    setProjectFocus,
    setSettingsTarget,
    startTerminal,
    closeChatTerminal,
    defaultProvider,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId
  })


  useGlobalShortcuts({ setPaletteOpen, setShortcutsOpen, createSessionRef, panesRef, activeIdRef, setFocus, closePane })

  const maximized = useWindowChrome()

  // The palette's rows are memoised on the data they show, but what they run must be the
  // latest: goToView closes over `view` (Chat while in Chat toggles the list instead of
  // navigating) and the others over the defaults. Called through refs, the rows never go
  // stale and the list is not rebuilt for every navigation.
  const goToViewRef = useRef(goToView)
  goToViewRef.current = goToView
  const switchDefaultAccountRef = useRef(switchDefaultAccount)
  switchDefaultAccountRef.current = switchDefaultAccount
  const openRemoteSessionRef = useRef(openRemoteSession)
  openRemoteSessionRef.current = openRemoteSession
  const selectOpsTabRef = useRef(selectOpsTab)
  selectOpsTabRef.current = selectOpsTab
  // The saved servers, read each time the palette opens (Settings and the Servers screen
  // change them; nothing pushes the list).
  const [paletteHosts, setPaletteHosts] = useState<SshHostPublic[]>([])
  useEffect(() => {
    if (!paletteOpen) return
    let cancelled = false
    window.electronAPI
      .sshList()
      .then((hosts) => {
        if (!cancelled) setPaletteHosts(hosts)
      })
      .catch(() => {
        // No server rows this time; the rest of the palette works without them.
      })
    return () => {
      cancelled = true
    }
  }, [paletteOpen])
  // The running interventions, as the palette lists them. `opsTabs` is a new array on every
  // render, so the memo below keys on what its rows show rather than on the array.
  const paletteInterventions = interventionPaletteRows(
    opsTabs.map((it) => ({
      id: opsTerminalIdFor(it.intervention),
      title: it.label.title,
      ended: it.ended,
      waiting: it.waiting,
      intervention: it.intervention
    })),
    t('app.home.waitingForYou')
  )
  const paletteInterventionsRef = useRef(paletteInterventions)
  paletteInterventionsRef.current = paletteInterventions
  const paletteInterventionsKey = paletteInterventions.map((r) => `${r.id}|${r.title}|${r.subtitle ?? ''}`).join('\n')

  const paletteItems: CommandItem[] = useMemo(() => {
    const items: CommandItem[] = []
    items.push({ id: 'new', title: t('app.palette.newTerminal'), group: t('app.palette.groupActions'), subtitle: '⌘N', run: () => createSessionRef.current() })
    items.push({
      id: 'shortcuts',
      title: t('app.palette.shortcuts'),
      subtitle: modLabel('/'),
      group: t('app.palette.groupActions'),
      run: () => setShortcutsOpen(true)
    })
    const views: { v: View; label: MessageKey }[] = [
      // Home too: with its rail entry hidden, this is the only way back to it.
      { v: 'home', label: 'sidebar.nav.home' },
      { v: 'chat', label: 'sidebar.nav.chat' },
      { v: 'projects', label: 'sidebar.nav.projects' },
      { v: 'planner', label: 'sidebar.nav.planner' },
      { v: 'companion', label: 'sidebar.nav.companion' },
      { v: 'usage', label: 'sidebar.nav.usage' },
      { v: 'mcp', label: 'app.views.mcp' },
      { v: 'remote', label: IS_DARWIN ? 'app.views.remoteMac' : 'app.views.remote' },
      { v: 'ops', label: 'app.views.ops' },
      ...(assistantOn ? [{ v: 'assistant' as const, label: 'sidebar.nav.assistant' as const }] : [])
    ]
    for (const { v, label } of views) {
      items.push({
        id: `view:${v}`,
        title: t('app.palette.goTo', { view: t(label) }),
        group: t('app.palette.groupViews'),
        run: () => goToViewRef.current(v)
      })
    }
    items.push({ id: 'settings', title: t('app.palette.openSettings'), group: t('app.palette.groupViews'), run: () => setView('settings') })
    // One entry per Settings section, through the same target a deep link uses.
    for (const id of SETTINGS_SECTIONS) {
      items.push({
        id: `settings:${id}`,
        title: t('app.palette.settingsSection', { section: t(settingsSectionLabel(id)) }),
        group: t('app.palette.groupViews'),
        run: () => {
          setSettingsTarget((prev) => ({ section: id, n: (prev?.n ?? 0) + 1 }))
          setView('settings')
        }
      })
    }
    items.push({ id: 'accounts', title: t('app.palette.manageAccounts'), group: t('app.palette.groupViews'), run: () => setAccountsOpen(true) })
    for (const s of sessions) {
      items.push({
        id: `sess:${s.id}`,
        title: chatDisplayName(s.name, t),
        subtitle: s.remoteHostName ?? s.projectPath?.split(/[\\/]/).filter(Boolean).pop(),
        group: t('app.palette.groupSessions'),
        run: () => {
          setActiveId(s.id)
          setView('chat')
        }
      })
    }
    for (const row of serverPaletteRows(paletteHosts)) {
      items.push({
        id: row.id,
        title: row.title,
        subtitle: row.subtitle,
        group: t(IS_DARWIN ? 'app.views.remoteMac' : 'app.views.remote'),
        run: () => openRemoteSessionRef.current(row.item)
      })
    }
    for (const row of paletteInterventionsRef.current) {
      items.push({
        id: row.id,
        title: row.title,
        subtitle: row.subtitle,
        group: t('app.views.ops'),
        // Looked up again by id when picked: the rows are memoised on what they show, and the
        // intervention behind an id can be replaced meanwhile (a handover, a resume).
        run: () => {
          const live = paletteInterventionsRef.current.find((r) => r.id === row.id)
          if (live) selectOpsTabRef.current(live.item.intervention)
        }
      })
    }
    for (const a of accounts) {
      items.push({
        id: `account:${a.id}`,
        title: t('app.palette.switchAccount', { name: a.name }),
        subtitle: a.loggedIn ? a.email ?? t('app.palette.accountNewChats') : t('app.palette.accountNotLoggedIn'),
        group: t('app.palette.groupSwitchAccount'),
        run: () => switchDefaultAccountRef.current(a.id)
      })
    }
    return items
  }, [sessions, accounts, t, assistantOn, paletteHosts, paletteInterventionsKey])

  // The group the current view belongs to, if any — drives the sub-nav. Uses
  // groupOwnsView (not `members`) so a group's extra views — a Remote/WSL session under
  // Servers — count as in-group too, matching the rail's own highlight.
  const activeGroup = VIEW_GROUPS.find((g) => groupOwnsView(g, view))

  // ── Dragging a conversation from the sidebar onto the panes ─────────────────
  // Which conversation is being dragged, so PaneGrid can say what's going to happen BEFORE
  // the drop: during the drag `dataTransfer` only lets you read the *types*, never the id, so
  // whoever knows the session is whoever started dragging it.
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null)

  useDragOut({
    draggingSessionId,
    sessions,
    accounts: { defaultAccountId, codexDefaultAccountId, geminiDefaultAccountId },
    patchSession,
    popOutChat
  })

  // Applies the plan PaneGrid has already worked out (see lib/pane-drop.ts). Entirely composed
  // from the functions in lib/panes.ts — no model decision gets made here.
  const applyDrop = useCallback((plan: DropPlan, sessionId: string) => {
    // The drag is over, and this can't wait for the source's dragend: a pill in the pending bar
    // is unmounted by this very drop (the chat is now on screen, so it leaves the bar), and a
    // detached element never fires dragend — the grid then kept pointing at the new pane as
    // "Already open".
    setDraggingSessionId(null)
    if (plan.type === 'none') return
    if (plan.type === 'focus') {
      // Already in another pane: move focus, never duplicate (two terminals on one pty).
      setFocus(plan.sessionId)
      return
    }
    const ids = panes.map((p) => p.sessionId)
    if (plan.type === 'replace') {
      // openInFocused swaps the session of the *focused* pane, and the pane it was dropped
      // on may not be that one — focusing first is what turns "open here" into "open there".
      const target = ids[plan.index]
      if (target) setFocus(target)
      openInFocused(sessionId)
      return
    }
    if (plan.type === 'swap') {
      swapPanes(plan.sessionId, plan.withSessionId)
      return
    }
    // Opened or moved beside a pane, in the arrangement the gesture chose. PaneGrid keys
    // panes by sessionId and places them by explicit grid lines, so a pane that changes
    // position is reconciled into its new slot rather than unmounted and remounted (a
    // remount would restart its xterm for nothing).
    arrangePanes(plan.sessionId, plan.order, plan.layout)
  }, [panes, setFocus, openInFocused, swapPanes, arrangePanes])

  // The welcome pane also accepts the drop, and has children (title, buttons) that
  // fire dragleave on every pass over them — hence the counter, same as in Chat and PaneGrid.
  const [welcomeDropOver, setWelcomeDropOver] = useState(false)
  const welcomeDragDepth = useRef(0)

  const modalApproval = approvalQueue.find((r) => !r.ops)

  // Everything a chat pane needs from the App, shared by every pane. Memoized so PaneGrid
  // (React.memo) skips the renders App makes for things the panes do not show: its four
  // actions are stable callbacks, so it changes only when one of the values does. Every
  // member is a dependency; leaving one out would bind a pane to a session it no longer
  // shows.
  const paneApi = useMemo<SessionPaneApi>(() => ({
    sessions,
    models,
    defaultModel,
    terminalPrompts,
    newChatNonces,
    saveError,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    patchSession,
    closeChatTerminal,
    clearTerminalPrompt,
    popOutChat
  }), [
    sessions,
    models,
    defaultModel,
    terminalPrompts,
    newChatNonces,
    saveError,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    patchSession,
    closeChatTerminal,
    clearTerminalPrompt,
    popOutChat
  ])
  // The rail's Settings entry, stable so NavRail (React.memo) is not re-rendered for it.
  const openSettings = useCallback(() => setView('settings'), [])
  // The chat list's handlers, stable for the same reason (see MemoSidebar).
  const openAccounts = useCallback(() => setAccountsOpen(true), [])
  const openProjects = useCallback(() => setView('projects'), [])
  const sidebarNewSession = useLatestCallback(createSession)
  const sidebarDeleteSession = useLatestCallback(deleteSession)
  const sidebarSetProject = useLatestCallback(setSessionProject)
  const sidebarPickAccount = useLatestCallback(pickAccount)

  return (
    <div className={`app-shell ${maximized ? 'maximized' : ''}`}>
      {!maximized && <ResizeHandles />}
      <TitleBar maximized={maximized} runningCount={displayRunningIds.size} />
      <PendingRuns
        runs={pendingRuns}
        onOpen={(id) => {
          setActiveId(id)
          setView('chat')
        }}
        onHide={dismissRun}
        onMarkRead={markPendingRead}
        onDrag={setDraggingSessionId}
      />
      <div className="app">
        <NavRail
          view={view}
          onChange={goToView}
          onSettings={openSettings}
          serverSessionCount={serverSessions.length}
          chatRunningCount={displayRunningIds.size}
          attentionCount={homeAttention.length}
          opsRunningCount={opsSummary.count}
          opsNeedsYou={opsSummary.needsYou}
          assistantOn={assistantOn}
          assistantNeedsYou={assistantWaiting !== null}
          assistantUnseen={assistantOn && view !== 'assistant' ? unseenCount(assistantNotices.list) : 0}
          chatListHidden={sidebarCollapsed}
          hidden={ui?.hiddenNavItems}
          order={ui?.navOrder}
        />

      {/* The window's main landmark: whatever view is open, apart from the rail and the
          dialogs. `display: contents`, so it adds no box and every view keeps laying out
          against .app as before. */}
      <main style={{ display: 'contents' }}>
      {view === 'chat' && (
        <>
          {sidebarCollapsed && (
            /* The way back, where the list used to be: a small tab growing out of the rail's
               edge. Pressing Chat in the rail does the same, but nothing on screen said so. */
            <button
              className="sidebar-expand-tab"
              onClick={toggleSidebar}
              title={t('sidebar.nav.showChatList')}
              aria-label={t('sidebar.nav.showChatList')}
            >
              {/* The collapse button's icon, mirrored: the arrow points back out. */}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <line x1="9" y1="4" x2="9" y2="20" />
                <polyline points="13 9 16 12 13 15" />
              </svg>
            </button>
          )}
          {!sidebarCollapsed && (
            <MemoSidebar
              onCollapse={toggleSidebar}
              sessions={sessions}
              activeId={activeId}
              runningIds={displayRunningIds}
              attentionReasons={attentionReasons}
              tab={sidebarTab}
              onTabChange={setSidebarTab}
              onSelectSession={setActiveId}
              onSessionDrag={setDraggingSessionId}
              onNewSession={sidebarNewSession}
              onDeleteSession={sidebarDeleteSession}
              onRenameSession={renameSessionById}
              projectPath={activeSession?.projectPath}
              onSetProject={sidebarSetProject}
              onOpenFile={setOpenFilePath}
              openFilePath={openFilePath ?? undefined}
              onOpenSettings={openSettings}
              auth={auth}
              accounts={accounts}
              models={models}
              selectedProvider={activeChatProvider}
              selectedAccountId={activeChatAccountId}
              codexAccounts={codexAccounts}
              geminiAccounts={geminiAccounts}
              codexDefaultAccountId={codexDefaultAccountId}
              geminiDefaultAccountId={geminiDefaultAccountId}
              onPickAccount={sidebarPickAccount}
              onManageAccounts={openAccounts}
              accountUsage={accountUsage}
              codexAccountUsage={codexAccountUsage}
              geminiAccountUsage={geminiAccountUsage}
              onExploreProjects={openProjects}
              defaultModel={defaultModel}
              defaultAccountId={defaultAccountId}
            />
          )}
          <div className="main-area">
            {!activeSession ? (
              /* No chat open yet: a terminal only appears once the user explicitly starts
                 or picks one. */
              <div
                className={`welcome-pane ${welcomeDropOver ? 'pane-drop-over' : ''}`}
                /* No panes means no zones: the only possible drop is "open this conversation",
                   so the whole area lights up and the gesture falls through to the usual openInFocused. */
                onDragEnter={(e) => {
                  if (!Array.from(e.dataTransfer.types).includes(SESSION_DRAG_TYPE)) return
                  e.preventDefault()
                  welcomeDragDepth.current += 1
                  setWelcomeDropOver(true)
                }}
                onDragOver={(e) => {
                  if (!Array.from(e.dataTransfer.types).includes(SESSION_DRAG_TYPE)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                }}
                onDragLeave={(e) => {
                  if (!Array.from(e.dataTransfer.types).includes(SESSION_DRAG_TYPE)) return
                  welcomeDragDepth.current = Math.max(0, welcomeDragDepth.current - 1)
                  if (welcomeDragDepth.current === 0) setWelcomeDropOver(false)
                }}
                onDrop={(e) => {
                  if (!Array.from(e.dataTransfer.types).includes(SESSION_DRAG_TYPE)) return
                  e.preventDefault()
                  welcomeDragDepth.current = 0
                  setWelcomeDropOver(false)
                  setDraggingSessionId(null) // see applyDrop
                  const id = e.dataTransfer.getData(SESSION_DRAG_TYPE)
                  if (id) openInFocused(id)
                }}
              >
                <ArgosMark size={44} style={{ color: 'var(--accent)' }} />
                <h2>{t('app.welcome.title')}</h2>
                <p>{t('app.welcome.body')}</p>
                <div className="welcome-actions">
                  <button className="btn-primary" onClick={createSession}>
                    {t('app.welcome.newTerminal')}
                  </button>
                </div>
              </div>
            ) : (
            <PaneGrid
              panes={panes}
              layout={layout}
              focused={focused}
              sizes={paneSizes}
              api={paneApi}
              onFocus={setFocus}
              onClose={closePane}
              onSetSizes={setSizes}
              draggingSessionId={draggingSessionId}
              onDropSession={applyDrop}
              onPaneDrag={setDraggingSessionId}
            />
            )}
          </div>
        </>
      )}

      {view === 'home' && (
        <Suspense fallback={<ViewLoading />}>
          <HomeView
            attention={homeAttention}
            running={[...homeRunning, ...homeServersRunning, ...homeInterventionsRunning]}
            repos={homeRepos}
            recentProjects={homeRecentProjects}
            recent={homeRecent}
            earlier={homeEarlier}
            start={homeStart}
            startOptions={homeStartOptions}
            plan={homePlan}
            onAct={onHomeAct}
            onStart={onHomeStart}
            onPickFolder={onHomePickFolder}
            onOpenSession={(id) => {
              setActiveId(id)
              setView('chat')
            }}
            onOpenServer={(id) => {
              setActiveServerSessionId(id)
              setView('remote-session')
            }}
            onOpenIntervention={(id) => {
              const tab = opsTabs.find((t) => opsTerminalIdFor(t.intervention) === id)
              if (tab) selectOpsTab(tab.intervention)
            }}
            onOpenRun={(hostId) => {
              setOpsStartHostId(hostId)
              setView('ops')
            }}
            onOpenRepo={(key) => {
              setProjectFocus({ key, at: Date.now() })
              setView('projects')
            }}
            density={ui?.density ?? 'comfortable'}
          />
        </Suspense>
      )}
      {view === 'projects' && (
        <Suspense fallback={<ViewLoading />}>
          <ProjectsView onResume={resumeCCSession} target={ccTarget} focus={projectFocus} />
        </Suspense>
      )}
      {view === 'usage' && (
        <Suspense fallback={<ViewLoading />}>
          <UsageView />
        </Suspense>
      )}
      {assistantOn && (
        <AssistantPresenceSync
          waiting={assistantWaiting !== null}
          working={assistantFocus !== null && busyTerminalIds.has(assistantFocus)}
          unseen={unseenCount(assistantNotices.list)}
          needsYou={attentionIds.size > 0 || operatorRequests.length > 0}
        />
      )}
      {view === 'assistant' && assistantOn && (
        <Suspense fallback={<ViewLoading />}>
          <AssistantView
            focusId={assistantFocus}
            lastId={assistantLast}
            waiting={assistantWaiting}
            working={assistantFocus !== null && busyTerminalIds.has(assistantFocus)}
            runningCount={opsRunning.size}
            onOpen={assistantIntervention ? () => selectOpsTab(assistantIntervention) : undefined}
            openNotice={openAssistantNotice}
            onIntent={runAssistantIntent}
          />
        </Suspense>
      )}
      {view === 'companion' && (
        <Suspense fallback={<ViewLoading />}>
          <CompanionView
            onOpenSprint={() => {
              // A promoted todo lives in the Sprint board now; land on it, not on Week.
              try {
                localStorage.setItem('planner.mode', 'sprint')
              } catch {
                /* the planner falls back to its own default */
              }
              goToView('planner')
            }}
          />
        </Suspense>
      )}
      {/* Owns the whole content area, its own nav column standing in for the chat
          Sidebar. The icon rail stays put; its bottom Settings entry lights up. */}
      {view === 'settings' && (
        <Suspense fallback={<ViewLoading />}>
          <SettingsView
            models={models}
            defaultModel={defaultModel}
            onSetDefaultModel={handleSetDefaultModel}
            onSetProviderEnabled={handleSetProviderEnabled}
            ui={ui}
            onSetUi={updateUi}
            onManageAccounts={() => setAccountsOpen(true)}
            accounts={accounts}
            defaultAccountId={defaultAccountId}
            codexAccounts={codexAccounts}
            onBack={() => setView(preSettingsView.current)}
            target={settingsTarget}
          />
        </Suspense>
      )}

      {/* The group shell owns the content area for a group's *member* views. Excluded for
          'remote-session' (an extra of the Servers group, so activeGroup is set there too)
          because the always-mounted server-sessions layer below is a sibling with its own
          `flex: 1` — rendering both at once would split the content area between them.
          The session layer keeps the whole area to itself exactly as before; the way back
          out is its Back button or the Servers rail entry (see NavRail's onClickGroup). */}
      {/* The Ops workspace takes the whole area the same way, once it has a runbook; a deep
          link to it without one falls back to the Ops list inside the shell. */}
      {activeGroup && view !== 'remote-session' && !(view === 'ops-workspace' && opsWorkspace) && (
        <div className="view-with-subnav">
          <div className="view-subnav">
            <div className="seg-control seg-tabs" role="tablist" aria-label={t(activeGroup.label)}>
              {activeGroup.members.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={view === m}
                  className={view === m ? 'on' : ''}
                  onClick={() => setView(m)}
                >
                  {t(MEMBER_LABELS[m])}
                </button>
              ))}
            </div>
            {/* The way back to the interventions left running: leaving a workspace keeps its
                CLI going, and the Operations tab opens the start screen, not a workspace. */}
            <OpsTabs items={opsTabs} activeId={null} onSelect={selectOpsTab} onClose={(iv) => void closeOpsTab(iv)} />
          </div>
          {/* Open Remote/WSL sessions, surfaced on the Servers screens so they're
              reachable without remembering they exist. Selecting one here has to jump
              into the session view as well as focus its pane. */}
          {activeGroup.key === 'servers' && serverSessions.length > 0 && (
            <ServerTabs
              inline
              sessions={serverTabItems}
              statuses={serverSessionStatus}
              /* Always null: this copy of the strip only renders on a Servers screen, and
                 there no tab is "current" — the session is open, but you aren't looking at
                 it. Passing activeServerSessionId made the list read as though you were
                 still inside that session. */
              activeId={null}
              onSelect={(id) => {
                setActiveServerSessionId(id)
                setView('remote-session')
              }}
              onClose={closeServerSession}
              onAddToGroup={addToTabGroup}
            />
          )}
          <Suspense fallback={<ViewLoading />}>
            {view === 'mcp' && <McpView />}
            {(view === 'ops' || view === 'ops-workspace') && (
              <InterventionStart
                key={`${opsStartHostId ?? ''}#${opsStartFresh}`}
                initialHostId={opsStartHostId}
                onStart={openOpsWorkspace}
                onResume={openOpsWorkspace}
                live={opsTabs.flatMap((it) =>
                  !it.ended && it.intervention.scope.kind === 'host'
                    ? [{ hostId: it.intervention.scope.hostId, title: it.intervention.task.trim() || it.label.title, open: () => selectOpsTab(it.intervention) }]
                    : []
                )}
                onAddHost={() => setView('remote')}
              />
            )}
            {view === 'remote' && (
              <RemoteView
                onConnect={connectRemote}
                onOps={connectOps}
                onConnectWsl={connectWsl}
                onOpenSession={openRemoteSession}
                onOpenWslSession={openWslSession}
                openWslSessions={serverSessions.flatMap((s) => (s.target.kind === 'wsl' ? [s.target.distro] : []))}
                openSshSessions={connectedSshHosts}
                failedSshSessions={failedSshHosts}
                onOpenLocalContainer={(c, name, mode) => openContainerSession(null, c, name, mode)}
              />
            )}
          </Suspense>
        </div>
      )}

      {/* Planner is a plain rail entry (no group since Routines went), so it renders here
          rather than inside the group shell, which only exists for a group's members. */}
      {view === 'planner' && (
        <Suspense fallback={<ViewLoading />}>
          <PlannerView
            accounts={accounts}
            models={models}
            defaultModel={defaultModel}
            defaultAccountId={defaultAccountId}
            codexAccounts={codexAccounts}
            geminiAccounts={geminiAccounts}
            codexDefaultAccountId={codexDefaultAccountId}
            geminiDefaultAccountId={geminiDefaultAccountId}
            showWeek={ui?.showWeekPlanner ?? false}
            onRunTask={runPlannerTask}
            onStandupChat={startStandupChat}
          />
        </Suspense>
      )}

      {view === 'ops-workspace' && opsWorkspace && (
        <Suspense fallback={<ViewLoading />}>
          <OpsWorkspace
            key={opsTerminalIdFor(opsWorkspace)}
            intervention={opsWorkspace}
            onBack={() => setView('ops')}
            onTerminalVisible={setOpsTerminalVisibleId}
            onRunning={reportOpsRunning}
            waiting={workspaceApproval}
            onDecide={workspaceApproval ? (allow, skipSteps) => respondApprovalById(workspaceApproval.approvalId, allow, skipSteps) : undefined}
            onStop={workspaceApproval ? () => respondApprovalStopById(workspaceApproval.approvalId) : undefined}
            onEnded={endOpsWorkspace}
            operatorRequests={operatorRequests.filter((r) => r.appSessionId === opsTerminalIdFor(opsWorkspace))}
            onOperatorAnswer={answerOperator}
            onHandover={openOpsWorkspace}
            onLabelInfo={reportOpsLabelInfo}
            tabs={<OpsTabs strip items={opsTabs} activeId={opsTerminalIdFor(opsWorkspace)} onSelect={selectOpsTab} onClose={(iv) => void closeOpsTab(iv)} />}
          />
        </Suspense>
      )}

      {/* Always-mounted regardless of `view` (only the CSS display toggles) — this is what
          keeps a session's terminal + SFTP connection alive while the user is elsewhere in
          the app. A session is only ever unmounted (and thus disconnected) by closeServerSession
          removing it from serverSessions; navigating away just hides the layer. */}
      {serverSessions.length > 0 && (
        <div className="server-sessions-layer" style={{ display: view === 'remote-session' ? 'flex' : 'none' }}>
          {/* Topmost strip here, so it keeps the drag region (no `inline`). Selecting a
              tab only swaps the visible pane — we're already in the session view. */}
          <ServerTabs
            sessions={serverTabItems}
            statuses={serverSessionStatus}
            activeId={activeServerSessionId}
            onSelect={setActiveServerSessionId}
            onClose={closeServerSession}
            onAddToGroup={addToTabGroup}
          />
          <Suspense fallback={<ViewLoading />}>
            {serverSessions.map((s) => (
              <div
                key={s.id}
                className="server-session-pane"
                style={{ display: s.id === activeServerSessionId ? 'flex' : 'none' }}
              >
                {s.container ? (
                  <ContainerSessionView
                    host={s.target.kind === 'ssh' ? s.target.host : null}
                    container={s.container.target}
                    name={s.container.name}
                    mode={s.container.mode}
                    seq={s.seq}
                    active={view === 'remote-session' && s.id === activeServerSessionId}
                    onBack={() => setView('remote')}
                    onStatusChange={(st) =>
                      setServerSessionStatus((prev) => (prev[s.id] === st ? prev : { ...prev, [s.id]: st }))
                    }
                  />
                ) : s.target.kind === 'local' ? null : (
                  <RemoteSessionView
                    target={s.target}
                    seq={s.seq}
                    active={view === 'remote-session' && s.id === activeServerSessionId}
                    onBack={() => setView('remote')}
                    onStatusChange={(st) =>
                      setServerSessionStatus((prev) => (prev[s.id] === st ? prev : { ...prev, [s.id]: st }))
                    }
                    onOpenContainer={(c, name, mode) => {
                      if (s.target.kind === 'ssh') openContainerSession(s.target.host, c, name, mode)
                    }}
                    cli={s.cli}
                    onOpenCli={(cli) => {
                      if (s.target.kind === 'ssh') openCliSession(s.target.host, cli)
                    }}
                    // A window of its own opens the login shell: a CLI tab stays a tab.
                    onPopOut={s.cli ? undefined : () => popOutServerSession(s.id)}
                  />
                )}
              </div>
            ))}
          </Suspense>
        </div>
      )}
      </main>

      {ui && !ui.onboarded && (
        <OnboardingModal
          onFinish={async () => {
            await updateUi({ onboarded: true })
            await refreshAuth()
          }}
        />
      )}
      {secretQueue.length > 0 && (
        <SecretPrompt
          key={secretQueue[0].requestId}
          request={secretQueue[0]}
          onSubmit={(value, save) => answerSecret(secretQueue[0], value, save)}
        />
      )}
      {/* While a password is being asked, the approval modal waits: its window-level Esc would
          otherwise deny the call behind the prompt. */}
      {secretQueue.length === 0 && modalApproval && (
        <ApprovalModal
          key={modalApproval.approvalId}
          request={modalApproval}
          onDecide={(allow) => respondApprovalById(modalApproval.approvalId, allow)}
        />
      )}
      {openFilePath && (
        <FileEditor
          filePath={openFilePath}
          onClose={() => setOpenFilePath(null)}
          read={readLocalFile}
          write={writeLocalFile}
        />
      )}
      {paletteOpen && <CommandPalette items={paletteItems} onClose={() => setPaletteOpen(false)} />}
      {/* Right-click for the app's own fields. Mounted once, listens on window, and
          steps aside for anything a closer handler already answered. */}
      <TextContextMenu />
      {accountsOpen && (
        <AccountsModal
          onClose={() => setAccountsOpen(false)}
          onChanged={() => {
            refreshAccounts()
            refreshProviderAccounts()
          }}
        />
      )}
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
      </div>
    </div>
  )
}
