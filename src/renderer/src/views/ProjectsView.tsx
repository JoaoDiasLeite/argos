import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLingering } from '../hooks/useLingering'
import {
  CcSessionTarget,
  CCProject,
  CCSessionMeta,
  RepoName,
  SearchHit,
  SearchSnippet,
  SourceProvider
} from '../types'
import { TagChips, useLabelColors } from '../components/SessionTags'
import { MoreIcon } from '../components/Menu'
import ProjectPermissionsSheet from '../components/ProjectPermissionsSheet'
import LabelManager from '../components/LabelManager'
import SessionPeek from '../components/SessionPeek'
import ProjectActions from '../components/ProjectActions'
import ArtifactRow from '../components/ArtifactRow'
import { tagsSatisfy } from '../lib/tags'
import {
  canonicalProjectPath,
  projectKey,
  buildPosixDistroMap,
  ProjectKeyContext
} from '../lib/project-key'
import { projectDisplayName } from '../lib/project-name'
import { shortModel } from '../lib/model-id'
import { filterArtifacts, projectArtifacts, ProjectArtifact } from '../lib/project-artifacts'
import { addressOf, EVERY_PROJECT, filterSessions, readFolders, sameSession } from '../lib/every-project'
import { groupByAge, groupItemsByAge, sortSessions, SORT_LABEL_KEYS, SortMode } from '../lib/session-groups'
import { plural, type MessageKey, type TFunction } from '../../../shared/i18n'
import { useLanguage, useT } from '../i18n'
import './views.css'
import './ProjectsView.css'
import Select from '../components/Select'

interface Props {
  onResume: (session: CCSessionMeta) => void
  /**
   * A conversation named from outside the app — a notification click arriving over
   * `argos://session`. Opening it means selecting its project and putting it in the
   * reading panel, not resuming it: a click that lands you in a running session is
   * a decision taken with the same gesture as the action.
   */
  target?: CcSessionTarget | null
  /**
   * A project named from the Home view, as the normalised key Home groups its repo
   * rows by. Carries an `at` stamp so asking for the same project twice — leave for
   * another one, come back, click the same row — still counts as a new request; the
   * key alone would compare equal and the second click would do nothing.
   */
  focus?: { key: string; at: number } | { path: string; at: number } | null
}

// Project list column resize — same shape as Sidebar.tsx's own resize handle
// (MIN_WIDTH/MAX_WIDTH/STORAGE_KEY, drag handlers, cleanup on unmount).
const LIST_MIN_WIDTH = 160
const LIST_MAX_WIDTH = 400
const LIST_DEFAULT_WIDTH = 250
/** Recent projects listed before "Show N more"; a filter or that row lifts the limit. */
const RECENT_LIMIT = 15
const LIST_WIDTH_STORAGE_KEY = 'projects.listWidth'

function hitToSession(h: SearchHit): CCSessionMeta {
  return {
    sessionId: h.sessionId,
    encodedDir: h.encodedDir,
    realPath: h.realPath,
    title: h.title,
    preview: h.snippet,
    messageCount: 0,
    model: h.model,
    createdAt: h.updatedAt,
    updatedAt: h.updatedAt,
    sourceId: h.sourceId,
    kind: h.kind,
    distro: h.distro,
    // A search hit carries no tags: the search pass doesn't read them, and this
    // shape only exists to hand a hit to the resume path.
    tags: [],
    // The snippet is the matched text, which is the whole point of showing it.
    previewRedundant: false,
    // Search covers active sessions only, so a hit is never an archived one.
    archived: false,
    artifacts: []
  }
}


/**
 * A hit with what surrounds it, and the kind of text it sits in.
 *
 * The kind is on the snippet because the two depths deliberately look at different
 * things: across projects a match can come from a command or a tool's output, and
 * saying so is what stops "found in this conversation" from implying someone said it.
 */
function Snippet({ snippet }: { snippet: SearchSnippet }) {
  const t = useT()
  const labelled = snippet.kind === 'tool_use' || snippet.kind === 'tool_result' || snippet.kind === 'system'
  return (
    <div className="help pv-snippet">
      {labelled && <span className="pv-snippet-kind">{t(SNIPPET_KIND[snippet.kind])}</span>}
      {snippet.before}
      <mark>{snippet.match}</mark>
      {snippet.after}
    </div>
  )
}

const SNIPPET_KIND: Record<string, MessageKey> = {
  tool_use: 'projects.snippet.toolUse',
  tool_result: 'projects.snippet.toolResult',
  system: 'projects.snippet.system'
}

function timeAgo(ts: number, t: TFunction, locale: string | undefined): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  const m = Math.floor(diff / 60000)
  if (m < 1) return t('projects.time.justNow')
  if (m < 60) return t('projects.time.minutesAgo', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('projects.time.hoursAgo', { n: h })
  const d = Math.floor(h / 24)
  if (d === 1) return t('projects.time.yesterday')
  if (d < 30) return t('projects.time.daysAgo', { n: d })
  return new Date(ts).toLocaleDateString(locale)
}

// ── Icons (24-unit viewBox, 2 px stroke, currentColor; SYSTEM-DESIGN.md §5) ──────────────

function Icon({ children, size = 14, filled = false }: { children: ReactNode; size?: number; filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}
const SearchIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </Icon>
)
const XIcon = () => (
  <Icon size={13}>
    <path d="M18 6L6 18M6 6l12 12" />
  </Icon>
)
const TagIcon = () => (
  <Icon>
    <path d="M20.59 13.41 13.42 20.6a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" />
    <path d="M7 7h.01" />
  </Icon>
)
const RefreshIcon = () => (
  <Icon size={15}>
    <path d="M23 4v6h-6" />
    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
  </Icon>
)
const StarIcon = ({ filled }: { filled: boolean }) => (
  <Icon size={13} filled={filled}>
    <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
  </Icon>
)
const SessionsIcon = () => (
  <Icon>
    <path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.4L3 21l2.1-5.7A8.4 8.4 0 1 1 21 11.5Z" />
  </Icon>
)
const ArtifactsIcon = () => (
  <Icon>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </Icon>
)
const FolderIcon = () => (
  <Icon size={24}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </Icon>
)

/**
 * The same folder can show up as several `CCProject` rows — different casing,
 * different WSL addressing (see project-key.ts). A group is one folder, holding
 * every spelling that reached the app as a member: the row shown to the user sums
 * their counts and acts on all of them where an action can sensibly mean "this
 * folder", and falls back to one representative member where it can't (see
 * `primaryMember` below).
 */
interface ProjectGroup {
  key: string
  members: CCProject[]
  sessionCount: number
  archivedCount: number
  lastActive: number
  // True if ANY member is archived/favorited — those preferences are stored per
  // member (`sourceId:encodedDir`), and a folder that reached the sidebar from two
  // addresses only needs one of them filed away to read as "archived" here.
  archived: boolean
  distros: string[]
}

function groupProjects(list: CCProject[], ctx: ProjectKeyContext): ProjectGroup[] {
  const map = new Map<string, ProjectGroup>()
  for (const p of list) {
    const key = projectKey(p.realPath, p.distro, ctx)
    let g = map.get(key)
    if (!g) {
      g = { key, members: [], sessionCount: 0, archivedCount: 0, lastActive: 0, archived: false, distros: [] }
      map.set(key, g)
    }
    g.members.push(p)
    g.sessionCount += p.sessionCount
    g.archivedCount += p.archivedCount
    g.lastActive = Math.max(g.lastActive, p.lastActive)
    g.archived = g.archived || p.archived
    if (p.kind === 'wsl' && p.distro && !g.distros.includes(p.distro)) g.distros.push(p.distro)
  }
  return Array.from(map.values())
}

/**
 * The member to act on when an action needs exactly one `CCProject` (rename target
 * aside, which acts on the whole group by key). Most-recently-active is the member
 * most likely to be the one the user means "the project" by right now.
 */
function primaryOfMembers(members: CCProject[]): CCProject {
  return members.reduce((best, m) => (m.lastActive > best.lastActive ? m : best), members[0])
}

function primaryMember(g: ProjectGroup): CCProject {
  return primaryOfMembers(g.members)
}

function groupFavoriteKeys(members: CCProject[]): string[] {
  return members.map((m) => `${m.sourceId}:${m.encodedDir}`)
}

/**
 * Codex email lookups, keyed the two ways a Codex `CCProject.sourceId` names an
 * account: `byId` for `'codex:<accountId>'`, `defaultEmail` for the bare `'codex'`
 * source (the default CODEX_HOME, i.e. whichever account is marked `isDefault`).
 * A Codex project's own `account` field is always empty — the main process would
 * need to spawn the CLI per account to fill it in — so this is built in the
 * renderer from `providerAccountsList('codex')`, which already has the answer.
 */
interface CodexAccountEmails {
  byId: Map<string, string>
  defaultEmail?: string
}

const NO_CODEX_ACCOUNTS: CodexAccountEmails = { byId: new Map() }

/** The source id of the default CODEX_HOME; a per-account home is `codex:<accountId>`. */
const CODEX_SOURCE_ID = 'codex'

/**
 * A source's account identity: two sources are "the same account" iff they report
 * the same (normalised) email — a local install and two WSL distros logged into the
 * same Claude account are one identity, even though they're three distinct
 * `sourceId`s. A source with no email can't be merged with anything, so it is its
 * own identity, keyed by its `sourceId`.
 *
 * Codex is the one provider whose `CCProject` never carries `account` itself (see
 * `CodexAccountEmails` above), so its identity is resolved from the passed-in map
 * instead — falling back to the raw `sourceId`, same as any other emailless source,
 * until that map has loaded.
 */
function identityOf(p: CCProject, codex: CodexAccountEmails): string {
  const email = p.account?.email?.trim().toLowerCase()
  if (email) return email
  if (p.sourceId === 'codex') return codex.defaultEmail ?? p.sourceId
  if (p.sourceId.startsWith('codex:')) {
    return codex.byId.get(p.sourceId.slice('codex:'.length)) ?? p.sourceId
  }
  return p.sourceId
}

/**
 * An account option offered by the filter above the project list — one per identity
 * (see `identityOf`) actually present among the loaded projects, never from a fixed
 * roster: a Gemini or other-provider account will show up here the day one exists,
 * with no code here needing to know its name in advance.
 */
interface AccountOption {
  identity: string
  label: string
  /** The account email, shown as a legend — only when it adds information the label
   *  doesn't already carry (an identity with no email has nothing more to show). */
  sub?: string
}

/**
 * Narrows a group down to the members that belong to the given account identity,
 * recomputing every count from just those members — a group's session total,
 * last-active date and WSL badges all have to describe what is actually about to be
 * listed under this filter, not the whole folder. `archived` is the one field left
 * alone: filing away is a preference about the folder itself, not about one
 * account's view of it, so a group archived under a member the filter currently
 * hides must still read as archived rather than silently reappearing as active.
 *
 * Returns null when no member of the group matches — the caller drops the group
 * entirely rather than show an empty row.
 */
function scopeGroup(g: ProjectGroup, identity: string, codex: CodexAccountEmails): ProjectGroup | null {
  if (identity === 'all') return g
  const members = g.members.filter((m) => identityOf(m, codex) === identity)
  if (!members.length) return null
  return {
    key: g.key,
    members,
    sessionCount: members.reduce((n, m) => n + m.sessionCount, 0),
    archivedCount: members.reduce((n, m) => n + m.archivedCount, 0),
    lastActive: members.reduce((n, m) => Math.max(n, m.lastActive), 0),
    archived: g.archived,
    distros: Array.from(
      new Set(members.filter((m) => m.kind === 'wsl' && m.distro).map((m) => m.distro as string))
    )
  }
}

function scopeGroups(
  list: CCProject[],
  identity: string,
  codex: CodexAccountEmails,
  ctx: ProjectKeyContext
): ProjectGroup[] {
  return groupProjects(list, ctx)
    .map((g) => scopeGroup(g, identity, codex))
    .filter((g): g is ProjectGroup => g !== null)
}

export default function ProjectsView({ onResume, target, focus }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  // Only Claude Code transcripts can be resumed: `claude --resume` is handed the session
  // id verbatim, and a Codex uuid means nothing to it. The main process already refuses
  // to rename, archive, move or delete one; this is the reading side of the same rule.
  // Opening the peek instead is not a consolation prize — reading is what is actually
  // available, and doing nothing on a double-click would just look broken.
  const canResume = (s: CCSessionMeta): boolean => s.provider !== 'codex'
  const resumeOrPeek = (s: CCSessionMeta): void => {
    if (canResume(s)) onResume(s)
    else setPeeked(s)
  }
  const [projects, setProjects] = useState<CCProject[]>([])
  // Drive-letter → distro map, so `X:\home\me\proj` and
  // `\wsl.localhost\Ubuntu\home\me\proj` group as the one folder they are — the same
  // context the Sidebar and Home already build (see project-key.ts). Without it a
  // mapped WSL drive shows up as a second project next to the UNC spelling of itself.
  const [wslDriveMap, setWslDriveMap] = useState<Record<string, string>>({})
  useEffect(() => {
    window.electronAPI.wslDriveMap?.().then(setWslDriveMap).catch(() => {})
  }, [])
  const keyCtx = useMemo<ProjectKeyContext>(
    () => ({
      driveMap: wslDriveMap,
      posixDistros: buildPosixDistroMap(
        projects.map((p) => ({ projectPath: p.realPath, wslDistro: p.distro }))
      )
    }),
    [wslDriveMap, projects]
  )
  // The same context for the callbacks that run outside a render's closure (`load`,
  // the deep-link effects, the repo-name fetch): they must key by what the list is
  // grouped by now, not by whatever the map held when the callback was created.
  const keyCtxRef = useRef(keyCtx)
  keyCtxRef.current = keyCtx
  // The project list column's width. An invalid or out-of-range stored value falls
  // back to the default rather than applying a bogus width — see Sidebar.tsx.
  const [listWidth, setListWidth] = useState<number>(() => {
    const stored = localStorage.getItem(LIST_WIDTH_STORAGE_KEY)
    if (stored) {
      const parsed = parseInt(stored, 10)
      if (!isNaN(parsed)) return Math.min(LIST_MAX_WIDTH, Math.max(LIST_MIN_WIDTH, parsed))
    }
    return LIST_DEFAULT_WIDTH
  })
  const listDraggingRef = useRef(false)
  const listStartXRef = useRef(0)
  const listStartWidthRef = useRef(0)

  const handleListResizeMouseMove = useCallback((e: MouseEvent) => {
    if (!listDraggingRef.current) return
    const delta = e.clientX - listStartXRef.current
    const next = Math.min(LIST_MAX_WIDTH, Math.max(LIST_MIN_WIDTH, listStartWidthRef.current + delta))
    setListWidth(next)
  }, [])

  const handleListResizeMouseUp = useCallback(() => {
    if (!listDraggingRef.current) return
    listDraggingRef.current = false
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
    setListWidth((w) => {
      localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(w))
      return w
    })
    window.removeEventListener('mousemove', handleListResizeMouseMove)
    window.removeEventListener('mouseup', handleListResizeMouseUp)
  }, [handleListResizeMouseMove])

  const handleListResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    listDraggingRef.current = true
    listStartXRef.current = e.clientX
    listStartWidthRef.current = listWidth
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', handleListResizeMouseMove)
    window.addEventListener('mouseup', handleListResizeMouseUp)
  }, [listWidth, handleListResizeMouseMove, handleListResizeMouseUp])

  useEffect(() => {
    return () => {
      window.removeEventListener('mousemove', handleListResizeMouseMove)
      window.removeEventListener('mouseup', handleListResizeMouseUp)
    }
  }, [handleListResizeMouseMove, handleListResizeMouseUp])

  const [selected, setSelected] = useState<ProjectGroup | null>(null)
  const [sessions, setSessions] = useState<CCSessionMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingSessions, setLoadingSessions] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [filterTags, setFilterTags] = useState<string[]>([])
  const [filterMode, setFilterMode] = useState<'all' | 'any'>('any')
  const [showLabels, setShowLabels] = useState(false)
  /** The project whose Claude Code rules are open. */
  const [rulesFor, setRulesFor] = useState<CCProject | null>(null)
  // Remembered across visits: re-picking the ordering every time you open Projects is
  // the kind of small tax that makes a view feel unfinished.
  const [sort, setSort] = useState<SortMode>(
    () => (localStorage.getItem('projects.sort') as SortMode) || 'date'
  )
  const [projectFilter, setProjectFilter] = useState('')
  // Which account identity (see `identityOf`) the project column is scoped to —
  // persisted like `sort` above: it's the same kind of small per-visit tax to keep
  // re-picking it. 'all' is the initial state and needs no storage entry of its own.
  const [accountFilter, setAccountFilterState] = useState<string>(
    () => localStorage.getItem('projects.accountFilter') || 'all'
  )
  const setAccountFilter = (identity: string) => {
    setAccountFilterState(identity)
    localStorage.setItem('projects.accountFilter', identity)
  }
  const [favorites, setFavorites] = useState<string[]>([])
  // Rename precedence (custom name > repo name > basename) is shared with the
  // Sidebar via project-name.ts; `custom` is keyed by the same projectKey the
  // Sidebar renames under, so a rename made in either place shows in both.
  const [customNames, setCustomNames] = useState<Record<string, string>>({})
  // Filled in lazily, one gitRepoName call per VISIBLE group (see the effect below) —
  // a folder with no repo answer yet just shows its basename until it resolves.
  const [repoNames, setRepoNames] = useState<Record<string, RepoName>>({})
  const fetchedRepoKeys = useRef<Set<string>>(new Set())
  const [peeked, setPeeked] = useState<CCSessionMeta | null>(null)
  // The column slides shut: it keeps the last session for the closing frames.
  const { shown: peekShown, open: peekOpen } = useLingering(peeked)
  const [showArchived, setShowArchived] = useState(false)
  // Active/Archived for the *project* column — orthogonal to `showArchived` above,
  // which scopes the sessions inside whichever project is selected.
  const [showArchivedProjects, setShowArchivedProjects] = useState(false)
  const [showAllProjects, setShowAllProjects] = useState(false)
  // Which project's actions popover is open, and where its trigger sits. One at a
  // time, like the tag popover. The rect travels with it because the panel is
  // positioned `fixed` — see ProjectActions.
  const [projectMenu, setProjectMenu] = useState<{ key: string; top: number; left: number } | null>(
    null
  )
  // A conversation to put in the reading panel as soon as a listing containing it
  // arrives. Held by id rather than applied directly because switching the archived
  // toggle re-reads the list, and whichever read finishes last would otherwise win.
  const [pendingPeek, setPendingPeek] = useState<string | null>(null)
  // A project to re-select once the reloaded list contains it, keyed the same way —
  // a folder move changes `encodedDir`, the id this whole view addresses a project
  // by, so the selection has to follow it to the NEW key rather than the old one
  // `load()` is about to make stale. Same "apply once the listing arrives" shape as
  // `pendingPeek` above, for the same reason: `load()` is async.
  const [pendingSelect, setPendingSelect] = useState<{ sourceId: string; encodedDir: string } | null>(
    null
  )
  // Searching inside the selected project. A separate box from the one above, and a
  // narrower read: in here you are looking for a conversation you had, and matching
  // every file path the assistant touched buries it.
  const [projectQuery, setProjectQuery] = useState('')
  const [projectHits, setProjectHits] = useState<Map<string, SearchHit>>(new Map())
  const [projectSearching, setProjectSearching] = useState(false)
  // Sessions or the artifacts they made (the pane asked for; `pane` below is the one on
  // screen), and the artifact row last picked.
  const [paneChoice, setPaneChoice] = useState<'sessions' | 'artifacts'>('sessions')
  const [artifactId, setArtifactId] = useState<string | null>(null)
  // Empty while a listing is in flight: `sessions` still holds the previous project's.
  const artifacts = useMemo(
    () => (loadingSessions ? [] : projectArtifacts(sessions)),
    [sessions, loadingSessions]
  )
  // No artifacts, no pane: losing the last one falls back to the sessions.
  // Every project at once is the exception: its two panes are entries of their own, which
  // stay where they are when one is empty.
  const inEvery = selected?.key === EVERY_PROJECT
  const pane = paneChoice === 'artifacts' && (inEvery || artifacts.length > 0) ? 'artifacts' : 'sessions'
  // Every project is being read, and `sessions` holds what was found so far.
  const [readingMore, setReadingMore] = useState(false)
  // Known only once every project was read; the entry shows no number until then.
  const [everyArtifactCount, setEveryArtifactCount] = useState<number | null>(null)
  /**
   * Which listing request is the current one.
   *
   * Opening the view auto-selects the first project, and reading a large one takes
   * seconds — long enough for a notification click to arrive and pick a different
   * one. Without this the slow read lands last and replaces the conversation the
   * user was sent to with a list they never asked for.
   */
  const listingSeq = useRef(0)
  // Set when a deep link widens the account filter, for the filter's effect to leave the
  // listing to that link (see the effect on `accountFilter`).
  const deepLinkWidened = useRef(false)
  // Read inside `load`, which captured its closure at mount — by the time the
  // project list arrives, a deep link may have chosen for us.
  const targetRef = useRef(target)
  targetRef.current = target
  const { colorFor, vocabulary, reload: reloadLabels } = useLabelColors()

  // The names the user gave their accounts, by email. Argos stores these itself (see
  // accounts.ts and provider-accounts.ts) and the account switcher shows them — "Work",
  // "Personal". A transcript source cannot supply them: the default account has no
  // `account:*` source of its own, so deriving a label from the source alone left the
  // filter saying "ana.silva" for the account this app calls Work.
  const [accountNames, setAccountNames] = useState<Record<string, string>>({})
  // Filled in from the same fetch as `accountNames` below — see `CodexAccountEmails`
  // and `identityOf`. Starts empty, so until this lands every Codex project's
  // identity is just its `sourceId`, same as before this feature existed.
  const [codexAccounts, setCodexAccounts] = useState<CodexAccountEmails>(NO_CODEX_ACCOUNTS)
  // The name of the Codex account behind each Codex source id, taken straight from the
  // stored account rather than by way of its email. A Codex account record holds only
  // { id, name, configDir } — the email comes from a live `codex login status` spawn,
  // so an identity resolved through the email reads "Codex" whenever that spawn is slow,
  // fails, or the CLI is signed out. The name is on disk and always there.
  const [codexSourceNames, setCodexSourceNames] = useState<Record<string, string>>({})
  useEffect(() => {
    let cancelled = false
    const collect = async () => {
      const out: Record<string, string> = {}
      const add = (list: { name: string; email?: string }[]) => {
        for (const a of list) {
          const email = a.email?.trim().toLowerCase()
          // First writer wins: Claude is read before the other providers, and an email
          // shared across providers is one identity here either way.
          if (email && a.name && !out[email]) out[email] = a.name
        }
      }
      const claude = await window.electronAPI.accountsList().catch(() => null)
      if (claude) add(claude.accounts)
      let codex: CodexAccountEmails = NO_CODEX_ACCOUNTS
      let codexNames: Record<string, string> = {}
      for (const provider of ['codex', 'gemini'] as const) {
        const res = await window.electronAPI.providerAccountsList(provider).catch(() => null)
        if (!res) continue
        add(res.accounts)
        if (provider === 'codex') {
          const byId = new Map<string, string>()
          let defaultEmail: string | undefined
          for (const a of res.accounts) {
            const email = a.email?.trim().toLowerCase()
            if (!email) continue
            byId.set(a.id, email)
            if (a.isDefault) defaultEmail = email
          }
          codex = { byId, defaultEmail }
          const names: Record<string, string> = {}
          for (const a of res.accounts) {
            if (!a.name) continue
            // `codex` is the default CODEX_HOME; a non-default account keeps its own.
            names[a.isDefault ? CODEX_SOURCE_ID : `${CODEX_SOURCE_ID}:${a.id}`] = a.name
          }
          codexNames = names
        }
      }
      if (!cancelled) {
        setAccountNames(out)
        setCodexAccounts(codex)
        setCodexSourceNames(codexNames)
      }
    }
    collect()
    return () => {
      cancelled = true
    }
  }, [])

  // `codexAccounts` arrives async, well after the account filter may already be set
  // to a Codex project's raw `sourceId` (either persisted from a previous visit, or
  // picked by the user before this fetch resolved). The moment the map lands,
  // `identityOf` starts resolving that same project to an email instead — and
  // `effectiveAccountFilter` below would then silently widen to "All" because the
  // old sourceId-shaped value stopped matching any option. Migrate the filter
  // forward to the newly-resolved identity instead, so the selection still means
  // the same account rather than quietly reverting.
  useEffect(() => {
    const match = projects.find(
      (p) => p.sourceId === accountFilter && identityOf(p, codexAccounts) !== accountFilter
    )
    if (match) setAccountFilter(identityOf(match, codexAccounts))
  }, [codexAccounts, projects])

  // The options the filter offers: one per account identity actually present (see
  // `identityOf`), not one per source — a folder reached from Local and two WSL
  // distros under the same login is one account, not three. Grouped by identity
  // first so a label can be picked from whichever `account:*` source names it,
  // wherever in the list that source happens to appear.
  const accountOptions = useMemo<AccountOption[]>(() => {
    const byIdentity = new Map<string, CCProject[]>()
    for (const p of projects) {
      const id = identityOf(p, codexAccounts)
      const members = byIdentity.get(id)
      if (members) members.push(p)
      else byIdentity.set(id, [p])
    }
    const options: AccountOption[] = []
    for (const [identity, members] of byIdentity) {
      const email = members.find((m) => m.account?.email)?.account?.email
      // Prefer the label an `account:*` source gives this identity — the name the
      // user themselves picked for the account — over a WSL/local source's own
      // label, which just names the machine. If more than one `account:*` source
      // somehow disagrees on the label for one identity, pick deterministically by
      // `sourceId` so the option's wording never flickers between renders.
      const named = members
        .filter((m) => m.sourceId.startsWith('account:') && m.sourceLabel)
        .sort((a, b) => a.sourceId.localeCompare(b.sourceId))
      // The account's own name first — it is what the switcher shows and what the user
      // typed. Then a source that names the account, then the email, then the source.
      const label =
        (email ? accountNames[email] : undefined) ||
        codexSourceNames[identity] ||
        named[0]?.sourceLabel ||
        (email ? email.split('@')[0] : members[0].sourceLabel)
      options.push({ identity, label, sub: email && email !== label ? email : undefined })
    }
    return options.sort((a, b) => a.label.localeCompare(b.label))
  }, [projects, accountNames, codexAccounts, codexSourceNames])
  // A filter persisted from a previous run can name an identity that no longer
  // exists (an account removed, a distro unregistered) — fall back to 'all' rather
  // than scope every group down to zero members.
  const effectiveAccountFilter =
    accountFilter === 'all' || accountOptions.some((o) => o.identity === accountFilter)
      ? accountFilter
      : 'all'
  // `CCSessionMeta` (unlike `CCProject`) carries only `sourceId`, not the account
  // object identity is derived from — so a session's identity has to be looked up
  // via the source it came from, resolved once per `projects` list.
  const identityBySource = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of projects) map.set(p.sourceId, identityOf(p, codexAccounts))
    return map
  }, [projects, codexAccounts])
  const labelByIdentity = useMemo(
    () => new Map(accountOptions.map((o) => [o.identity, o.label])),
    [accountOptions]
  )
  // The provider(s) seen under each identity, used only to disambiguate the BADGE
  // (see `badgeLabelByIdentity`) — the select doesn't need it, since its option
  // already shows the email alongside the name.
  const providersByIdentity = useMemo(() => {
    const map = new Map<string, Set<SourceProvider>>()
    for (const p of projects) {
      const id = identityOf(p, codexAccounts)
      let set = map.get(id)
      if (!set) {
        set = new Set()
        map.set(id, set)
      }
      set.add(p.provider ?? 'claude')
    }
    return map
  }, [projects, codexAccounts])
  const PROVIDER_NAME: Record<SourceProvider, string> = { claude: 'Claude', codex: 'Codex' }
  // A badge shows only the account name (no email, unlike the select), so two
  // DIFFERENT accounts named the same thing ("Work" on both Claude and Codex) would
  // otherwise be indistinguishable there. Append the owning provider only to the
  // identities actually colliding on label — and only if that still tells them
  // apart; if two colliding identities also share a provider, leave the plain label
  // rather than invent a third disambiguator (see the module docstring rules).
  const badgeLabelByIdentity = useMemo(() => {
    const byLabel = new Map<string, AccountOption[]>()
    for (const o of accountOptions) {
      const list = byLabel.get(o.label)
      if (list) list.push(o)
      else byLabel.set(o.label, [o])
    }
    const map = new Map<string, string>()
    for (const [label, opts] of byLabel) {
      if (opts.length === 1) {
        map.set(opts[0].identity, label)
        continue
      }
      const candidates = opts.map((o) => {
        const providers = Array.from(providersByIdentity.get(o.identity) ?? [])
        const provider = providers.sort()[0]
        return { identity: o.identity, text: provider ? `${label} · ${PROVIDER_NAME[provider]}` : label }
      })
      const counts = new Map<string, number>()
      for (const c of candidates) counts.set(c.text, (counts.get(c.text) ?? 0) + 1)
      for (const c of candidates) {
        map.set(c.identity, (counts.get(c.text) ?? 0) > 1 ? label : c.text)
      }
    }
    return map
  }, [accountOptions, providersByIdentity])
  const sessionIdentity = (s: CCSessionMeta): string => identityBySource.get(s.sourceId) ?? s.sourceId
  const sessionAccountLabel = (s: CCSessionMeta): string => {
    const identity = sessionIdentity(s)
    return badgeLabelByIdentity.get(identity) ?? labelByIdentity.get(identity) ?? identity
  }

  // One row per real folder, not per spelling — see `groupProjects`. Grouped from
  // every project regardless of the account filter: favorites and ProjectActions (see
  // `fullMembersByKey` below) act on the whole folder, not on whichever slice of it
  // the filter currently shows.
  const allGroups = useMemo(() => groupProjects(projects, keyCtx), [projects, keyCtx])
  // The list actually rendered — each group narrowed to the current account filter
  // (see `scopeGroup`), and dropped entirely once nothing in it matches.
  const projectGroups = useMemo(
    () =>
      allGroups
        .map((g) => scopeGroup(g, effectiveAccountFilter, codexAccounts))
        .filter((g): g is ProjectGroup => g !== null),
    [allGroups, effectiveAccountFilter, codexAccounts]
  )
  // Every member of a group, ignoring the account filter. Used ONLY where a whole-folder
  // reading is the right one; the destructive actions deliberately do not use it.
  const fullMembersByKey = useMemo(
    () => new Map(allGroups.map((g) => [g.key, g.members])),
    [allGroups]
  )
  const membersOf = (g: ProjectGroup): CCProject[] => fullMembersByKey.get(g.key) ?? g.members
  // Name precedence (custom > repo > basename) and nothing more: no parent-folder prefix
  // on homonyms. `Ubuntu/jdl` and `X:/infra-automations` read as noise here, and the row
  // already carries a distro badge and a path tooltip that tell homonyms apart.
  const displayNames = useMemo(
    () =>
      new Map(
        projectGroups.map((g) => {
          const p = primaryMember(g)
          const path = canonicalProjectPath(p.realPath, p.distro, keyCtx)
          return [g.key, projectDisplayName(g.key, path, { custom: customNames, repos: repoNames })]
        })
      ),
    [projectGroups, customNames, repoNames, keyCtx]
  )
  const nameOf = (g: ProjectGroup): string => displayNames.get(g.key) ?? primaryMember(g).name

  const hasArchivedProjects = projectGroups.some((g) => g.archived)
  // `hasArchivedProjects &&` is what stops the column stranding itself: unarchive the
  // last archived project while looking at them and the toggle disappears, leaving a
  // scope nothing can ever match.
  const archivedScope = hasArchivedProjects && showArchivedProjects
  // The projects on the list, under its account and archived filters, as if they were one.
  // The text filter and "Show N more" only decide which rows are drawn, so they don't count.
  const everyProject = useMemo<ProjectGroup>(() => {
    const listed = projectGroups.filter((g) => g.archived === archivedScope)
    return {
      key: EVERY_PROJECT,
      members: listed.flatMap((g) => g.members),
      sessionCount: listed.reduce((n, g) => n + g.sessionCount, 0),
      archivedCount: listed.reduce((n, g) => n + g.archivedCount, 0),
      lastActive: 0,
      archived: archivedScope,
      distros: []
    }
  }, [projectGroups, archivedScope])
  const everyMembersKey = everyProject.members.map(addressOf).join('|')
  const projectNames = useMemo(
    () =>
      new Map(
        projectGroups.flatMap((g) =>
          g.members.map((m) => [addressOf(m), displayNames.get(g.key) ?? m.name] as const)
        )
      ),
    [projectGroups, displayNames]
  )
  const projectOf = (s: CCSessionMeta): string => projectNames.get(addressOf(s)) ?? ''

  const load = async () => {
    setLoading(true)
    let list: Awaited<ReturnType<typeof window.electronAPI.ccListProjects>>
    try {
      list = await window.electronAPI.ccListProjects()
    } catch {
      setLoading(false)
      return
    }
    setProjects(list)
    setLoading(false)
    // Opening on the first project is a default, not a decision — and a deep link is
    // a decision, so it wins even when it arrived while this listing was in flight.
    // Grouped fresh from `list` rather than read off the `projectGroups` memo: that
    // memo reflects the *previous* render's `projects` state until this update lands.
    // Scoped by the current filter too — auto-selecting a project the filter would
    // immediately hide defeats the point of picking one. Normalised against THIS
    // fresh list rather than trusting `accountOptions` (computed off the `projects`
    // state, which is still one render behind): a filter persisted from a previous
    // run that named a since-removed identity must fall back to 'all' here too, or
    // this would silently pick nothing at all.
    const knownIdentities = new Set(list.map((p) => identityOf(p, codexAccounts)))
    const effectiveFilter =
      accountFilter === 'all' || knownIdentities.has(accountFilter) ? accountFilter : 'all'
    const firstGroup = scopeGroups(list, effectiveFilter, codexAccounts, keyCtxRef.current)[0]
    if (firstGroup && !selected && !targetRef.current) selectProject(firstGroup)
  }

  useEffect(() => {
    load()
    window.electronAPI.ccFavorites().then(setFavorites)
    window.electronAPI.ccProjectNames().then(setCustomNames).catch(() => {})
  }, [])

  // A project just archived (or unarchived past the other scope) drops out of the
  // visible list on the next `load()`. Leaving the reading panel pointed at a row
  // nobody can see is worse than clearing it — the sessions pane falls back to its
  // "select a project" empty state.
  useEffect(() => {
    if (!selected || inEvery) return
    const stillListed = projectGroups.find((g) => g.key === selected.key)
    if (!stillListed || stillListed.archived !== showArchivedProjects) {
      setSelected(null)
      setSessions([])
      setPeeked(null)
    }
  }, [projectGroups, showArchivedProjects])

  // The filter above can narrow (or restore) which members belong to the selected
  // group without making it disappear outright — that case is the effect above's job.
  // Here, re-list so the sessions pane (and the header's own count) follow the new
  // scope instead of quietly continuing to show a stale, wider set of sessions.
  // Not when a deep link widened the filter itself: that link is reading the project it
  // points at, and a re-list started here would supersede its read (listingSeq) and drop it.
  useEffect(() => {
    if (deepLinkWidened.current) {
      deepLinkWidened.current = false
      return
    }
    if (!selected) return
    const match = projectGroups.find((g) => g.key === selected.key)
    if (match) selectProject(match)
  }, [accountFilter])

  // Every project follows what the list holds: another account, a project filed away.
  useEffect(() => {
    setEveryArtifactCount(null)
    if (inEvery) selectProject(everyProject)
  }, [everyMembersKey])

  // Debounced full-text search across all sources.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setResults([])
      setSearching(false)
      return
    }
    setSearching(true)
    // A slow earlier query must not overwrite the results of a later one.
    let cancelled = false
    const timer = setTimeout(async () => {
      let hits: Awaited<ReturnType<typeof window.electronAPI.ccSearch>> = []
      try {
        hits = await window.electronAPI.ccSearch(q)
      } catch {
        // A failed search reads as "no results" rather than a stuck spinner.
      }
      if (cancelled) return
      setResults(hits)
      setSearching(false)
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query])

  // Favorites, like archiving, are a preference about the folder — not about
  // whichever slice of its members the account filter currently shows — so both read
  // from `membersOf`, the FULL member list, rather than the (possibly scoped) `g`.
  const isGroupFavorite = (g: ProjectGroup) =>
    groupFavoriteKeys(membersOf(g)).some((k) => favorites.includes(k))

  const toggleFavorite = async (g: ProjectGroup) => {
    const next = !isGroupFavorite(g)
    // The pin is stored per member (`sourceId:encodedDir`), so pinning the group means
    // writing it for every member — done one at a time (not Promise.all) so each
    // write's returned list already includes the ones before it, and the state we end
    // on reflects all of them rather than whichever call happened to finish last.
    let result = favorites
    for (const m of membersOf(g)) {
      result = await window.electronAPI.ccSetFavorite(m.sourceId, m.encodedDir, next)
    }
    setFavorites(result)
  }

  // A group can be several spellings of one folder — list every member's sessions and
  // concatenate, then sort the merged list the way a single project's list always was.
  const listGroupSessions = (g: ProjectGroup, archived: boolean): Promise<CCSessionMeta[]> =>
    Promise.all(
      g.members.map((m) => window.electronAPI.ccListSessions(m.sourceId, m.encodedDir, archived))
    ).then((lists) => lists.flat().sort((a, b) => b.updatedAt - a.updatedAt))

  /** Every project's sessions. `onProgress` gets what was found so far, at most a few times
   *  a second: each call redraws the list. */
  const listEverySession = (
    g: ProjectGroup,
    seq: number,
    onProgress: (sessions: CCSessionMeta[]) => void = () => {}
  ): Promise<CCSessionMeta[]> => {
    let last = 0
    return readFolders(
      g.members,
      (m) => window.electronAPI.ccListSessions(m.sourceId, m.encodedDir, showArchived),
      (found) => {
        if (Date.now() - last < 250) return
        last = Date.now()
        onProgress(found)
      },
      () => seq === listingSeq.current
    )
  }

  const everyListed = (s: CCSessionMeta[]): void => {
    setSessions(s)
    setReadingMore(false)
    if (!showArchived) setEveryArtifactCount(projectArtifacts(s).length)
  }

  const selectProject = async (g: ProjectGroup) => {
    const seq = ++listingSeq.current
    setSelected(g)
    setLoadingSessions(true)
    setPeeked(null)
    if (g.key === EVERY_PROJECT) {
      setReadingMore(true)
      const all = await listEverySession(g, seq, (found) => {
        setSessions(found)
        setLoadingSessions(false)
      })
      if (seq !== listingSeq.current) return
      everyListed(all)
      setLoadingSessions(false)
      reloadLabels()
      return
    }
    let s: CCSessionMeta[]
    try {
      s = await listGroupSessions(g, showArchived)
    } catch {
      // Show an empty list rather than a spinner that never ends.
      s = []
    }
    if (seq !== listingSeq.current) return
    setSessions(s)
    setLoadingSessions(false)
    // Listing folds newly-seen tags into the registry, so the colours may have grown.
    reloadLabels()
  }

  const selectEvery = (which: 'sessions' | 'artifacts'): void => {
    setPaneChoice(which)
    setArtifactId(null)
    setPeeked(null)
    // The two entries are two looks at one reading.
    if (!inEvery) selectProject(everyProject)
  }

  const refreshSessions = async () => {
    if (!selected) return
    const seq = ++listingSeq.current
    const s = inEvery ? await listEverySession(selected, seq) : await listGroupSessions(selected, showArchived)
    if (seq !== listingSeq.current) return
    if (inEvery) everyListed(s)
    else setSessions(s)
    // This may have taken over from a first reading, which then never ends its spinner.
    setLoadingSessions(false)
    reloadLabels()
  }

  // Switching between active and archived re-reads: they are two directories, not a
  // flag to filter on.
  useEffect(() => {
    // Reading every project can take a while: the other scope's list must not stay up.
    if (selected && inEvery) selectProject(selected)
    else refreshSessions()
    setPeeked(null)
  }, [showArchived])

  // Open what a deep link named. The conversation can have been archived since the
  // notification fired, so both directories are tried before giving up — a click
  // that silently does nothing is worse than one that lands on the wrong list.
  useEffect(() => {
    if (!target) return
    let cancelled = false
    // Claimed before the first read: whatever listing is in flight is now stale.
    const seq = ++listingSeq.current
    ;(async () => {
      const list = projects.length ? projects : await window.electronAPI.ccListProjects()
      const proj = list.find(
        (p) =>
          p.encodedDir === target.encodedDir && (!target.sourceId || p.sourceId === target.sourceId)
      )
      if (!proj || cancelled) return
      const ctx = keyCtxRef.current
      const group = groupProjects(list, ctx).find(
        (g) => g.key === projectKey(proj.realPath, proj.distro, ctx)
      )
      if (!group || cancelled) return
      // A notification click is a decision, not a default — the account filter must
      // not be able to silently swallow it. Widen back to All when the filtered view
      // would otherwise hide every member of the project it points at.
      const scoped = scopeGroup(group, accountFilter, codexAccounts)
      if (!scoped && accountFilter !== 'all') {
        deepLinkWidened.current = true
        setAccountFilter('all')
      }
      const useGroup = scoped ?? group
      let found = await listGroupSessions(useGroup, false)
      let archived = false
      if (!found.some((s) => s.sessionId === target.sessionId)) {
        const inArchive = await listGroupSessions(useGroup, true)
        if (inArchive.some((s) => s.sessionId === target.sessionId)) {
          found = inArchive
          archived = true
        }
      }
      if (cancelled || seq !== listingSeq.current) return
      setSelected(useGroup)
      setSessions(found)
      setLoadingSessions(false)
      setShowArchived(archived)
      setPendingPeek(target.sessionId)
      reloadLabels()
    })()
    return () => {
      cancelled = true
    }
  }, [target])

  // Select the project Home pointed at. Matching is by projectKey, not by raw path:
  // the same folder reaches this list spelled differently depending on which source
  // recorded it, which is the whole reason that key exists.
  useEffect(() => {
    if (!focus) return
    let cancelled = false
    ;(async () => {
      const list = projects.length ? projects : await window.electronAPI.ccListProjects()
      if (cancelled) return
      // Home names the project by its key; Argos's card by a folder, keyed here by the list's own rules.
      const key = 'key' in focus ? focus.key : projectKey(focus.path, undefined, keyCtxRef.current)
      const group = groupProjects(list, keyCtxRef.current).find((g) => g.key === key)
      if (!group || cancelled) return
      // Same reasoning as the deep-link effect above: a click from Home must not be
      // hidden by a filter that happens to exclude every member of that project.
      const scoped = scopeGroup(group, accountFilter, codexAccounts)
      if (!scoped) setAccountFilter('all')
      selectProject(scoped ?? group)
    })()
    return () => {
      cancelled = true
    }
  }, [focus])

  // Another project opens on its sessions; `selectEvery` chose its own pane.
  useEffect(() => {
    if (!inEvery) setPaneChoice('sessions')
    setArtifactId(null)
  }, [selected?.key])

  // The in-project search. Debounced like the global one, and reset by moving to
  // another project or pane — a query typed for one means nothing in the next.
  useEffect(() => {
    setProjectQuery('')
    setProjectHits(new Map())
  }, [selected?.key, pane])

  useEffect(() => {
    const q = projectQuery.trim()
    // The artifacts pane filters what is already here, so it asks for nothing. Neither does
    // every project: the search at the top of the page is the one that reads them all.
    if (!selected || inEvery || pane !== 'sessions' || q.length < 2) {
      setProjectHits(new Map())
      setProjectSearching(false)
      return
    }
    setProjectSearching(true)
    let cancelled = false
    const timer = setTimeout(async () => {
      // One search per member, merged — a hit filed under a sibling spelling of this
      // same folder still has to surface here.
      const results = await Promise.all(
        selected.members.map((m) =>
          window.electronAPI
            .ccSearch(q, { sourceId: m.sourceId, encodedDir: m.encodedDir })
            .catch(() => [])
        )
      )
      if (cancelled) return
      setProjectHits(new Map(results.flat().map((h) => [h.sessionId, h])))
      setProjectSearching(false)
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [projectQuery, selected, pane])

  // Applied here rather than at the fetch site so it survives the re-read that
  // flipping the archived toggle triggers.
  useEffect(() => {
    if (!pendingPeek) return
    const match = sessions.find((s) => s.sessionId === pendingPeek)
    if (match) {
      setPeeked(match)
      setPendingPeek(null)
    }
  }, [sessions, pendingPeek])

  // Same shape, for a project that just moved: `load()` (called via `onChanged` right
  // before this fires) is async, so the match has to be looked up against the
  // reloaded `projects` this effect depends on, not the stale list from the moment
  // of the click. `selectProject` also pulls in that project's sessions, which a
  // bare `setSelected` would not.
  useEffect(() => {
    if (!pendingSelect) return
    const match = projects.find(
      (p) => p.sourceId === pendingSelect.sourceId && p.encodedDir === pendingSelect.encodedDir
    )
    if (!match) return
    // A move usually changes the moved member's projectKey (it is a genuinely
    // different real path now), so look its GROUP up fresh rather than assume it is
    // still the one `selected` pointed at.
    const group = projectGroups.find(
      (g) => g.key === projectKey(match.realPath, match.distro, keyCtx)
    )
    if (group) {
      selectProject(group)
      setPendingSelect(null)
    }
  }, [projects, projectGroups, pendingSelect])

  // The tag vocabulary offered here is the registry plus whatever is applied in this
  // project — a tag can exist on a conversation before the registry has caught up.
  const localVocab = Array.from(new Set([...vocabulary, ...sessions.flatMap((s) => s.tags)])).sort(
    (a, b) => a.localeCompare(b)
  )

  const searchingHere = pane === 'sessions' && projectQuery.trim().length >= (inEvery ? 1 : 2)
  const visibleSessions = sortSessions(
    (inEvery ? filterSessions(sessions, projectQuery, projectOf) : sessions).filter(
      (s) =>
        tagsSatisfy(s.tags, filterTags, filterMode) &&
        (inEvery || !searchingHere || projectHits.has(s.sessionId))
    ),
    sort
  )
  const groups = sort === 'date' ? groupByAge(visibleSessions, t) : [{ label: '', sessions: visibleSessions }]
  // A per-row account badge only earns its place when it disambiguates something —
  // if every visible session belongs to the same account, tagging each one is pure
  // noise. Same condition Sidebar.tsx applies to its own session badges (model/
  // account only render when a session diverges from what the rest of the list
  // already implies).
  const showSessionAccounts = new Set(visibleSessions.map(sessionIdentity)).size > 1

  const visibleArtifacts = pane === 'artifacts' ? filterArtifacts(artifacts, projectQuery, inEvery ? projectOf : undefined) : []
  // Several rows can share a session, and the column can close under the row: the look
  // needs both the artifact picked and its session on screen.
  const isPicked = (a: ProjectArtifact): boolean =>
    a.id === artifactId && sameSession(a.session, peeked)
  const pickArtifact = (a: ProjectArtifact): void => {
    setArtifactId(a.id)
    setPeeked(a.session)
  }
  const sessionTally =
    filterTags.length > 0 || searchingHere ? `${visibleSessions.length}/${sessions.length}` : sessions.length

  const changeSort = (mode: SortMode) => {
    setSort(mode)
    localStorage.setItem('projects.sort', mode)
  }

  const toggleFilter = (tag: string) =>
    setFilterTags((cur) => (cur.includes(tag) ? cur.filter((x) => x !== tag) : [...cur, tag]))

  // Pinned first, then the rest by recency. Sections are only worth labelling when
  // both exist — see the render.
  const matchesFilter = (g: ProjectGroup) => {
    const q = projectFilter.trim().toLowerCase()
    if (!q) return true
    return (
      nameOf(g).toLowerCase().includes(q) ||
      g.members.some((m) => m.realPath.toLowerCase().includes(q))
    )
  }
  const shown = projectGroups.filter((g) => matchesFilter(g) && g.archived === archivedScope)
  const pinned = shown.filter(isGroupFavorite)
  const rest = shown.filter((g) => !isGroupFavorite(g))
  // A long tail of old folders is folded behind "Show N more" — never the selected one,
  // and never while a filter is narrowing the list, which is the other way to reach them.
  const selectedRestIndex = selected ? rest.findIndex((g) => g.key === selected.key) : -1
  const restLimit =
    showAllProjects || projectFilter.trim()
      ? rest.length
      : Math.max(RECENT_LIMIT, selectedRestIndex + 1)
  const restShown = rest.slice(0, restLimit)
  const hiddenProjects = rest.length - restShown.length
  const listed = [...pinned, ...restShown]
  const projectSections = [
    ...(pinned.length ? [{ id: 'pinned', label: t('projects.list.pinned'), projects: pinned }] : []),
    ...(restShown.length ? [{ id: 'recent', label: t('projects.list.recent'), projects: restShown }] : [])
  ]

  // Ask git for a repo name — one call per group, not per member — but only for the
  // groups actually on screen right now: walking every WSL distro's git binary for
  // rows nobody is looking at would make Refresh (and the archived toggle) noticeably
  // slower for no visible gain. The list paints immediately with whatever name it
  // already has and quietly upgrades to the repo name once this resolves.
  const shownKey = listed.map((g) => g.key).join('|')
  useEffect(() => {
    const targets = listed.filter((g) => !fetchedRepoKeys.current.has(g.key))
    if (!targets.length) return
    for (const g of targets) fetchedRepoKeys.current.add(g.key)
    for (const g of targets) {
      const primary = primaryMember(g)
      const cwd = canonicalProjectPath(primary.realPath, primary.distro, keyCtxRef.current)
      window.electronAPI
        .gitRepoName(cwd)
        .then((repo) => setRepoNames((prev) => ({ ...prev, [g.key]: repo })))
        // A folder with no repo (or a git call that failed) just keeps showing its
        // basename — one miss here must never take the others down with it.
        .catch(() => {})
    }
  }, [shownKey])

  /**
   * Arrowing through the list moves the selection and the preview follows; Enter
   * resumes. A long list is walked, not clicked through, and the preview only earns
   * its place if reaching the next conversation costs one key.
   */
  const step = (delta: number) => {
    const clamp = (i: number, length: number): number => Math.max(0, Math.min(length - 1, i + delta))
    if (pane === 'artifacts') {
      const next = visibleArtifacts[clamp(visibleArtifacts.findIndex(isPicked), visibleArtifacts.length)]
      if (next) pickArtifact(next)
      return
    }
    const i = peeked ? visibleSessions.findIndex((s) => sameSession(s, peeked)) : -1
    const next = visibleSessions[clamp(i, visibleSessions.length)]
    if (next) setPeeked(next)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Never steal a key from a field, and never from the tag popover.
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return
      if (showLabels || projectMenu || query.trim().length >= 2) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        step(1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        step(-1)
      } else if (e.key === 'Enter' && peeked) {
        // Enter on a button or a link is that control's own. An artifact's title is the
        // exception: it is the row, so Enter there resumes like anywhere else in the list.
        const control = el?.closest('button, a')
        if (control && !control.classList.contains('pv-art-main')) return
        e.preventDefault()
        resumeOrPeek(peeked)
      } else if (e.key === 'Escape' && peeked) {
        setPeeked(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // The count beside each scope. The one on screen is what was just read; the other
  // comes from the project listing.
  const activeCount = selected ? (showArchived ? selected.sessionCount : sessions.length) : 0
  const archivedCount = selected ? (showArchived ? sessions.length : selected.archivedCount) : 0

  return (
    <div className="view pv">
      <div className="pv-head">
        <div className="pv-head-text">
          <h1>{t('projects.title')}</h1>
          <p className="pv-sub">{t('projects.subtitle')}</p>
        </div>
        <div className="pv-search pv-search-all">
          <span className="pv-search-icon">
            <SearchIcon />
          </span>
          <input
            className="text-input"
            placeholder={t('projects.search.all')}
            aria-label={t('projects.search.all')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
          />
          {query && (
            <button type="button" className="pv-search-clear" onClick={() => setQuery('')} aria-label={t('projects.search.clear')} title={t('projects.search.clear')}>
              <XIcon />
            </button>
          )}
        </div>
        <button type="button" className="btn-ghost" onClick={() => setShowLabels(true)}>
          <TagIcon />
          {t('projects.labels.button')}
        </button>
        <button type="button" className="btn-ghost pv-icon-btn" onClick={load} aria-label={t('projects.refresh')} title={t('projects.refresh')}>
          <RefreshIcon />
        </button>
      </div>

      {query.trim().length >= 2 ? (
        <div className="pv-results">
          <div className="pv-results-head">
            {searching ? t('projects.search.searching') : plural(t, 'projects.search.results', results.length, { query: query.trim() })}
          </div>
          {results.map((h) => (
            <div
              key={h.sourceId + h.sessionId}
              className="pv-hit"
              role="button"
              tabIndex={0}
              onClick={() => onResume(hitToSession(h))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onResume(hitToSession(h))
              }}
            >
              <div className="pv-hit-line">
                <span className="pv-hit-title">{h.title}</span>
                <span className="chip">{h.projectName}</span>
                {h.kind === 'wsl' && h.distro && <span className="chip">{h.distro}</span>}
                <span className="pv-hit-time">{timeAgo(h.updatedAt, t, locale)}</span>
              </div>
              {h.snippets[0] ? (
                <Snippet snippet={h.snippets[0]} />
              ) : (
                h.snippet && <div className="help pv-snippet">{h.snippet}</div>
              )}
              {(h.matchCount > 1 || h.account?.email) && (
                <div className="pv-hit-cap">
                  {[h.matchCount > 1 ? t('projects.search.matches', { n: h.matchCount }) : null, h.account?.email].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
          ))}
          {!searching && results.length === 0 && <p className="pv-nothing">{t('projects.search.none')}</p>}
        </div>
      ) : loading ? (
        <div className="view-loading">
          <div className="view-spinner" />
          <span className="view-loading-text">{t('projects.loading')}</span>
        </div>
      ) : projects.length === 0 ? (
        <div className="view-empty">
          <span className="pv-empty-icon">
            <FolderIcon />
          </span>
          <span className="view-empty-msg">{t('projects.empty')}</span>
        </div>
      ) : (
        <div className="pv-split">
          {/* The width and the drag handle belong to this wrapper, not to the scrolling
             column inside it: a handle positioned against a scroll container rides the
             content and is gone as soon as the list is scrolled. */}
          <div className="pv-list-wrap" style={{ width: listWidth }}>
            {/* Scrolling the column moves the row out from under a `fixed` panel, so the
                panel goes rather than drifting away from what it acts on. */}
            <div className="pv-list" onScroll={() => setProjectMenu(null)}>
              {/* Only earns its place once there is a choice to make. */}
              {accountOptions.length > 1 && (
                <Select
                  className="pv-field"
                  aria-label={t('projects.list.filterByAccount')}
                  value={effectiveAccountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                >
                  <option value="all">{t('projects.list.allAccounts')}</option>
                  {accountOptions.map((o) => (
                    <option key={o.identity} value={o.identity}>
                      {o.sub ? `${o.label} · ${o.sub}` : o.label}
                    </option>
                  ))}
                </Select>
              )}
              <input
                className="text-input pv-field"
                placeholder={t('projects.list.filter')}
                aria-label={t('projects.list.filter')}
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                spellCheck={false}
              />
              {/* Only once something is archived: a toggle for a state that cannot occur
                  is noise, and unarchiving the last one must not strand the column. */}
              {hasArchivedProjects && (
                <div className="seg-control pv-scope" role="group" aria-label={t('projects.list.which')}>
                  <button
                    type="button"
                    className={showArchivedProjects ? '' : 'on'}
                    aria-pressed={!showArchivedProjects}
                    onClick={() => setShowArchivedProjects(false)}
                  >
                    {t('projects.list.active')}
                  </button>
                  <button
                    type="button"
                    className={showArchivedProjects ? 'on' : ''}
                    aria-pressed={showArchivedProjects}
                    onClick={() => setShowArchivedProjects(true)}
                  >
                    {t('projects.list.archived')}
                  </button>
                </div>
              )}
              <div className="pv-every" role="group" aria-label={t('projects.every.label')}>
                {(['sessions', 'artifacts'] as const).map((which) => {
                  const on = inEvery && pane === which
                  const count = which === 'sessions' ? everyProject.sessionCount : everyArtifactCount
                  return (
                    <button
                      key={which}
                      type="button"
                      className={`pv-every-row ${on ? 'sel' : ''}`}
                      aria-current={on}
                      onClick={() => selectEvery(which)}
                    >
                      {which === 'sessions' ? <SessionsIcon /> : <ArtifactsIcon />}
                      <span className="pv-proj-name">
                        {t(which === 'sessions' ? 'projects.artifacts.sessionsTab' : 'projects.artifacts.tab')}
                      </span>
                      {count !== null && <span className="pv-every-count">{count}</span>}
                    </button>
                  )
                })}
              </div>
              {projectSections.map((section) => (
                <div key={section.id} className="pv-section">
                  {/* Only labelled when there is something to tell apart. */}
                  {projectSections.length > 1 && <div className="eyebrow pv-eyebrow">{section.label}</div>}
                  {section.projects.map((g) => {
                    const key = g.key
                    const fav = isGroupFavorite(g)
                    const name = nameOf(g)
                    // What the actions act on is what the row is showing. With an account
                    // filter on, `g.members` is that account's slice: deleting or moving the
                    // directories of an account the filter has hidden would be acting outside
                    // what the screen says is there.
                    const actionMembers = g.members
                    const primary = primaryOfMembers(actionMembers)
                    const claudeMembers = actionMembers.filter((m) => !m.provider || m.provider === 'claude')
                    const accountEmails = Array.from(
                      new Set(g.members.map((m) => m.account?.email).filter((e): e is string => !!e))
                    )
                    const total = g.sessionCount + g.archivedCount
                    // A bare 0 reads as a loading state; say what it means instead.
                    const count =
                      total === 0
                        ? t('projects.list.empty')
                        : g.archivedCount
                          ? t('projects.list.countArchived', { n: g.sessionCount, archived: g.archivedCount })
                          : String(g.sessionCount)
                    return (
                      <div
                        key={key}
                        className={`pv-proj ${selected?.key === g.key ? 'sel' : ''} ${projectMenu?.key === key ? 'menu-open' : ''}`}
                        role="button"
                        tabIndex={0}
                        /* The paths and the accounts live in the tooltip: a group can hold
                           more than one spelling, and homonyms still need telling apart. */
                        title={`${g.members.map((m) => m.realPath).join('\n')}${
                          accountEmails.length ? `\n${accountEmails.join(', ')}` : ''
                        }`}
                        onClick={() => selectProject(g)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            selectProject(g)
                          }
                        }}
                      >
                        <div className="pv-proj-line">
                          <span className="pv-proj-name">{name}</span>
                          {/* One chip per distro seen among the members, never repeated. */}
                          {g.distros.map((d) => (
                            <span key={d} className="chip">
                              {d}
                            </span>
                          ))}
                        </div>
                        <div className="pv-proj-cap">
                          {t('projects.list.caption', { count, time: timeAgo(g.lastActive, t, locale) })}
                        </div>
                        <div className="pv-proj-actions">
                          <button
                            type="button"
                            className={`pv-icon ${fav ? 'on' : ''}`}
                            title={fav ? t('projects.list.unpin') : t('projects.list.pin')}
                            aria-label={fav ? t('projects.list.unpinNamed', { name }) : t('projects.list.pinNamed', { name })}
                            aria-pressed={fav}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleFavorite(g)
                            }}
                          >
                            <StarIcon filled={fav} />
                          </button>
                          <button
                            type="button"
                            className="pv-icon"
                            title={t('projects.list.actions')}
                            aria-label={t('projects.list.actionsFor', { name })}
                            aria-haspopup="menu"
                            aria-expanded={projectMenu?.key === key}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (projectMenu?.key === key) {
                                setProjectMenu(null)
                                return
                              }
                              const r = e.currentTarget.getBoundingClientRect()
                              setProjectMenu({ key, top: r.bottom + 4, left: r.left })
                            }}
                          >
                            <MoreIcon />
                          </button>
                        </div>
                        {projectMenu?.key === key && (
                          <ProjectActions
                            project={primary}
                            siblings={actionMembers.map((m) => ({ sourceId: m.sourceId, encodedDir: m.encodedDir }))}
                            anchor={projectMenu}
                            onPermissions={claudeMembers.length ? () => setRulesFor(primaryOfMembers(claudeMembers)) : undefined}
                            onClose={() => setProjectMenu(null)}
                            onChanged={load}
                            onMoved={setPendingSelect}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
              {hiddenProjects > 0 && (
                <button type="button" className="pv-more" onClick={() => setShowAllProjects(true)}>
                  {t('projects.list.showMore', { n: hiddenProjects })}
                </button>
              )}
              {projectSections.length === 0 && <p className="pv-nothing">{t('projects.list.noMatch')}</p>}
            </div>
            {/* Not a keyboard control; aria-hidden, like Sidebar.tsx's own handle. */}
            <div className="pv-resize" onMouseDown={handleListResizeMouseDown} aria-hidden="true" />
          </div>

          <div className="pv-sessions">
            {!selected ? (
              <div className="view-empty">
                <span className="view-empty-msg">{t('projects.sessions.select')}</span>
              </div>
            ) : (
              <>
                <div className="pv-sess-head">
                  {artifacts.length > 0 && !inEvery ? (
                    <div className="seg-control pv-pane" role="group" aria-label={t('projects.artifacts.which')}>
                      <button
                        type="button"
                        className={pane === 'sessions' ? 'on' : ''}
                        aria-pressed={pane === 'sessions'}
                        onClick={() => setPaneChoice('sessions')}
                      >
                        {t('projects.artifacts.sessionsTab')} <em>{sessionTally}</em>
                      </button>
                      <button
                        type="button"
                        className={pane === 'artifacts' ? 'on' : ''}
                        aria-pressed={pane === 'artifacts'}
                        onClick={() => setPaneChoice('artifacts')}
                      >
                        {t('projects.artifacts.tab')} <em>{artifacts.length}</em>
                      </button>
                    </div>
                  ) : (
                    <span className="pv-count">
                      {inEvery && readingMore
                        ? t('projects.sessions.loading')
                        : loadingSessions
                        ? t('projects.sessions.title')
                        : pane === 'artifacts'
                          ? plural(t, 'projects.artifacts.count', artifacts.length)
                        : filterTags.length > 0 || searchingHere
                          ? t('projects.sessions.filteredCount', { shown: visibleSessions.length, total: sessions.length })
                          : plural(t, 'projects.sessions.count', sessions.length)}
                    </span>
                  )}
                  <div className="seg-control" role="group" aria-label={t('projects.sessions.which')}>
                    <button
                      type="button"
                      className={showArchived ? '' : 'on'}
                      aria-pressed={!showArchived}
                      onClick={() => setShowArchived(false)}
                    >
                      {t('projects.sessions.active')} <em>{activeCount}</em>
                    </button>
                    <button
                      type="button"
                      className={showArchived ? 'on' : ''}
                      aria-pressed={showArchived}
                      onClick={() => setShowArchived(true)}
                    >
                      {t('projects.sessions.archived')} <em>{archivedCount}</em>
                    </button>
                  </div>
                  <div className="pv-search pv-search-in">
                    <span className="pv-search-icon">
                      <SearchIcon />
                    </span>
                    <input
                      className="text-input"
                      placeholder={
                        pane === 'artifacts'
                          ? t('projects.artifacts.search')
                          : inEvery
                            ? t('projects.every.search')
                            : t('projects.sessions.searchIn', { name: nameOf(selected) })
                      }
                      aria-label={
                        pane === 'artifacts'
                          ? t('projects.artifacts.search')
                          : inEvery
                            ? t('projects.every.search')
                            : t('projects.sessions.searchIn', { name: nameOf(selected) })
                      }
                      value={projectQuery}
                      onChange={(e) => setProjectQuery(e.target.value)}
                      spellCheck={false}
                    />
                  </div>
                  <span className="pv-spacer" />
                  {/* Artifacts are always listed by date. */}
                  {pane === 'sessions' && (
                    <Select
                      className="pv-sort"
                      aria-label={t('projects.sessions.sort')}
                      value={sort}
                      onChange={(e) => changeSort(e.target.value as SortMode)}
                    >
                      {(Object.keys(SORT_LABEL_KEYS) as SortMode[]).map((m) => (
                        <option key={m} value={m}>
                          {t(SORT_LABEL_KEYS[m])}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                {pane === 'sessions' && localVocab.length > 0 && sessions.length > 0 && (
                  <div className="pv-tagbar">
                    <TagChips tags={localVocab} colorFor={colorFor} onClick={toggleFilter} active={filterTags} />
                    {filterTags.length > 1 && (
                      <div className="seg-control pv-match" role="group" aria-label={t('projects.sessions.matchMode')}>
                        <button
                          type="button"
                          className={filterMode === 'any' ? 'on' : ''}
                          onClick={() => setFilterMode('any')}
                          aria-pressed={filterMode === 'any'}
                        >
                          {t('projects.sessions.matchAny')}
                        </button>
                        <button
                          type="button"
                          className={filterMode === 'all' ? 'on' : ''}
                          onClick={() => setFilterMode('all')}
                          aria-pressed={filterMode === 'all'}
                        >
                          {t('projects.sessions.matchAll')}
                        </button>
                      </div>
                    )}
                    {filterTags.length > 0 && (
                      <button type="button" className="btn-text" onClick={() => setFilterTags([])}>
                        {t('projects.sessions.clear')}
                      </button>
                    )}
                  </div>
                )}
                <div className={`pv-sess-body ${inEvery ? 'pv-body-every' : ''}`}>
                  {loadingSessions ? (
                    <div className="view-loading">
                      <div className="view-spinner" />
                      <span className="view-loading-text">{t('projects.sessions.loading')}</span>
                    </div>
                  ) : pane === 'artifacts' ? (
                    visibleArtifacts.length === 0 ? (
                      !readingMore && (
                        <p className="pv-nothing">
                          {projectQuery.trim()
                            ? t('projects.artifacts.noMatch', { query: projectQuery.trim() })
                            : t('projects.every.noArtifacts')}
                        </p>
                      )
                    ) : (
                      groupItemsByAge(visibleArtifacts, t).map((group) => (
                        <div key={group.label} className="pv-group pv-arts">
                          <div className="divider-caption pv-divcap">
                            {group.label} · {group.items.length}
                          </div>
                          {group.items.map((a) => (
                            <ArtifactRow
                              key={a.id}
                              artifact={a}
                              project={inEvery ? projectOf(a.session) : undefined}
                              age={timeAgo(a.updatedAt, t, locale)}
                              selected={isPicked(a)}
                              onSelect={() => pickArtifact(a)}
                            />
                          ))}
                        </div>
                      ))
                    )
                  ) : sessions.length === 0 ? (
                    <p className="pv-nothing">
                      {inEvery
                        ? t(showArchived ? 'projects.every.noneArchived' : 'projects.every.none')
                        : t(showArchived ? 'projects.sessions.noneArchived' : 'projects.sessions.none')}
                    </p>
                  ) : visibleSessions.length === 0 ? (
                    <p className="pv-nothing">
                      {searchingHere
                        ? inEvery
                          ? t('projects.every.noMatch', { query: projectQuery.trim() })
                          : projectSearching
                          ? t('projects.search.searching')
                          : t('projects.sessions.noMatch', { query: projectQuery.trim() })
                        : t(filterMode === 'all' ? 'projects.sessions.noTagsAll' : 'projects.sessions.noTagsAny')}
                    </p>
                  ) : (
                    groups.map((group) => (
                      <div key={group.label} className="pv-group">
                        {/* Only the date ordering has bands worth naming. */}
                        {sort === 'date' && (
                          <div className="divider-caption pv-divcap">
                            {group.label} · {group.sessions.length}
                          </div>
                        )}
                        {group.sessions.map((s) => {
                          const hit = searchingHere ? projectHits.get(s.sessionId)?.snippets[0] : undefined
                          const model = shortModel(s.model)
                          return (
                            <div
                              key={`${addressOf(s)}/${s.sessionId}`}
                              data-session-row
                              className={`pv-sess ${sameSession(s, peeked) ? 'sel' : ''}`}
                              /* A click selects and shows; resuming is the column's button,
                                 Enter, or a double click. A decision taken with the same
                                 gesture as the action is not a decision. */
                              onClick={() => setPeeked(s)}
                              onDoubleClick={() => resumeOrPeek(s)}
                              role="button"
                              tabIndex={0}
                              aria-current={sameSession(s, peeked)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') resumeOrPeek(s)
                              }}
                            >
                              <div className="pv-sess-main">
                                <div className="pv-sess-line">
                                  {/* TODO(port): unread state per session (title bold when unread); CCSessionMeta carries none. */}
                                  <span className="pv-sess-title" title={s.title}>
                                    {s.title}
                                  </span>
                                  {inEvery && projectOf(s) && (
                                    <span className="chip pv-from" title={projectOf(s)}>
                                      {projectOf(s)}
                                    </span>
                                  )}
                                  {/* Only when the visible list mixes accounts. */}
                                  {showSessionAccounts && (
                                    <span className="chip pv-acct" title={sessionAccountLabel(s)}>
                                      {sessionAccountLabel(s)}
                                    </span>
                                  )}
                                  <TagChips tags={s.tags} colorFor={colorFor} className="pv-sess-tags" />
                                </div>
                                {hit && <Snippet snippet={hit} />}
                              </div>
                              {s.artifacts.length > 0 && (
                                <span className="pv-made">
                                  <ArtifactsIcon />
                                  {plural(t, 'projects.artifacts.count', s.artifacts.length)}
                                </span>
                              )}
                              {model && <span className="chip pv-model">{model}</span>}
                              <span className="pv-sess-msgs">{plural(t, 'projects.sessions.msgs', s.messageCount)}</span>
                              <span className="pv-sess-time">{timeAgo(s.updatedAt, t, locale)}</span>
                            </div>
                          )
                        })}
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>

          <div className={`slide-col ${peekOpen ? 'open' : ''}`}>
          {peekShown && (
            <SessionPeek
              session={peekShown}
              colorFor={colorFor}
              vocabulary={localVocab}
              onResume={() => onResume(peekShown)}
              resumable={canResume(peekShown)}
              projects={projects}
              onClose={() => setPeeked(null)}
              onChanged={() => {
                setPeeked(null)
                refreshSessions()
              }}
              onTagsSaved={(tags) => {
                setSessions((cur) => cur.map((x) => (sameSession(x, peekShown) ? { ...x, tags } : x)))
                setPeeked({ ...peekShown, tags })
                reloadLabels()
              }}
            />
          )}
          </div>
        </div>
      )}

      {rulesFor && <ProjectPermissionsSheet project={rulesFor} onClose={() => setRulesFor(null)} />}
      {showLabels && (
        <LabelManager
          onClose={() => setShowLabels(false)}
          onChanged={() => {
            // A vocabulary verb rewrites tags across conversations, so the open
            // project's list is stale the moment one runs.
            refreshSessions()
          }}
        />
      )}
    </div>
  )
}
