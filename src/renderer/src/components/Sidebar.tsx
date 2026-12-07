import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Session, AuthStatus, CCAccountStatus, ProviderAccountStatus, ProviderId, ModelInfo } from '../types'
import { idFor as idForAccount, originOf, provOf, sessionProvider, visibleSessions as visibleSessionsFor, AccountDefaults } from '../lib/account-scope'
import { CLI_PROVIDERS } from '../lib/cli-providers'
import {
  buildPosixDistroMap,
  canonicalProjectPath,
  legacyProjectKey,
  projectKey,
  ProjectKeyContext
} from '../lib/project-key'
import { projectDisplayName, RepoName } from '../lib/project-name'
import { SESSION_DRAG_TYPE } from '../lib/pane-drop'
import { setChatDragImage } from '../lib/drag-ghost'
import { useLanguage, useT } from '../i18n'
import type { TFunction } from '../../../shared/i18n'
import FileTree from './FileTree'
import { chatDisplayName, isUnnamedChat } from '../lib/chat-name'
import {
  chatRowAction,
  deleteNeedsConfirm,
  focusAfterRemoval,
  navTarget,
  tabStopId,
  visibleRowIds
} from '../lib/chat-list-nav-pure'
import './Sidebar.css'
import './AccountPicker.css'

// A small monochrome glyph shown before an account name to signal its provider —
// simplified brand marks (Claude spark / Codex hexagon / Gemini sparkle), no colors,
// inheriting currentColor so they stay subtle against the row text.
function ProviderIcon({ provider }: { provider: ProviderId }) {
  if (provider === 'codex') {
    return (
      <svg className="provider-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <polygon points="12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5" />
      </svg>
    )
  }
  if (provider === 'gemini') {
    return (
      <svg className="provider-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3c0 4.5-4.5 9-9 9 4.5 0 9 4.5 9 9 0-4.5 4.5-9 9-9-4.5 0-9-4.5-9-9z" />
      </svg>
    )
  }
  return (
    <svg className="provider-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 4v16M5 8l14 8M19 8l-14 8" />
    </svg>
  )
}

// The chip's tone for a plan percentage: neutral below 70, --warn from 70, --error from 90.
const planTone = (pct: number) => (pct >= 90 ? 'err' : pct >= 70 ? 'warn' : '')

// Chevron for a group header: down when open, right when collapsed (§5).
function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="session-group-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} />
    </svg>
  )
}

interface Props {
  sessions: Session[]
  activeId: string
  /** Session ids with an agent run currently in flight — pulsing accent dot. */
  runningIds: Set<string>
  /** Session ids with a pending approval waiting — amber dot. */
  attentionIds: Set<string>
  tab: 'files' | 'sessions'
  onTabChange: (tab: 'files' | 'sessions') => void
  onSelectSession: (id: string) => void
  /** A conversation started (id) or stopped (null) being dragged toward the panes. */
  onSessionDrag?: (sessionId: string | null) => void
  /** Hides the whole list. Brought back from the Chat entry in the nav rail. */
  onCollapse?: () => void
  /** Starts a new chat. Pass a folder path to scope it to a project's group (the
   *  per-group `+` button); the sidebar header `+` calls this with no argument. */
  onNewSession: (projectPath?: string) => void
  onDeleteSession: (id: string) => void
  /** Rename a chat. The name is the app's, but when the chat has a Claude Code session
   *  behind it the same title is written into that transcript too, so the two never
   *  disagree about what the conversation is called. */
  onRenameSession: (id: string, name: string) => void
  projectPath?: string
  onSetProject: (path: string) => void
  /** Opens a file from the Files tab in the editor. */
  onOpenFile?: (path: string) => void
  /** Path currently open in the editor, so the Files tab can highlight it. */
  openFilePath?: string
  onOpenSettings: () => void
  auth: AuthStatus | null
  accounts: CCAccountStatus[]
  /** Model catalog — used to resolve a model id to its provider. */
  models: ModelInfo[]
  /** Provider currently in effect — the ACTIVE chat's provider, falling back to the
   *  app-wide default model's provider when there's no active chat. Scopes the account
   *  row, its usage badge, and the session list. */
  selectedProvider: ProviderId
  /** Account currently in effect within `selectedProvider` — the active chat's account,
   *  falling back to that provider's default. Opening a chat bound to another account
   *  (e.g. from Projects) therefore moves the row, badge and list onto that account. */
  selectedAccountId?: string
  codexAccounts: ProviderAccountStatus[]
  geminiAccounts: ProviderAccountStatus[]
  codexDefaultAccountId?: string
  geminiDefaultAccountId?: string
  /** Switch the APP-LEVEL default account (used for new chats) for the given provider. */
  onPickAccount: (provider: ProviderId, accountId: string) => void
  /** Open the accounts manager (from the picker's footer). */
  onManageAccounts: () => void
  /** Per-account 5h-window usage, keyed by managed account id — shown inside the picker dropdown. */
  accountUsage?: Record<string, { utilization: number; resetsAt?: string }>
  /** Per-account Codex usage (rateLimits.primary), keyed by Codex account id — the Codex
   *  analog of `accountUsage` above. */
  codexAccountUsage?: Record<string, { utilization: number; resetsAt?: string; windowMinutes?: number }>
  /** Antigravity's usage (its Gemini five-hour window, from `agy usage`), keyed by its one
   *  account's id. */
  geminiAccountUsage?: Record<string, { utilization: number; resetsAt?: string; windowMinutes?: number }>
  /** Jump to the Projects view (all historical chats, across accounts). */
  onExploreProjects: () => void
  /** App-wide default model/account — session badges only render when a session diverges from these. */
  defaultModel?: string
  defaultAccountId?: string
}

// "resets in 3h 12m" for the plan badge tooltip.
function fmtReset(iso: string | undefined, t: TFunction): string {
  if (!iso) return ''
  const at = new Date(iso).getTime()
  if (!isFinite(at)) return ''
  const mins = Math.round((at - Date.now()) / 60000)
  if (mins <= 0) return t('sidebar.reset.soon')
  if (mins < 60) return t('sidebar.reset.minutes', { m: mins })
  return t('sidebar.reset.hoursMinutes', { h: Math.floor(mins / 60), m: mins % 60 })
}

const MIN_WIDTH = 200
const MAX_WIDTH = 500
const DEFAULT_WIDTH = 260
const STORAGE_KEY = 'sidebar-width'
// Project groups collapsed by the user, persisted as a JSON array of full project paths
// (basenames collide across folders, so the key has to be the full path). The "No folder"
// group uses the sentinel key below since it has no path of its own.
const COLLAPSED_GROUPS_KEY = 'sidebar-collapsed-projects'
const NO_FOLDER_KEY = '__no_folder__'
// Expanded-group row cap before a "Show N more" control appears.
const GROUP_ROW_CAP = 5

export default function Sidebar({
  onCollapse,
  sessions,
  activeId,
  runningIds,
  attentionIds,
  tab,
  onTabChange,
  onSelectSession,
  onSessionDrag,
  onNewSession,
  onDeleteSession,
  onRenameSession,
  projectPath,
  onSetProject,
  onOpenFile,
  openFilePath,
  onOpenSettings,
  auth,
  accounts,
  models,
  selectedProvider,
  selectedAccountId,
  codexAccounts,
  geminiAccounts,
  codexDefaultAccountId,
  geminiDefaultAccountId,
  onPickAccount,
  onManageAccounts,
  accountUsage,
  codexAccountUsage,
  geminiAccountUsage,
  onExploreProjects,
  defaultModel,
  defaultAccountId
}: Props) {
  const t = useT()
  const { locale } = useLanguage()
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  /** The one row being renamed in place, and the text typed into it. A chat's name was
   *  previously only ever set from its first prompt, so a conversation the CLI titled
   *  badly — or never titled at all — could not be corrected from the list it appears in. */
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  // Keyboard side of the chat list: the row that last had focus (the list's one tab stop),
  // the row whose delete is waiting for a yes, and a row to hand focus to after the next
  // render (rows are re-created when a rename or a confirmation closes).
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const sessionListRef = useRef<HTMLDivElement>(null)
  const pendingFocusRef = useRef<string | null>(null)
  // App-level account picker (the account row). Only toggles when there's more than
  // one account and the row is in the ready state; otherwise the row opens Settings.
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  // The menu renders in a portal with position: fixed so the sidebar's overflow:hidden
  // (and the nav rail's stacking context) can't clip it — the old absolutely-positioned
  // menu was cut off / hidden behind the left nav rail.
  const [accountMenuPos, setAccountMenuPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const accountRef = useRef<HTMLDivElement>(null)
  const accountBtnRef = useRef<HTMLButtonElement>(null)
  const accountMenuRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<number>(() => {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) {
      const parsed = parseInt(stored, 10)
      if (!isNaN(parsed)) return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed))
    }
    return DEFAULT_WIDTH
  })
  const draggingRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(0)

  // ── Project group collapse state ────────────────────────────────────────
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(COLLAPSED_GROUPS_KEY)
      if (stored) return new Set(JSON.parse(stored) as string[])
    } catch {
      // Malformed storage — fall back to nothing collapsed.
    }
    return new Set()
  })
  const toggleGroupCollapse = (key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(Array.from(next)))
      return next
    })
  }
  // "Show N more" expansion past GROUP_ROW_CAP — session state only, resets on reload.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())

  // ── Custom project names (e.g. "Argos" for the claude-gui folder) ────────
  // Keyed by projectKey() so it matches the group keying above and survives the same
  // spelling differences. Loaded once and kept in local state; writes go through the
  // IPC and update this state optimistically so the header doesn't wait on a
  // round-trip to reflect what was just typed.
  const [projectNames, setProjectNamesState] = useState<Record<string, string>>({})
  useEffect(() => {
    window.electronAPI.ccProjectNames().then(setProjectNamesState).catch(() => {})
  }, [])
  // ── Repo names (e.g. the git remote's name, when it differs from the folder) ──
  // Fetched once per group's canonical path — the main process caches the git calls,
  // so this is not polling. Keyed by projectKey so it lines up with `projectNames`;
  // a folder that fails (not a repo, git missing, etc.) just keeps showing its basename.
  const [repoNames, setRepoNames] = useState<Record<string, RepoName>>({})
  const [renamingGroupKey, setRenamingGroupKey] = useState<string | null>(null)
  const [groupRenameDraft, setGroupRenameDraft] = useState('')

  const startGroupRename = (g: { key: string; basename: string }) => {
    setRenamingGroupKey(g.key)
    setGroupRenameDraft(projectNames[g.key] ?? '')
  }
  const commitGroupRename = (g: { key: string; basename: string }) => {
    const next = groupRenameDraft.trim()
    setRenamingGroupKey(null)
    const current = projectNames[g.key] ?? ''
    if (next === current) return
    // Optimistic: the header should show the new name immediately, not after the IPC
    // round-trip — the write below is fire-and-forget from the UI's point of view.
    setProjectNamesState((prev) => {
      const nextMap = { ...prev }
      if (next) nextMap[g.key] = next
      else delete nextMap[g.key]
      return nextMap
    })
    window.electronAPI.ccSetProjectName(g.key, next).catch(() => {})
  }

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!draggingRef.current) return
    const delta = e.clientX - startXRef.current
    const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidthRef.current + delta))
    setWidth(next)
  }, [])

  const handleMouseUp = useCallback(() => {
    if (!draggingRef.current) return
    draggingRef.current = false
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
    setWidth((w) => {
      localStorage.setItem(STORAGE_KEY, String(w))
      return w
    })
    window.removeEventListener('mousemove', handleMouseMove)
    window.removeEventListener('mouseup', handleMouseUp)
  }, [handleMouseMove])

  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    draggingRef.current = true
    startXRef.current = e.clientX
    startWidthRef.current = width
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }, [width, handleMouseMove, handleMouseUp])

  useEffect(() => {
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [handleMouseMove, handleMouseUp])

  const handleOpenFolder = async () => {
    const path = await window.electronAPI.openFolder()
    if (path) onSetProject(path)
  }

  // What starting one is called here — the same wording the welcome pane uses, so the two
  // entry points to the same action don't disagree. A chat is a terminal now.
  const newLabel = t('sidebar.list.newTerminal')

  const authReady = auth
    ? auth.mode === 'api-key'
      ? auth.hasApiKey
      : auth.claudeCodeDetected || auth.hasApiKey
    : false

  const authLabel = !auth
    ? t('sidebar.auth.checking')
    : auth.mode === 'claude-code'
      ? auth.claudeCodeDetected
        ? t('sidebar.auth.claudeCodeAccount')
        : auth.hasApiKey
          ? t('sidebar.auth.apiKeyNoLogin')
          : t('sidebar.auth.notConnected')
      : auth.hasApiKey
        ? t('sidebar.auth.apiKey')
        : t('sidebar.auth.noApiKey')

  // Surface the account currently IN EFFECT: the active chat's account, falling back to
  // the default account of whichever provider the app-wide default model belongs to. That
  // way opening a chat bound to another account (e.g. from Projects) moves the row, its
  // usage badge and the session list onto that account instead of silently disagreeing
  // with the chat on screen. The Claude default account also counts as ready when the
  // global connection is (e.g. an API key), even if its own OAuth file isn't present;
  // other accounts are ready only once logged in (or already flagged as the machine
  // default).
  const idFor = (provider: ProviderId, fallback?: string): string =>
    idForAccount(provider, selectedProvider, selectedAccountId, fallback)
  const currentClaudeId = idFor('claude', defaultAccountId)
  const currentCodexId = idFor('codex', codexDefaultAccountId)
  const currentGeminiId = idFor('gemini', geminiDefaultAccountId)
  const currentAccount =
    selectedProvider === 'codex'
      ? codexAccounts.find((a) => a.id === currentCodexId)
      : selectedProvider === 'gemini'
        ? geminiAccounts.find((a) => a.id === currentGeminiId)
        : accounts.find((a) => a.id === currentClaudeId)
  const ready = currentAccount
    ? currentAccount.isDefault
      ? currentAccount.loggedIn || (selectedProvider === 'claude' && authReady)
      : currentAccount.loggedIn
    : selectedProvider === 'claude' && authReady
  const accountDetail = currentAccount?.loggedIn
    ? [currentAccount.email, currentAccount.plan].filter(Boolean).join(' · ')
    : ''
  // The pill shows just the account name — email/plan live in the tooltip, so the
  // ~200px row never ellipsizes mid-email against the usage badge.
  const statusLabel = currentAccount
    ? currentAccount.name + (ready ? '' : t('sidebar.auth.notLoggedInSuffix'))
    : authLabel
  // The row doubles as a (grouped, cross-provider) account picker whenever more than one
  // account exists anywhere — Codex/Gemini always have a default, so this lets users
  // switch providers even before Claude has multiple logins. Otherwise it just opens
  // connection settings.
  const totalAccounts = accounts.length + codexAccounts.length + geminiAccounts.length
  const isAccountPicker = totalAccounts > 1
  const statusTitle =
    (accountDetail ? `${accountDetail} — ` : '') +
    (isAccountPicker ? t('sidebar.auth.switchDefault') : t('sidebar.auth.openConnection'))

  // Toggle the (portaled) account picker, anchoring the fixed-position menu under the
  // account row. Closing just flips the flag.
  const toggleAccountMenu = () => {
    if (accountMenuOpen) {
      setAccountMenuOpen(false)
      return
    }
    const r = accountBtnRef.current?.getBoundingClientRect()
    if (!r) return
    setAccountMenuPos({ top: r.bottom + 4, left: r.left, width: r.width })
    setAccountMenuOpen(true)
  }

  // Close the account picker on outside click / Escape (mirrors AccountPicker). The menu
  // lives outside `accountRef` (portal), so check both refs before dismissing. A fixed
  // menu doesn't follow its anchor, so also close on outside scroll / resize.
  useEffect(() => {
    if (!accountMenuOpen) return
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node
      if (accountRef.current?.contains(target) || accountMenuRef.current?.contains(target)) return
      setAccountMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountMenuOpen(false)
    }
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && accountMenuRef.current?.contains(e.target)) return
      setAccountMenuOpen(false)
    }
    const onResize = () => setAccountMenuOpen(false)
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [accountMenuOpen])

  // Blank "New chat" drafts (no messages yet) stay out of the list, and chats are
  // scoped to the selected provider + account. See src/renderer/src/lib/account-scope.ts for
  // provOf/acctOf/originOf/visibleSessions — the logic (including the "fallbacks mirror
  // how an unbound chat actually RUNS" comment) lives there now, so it can be unit-tested
  // outside of React.
  const accountDefaults: AccountDefaults = { defaultAccountId, codexDefaultAccountId, geminiDefaultAccountId }
  const currentAccountId =
    selectedProvider === 'codex' ? currentCodexId : selectedProvider === 'gemini' ? currentGeminiId : currentClaudeId
  // The in-effect account's own usage, shown as a badge on the collapsed row. Each CLI
  // has its own usage source.
  const currentUsage =
    selectedProvider === 'claude'
      ? accountUsage?.[currentAccountId]
      : selectedProvider === 'codex'
        ? codexAccountUsage?.[currentAccountId]
        : geminiAccountUsage?.[currentAccountId]
  const visibleSessions = visibleSessionsFor(sessions, selectedProvider, currentAccountId, accountDefaults)

  // ── Session search ──────────────────────────────────────────────────────
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Debounce so typing doesn't re-filter (and re-scan every message) on every keystroke
  // for people with a lot of history.
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(searchInput), 150)
    return () => clearTimeout(timer)
  }, [searchInput])

  const clearSearch = () => {
    setSearchInput('')
    setSearchQuery('')
  }

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return visibleSessions
    return visibleSessions.filter((s) => {
      if (s.name?.toLowerCase().includes(q)) return true
      const base = s.projectPath?.split(/[\\/]/).filter(Boolean).pop()
      // Name and folder only: a terminal chat keeps no transcript of its own here, and
      // Projects searches the CLI transcripts themselves (cc:search).
      return !!base?.toLowerCase().includes(q)
    })
  }, [visibleSessions, searchQuery])

  // ── What it takes to recognise one WSL folder under all its addresses ────
  // The drive map is read once: mappings change when someone runs `net use`, which is
  // not something worth polling a PowerShell call for. `posixDistros` is built from
  // every session rather than the filtered ones, so narrowing a search cannot quietly
  // split a group by removing the chat that identified its distro.
  const [wslDriveMap, setWslDriveMap] = useState<Record<string, string>>({})
  useEffect(() => {
    window.electronAPI.wslDriveMap?.().then(setWslDriveMap).catch(() => {})
  }, [])
  const keyCtx = useMemo<ProjectKeyContext>(
    () => ({ driveMap: wslDriveMap, posixDistros: buildPosixDistroMap(sessions) }),
    [wslDriveMap, sessions]
  )

  // ── Group filteredSessions by project ───────────────────────────────────
  // Keyed by the normalised path (projectKey — case-folded, separators unified) so the
  // same folder reached as `...\claude-gui` from one session and `...\Claude-GUI` from
  // another lands in one group instead of two. Displayed by basename, or the user's
  // custom name when they've set one for this project. Sessions with no projectPath
  // land in one "No folder" group, always rendered last. Groups are ordered by their
  // most recently updated session, descending; sessions within a group are ordered the
  // same way.
  type SessionGroup = {
    key: string
    path?: string
    basename: string
    sessions: Session[]
    /** Keys this group's folder used to be filed under — see `displayName` below. */
    legacyKeys: string[]
  }
  const groups = useMemo<SessionGroup[]>(() => {
    const map = new Map<string, SessionGroup>()
    for (const s of filteredSessions) {
      const path = s.projectPath
      const key = path ? projectKey(path, s.wslDistro, keyCtx) : NO_FOLDER_KEY
      let g = map.get(key)
      if (!g) {
        // Not the first-seen path but the canonical one: sessions in this group may each
        // spell the folder differently, and the group has to pick one real path to act
        // on. For a WSL folder that is the UNC spelling, which is the only one a plain
        // Windows chat started from the group's "+" could actually use as a cwd.
        const canonical = path ? canonicalProjectPath(path, s.wslDistro, keyCtx) : undefined
        g = {
          key,
          path: canonical,
          basename: canonical
            ? canonical.split(/[\\/]/).filter(Boolean).pop() || canonical
            : t('sidebar.list.noFolder'),
          sessions: [],
          legacyKeys: []
        }
        map.set(key, g)
      }
      if (path) {
        const legacy = legacyProjectKey(path)
        if (legacy !== key && !g.legacyKeys.includes(legacy)) g.legacyKeys.push(legacy)
      }
      g.sessions.push(s)
    }
    const list = Array.from(map.values())
    for (const g of list) g.sessions.sort((a, b) => b.updatedAt - a.updatedAt)
    list.sort((a, b) => {
      if (a.key === NO_FOLDER_KEY) return 1
      if (b.key === NO_FOLDER_KEY) return -1
      const aLatest = a.sessions[0]?.updatedAt ?? 0
      const bLatest = b.sessions[0]?.updatedAt ?? 0
      return bLatest - aLatest
    })
    return list
  }, [filteredSessions, keyCtx, t])

  // Ask git for each group's repo name once its canonical path is known. Fire-and-forget
  // per group so one folder failing (not a repo, git missing, …) can't hold up the rest.
  //
  // What is already asked lives in a ref, not in `repoNames`: keying the skip on the
  // state would make the first answer re-run this effect while the other groups are
  // still in flight and none of them are in the map yet, so every one of them would be
  // asked again — once per answer that arrives.
  const repoAsked = useRef<Set<string>>(new Set())
  useEffect(() => {
    for (const g of groups) {
      if (!g.path || repoAsked.current.has(g.key)) continue
      repoAsked.current.add(g.key)
      const key = g.key
      window.electronAPI
        .gitRepoName(g.path)
        .then((repo) => setRepoNames((prev) => ({ ...prev, [key]: repo })))
        .catch(() => repoAsked.current.delete(key))
    }
  }, [groups])

  // The group holding the active chat is always rendered expanded, regardless of
  // stored collapse state — you should never be looking at a chat hidden in a
  // collapsed group. Looked up from `sessions` (not filteredSessions) so it still
  // resolves while a search is narrowing the visible set.
  const activeGroupKey = useMemo(() => {
    const active = sessions.find((s) => s.id === activeId)
    if (!active) return null
    return active.projectPath ? projectKey(active.projectPath, active.wslDistro, keyCtx) : NO_FOLDER_KEY
  }, [sessions, activeId, keyCtx])

  // The rows on screen, in draw order — what the arrow keys walk.
  const rowIds = useMemo(
    () =>
      visibleRowIds({
        searching: searchQuery.trim() !== '',
        flat: filteredSessions.map((s) => s.id),
        groups: groups.map((g) => ({ key: g.key, ids: g.sessions.map((s) => s.id) })),
        collapsed: collapsedGroups,
        expanded: expandedGroups,
        activeGroupKey,
        cap: GROUP_ROW_CAP
      }),
    [searchQuery, filteredSessions, groups, collapsedGroups, expandedGroups, activeGroupKey]
  )
  const tabStop = tabStopId(rowIds, focusedRowId, activeId || null)

  const focusRow = (id: string | null) => {
    if (!id) return
    setFocusedRowId(id)
    const el = sessionListRef.current?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"]`)
    if (el) el.focus()
    else pendingFocusRef.current = id
  }
  // A row that was replaced (rename box, confirmation) or created after the key press gets
  // its focus here, once it exists.
  useEffect(() => {
    const id = pendingFocusRef.current
    if (!id) return
    const el = sessionListRef.current?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"]`)
    if (el) {
      pendingFocusRef.current = null
      el.focus()
    }
  })

  const formatDate = (ts: number) => {
    const d = new Date(ts)
    const now = new Date()
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString(locale ?? [], { hour: '2-digit', minute: '2-digit' })
    }
    return d.toLocaleDateString(locale ?? [], { month: 'short', day: 'numeric' })
  }

  const startRename = (s: Session) => {
    setRenamingId(s.id)
    // Seeded with the real name, not the "New chat" placeholder — the placeholder is what
    // you are trying to get rid of, so handing it back as the text to edit is busywork.
    setRenameDraft(isUnnamedChat(s.name) ? '' : s.name)
  }

  const commitRename = (s: Session) => {
    const next = renameDraft.trim()
    setRenamingId(null)
    // An empty box means "leave it alone", not "call this chat nothing".
    if (next && next !== s.name) onRenameSession(s.id, next)
  }

  // The same row, in edit mode. Rendered instead of the normal one rather than swapping the
  // name span in place, so the hover buttons and the click-to-select handler are simply not
  // there while typing — a stray click inside the input would otherwise switch chats.
  const renderRenameRow = (s: Session) => (
    <div key={s.id} className={`session-row renaming ${s.id === activeId ? 'active' : ''}`}>
      <span className="session-dot" />
      <input
        className="session-rename-input"
        autoFocus
        value={renameDraft}
        placeholder={chatDisplayName(s.name, t)}
        onChange={(e) => setRenameDraft(e.target.value)}
        onKeyDown={(e) => {
          // Back onto the row afterwards, so the keyboard user is not dropped at the page's start.
          if (e.key === 'Enter') { pendingFocusRef.current = s.id; commitRename(s) }
          else if (e.key === 'Escape') { pendingFocusRef.current = s.id; setRenamingId(null) }
        }}
        onBlur={() => commitRename(s)}
      />
    </div>
  )

  // Deleting a chat that is working or waiting on you also kills its terminal, so that asks
  // first, in place of the row. An idle chat is deleted straight away, as before. Either way
  // focus ends up on the neighbouring row, not on a row that no longer exists.
  const requestDelete = (s: Session) => {
    if (deleteNeedsConfirm(runningIds.has(s.id), attentionIds.has(s.id))) {
      setConfirmingId(s.id)
      return
    }
    doDelete(s.id)
  }
  const doDelete = (id: string) => {
    setHoveredId(null)
    setConfirmingId(null)
    const next = focusAfterRemoval(rowIds, id)
    if (next) pendingFocusRef.current = next
    if (next) setFocusedRowId(next)
    onDeleteSession(id)
  }
  const cancelDelete = (id: string) => {
    setHoveredId(null)
    pendingFocusRef.current = id
    setConfirmingId(null)
  }

  const renderConfirmRow = (s: Session) => (
    <div
      key={s.id}
      className={`session-row session-confirm ${s.id === activeId ? 'active' : ''}`}
      role="group"
      aria-label={t('sidebar.session.deleteRunningConfirm', { name: chatDisplayName(s.name, t) })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); cancelDelete(s.id) }
      }}
    >
      <span className="session-confirm-text">
        {t('sidebar.session.deleteRunningConfirm', { name: chatDisplayName(s.name, t) })}
      </span>
      <span className="session-confirm-actions">
        <button className="btn-ghost" autoFocus onClick={() => cancelDelete(s.id)}>
          {t('sidebar.session.keep')}
        </button>
        <button className="btn-primary danger" onClick={() => doDelete(s.id)}>
          {t('sidebar.session.deleteRunningAction')}
        </button>
      </span>
    </div>
  )

  // A plain one-line row: leading status dot, name, optional inline model/account
  // badges (only when the session diverges from the app defaults), and hover rename and
  // delete buttons. `showProject` renders the project chip too — used only in the flattened
  // search view, where there's no group header to say which folder a hit belongs to.
  const renderSessionRow = (s: Session, showProject = false) => {
    if (renamingId === s.id) return renderRenameRow(s)
    if (confirmingId === s.id) return renderConfirmRow(s)
    // Status dot: approval waiting > running. At most one.
    const status = attentionIds.has(s.id)
      ? 'attention'
      : runningIds.has(s.id)
        ? 'running'
        : null
    const statusTitle =
      status === 'attention' ? t('sidebar.session.waitingApproval')
        : status === 'running' ? t('sidebar.session.running') : undefined
    // The same state in words, for anyone who cannot see the dot's colour. Read after the
    // name: "Deploy fix, Running, Unread".
    const statusText = [statusTitle ?? t('sidebar.session.stopped'), s.unread ? t('sidebar.session.unread') : null]
      .filter(Boolean)
      .join(', ')
    // The CLI, when it is not the one a new chat starts on.
    const provider = sessionProvider(s)
    const modelLabel = provider !== provOf(models, defaultModel)
      ? (CLI_PROVIDERS.find((p) => p.id === provider)?.label ?? null)
      : null
    // Where it runs beats which account it carries: a chat inside a distro or on a remote
    // host runs against the CLI login that lives there, so naming the managed account it
    // was created with would be a badge that is simply untrue (see originOf).
    const origin = originOf(s)
    const accountLabel = origin
      ? origin.short
      : accounts.length > 1 && s.accountId && s.accountId !== defaultAccountId
        ? (s.accountName || accounts.find((a) => a.id === s.accountId)?.name || null)
        : null
    // Date and project path moved off the visible row and into its tooltip.
    const rowTitle = [chatDisplayName(s.name, t), origin?.label, s.projectPath, formatDate(s.updatedAt)]
      .filter(Boolean)
      .join(' — ')
    return (
      <div
        key={s.id}
        className={`session-row ${s.id === activeId ? 'active' : ''}`}
        role="option"
        aria-selected={s.id === activeId}
        data-session-id={s.id}
        tabIndex={s.id === tabStop ? 0 : -1}
        onFocus={(e) => { if (e.target === e.currentTarget) setFocusedRowId(s.id) }}
        onKeyDown={(e) => {
          // Only keys pressed on the row itself: the rename and delete buttons inside it
          // keep their own Enter and Space.
          if (e.target !== e.currentTarget) return
          const action = chatRowAction(e.key, { ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey, shift: e.shiftKey })
          if (!action) return
          e.preventDefault()
          if (action.type === 'move') focusRow(navTarget(rowIds, s.id, action.key))
          else if (action.type === 'open') onSelectSession(s.id)
          else if (action.type === 'rename') startRename(s)
          else requestDelete(s)
        }}
        onClick={() => onSelectSession(s.id)}
        /* Dragging the row opens the conversation in split view (see PaneGrid). The id goes
           on a custom type, never on 'text/plain', so it can never be mistaken for a file or
           text drag landing on a terminal. A plain click still works exactly as before. */
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(SESSION_DRAG_TYPE, s.id)
          e.dataTransfer.effectAllowed = 'move'
          setChatDragImage(e, s.name, t)
          onSessionDrag?.(s.id)
        }}
        onDragEnd={() => onSessionDrag?.(null)}
        onMouseEnter={() => setHoveredId(s.id)}
        onMouseLeave={() => setHoveredId(null)}
        title={rowTitle}
      >
        {/* Neutral quiet dot when there's no status, so names stay left-aligned. */}
        <span className={`session-dot ${status || ''}`} title={statusTitle} />
        <span
          className={`session-row-name ${!status && !s.unread ? 'quiet' : ''}`}
          onDoubleClick={(e) => { e.stopPropagation(); startRename(s) }}
        >
          {chatDisplayName(s.name, t)}
        </span>
        <span className="session-sr-only">, {statusText}</span>
        {showProject && s.projectPath && (
          <span className="chip session-chip" title={s.projectPath}>
            {s.projectPath.split(/[\\/]/).filter(Boolean).pop()}
          </span>
        )}
        {(modelLabel || accountLabel) && (
          <span className="session-row-badges">
            {modelLabel && <span className="chip session-chip">{modelLabel}</span>}
            {accountLabel && <span className="chip session-chip account">{accountLabel}</span>}
          </span>
        )}
        {/* Hidden on hover — the rename/delete buttons take the same right-edge space. */}
        {s.unread && hoveredId !== s.id && <span className="session-unread-dot" aria-hidden="true" title={t('sidebar.session.unread')} />}
        {hoveredId === s.id && (
          <>
            <button
              className="sidebar-icon-btn"
              onClick={(e) => { e.stopPropagation(); startRename(s) }}
              title={t('sidebar.session.renameTitle')}
              aria-label={t('sidebar.session.renameLabel')}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </button>
            <button
              className="sidebar-icon-btn danger"
              onClick={(e) => { e.stopPropagation(); requestDelete(s) }}
              title={t('common.delete')}
              aria-label={t('sidebar.session.deleteLabel')}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="sidebar" style={{ width, flex: '0 0 auto' }}>
      <div className="sidebar-account" ref={accountRef}>
        <button
          ref={accountBtnRef}
          className="auth-status"
          onClick={isAccountPicker ? toggleAccountMenu : onOpenSettings}
          title={statusTitle}
          aria-haspopup={isAccountPicker ? 'listbox' : undefined}
          aria-expanded={isAccountPicker ? accountMenuOpen : undefined}
        >
          <span className={`auth-dot ${ready ? 'ok' : ''}`} />
          {currentAccount && <ProviderIcon provider={selectedProvider} />}
          <span className="auth-label">{statusLabel}</span>
          {currentUsage && (
            <span
              className={`chip ${planTone(currentUsage.utilization)}`}
              title={
                currentUsage.resetsAt
                  ? t('sidebar.usage.statusUsedReset', { label: statusLabel, pct: currentUsage.utilization.toFixed(0), reset: fmtReset(currentUsage.resetsAt, t) })
                  : t('sidebar.usage.statusUsed', { label: statusLabel, pct: currentUsage.utilization.toFixed(0) })
              }
            >
              {currentUsage.utilization.toFixed(0)}%
            </span>
          )}
          {isAccountPicker && (
            <svg className="auth-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
          )}
          {!ready && <span className="chip">{t('sidebar.auth.connect')}</span>}
        </button>
        {isAccountPicker && accountMenuOpen && accountMenuPos &&
          createPortal(
            <div
              className="account-picker-menu sidebar-account-menu"
              role="listbox"
              ref={accountMenuRef}
              style={{
                position: 'fixed',
                top: accountMenuPos.top,
                left: accountMenuPos.left,
                right: 'auto',
                minWidth: Math.max(accountMenuPos.width, 220),
                zIndex: 200
              }}
            >
              {(() => {
                let seenGroup = false
                return (
                  [
                    ['Claude', 'claude' as ProviderId, accounts, currentClaudeId],
                    ['Codex', 'codex' as ProviderId, codexAccounts, currentCodexId],
                    ['Antigravity', 'gemini' as ProviderId, geminiAccounts, currentGeminiId]
                  ] as const
                ).map(([label, provider, list, currentId]) => {
                  if (list.length === 0) return null
                  const isFirstGroup = !seenGroup
                  seenGroup = true
                  return (
                  <div key={provider}>
                    <div className={`eyebrow account-picker-group-label ${isFirstGroup ? '' : 'not-first'}`}>{label}</div>
                    {list.map((a) => {
                      const usage =
                        provider === 'claude'
                          ? accountUsage?.[a.id]
                          : provider === 'codex'
                            ? codexAccountUsage?.[a.id]
                            : geminiAccountUsage?.[a.id]
                      const selected = provider === selectedProvider && a.id === currentId
                      return (
                        <button
                          key={a.id}
                          className={`account-picker-item ${selected ? 'selected' : ''}`}
                          role="option"
                          aria-selected={selected}
                          onClick={() => {
                            onPickAccount(provider, a.id)
                            setAccountMenuOpen(false)
                          }}
                        >
                          <div className="account-picker-item-main">
                            <span className={`account-dot ${a.loggedIn ? 'ok' : 'warn'}`} />
                            <ProviderIcon provider={provider} />
                            <span className="account-picker-item-name">{a.name}</span>
                            {usage && (
                              <span
                                className={`chip ${planTone(usage.utilization)}`}
                                title={
                                  usage.resetsAt
                                    ? t('sidebar.usage.usedReset', { pct: usage.utilization.toFixed(0), reset: fmtReset(usage.resetsAt, t) })
                                    : t('sidebar.usage.used', { pct: usage.utilization.toFixed(0) })
                                }
                              >
                                {usage.utilization.toFixed(0)}%
                              </span>
                            )}
                            {selected && (
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                            )}
                          </div>
                          <div className="account-picker-item-meta">
                            {a.loggedIn
                              ? [a.email, a.plan].filter(Boolean).join(' · ') || t('sidebar.account.loggedIn')
                              : t('sidebar.account.notLoggedIn')}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                  )
                })
              })()}
              <button
                className="account-picker-manage"
                onClick={() => {
                  setAccountMenuOpen(false)
                  onManageAccounts()
                }}
              >
                {t('sidebar.account.manage')}
              </button>
            </div>,
            document.body
          )}
        {onCollapse && (
          <button
            className="icon-btn"
            onClick={onCollapse}
            title={t('sidebar.collapse.title')}
            aria-label={t('sidebar.collapse.label')}
          >
            {/* A panel with its left column ruled off, pointing left: "fold this away". */}
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <line x1="9" y1="4" x2="9" y2="20" />
              <polyline points="16 9 13 12 16 15" />
            </svg>
          </button>
        )}
      </div>

      <div className="seg-control sidebar-seg" role="group" aria-label={t('sidebar.tabs.label')}>
        <button className={tab === 'sessions' ? 'on' : ''} aria-pressed={tab === 'sessions'} onClick={() => onTabChange('sessions')}>
          {t('sidebar.tabs.chats')}
        </button>
        <button className={tab === 'files' ? 'on' : ''} aria-pressed={tab === 'files'} onClick={() => onTabChange('files')}>
          {t('sidebar.tabs.files')}
        </button>
      </div>

      {/* Labelled action rows above the chat list. A bare "+" in the tab row read as a
          minor affordance for what is the sidebar's primary action, so New chat gets its
          own full-width row with a name on it. */}
      {tab === 'sessions' && (
        /* A chat IS a terminal, and this button starts one without naming a folder — which
           is asked for rather than inherited (see the setup pane in Chat.tsx). The name
           has to say what is about to happen. */
        <button className="btn-ghost sidebar-new" onClick={() => onNewSession()} title={newLabel}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          {newLabel}
        </button>
      )}

      <div className="sidebar-content">
        {tab === 'sessions' ? (
          <>
            {(visibleSessions.length >= 5 || searchQuery) && (
              <div className="sidebar-search">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="sidebar-search-icon">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  ref={searchInputRef}
                  type="text"
                  className="text-input"
                  placeholder={t('sidebar.search.placeholder')}
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation()
                      clearSearch()
                      searchInputRef.current?.blur()
                    }
                  }}
                  aria-label={t('sidebar.search.placeholder')}
                />
                {searchInput && (
                  <button
                    className="sidebar-icon-btn sidebar-search-clear"
                    onClick={clearSearch}
                    title={t('sidebar.search.clear')}
                    aria-label={t('sidebar.search.clear')}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                )}
              </div>
            )}
            <div className="session-list" ref={sessionListRef}>
              {visibleSessions.length === 0 && (
                <div className="help sidebar-empty">
                  {t('sidebar.list.empty')}
                </div>
              )}
              {visibleSessions.length > 0 && filteredSessions.length === 0 && (
                <div className="help sidebar-empty">{t('sidebar.list.noMatch')}</div>
              )}
              {searchQuery.trim() ? (
                // Flatten while searching — results read as one list, collapse state
                // doesn't apply, and each row carries its own project chip since
                // there's no group header here to say which folder it belongs to.
                <div role="listbox" aria-label={t('sidebar.list.chatsLabel')}>
                  {filteredSessions.map((s) => renderSessionRow(s, true))}
                </div>
              ) : (
                groups.map((g) => {
                  const isCollapsed = collapsedGroups.has(g.key) && g.key !== activeGroupKey
                  const isFullyExpanded = expandedGroups.has(g.key)
                  const visibleRows = isFullyExpanded ? g.sessions : g.sessions.slice(0, GROUP_ROW_CAP)
                  const remaining = g.sessions.length - visibleRows.length
                  // "No folder" has no real path to key a custom name against.
                  const canRename = !!g.path
                  // A name set before this folder's addresses were folded together is
                  // filed under the key one of its spellings used to have. Read through to
                  // those; a rename always writes the current key, so they only ever fade.
                  const customName =
                    projectNames[g.key] ?? g.legacyKeys.map((k) => projectNames[k]).find(Boolean)
                  const displayName =
                    canRename && customName
                      ? customName
                      : g.path
                        ? projectDisplayName(g.key, g.path, {
                            custom: customName ? { [g.key]: customName } : undefined,
                            repos: { [g.key]: repoNames[g.key] ?? {} }
                          })
                        : g.basename
                  const isRenamingGroup = renamingGroupKey === g.key
                  const groupDistro = g.sessions.find((s) => s.wslDistro)?.wslDistro
                  return (
                    <div className="session-group" key={g.key}>
                      {/* A div (not a button) so the nested "+" can be a real button —
                          buttons can't nest in valid HTML. Keyboard/aria handled manually. */}
                      <div
                        className="session-group-header"
                        role="button"
                        tabIndex={0}
                        aria-expanded={!isCollapsed}
                        onClick={() => !isRenamingGroup && toggleGroupCollapse(g.key)}
                        onKeyDown={(e) => {
                          if (isRenamingGroup) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggleGroupCollapse(g.key)
                          }
                        }}
                        title={g.path || t('sidebar.list.noFolder')}
                      >
                        <Chevron open={!isCollapsed} />
                        {isRenamingGroup ? (
                          <input
                            className="session-rename-input session-group-rename-input"
                            autoFocus
                            value={groupRenameDraft}
                            placeholder={g.basename}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setGroupRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitGroupRename(g)
                              else if (e.key === 'Escape') setRenamingGroupKey(null)
                            }}
                            onBlur={() => commitGroupRename(g)}
                          />
                        ) : (
                          <span
                            className="session-group-name"
                            onDoubleClick={(e) => {
                              if (!canRename) return
                              e.stopPropagation()
                              startGroupRename(g)
                            }}
                          >
                            {displayName}
                          </span>
                        )}
                        {/* A group of chats inside a WSL distro says which one. */}
                        {!isRenamingGroup && groupDistro && <span className="chip">{groupDistro}</span>}
                        <span className="session-group-spacer" />
                        {!isRenamingGroup && (
                          <>
                            {isCollapsed && <span className="session-group-count">{g.sessions.length}</span>}
                            <span className="session-group-actions">
                              {canRename && (
                                <button
                                  className="sidebar-icon-btn"
                                  onClick={(e) => { e.stopPropagation(); startGroupRename(g) }}
                                  title={t('sidebar.list.renameProjectTitle')}
                                  aria-label={t('sidebar.list.renameProjectLabel', { name: displayName })}
                                >
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M12 20h9" />
                                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                  </svg>
                                </button>
                              )}
                              <button
                                className="sidebar-icon-btn"
                                onClick={(e) => { e.stopPropagation(); onNewSession(g.path) }}
                                title={t('sidebar.list.newTerminalIn', { name: displayName })}
                                aria-label={t('sidebar.list.newTerminalIn', { name: displayName })}
                              >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                  <line x1="12" y1="5" x2="12" y2="19" />
                                  <line x1="5" y1="12" x2="19" y2="12" />
                                </svg>
                              </button>
                            </span>
                          </>
                        )}
                      </div>
                      {!isCollapsed && (
                        <div className="session-group-rows">
                          <div role="listbox" aria-label={displayName}>
                            {visibleRows.map((s) => renderSessionRow(s))}
                          </div>
                          {remaining > 0 && (
                            <button
                              className="session-group-more"
                              onClick={() => setExpandedGroups((prev) => new Set(prev).add(g.key))}
                            >
                              {t('sidebar.list.showMore', { n: remaining })}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
            <button className="btn-ghost sidebar-explore" onClick={onExploreProjects}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              {t('sidebar.list.explore')}
            </button>
          </>
        ) : (
          <>
            <div className="sidebar-folder-row">
              <span className="sidebar-folder-name">{projectPath ? projectPath.split(/[\\/]/).pop() : t('sidebar.list.noFolder')}</span>
              <button className="icon-btn" onClick={handleOpenFolder} title={t('sidebar.files.openFolder')} aria-label={t('sidebar.files.openFolder')}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                </svg>
              </button>
            </div>
            {projectPath ? (
              <FileTree rootPath={projectPath} onOpenFile={onOpenFile} selectedPath={openFilePath} />
            ) : (
              <button className="btn-ghost sidebar-open-folder" onClick={handleOpenFolder}>
                {t('sidebar.files.openAFolder')}
              </button>
            )}
          </>
        )}
      </div>

      <div className="sidebar-resize-handle" onMouseDown={handleResizeMouseDown} />
    </div>
  )
}
