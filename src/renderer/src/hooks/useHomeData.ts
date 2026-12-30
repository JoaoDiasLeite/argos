import { WAIT_REASON_KEY, type WaitReason } from '../../../shared/wait-reason'
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { ApprovalRequest, GitFile, LiveSession, ProviderId, Session } from '../types'
import type { View } from '../components/NavRail'
import type {
  HomeAttention,
  HomeRunning,
  HomeRepo,
  HomeProject,
  HomeRecent,
  HomeEarlier,
  HomeStart,
  HomePlan,
  HomeStartChoice,
  HomeStartOptions
} from '../views/HomeView'
import type { useT } from '../i18n'
import type { useAccounts } from './useAccounts'
import type { useOpsQueues } from './useOpsQueues'
import { CLI_PROVIDERS } from '../lib/cli-providers'
import { sessionProvider } from '../lib/account-scope'
import { projectKey, canonicalProjectPath, buildPosixDistroMap, ProjectKeyContext } from '../lib/project-key'
import { projectDisplayName, projectDisplayNames, RepoName } from '../lib/project-name'
import { chatDisplayName } from '../lib/chat-name'

type Accounts = ReturnType<typeof useAccounts>
type Queues = ReturnType<typeof useOpsQueues>

// Same split as the sidebar's project-path subtitle (App.tsx already does this inline
// for s.projectPath elsewhere) — kept as a helper here since Home needs it in several places.
function basename(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

/**
 * What Home shows: the repos of the recent projects and their git status, the names they go
 * by, and the lists built from what App already tracks. The fetches run only while Home is
 * the view; the answers stay for the next visit.
 */
export function useHomeData({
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
}: {
  view: View
  t: ReturnType<typeof useT>
  tRef: MutableRefObject<ReturnType<typeof useT>>
  sessions: Session[]
  activeId: string
  approvalQueue: ApprovalRequest[]
  approvalSinceRef: Queues['approvalSinceRef']
  opsRunsToday: Queues['opsRunsToday']
  displayRunningIds: Set<string>
  attentionIds: Set<string>
  attentionReasons: ReadonlyMap<string, WaitReason>
  liveSessions: LiveSession[]
  defaultProvider: ProviderId
  accounts: Accounts['accounts']
  codexAccounts: Accounts['codexAccounts']
  geminiAccounts: Accounts['geminiAccounts']
  defaultAccountId: Accounts['defaultAccountId']
  codexDefaultAccountId: Accounts['codexDefaultAccountId']
  geminiDefaultAccountId: Accounts['geminiDefaultAccountId']
  accountUsage: Accounts['accountUsage']
  codexAccountUsage: Accounts['codexAccountUsage']
  geminiAccountUsage: Accounts['geminiAccountUsage']
  startTerminal: (opts: { prompt?: string; projectPath?: string; provider?: ProviderId; accountId?: string }) => string
}) {
  // ─── Home view data ────────────────────────────────────────────────────────
  // Everything below is either derived from state Argos already keeps (approvals,
  // running, plans, recent) or fetched only while Home is the visible view (repos'
  // git status) — Home is reachable from anywhere, so nothing here should poll when
  // nobody is looking at it.

  // Drive-letter → distro map, for resolving a session's projectPath to the same
  // projectKey the Sidebar groups by (see keyCtx there) — fetched once, not gated on
  // `view`, since it's cheap and the Sidebar is mounted the whole time anyway.
  const [homeWslDriveMap, setHomeWslDriveMap] = useState<Record<string, string>>({})
  useEffect(() => {
    window.electronAPI.wslDriveMap?.().then(setHomeWslDriveMap).catch(() => {})
  }, [])
  const homeKeyCtx = useMemo<ProjectKeyContext>(
    () => ({ driveMap: homeWslDriveMap, posixDistros: buildPosixDistroMap(sessions) }),
    [homeWslDriveMap, sessions]
  )

  // Custom project names (renames) — the same source the Sidebar reads, fetched only
  // while Home is visible so nothing here polls when nobody is looking at it.
  const [homeProjectNames, setHomeProjectNames] = useState<Record<string, string>>({})
  useEffect(() => {
    if (view !== 'home') return
    let cancelled = false
    window.electronAPI
      .ccProjectNames()
      .then((names) => {
        if (!cancelled) setHomeProjectNames(names)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [view])

  // One row per projectKey (not per raw path spelling — see project-key.ts), most
  // recently updated first, capped at 5 so the Home repo list stays a glance rather
  // than a second Projects view.
  const homeRepoEntries = useMemo(() => {
    const latest = new Map<string, { path: string; wslDistro?: string; updatedAt: number }>()
    for (const s of sessions) {
      if (!s.projectPath) continue
      const key = projectKey(s.projectPath, s.wslDistro, homeKeyCtx)
      const prev = latest.get(key)
      if (prev === undefined || s.updatedAt > prev.updatedAt) {
        latest.set(key, { path: s.projectPath, wslDistro: s.wslDistro, updatedAt: s.updatedAt })
      }
    }
    return [...latest.entries()]
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, 5)
      .map(([key, v]) => ({
        key,
        // The canonical spelling, not whichever raw path the latest session happened to
        // record: gitStatus needs one real filesystem location for the group, and for a
        // WSL folder the UNC form is the one a plain Windows process (this renderer's
        // main process) can actually stat — a bare POSIX path is not a place Windows can
        // look. An ordinary Windows path already round-trips through canonicalProjectPath
        // unchanged, so this is a no-op for the common case.
        path: canonicalProjectPath(v.path, v.wslDistro, homeKeyCtx),
        wslDistro: v.wslDistro,
        // Carried forward for homeRecentProjects' lastUsed, so that memo doesn't have to
        // re-scan `sessions` to recover what this one already computed.
        updatedAt: v.updatedAt
      }))
  }, [sessions, homeKeyCtx])

  // Repo names (git remote, else toplevel) for the folders in homeRepoEntries — fetched
  // once per key while Home is visible; the main process caches the underlying git
  // calls, so re-running this effect on a later homeRepoEntries change is not polling.
  // A folder that fails (not a repo, git missing, a WSL drive that's gone away) just
  // keeps resolving to its basename.
  const [homeRepoNames, setHomeRepoNames] = useState<Record<string, RepoName>>({})
  // What has already been asked lives in a ref, not in `homeRepoNames`: keying the skip
  // on the state would re-run this effect on the first answer, while the other folders
  // are still in flight and none of them are in the map — so each of them would be asked
  // again, once per answer that lands.
  const homeRepoAsked = useRef<Set<string>>(new Set())
  // An answer is kept even when the effect has re-run or Home was left before it came: it
  // is filed under its own key, which is marked asked and so is never asked again — dropping
  // it left that folder on its basename for the rest of the run.
  useEffect(() => {
    if (view !== 'home') return
    for (const entry of homeRepoEntries) {
      if (homeRepoAsked.current.has(entry.key)) continue
      homeRepoAsked.current.add(entry.key)
      const key = entry.key
      window.electronAPI
        .gitRepoName(entry.path)
        .then((repo) => setHomeRepoNames((prev) => ({ ...prev, [key]: repo })))
        .catch(() => homeRepoAsked.current.delete(key))
    }
  }, [view, homeRepoEntries])

  // The one name resolver Home uses everywhere a session's project shows
  // up outside the repo list itself — same precedence as the Sidebar (rename > repo name
  // > basename), so a folder renamed to "argos" reads as "argos" throughout the app.
  const resolveHomeProjectName = useCallback(
    (path: string, wslDistro?: string) => {
      const key = projectKey(path, wslDistro, homeKeyCtx)
      return projectDisplayName(key, path, { custom: homeProjectNames, repos: homeRepoNames })
    },
    [homeKeyCtx, homeProjectNames, homeRepoNames]
  )

  const homeAttention = useMemo<HomeAttention[]>(() => {
    const approvals: HomeAttention[] = approvalQueue.map((r) => {
      const session = sessions.find((s) => s.id === r.appSessionId)
      const input = r.input
      // Same reading ApprovalModal uses for its own body, so the two surfaces never
      // disagree about what a pending request is asking for.
      const target =
        r.tool === 'Bash'
          ? str(input.command)
          : input.file_path || input.path
            ? str(input.file_path ?? input.path)
            : str(input.target ?? input.prompt ?? input.permissions ?? '')
      return {
        id: r.approvalId,
        kind: 'approval',
        title: session ? chatDisplayName(session.name, t) : t('app.home.chatFallback'),
        detail: target,
        mono: r.tool === 'Bash',
        context: session?.projectPath
          ? resolveHomeProjectName(session.projectPath, session.wslDistro)
          : undefined,
        since: approvalSinceRef.current.get(r.approvalId),
        // What the button does: it opens the chat (or the ops workspace) holding the request.
        actionLabel: t('common.open')
      }
    })
    // A chat with a request in the queue is already there, with the command itself.
    const queued = new Set(approvalQueue.map((r) => r.appSessionId))
    const chats: HomeAttention[] = sessions.flatMap((s) => {
      const reason = queued.has(s.id) ? undefined : attentionReasons.get(s.id)
      if (!reason) return []
      return [
        {
          id: s.id,
          kind: 'chat',
          title: chatDisplayName(s.name, t),
          detail: t(WAIT_REASON_KEY[reason]),
          context: s.projectPath ? resolveHomeProjectName(s.projectPath, s.wslDistro) : undefined,
          actionLabel: t('common.open')
        }
      ]
    })
    return [...approvals, ...chats]
  }, [approvalQueue, attentionReasons, sessions, resolveHomeProjectName, t])

  const homeRunning = useMemo<HomeRunning[]>(() => {
    const chats: HomeRunning[] = sessions
      .filter((s) => displayRunningIds.has(s.id))
      .map((s) => ({
        kind: 'chat',
        id: s.id,
        name: chatDisplayName(s.name, t),
        detail: CLI_PROVIDERS.find((p) => p.id === sessionProvider(s))?.label,
        attention: attentionIds.has(s.id),
        waiting: attentionIds.has(s.id)
      }))
    // A chat already covers its own Claude Code session, so the matching CLI row (same
    // correspondence displayRunningIds uses above) would just be the same run twice.
    const linkedCcIds = new Set(
      sessions.flatMap((s) => [s.claudeSessionId, s.terminalSessionId]).filter((id): id is string => !!id)
    )
    const cli: HomeRunning[] = liveSessions
      .filter((l) => l.status === 'busy' && !linkedCcIds.has(l.sessionId))
      .map((l) => ({
        kind: 'cli',
        id: l.sessionId,
        name: l.name,
        detail: l.sourceLabel,
        startedAt: l.startedAt
      }))
    return [...chats, ...cli]
  }, [sessions, displayRunningIds, attentionIds, liveSessions, t])

  // gitStatus per homeRepoEntries, kept apart from name resolution below: this effect
  // should only re-run when the entries themselves change, not every time a repo name
  // or rename arrives, or it would restart every row's spinner mid-flight.
  const [homeRepoStatus, setHomeRepoStatus] = useState<
    Record<
      string,
      { branch?: string; fileCount: number; files?: GitFile[]; loading?: boolean; error?: string; noGit?: boolean }
    >
  >({})
  // Which folders, not the array: homeRepoEntries is rebuilt on every change to `sessions`
  // (the 12 s sync of running chats, an unread flag, a rename), and keying the effect on it
  // asked git for all five folders each time, some forty processes a round.
  const homeRepoSig = homeRepoEntries
    .map((e) => `${e.key}\n${e.path}`)
    .sort()
    .join('\n\n')
  const homeRepoEntriesRef = useRef(homeRepoEntries)
  homeRepoEntriesRef.current = homeRepoEntries
  // What chats do to their folders still has to show while Home stays open: a slow tick.
  const [homeRepoTick, setHomeRepoTick] = useState(0)
  useEffect(() => {
    if (view !== 'home') return
    const timer = setInterval(() => setHomeRepoTick((n) => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [view])
  useEffect(() => {
    if (view !== 'home') return
    let cancelled = false
    const entries = homeRepoEntriesRef.current
    // A row already answered keeps what it shows until the new answer lands.
    setHomeRepoStatus((prev) =>
      Object.fromEntries(entries.map((e) => [e.key, prev[e.key] ?? { fileCount: 0, loading: true }]))
    )
    // Each row settles on its own. One Promise.all resolved them all or none, so a single
    // slow gitStatus — a WSL path, a drive that has gone away — held every row in its
    // spinner, and the list looked broken rather than partly late.
    for (const entry of entries) {
      window.electronAPI
        .gitStatus(entry.path)
        .then((status) => {
          if (cancelled) return
          setHomeRepoStatus((prev) => ({
            ...prev,
            [entry.key]: {
              branch: status.branch,
              fileCount: status.files.length,
              files: status.files,
              noGit: !status.isRepo
            }
          }))
        })
        .catch(() => {
          if (cancelled) return
          setHomeRepoStatus((prev) => ({
            ...prev,
            [entry.key]: { fileCount: 0, error: tRef.current('app.home.statusError') }
          }))
        })
    }
    return () => {
      cancelled = true
    }
  }, [view, homeRepoSig, homeRepoTick])

  // Row names come from the same resolver as the rest of Home/Sidebar (rename > repo
  // name > basename), disambiguated by parent folder on collisions — replacing the local
  // labelFor() this used to have, which only knew about basenames.
  //
  // homeRepoEntries feeds two Home sections: `recentProjects` lists every one of them
  // (the left side's "Recent projects"), and `repos` only the folders known to have
  // uncommitted work or that failed to report status at all (the column's "Uncommitted
  // work"). A loading row can't be asserted to have changes yet, so it never lands in
  // `repos` until gitStatus settles.
  const [homeRepos, homeRecentProjects] = useMemo<[HomeRepo[], HomeProject[]]>(() => {
    const names = projectDisplayNames(homeRepoEntries, { custom: homeProjectNames, repos: homeRepoNames })
    const repos: HomeRepo[] = []
    const recentProjects: HomeProject[] = []
    for (const e of homeRepoEntries) {
      const status = homeRepoStatus[e.key]
      const name = names.get(e.key) ?? basename(e.path)
      if ((status?.fileCount ?? 0) > 0 || status?.error) {
        repos.push({
          key: e.key,
          name,
          branch: status?.branch,
          fileCount: status?.fileCount ?? 0,
          error: status?.error,
          path: e.path,
          files: status?.files
        })
      }
      recentProjects.push({
        key: e.key,
        name,
        branch: status?.branch,
        lastUsed: e.updatedAt,
        loading: status?.loading,
        wslDistro: e.wslDistro,
        noGit: status?.noGit
      })
    }
    recentProjects.sort((a, b) => b.lastUsed - a.lastUsed)
    return [repos, recentProjects]
  }, [homeRepoEntries, homeProjectNames, homeRepoNames, homeRepoStatus])

  const homeRecent = useMemo<HomeRecent[]>(
    () =>
      // Terminal chats, newest first; the preview is the last turn, written by the sync.
      sessions
        .filter((s) => s.hasTerminalActivity)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        // Home shows six and folds the rest under "Show N more".
        .slice(0, 12)
        .map((s) => ({
          id: s.id,
          name: chatDisplayName(s.name, t),
          projectName: s.projectPath ? resolveHomeProjectName(s.projectPath, s.wslDistro) : undefined,
          updatedAt: s.updatedAt,
          preview: s.preview ?? ''
        })),
    [sessions, resolveHomeProjectName]
  )

  const homeStart = useMemo<HomeStart>(() => {
    // The chips start from the ACTIVE session — its folder and account — before falling
    // back to the defaults, the same seed the quick launcher uses. Reading the most
    // recently updated session instead would label the box with a project nobody is in.
    const base = sessions.find((s) => s.id === activeId)
    const acctId = base?.accountId ?? defaultAccountId
    const accountName =
      defaultProvider === 'codex'
        ? codexAccounts.find((a) => a.id === codexDefaultAccountId)?.name
        : defaultProvider === 'gemini'
          ? geminiAccounts.find((a) => a.id === geminiDefaultAccountId)?.name
          : accounts.find((a) => a.id === acctId)?.name
    return {
      projectPath: base?.projectPath,
      projectName: base?.projectPath ? resolveHomeProjectName(base.projectPath, base.wslDistro) : undefined,
      provider: defaultProvider,
      accountId: acctId,
      accountName
    }
  }, [
    sessions,
    activeId,
    defaultProvider,
    codexAccounts,
    codexDefaultAccountId,
    geminiAccounts,
    geminiDefaultAccountId,
    accounts,
    defaultAccountId,
    resolveHomeProjectName
  ])

  // Projects the start box can offer: only ones already opened in this app (never a disk
  // scan), newest-session-first — the same recency HomeRecent uses.
  //
  // Deduped by projectKey, not by the raw path: the same folder is recorded under more
  // than one spelling, and a picker offering `claude-gui` and `Claude-GUI` as two choices
  // would be asking the user to pick between a folder and itself.
  const homeStartOptions = useMemo<HomeStartOptions>(() => {
    const seen = new Set<string>()
    const projects: { path: string; name: string }[] = []
    for (const s of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (!s.projectPath) continue
      const key = projectKey(s.projectPath, s.wslDistro, homeKeyCtx)
      if (seen.has(key)) continue
      seen.add(key)
      projects.push({ path: s.projectPath, name: resolveHomeProjectName(s.projectPath, s.wslDistro) })
    }
    // Every provider's accounts: the start box picks the CLI, and the pill keeps CLI and
    // account together — see HomeView's `pickProvider`.
    return {
      projects,
      accounts: [
        ...accounts.map((a) => ({ id: a.id, name: a.name, email: a.email, provider: 'claude' as const })),
        ...codexAccounts
          .filter((a) => a.loggedIn)
          .map((a) => ({ id: a.id, name: a.name, email: a.email, provider: 'codex' as const })),
        ...geminiAccounts
          .filter((a) => a.loggedIn)
          .map((a) => ({ id: a.id, name: a.name, email: a.email, provider: 'gemini' as const }))
      ]
    }
  }, [sessions, homeKeyCtx, resolveHomeProjectName, accounts, codexAccounts, geminiAccounts])

  // The header's subtitle: the account a Start would run on and how far into its plan
  // window it is, from the same usage the sidebar's plan badge reads. Null when that
  // account is not logged in, so Home can point at Settings instead.
  const homePlan = useMemo<HomePlan | null>(() => {
    if (defaultProvider === 'codex') {
      const a = codexAccounts.find((x) => x.id === codexDefaultAccountId)
      if (!a?.loggedIn) return null
      return { accountName: a.name, ...codexAccountUsage[a.id] }
    }
    if (defaultProvider === 'gemini') {
      const a = geminiAccounts.find((x) => x.id === geminiDefaultAccountId)
      return a?.loggedIn ? { accountName: a.name, ...geminiAccountUsage[a.id] } : null
    }
    const a = accounts.find((x) => x.id === homeStart.accountId)
    if (!a?.loggedIn) return null
    // accountUsage is the five-hour window by construction (see its memo).
    const usage = accountUsage[a.id]
    return usage ? { accountName: a.name, ...usage, windowMinutes: 300 } : { accountName: a.name }
  }, [
    defaultProvider,
    codexAccounts,
    codexDefaultAccountId,
    codexAccountUsage,
    geminiAccounts,
    geminiDefaultAccountId,
    geminiAccountUsage,
    accounts,
    accountUsage,
    homeStart.accountId
  ])

  const onHomePickFolder = useCallback(async () => {
    return window.electronAPI.openFolder()
  }, [])

  const onHomeStart = useCallback(
    (prompt: string, choice: HomeStartChoice) => {
      startTerminal({
        prompt,
        projectPath: choice.projectPath,
        provider: choice.provider,
        accountId: choice.accountId
      })
    },
    [startTerminal]
  )
  const homeEarlier = useMemo<HomeEarlier[]>(() => {
    const today = new Date().toDateString()
    const chats: HomeEarlier[] = sessions
      .filter((s) => s.hasTerminalActivity && !displayRunningIds.has(s.id) && new Date(s.updatedAt).toDateString() === today)
      .map((s) => ({
        kind: 'chat',
        id: s.id,
        name: chatDisplayName(s.name, t),
        projectName: s.projectPath ? resolveHomeProjectName(s.projectPath, s.wslDistro) : undefined,
        at: s.updatedAt
      }))
    const runs: HomeEarlier[] = opsRunsToday.map((r) => ({
      kind: 'intervention',
      runId: r.runId,
      hostId: r.scope?.kind === 'host' ? r.scope.hostId : undefined,
      hostName: r.hostNames.join(', '),
      runbook: r.runbook,
      headline: r.headline,
      ok: r.ok,
      aborted: r.aborted,
      at: new Date(r.endedAt ?? r.startedAt).getTime()
    }))
    return [...chats, ...runs].sort((a, b) => b.at - a.at).slice(0, 8)
  }, [sessions, displayRunningIds, opsRunsToday, resolveHomeProjectName, t])

  return {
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
  }
}
