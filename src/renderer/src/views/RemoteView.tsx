import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { rich } from '../lib/t-rich'
import { useLingering } from '../hooks/useLingering'
import {
  SshHostPublic,
  SshHostInput,
  SshKeyInfo,
  type SshCredentialPublic,
  type SshGroupPublic,
  type SshAuthSource,
  WslDistro,
  SourceInfo,
  OpsRunbookInfo,
  OpsRunListItem,
  type RemoteContainerTarget,
  type ContainerTabMode
} from '../types'
import ContainersPanel, { type ContainerSource } from '../components/ContainersPanel'
import PortForwardsEditor from '../components/PortForwardsEditor'
import ActiveTunnels from '../components/ActiveTunnels'
import TrustedHostKeys from '../components/TrustedHostKeys'
import Menu, { MoreIcon } from '../components/Menu'
import Sheet from '../components/Sheet'
import Markdown from '../components/Markdown'
import { allHostTags, filterHosts } from '../lib/host-filter'
import OpsReportSheet from '../components/OpsReportSheet'
import { allRunbookPaths, readRunbookSources } from '../lib/runbook-library'
import './views.css'
import './RemoteView.css'
import Select from '../components/Select'
import LoginFields, { AUTH_CHIP, AUTH_LABEL, type LoginValue } from '../components/LoginFields'
import CredentialsSheet, { type CredentialsStart } from '../components/CredentialsSheet'
import GroupsSheet, { type GroupsStart } from '../components/GroupsSheet'
import { UNGROUPED_KEY, groupHosts, groupRouteChange, parseFolded, serializeFolded } from '../lib/host-groups'
import { plural, type MessageKey, type TFunction } from '../../../shared/i18n'
import { useLanguage, useT } from '../i18n'
import { IS_DARWIN } from '../lib/platform'
import { GatewayVpnsSection, INHERIT_VPN, NO_VPN, VpnDot, VpnNeededField, VpnProfilesEditor } from '../components/GatewayVpns'
import { useVpnStates, vpnKey } from '../hooks/useVpnStates'
import { useLabs } from '../hooks/useLabs'
import LoadError from '../components/LoadError'
import { loadErrorCause } from '../lib/load-error-pure'
import { keyGenProblem, passphraseToSend } from '../lib/ssh-key-gen-pure'

interface Props {
  onConnect: (host: SshHostPublic) => void
  /** Opens the Ops start screen for this host. Offered only for a host that one of the
   *  runbooks (the runbooks folder or a loose one, Servers → Ops) knows. */
  onOps?: (host: SshHostPublic) => void
  onConnectWsl: (distro: string, cwd?: string) => void
  /** Opens the full Remote Session workspace (SFTP browser + terminal + history) for a host.
   *  `newSession` forces another session on a target that already has one; without it the
   *  existing session is focused instead. */
  onOpenSession: (host: SshHostPublic, newSession?: boolean) => void
  /** Same, for a WSL distro. */
  onOpenWslSession: (distro: string, newSession?: boolean) => void
  /** Distro names with a session open right now. */
  openWslSessions?: string[]
  /** SSH host ids with a session that has actually CONNECTED. Not merely "a tab is open":
   *  a refused connection leaves a session sitting there, and treating that as proof of
   *  reachability is what used to leave the dot green next to a connection error. */
  openSshSessions?: string[]
  /** SSH host ids whose open sessions have all failed to connect. */
  failedSshSessions?: string[]
  /** A local container's Shell or Logs: a tab on it, on this computer. */
  onOpenLocalContainer?: (container: RemoteContainerTarget, name: string, mode: ContainerTabMode) => void
}

/** Which screen the view is showing. SSH keys are a sub-screen behind the header's key
 *  button rather than a third section on the list: they're setup, not day-to-day. */
type Screen = 'targets' | 'keys'
/** The type filter above the list. `docker` is this computer's containers. */
type Kind = 'all' | 'wsl' | 'ssh' | 'docker'
/** The target the column describes. Remembered per viewer, so coming back to the screen
 *  shows the same one. */
type Selection = { kind: 'wsl'; name: string } | { kind: 'ssh'; id: string }


/**
 * The live-status dot at the head of every row.
 *
 * `idle` is deliberately NOT an error state: it's "we don't know / it isn't up right now",
 * which for a stopped WSL distro or an untested SSH host is entirely normal. Red is reserved
 * for something that actually failed: a failed Test, or an open session that couldn't connect.
 */
type DotState = 'idle' | 'checking' | 'ok' | 'error' | 'live'

/** The outcome of one Test / Check. Only a CONNECTION probe may move the status dot: a
 *  Claude Code check that fails says nothing about whether the box is reachable. */
interface Probe {
  ok: boolean
  message: string
  /** When it finished. */
  at: number
  /** How long it took, measured here. */
  ms: number
}
interface Probes {
  conn?: Probe
  claude?: Probe
}

const LOCAL_SOURCE: ContainerSource = { kind: 'local' }

/** The credential select's "New credential" entry. */
const NEW_CREDENTIAL = '__new__'
/** The group select's "New group" entry. */
const NEW_GROUP = '__new_group__'
/** The "Connect through" select's entries that are not a host id. */
const INHERIT_JUMP = '__inherit__'
const DIRECT_JUMP = '__direct__'
/** Which group headers of the Servers list are folded, per viewer. */
const FOLDED_GROUPS_KEY = 'argos.remote.foldedGroups'

/** The auth source of a host or form, read like main does for one saved before groups. */
const sourceOf = (h: { authSource?: SshAuthSource; credentialId?: string }): SshAuthSource =>
  h.authSource ?? (h.credentialId !== undefined ? 'credential' : 'own')

const keyOf = (sel: Selection): string => (sel.kind === 'wsl' ? `wsl:${sel.name}` : `ssh:${sel.id}`)

function emptyHost(): SshHostInput {
  return { name: '', host: '', port: 22, username: '', authType: 'password' }
}

/** A saved host as the form edits it: no secrets, which only ever travel renderer to main. */
function hostToInput(h: SshHostPublic): SshHostInput {
  return {
    id: h.id,
    name: h.name,
    host: h.host,
    port: h.port,
    // An inheriting host's credentialId (below) is its group's: the form only reads it with
    // "shared credential" chosen, and main ignores it for an inherited login.
    groupId: h.groupId,
    authSource: sourceOf(h),
    username: h.username,
    authType: h.authType,
    privateKeyPath: h.privateKeyPath,
    remotePath: h.remotePath,
    claudePath: h.claudePath,
    codexPath: h.codexPath,
    agyPath: h.agyPath,
    elevation: h.elevation,
    elevateCommand: h.elevateCommand,
    favorite: h.favorite,
    production: h.production,
    tags: h.tags,
    forwards: h.forwards,
    notes: h.notes,
    credentialId: h.credentialId,
    jumpHostId: h.jumpHostId,
    vpns: h.vpns,
    vpnId: h.vpnId,
    vpnAutoUp: h.vpnAutoUp,
    statusServices: h.statusServices
  }
}

/** The tags box is free text while typing; main cleans, dedupes and caps what is saved. */
const parseTagsText = (text: string): string[] => text.split(',').map((x) => x.trim()).filter(Boolean)

/** `C:\Users\you\.ssh\id_ed25519` → `~/.ssh/id_ed25519`; anything else as written. */
function shortKeyPath(p: string): string {
  const m = /[\\/]\.ssh[\\/](.+)$/.exec(p)
  return m ? `~/.ssh/${m[1].replace(/\\/g, '/')}` : p
}

function relativeTime(at: number, t: TFunction, locale?: string): string {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 45) return t('remote.time.justNow')
  const m = Math.round(s / 60)
  if (m < 60) return t('remote.time.minAgo', { n: m })
  const d = new Date(at)
  const sameDay = d.toDateString() === new Date().toDateString()
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  return sameDay
    ? t('remote.time.today', { time })
    : t('remote.time.dayTime', { day: d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }), time })
}

function clock(iso: string, locale?: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
}

function runOutcome(r: OpsRunListItem, t: TFunction): string {
  if (r.aborted) return t('remote.run.stopped')
  if (r.ok === true) return t('remote.run.finished')
  if (r.ok === false) return t('remote.run.failed')
  return r.endedAt ? t('remote.run.ended') : t('remote.run.unfinished')
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p

// ── Icons (24-unit viewBox, 2 px stroke, currentColor; SYSTEM-DESIGN.md §5) ──────────────

function Icon({ children, size = 14 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}
const KeyIcon = () => (
  <Icon>
    <circle cx="8" cy="14" r="4" />
    <path d="M11 11l9-9M16 6l3 3M14 8l2 2" />
  </Icon>
)
const UserIcon = () => (
  <Icon>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c0-4 4-6 8-6s8 2 8 6" />
  </Icon>
)
const FolderIcon = () => (
  <Icon>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Icon>
)
const PlusIcon = () => (
  <Icon>
    <path d="M12 5v14M5 12h14" />
  </Icon>
)
const SearchIcon = () => (
  <Icon>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </Icon>
)
const StarIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z" />
  </svg>
)
const XIcon = () => (
  <Icon>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
)
const ChevronRight = ({ className }: { className?: string }) => (
  <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 6l6 6-6 6" />
  </svg>
)
const ChevronLeft = () => (
  <Icon size={16}>
    <path d="M15 6l-6 6 6 6" />
  </Icon>
)
const PlayIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M7 5l12 7-12 7z" />
  </svg>
)

const DOT_TITLE: Record<DotState, MessageKey> = {
  idle: 'remote.dot.idle',
  checking: 'remote.dot.checking',
  ok: 'remote.dot.ok',
  error: 'remote.dot.error',
  live: 'remote.dot.live'
}
const Dot = ({ state }: { state: DotState }) => {
  const t = useT()
  return <span className={`rv-dot ${state}`} title={t(DOT_TITLE[state])} aria-label={t(DOT_TITLE[state])} role="img" />
}

export default function RemoteView({
  onConnect,
  onOps,
  onConnectWsl,
  onOpenSession,
  onOpenWslSession,
  openWslSessions = [],
  openSshSessions = [],
  failedSshSessions = [],
  onOpenLocalContainer
}: Props) {
  const t = useT()
  const { locale } = useLanguage()
  // The experimental features (Settings, About). Off, this screen hides credentials,
  // gateways, VPNs, favourites, tags and notes; groups, tunnels and the PROD marker stay.
  // Only the UI goes: whatever a host carries is kept in the form and saved as it was.
  const labs = useLabs()
  const [hosts, setHosts] = useState<SshHostPublic[]>([])
  const vpnStates = useVpnStates()
  const [credentials, setCredentials] = useState<SshCredentialPublic[]>([])
  // The credentials sheet, and where it opened (the list, or one credential from the host form).
  const [credSheet, setCredSheet] = useState<CredentialsStart | null>(null)
  const [groups, setGroups] = useState<SshGroupPublic[]>([])
  // The groups sheet, and where it opened (the list, a group header, or the host form).
  const [groupSheet, setGroupSheet] = useState<GroupsStart | null>(null)
  const [foldedGroups, setFoldedGroups] = useState<Set<string>>(() => {
    try {
      return parseFolded(localStorage.getItem(FOLDED_GROUPS_KEY))
    } catch {
      return new Set()
    }
  })
  const [distros, setDistros] = useState<WslDistro[]>([])
  const [sources, setSources] = useState<SourceInfo[]>([])
  const [hidden, setHidden] = useState<string[]>([])
  const [wslPaths, setWslPaths] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<SshHostInput | null>(null)
  // The tags field as typed ("a, b,"): the list is only built when saving.
  const [tagsText, setTagsText] = useState('')
  // Same for the Status pane's service list: split when saving, validated in main.
  const [statusServicesText, setStatusServicesText] = useState('')
  // "Edit notes" opens the same form and lands in the notes box.
  const focusNotesRef = useRef(false)
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const editorOpenedAt = useRef(0)
  const [probes, setProbes] = useState<Record<string, Probes>>({})
  const [probing, setProbing] = useState<string | null>(null)
  const [keys, setKeys] = useState<SshKeyInfo[]>([])
  // Why a list could not be read (null: all could). An empty list then means nothing was read,
  // not that nothing is saved.
  const [loadError, setLoadError] = useState<string | null>(null)
  // Optimistic until the main process answers, so the warning never flashes on a keyring machine.
  const [secretsEncrypted, setSecretsEncrypted] = useState(true)
  useEffect(() => {
    window.electronAPI.sshSecretStorage().then((s) => setSecretsEncrypted(s.encrypted)).catch(() => {})
  }, [])
  const [copied, setCopied] = useState<string | null>(null)
  const [newKeyName, setNewKeyName] = useState('')
  // Optional; kept only while the form is open and cleared once the key is written.
  const [newKeyPassphrase, setNewKeyPassphrase] = useState('')
  const [newKeyConfirm, setNewKeyConfirm] = useState('')
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)

  const [screen, setScreen] = useState<Screen>('targets')
  const [kind, setKind] = useState<Kind>('all')
  // This computer's containers, as the section last listed them: no runtime, no section.
  const [local, setLocal] = useState<{ runtime: boolean; count: number }>({ runtime: false, count: 0 })
  const [query, setQuery] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [selected, setSelectedState] = useState<Selection | null>(null)
  const colRef = useRef<HTMLElement>(null)
  const [editingCwd, setEditingCwd] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  /** Why the last host save/delete wrote nothing (e.g. an unreadable hosts file). */
  const [writeError, setWriteError] = useState<string | null>(null)

  // Ops: the runbooks (Servers → Ops, Settings → Intervenções) and the selected host's runs.
  const [runbooks, setRunbooks] = useState<Extract<OpsRunbookInfo, { ok: true }>[]>([])
  const [runs, setRuns] = useState<OpsRunListItem[]>([])
  const [reportFor, setReportFor] = useState<{ runId: string; runbookPath?: string; appSessionId?: string } | null>(null)

  const select = (sel: Selection | null) => {
    setSelectedState(sel)
    setEditingCwd(false)
    setConfirmDelete(false)
    setWriteError(null)
  }

  // The column is mounted only while a target is selected (as the Projects column): a
  // mousedown anywhere outside it that is not a target row closes it, and so does Esc when
  // focus is not in a field. Sheets (Add/Edit host, credentials, the report) keep it: a click in them
  // is not a click outside the column.
  useEffect(() => {
    if (!selected || editing || reportFor || credSheet || groupSheet) return
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = e.target as HTMLElement | null
      if (!target) return
      if (colRef.current?.contains(target) || target.closest('[data-rv-row]')) return
      select(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return
      select(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [selected, editing, reportFor, credSheet, groupSheet])

  const load = async () => {
    setLoadError(null)
    // Each list on its own: one that fails must not stop the others loading, nor pass
    // unnoticed. The first cause is the one shown.
    const failures: unknown[] = []
    const keep = <T,>(read: Promise<T>, set: (v: T) => void) =>
      read.then(set, (e) => {
        failures.push(e)
      })
    await Promise.all([
      keep(window.electronAPI.sshList(), setHosts),
      keep(window.electronAPI.sshCredentialsList(), setCredentials),
      keep(window.electronAPI.sshGroupsList(), setGroups),
      keep(window.electronAPI.wslList(), setDistros),
      keep(window.electronAPI.wslHidden(), setHidden),
      keep(window.electronAPI.ccSources(), setSources),
      keep(window.electronAPI.sshKeysList(), setKeys)
    ])
    if (failures.length > 0) setLoadError(loadErrorCause(failures[0]))
  }

  useEffect(() => {
    load()
    let cancelled = false
    readRunbookSources()
      .then((sources) =>
        Promise.all(
          allRunbookPaths(sources).map((dir) =>
            window.electronAPI.opsLoadRunbook(dir).catch((): OpsRunbookInfo => ({ ok: false, error: '' }))
          )
        )
      )
      .then((infos) => {
        if (!cancelled) setRunbooks(infos.filter((i): i is Extract<OpsRunbookInfo, { ok: true }> => i.ok))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const copy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(tag)
      setTimeout(() => setCopied((c) => (c === tag ? null : c)), 1500)
    } catch {
      /* clipboard unavailable */
    }
  }

  const genProblem = keyGenProblem({ name: newKeyName, passphrase: newKeyPassphrase, confirm: newKeyConfirm })
  const generate = async () => {
    const name = newKeyName.trim()
    if (genProblem || generating) return
    setGenerating(true)
    setGenError(null)
    try {
      const res = await window.electronAPI.sshKeysGenerate(name, undefined, passphraseToSend(newKeyPassphrase))
      if (res.ok) {
        setNewKeyName('')
        setNewKeyPassphrase('')
        setNewKeyConfirm('')
        setKeys(await window.electronAPI.sshKeysList())
      } else {
        setGenError(res.error)
      }
    } catch (e) {
      setGenError(e instanceof Error ? e.message : String(e))
    } finally {
      setGenerating(false)
    }
  }

  const accountFor = (distro: string) => sources.find((s) => s.id === `wsl:${distro}`)?.account
  const setDistroHidden = async (name: string, hide: boolean) => {
    setHidden(await window.electronAPI.wslSetHidden(name, hide))
    setSources(await window.electronAPI.ccSources())
  }

  /** Targets we've held a session on during this app run; see the effect below. */
  const [wasLiveWsl, setWasLiveWsl] = useState<string[]>([])
  const [wasLiveSsh, setWasLiveSsh] = useState<string[]>([])

  // Opening or closing a session invalidates what this screen knows about its targets,
  // and closing one from the inline tab strip doesn't remount the view. So: re-list the
  // distros (`running` was only a snapshot, and connecting boots a stopped distro), and
  // remember the target: a host that was serving a live shell a moment ago is
  // demonstrably reachable, so it stays green after the session closes.
  const openKey = `${openWslSessions.join('|')}#${openSshSessions.join('|')}`
  useEffect(() => {
    if (openWslSessions.length > 0) setWasLiveWsl((prev) => [...new Set([...prev, ...openWslSessions])])
    if (openSshSessions.length > 0) setWasLiveSsh((prev) => [...new Set([...prev, ...openSshSessions])])
    window.electronAPI.wslList().then(setDistros, (e) => setLoadError(loadErrorCause(e)))
  }, [openKey])

  const probe = async (sel: Selection, which: 'conn' | 'claude') => {
    const key = keyOf(sel)
    setProbing(key)
    const started = Date.now()
    let res: { ok: boolean; message: string }
    try {
      res =
        sel.kind === 'wsl'
          ? which === 'conn'
            ? await window.electronAPI.wslTest(sel.name)
            : await window.electronAPI.wslTestClaude(sel.name)
          : which === 'conn'
            ? await window.electronAPI.sshTest(sel.id, true)
            : await window.electronAPI.sshTestClaude(sel.id, true)
    } catch (e) {
      // A test that could not run at all is a failed test, not one still checking.
      res = { ok: false, message: loadErrorCause(e) }
    } finally {
      // Only this probe's own mark: another started meanwhile is still checking.
      setProbing((cur) => (cur === key ? null : cur))
    }
    const p: Probe = { ok: res.ok, message: res.message, at: Date.now(), ms: Date.now() - started }
    setProbes((prev) => ({ ...prev, [key]: { ...prev[key], [which]: p } }))
    // Either probe succeeding on a distro means it booted, so its dot goes live without
    // waiting for the next full reload.
    if (res.ok && sel.kind === 'wsl') {
      setDistros((prev) => prev.map((d) => (d.name === sel.name ? { ...d, running: true } : d)))
    }
  }

  // Where the login comes from. With "shared credential" chosen, `credentialId` is '' until
  // one is picked; with "inherit", the login is the credential of the group picked above.
  const source: SshAuthSource = editing ? sourceOf(editing) : 'own'
  const linking = source === 'credential'
  const inheriting = source === 'group'
  const linkedCred = linking ? credentials.find((c) => c.id === editing?.credentialId) : undefined
  const editingGroup = editing?.groupId ? groups.find((g) => g.id === editing.groupId) : undefined
  const groupCred = editingGroup?.credentialId ? credentials.find((c) => c.id === editingGroup.credentialId) : undefined
  // The credential a linked or inheriting host logs in with, for the form's read-only line
  // when the features are off.
  const shownCred = inheriting ? groupCred : linkedCred
  const hostValid =
    !!editing &&
    !!editing.name.trim() &&
    !!editing.host.trim() &&
    (inheriting ? !!groupCred : linking ? !!linkedCred : !!editing.username.trim())

  // The saved host's own secrets, for the "unchanged" placeholders and the remove buttons. A
  // host saved on a shared credential, or inheriting one, has none of its own.
  const savedHost = editing?.id ? hosts.find((h) => h.id === editing.id) : undefined
  const savedOwnLogin = savedHost && sourceOf(savedHost) === 'own' ? savedHost : undefined

  // The gateways this host may go through: any other saved host that connects directly (one
  // hop only). A host others already go through must stay direct itself; main checks both.
  // `jumpViaId` is the gateway in force (its own or its group's), so a host that inherits one
  // is no gateway candidate either.
  const jumpChoices = editing ? hosts.filter((h) => h.id !== editing.id && !h.jumpViaId && !h.jumpMissing) : []
  const isGateway = !!editing?.id && hosts.some((h) => h.jumpViaId === editing.id)
  // The select's values: an id, DIRECT_JUMP for `''` (explicitly direct), INHERIT_JUMP for
  // absent (the group's gateway). Without a group gateway, absent simply reads as direct.
  const groupJump = editingGroup?.jumpHostId ? hosts.find((h) => h.id === editingGroup.jumpHostId) : undefined
  const jumpValue =
    editing?.jumpHostId === undefined ? (editingGroup?.jumpHostId ? INHERIT_JUMP : DIRECT_JUMP) : editing.jumpHostId || DIRECT_JUMP
  const jumpUnknown = jumpValue !== INHERIT_JUMP && jumpValue !== DIRECT_JUMP && !jumpChoices.some((h) => h.id === jumpValue)
  const pickJump = (value: string): string | undefined =>
    value === INHERIT_JUMP ? undefined : value === DIRECT_JUMP ? (editingGroup?.jumpHostId ? '' : undefined) : value

  // The VPN it needs, on the gateway in force in the form. Same convention as the jump:
  // absent inherits the group's, `''` is explicitly none.
  const formGateway = jumpValue === INHERIT_JUMP ? groupJump : jumpValue === DIRECT_JUMP ? undefined : hosts.find((h) => h.id === jumpValue)
  const groupVpn = editingGroup?.vpnId ? groupJump?.vpns?.find((v) => v.id === editingGroup.vpnId) : undefined
  const vpnValue =
    editing?.vpnId === undefined ? (editingGroup?.vpnId ? INHERIT_VPN : NO_VPN) : editing.vpnId || NO_VPN
  const pickVpn = (value: string): string | undefined =>
    value === INHERIT_VPN ? undefined : value === NO_VPN ? (editingGroup?.vpnId ? '' : undefined) : value

  // With the features off the VPN and login controls are hidden, but a group still
  // carries them. A server that logs in with its group's credential keeps its group (another
  // could leave it with no login and no way to pick one), and a change of group that moves
  // the server onto a gateway, or off one, says so under the select.
  const groupLocked = !labs && inheriting && !!editing?.groupId
  const route = !labs && editing ? groupRouteChange(savedHost?.jumpViaId, editing, editingGroup) : null
  const routeGateway = route ? hosts.find((h) => h.id === route.jumpHostId)?.name ?? t('remote.form.jumpMissing') : ''
  const routeVpn = route?.kind === 'through' && route.vpnId ? hosts.find((h) => h.id === route.jumpHostId)?.vpns?.find((v) => v.id === route.vpnId)?.name : undefined
  const routeNote = !route
    ? null
    : route.kind === 'direct'
      ? t('remote.form.groupDirect', { name: routeGateway })
      : routeVpn
        ? t('remote.form.groupThroughVpn', { name: routeGateway, vpn: routeVpn })
        : t('remote.form.groupThrough', { name: routeGateway })

  /** The host form switching back to a login of its own. The login fields already hold what
   *  the host showed (its own, or its credential's when it was saved linked), so only the link
   *  and any secret typed meanwhile are dropped: a credential's secrets never move to a host. */
  const ownLoginFrom = (h: SshHostInput): SshHostInput => ({
    ...h,
    authSource: 'own',
    credentialId: undefined,
    password: undefined,
    passphrase: undefined,
    elevationPassword: undefined
  })

  const openEditor = (h: SshHostInput, focusNotes = false) => {
    editorOpenedAt.current = Date.now()
    setWriteError(null)
    setTagsText((h.tags ?? []).join(', '))
    setStatusServicesText((h.statusServices ?? []).join(', '))
    focusNotesRef.current = focusNotes
    setEditing(h)
  }

  // Guards against re-entry (Enter held, double click) creating duplicate hosts.
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const save = async () => {
    if (!editing || !hostValid || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      const res = await window.electronAPI.sshSave({ ...editing, tags: parseTagsText(tagsText), statusServices: parseTagsText(statusServicesText) })
      if (!res.ok) {
        // Nothing was written: the sheet stays open with what was typed.
        setWriteError(res.error)
        return
      }
      setHosts(res.hosts)
      setEditing(null)
      // How many servers use each credential, and are in each group, may have changed.
      window.electronAPI.sshCredentialsList().then(setCredentials).catch(() => {})
      window.electronAPI.sshGroupsList().then(setGroups).catch(() => {})
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // Enter saves (§6), except on a control that has its own Enter (a button, a select), and
  // never in the first 400 ms, so the keystroke that opened the sheet cannot also save it.
  const onFormKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return
    const tag = (e.target as HTMLElement).tagName
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return
    if (Date.now() - editorOpenedAt.current < 400) return
    e.preventDefault()
    void save()
  }

  const remove = async (id: string) => {
    const res = await window.electronAPI.sshDelete(id)
    if (!res.ok) {
      setWriteError(res.error)
      return
    }
    setHosts(res.hosts)
    select(null)
    window.electronAPI.sshCredentialsList().then(setCredentials).catch(() => {})
    window.electronAPI.sshGroupsList().then(setGroups).catch(() => {})
  }

  // A credential write changes the login every linked host shows, so the hosts are re-read.
  const credentialsChanged = (next: SshCredentialPublic[], savedId?: string) => {
    setCredentials(next)
    window.electronAPI.sshList().then(setHosts).catch(() => {})
    window.electronAPI.sshGroupsList().then(setGroups).catch(() => {})
    // A credential created from the host form ("New credential...") is the one it links.
    if (savedId && editing && credSheet?.kind === 'new') setEditing({ ...editing, credentialId: savedId })
  }

  // A group write changes the origin every inheriting host shows, and how many groups carry
  // each credential, so both are re-read.
  const groupsChanged = (next: SshGroupPublic[], savedId?: string) => {
    setGroups(next)
    window.electronAPI.sshList().then(setHosts).catch(() => {})
    window.electronAPI.sshCredentialsList().then(setCredentials).catch(() => {})
    // A group created from the host form ("New group...") is the one it goes in.
    if (savedId && editing && groupSheet?.kind === 'new') setEditing({ ...editing, groupId: savedId })
  }

  const toggleGroupFold = (key: string) => {
    const next = new Set(foldedGroups)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setFoldedGroups(next)
    try {
      localStorage.setItem(FOLDED_GROUPS_KEY, serializeFolded(next))
    } catch {
      // Storage unavailable: the fold lasts for this view only.
    }
  }

  // ── Filtering ──────────────────────────────────────────────────────────────
  // Hidden distros are excluded from the counts and the filter entirely: they live in
  // their own collapsed disclosure at the end of the WSL section.
  const visibleDistros = useMemo(() => distros.filter((d) => !hidden.includes(d.name)), [distros, hidden])
  const hiddenDistros = useMemo(() => distros.filter((d) => hidden.includes(d.name)), [distros, hidden])

  const q = query.trim().toLowerCase()
  const matchesDistro = (d: WslDistro) => !q || d.name.toLowerCase().includes(q)
  // Tags exist on SSH hosts only, so picking one narrows the list to the hosts that carry it.
  const tagChoices = useMemo(() => allHostTags(hosts), [hosts])
  // A tag picked while the features were on no longer filters once they are off.
  const activeTags = labs ? selectedTags.filter((tag) => tagChoices.some((c) => c.toLowerCase() === tag.toLowerCase())) : []
  const toggleTag = (tag: string) =>
    setSelectedTags((prev) =>
      prev.some((x) => x.toLowerCase() === tag.toLowerCase())
        ? prev.filter((x) => x.toLowerCase() !== tag.toLowerCase())
        : [...prev, tag]
    )

  const shownDistros = (kind === 'all' || kind === 'wsl') && activeTags.length === 0 ? visibleDistros.filter(matchesDistro) : []
  const shownHosts = kind === 'all' || kind === 'ssh' ? filterHosts(hosts, query, activeTags, labs) : []
  const filtering = !!q || activeTags.length > 0
  // No groups at all: the list stays flat, as before groups existed.
  const hostSections = groups.length > 0 ? groupHosts(shownHosts, groups, filtering, locale) : []
  const showLocal = local.runtime && (kind === 'all' || kind === 'docker') && activeTags.length === 0
  // The containers section answers for itself ("no container matches").
  const nothingMatches = kind !== 'docker' && !showLocal && shownDistros.length === 0 && shownHosts.length === 0

  // ── Status ─────────────────────────────────────────────────────────────────
  // An open session outranks everything else: you cannot hold a live terminal on a
  // target that isn't reachable, and unlike `running` (sampled once by `wsl -l -v`) or a
  // manual Test, it can't go stale.
  const wslDotState = (d: WslDistro): DotState => {
    if (openWslSessions.includes(d.name)) return 'live'
    if (probing === `wsl:${d.name}`) return 'checking'
    const conn = probes[`wsl:${d.name}`]?.conn
    if (conn && !conn.ok) return 'error'
    return d.running || wasLiveWsl.includes(d.name) || conn?.ok ? 'ok' : 'idle'
  }
  const hostDotState = (h: SshHostPublic): DotState => {
    if (openSshSessions.includes(h.id)) return 'live'
    if (probing === `ssh:${h.id}`) return 'checking'
    // A session that's open and failing is present-tense evidence, so it outranks both an
    // older Test result and the "was reachable earlier" memory.
    if (failedSshSessions.includes(h.id)) return 'error'
    const conn = probes[`ssh:${h.id}`]?.conn
    if (conn) return conn.ok ? 'ok' : 'error'
    return wasLiveSsh.includes(h.id) ? 'ok' : 'idle'
  }

  /** The runbooks that place this host in a group. */
  const runbooksFor = (hostId: string) =>
    runbooks.filter((r) => r.hosts.some((h) => h.id === hostId && h.groups.length > 0))

  // The column slides shut: it keeps showing the last target for the closing frames.
  const { shown: shownSel, open: colOpen } = useLingering(selected)
  const selDistro = shownSel?.kind === 'wsl' ? visibleDistros.find((d) => d.name === shownSel.name) : undefined
  const selHost = shownSel?.kind === 'ssh' ? hosts.find((h) => h.id === shownSel.id) : undefined
  const selHostRunbooks = selHost ? runbooksFor(selHost.id) : []

  // Earlier interventions on the selected host, when a runbook reaches it.
  const runsHostId = selHost && selHostRunbooks.length > 0 ? selHost.id : undefined
  useEffect(() => {
    setRuns([])
    if (!runsHostId) return
    let cancelled = false
    window.electronAPI
      .opsRuns({ hostId: runsHostId, limit: 8 })
      .then((res) => !cancelled && res.ok && setRuns(res.runs))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [runsHostId])

  const runbookDirFor = (r: OpsRunListItem): string | undefined =>
    /[\\/]/.test(r.runbook) ? r.runbook : runbooks.find((i) => i.name === r.runbook)?.path

  // ── Keyboard / pointer on a row ────────────────────────────────────────────
  const rowProps = (sel: Selection, connect: () => void, label: string) => {
    const isSel = !!selected && keyOf(selected) === keyOf(sel)
    return {
      role: 'option' as const,
      'aria-selected': isSel,
      tabIndex: 0,
      title: t('remote.row.doubleClick', { label }),
      'data-rv-row': true,
      className: `rv-row ${isSel ? 'sel' : ''}`,
      onClick: () => select(sel),
      onDoubleClick: connect,
      onKeyDown: (e: ReactKeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          select(sel)
          connect()
        } else if (e.key === ' ') {
          e.preventDefault()
          select(sel)
        }
      }
    }
  }

  /** One saved host in the Servers list, flat or under its group's header. */
  const hostRow = (h: SshHostPublic): ReactNode => {
    const conn = probes[`ssh:${h.id}`]?.conn
    const failed = (conn && !conn.ok) || (!conn && failedSshSessions.includes(h.id))
    return (
      <div key={h.id} {...rowProps({ kind: 'ssh', id: h.id }, () => onOpenSession(h), h.name)}>
        <Dot state={hostDotState(h)} />
        {labs && h.favorite && (
          <span className="rv-star" title={t('remote.list.favorite')} aria-label={t('remote.list.favorite')}>
            <StarIcon />
          </span>
        )}
        <span className="rv-name">{h.name}</span>
        {h.production && <span className="prod-pill" title={t('remote.prod.title')}>{t('remote.prod.pill')}</span>}
        <span className="chip">{t(AUTH_CHIP[h.authType])}</span>
        {labs && h.tags?.map((tag) => (
          <span key={tag} className="chip rv-tag">{tag}</span>
        ))}
        <span className="rv-row-right">
          {failed && <span className="rv-row-err">{t('remote.list.couldNotConnect')}</span>}
          {h.jumpHostName && (
            <span className="rv-row-meta" title={t('remote.viaTitle', { name: h.jumpHostName })}>
              {t('remote.via', { name: h.jumpHostName })}
              {labs && h.vpnName && h.jumpViaId && h.vpnViaId && (
                <span title={t('remote.vpn.rowTitle', { name: h.vpnName })}>
                  {' · '}
                  <VpnDot ev={vpnStates[vpnKey(h.jumpViaId, h.vpnViaId)]} />
                  {t('remote.vpn.rowSuffix', { name: h.vpnName })}
                </span>
              )}
            </span>
          )}
          {h.jumpMissing && <span className="rv-row-err">{t('remote.col.gatewayMissing')}</span>}
          {labs && h.vpnMissing && <span className="rv-row-err">{t('remote.vpn.missingRow')}</span>}
          <span className="rv-row-meta">
            {h.username}@{h.host}:{h.port}
          </span>
        </span>
      </div>
    )
  }

  // ── SSH keys screen ────────────────────────────────────────────────────────
  if (screen === 'keys') {
    return (
      <div className="view rv">
        <div className="rv-head">
          <button type="button" className="rv-back" onClick={() => setScreen('targets')} aria-label={t(IS_DARWIN ? 'remote.backMac' : 'remote.back')} title={t(IS_DARWIN ? 'remote.backMac' : 'remote.back')}>
            <ChevronLeft />
          </button>
          <div className="rv-head-text">
            <h1>{t('remote.keys.title')}</h1>
            <p className="rv-sub">
              {rich(t('remote.keys.sub'), { ssh: <code>~/.ssh</code>, authorized: <code>authorized_keys</code> })}
            </p>
          </div>
        </div>

        <div className="rv-scroll">
          <div className="rv-keys">
            {keys.map((k) => {
              const oneLiner = k.publicKey ? `echo '${k.publicKey}' >> ~/.ssh/authorized_keys` : null
              return (
                <div key={k.privatePath} className="rv-key">
                  <span className="rv-key-icon">
                    <KeyIcon />
                  </span>
                  <span className="rv-name">{k.name}</span>
                  {k.type && <span className="chip">{k.type.replace(/^ssh-/, '')}</span>}
                  <span className="rv-key-comment">{k.comment || (k.publicKey ? '' : t('remote.keys.noPub'))}</span>
                  <span className="rv-key-actions">
                    {k.publicKey && (
                      <button type="button" className="btn-ghost small" onClick={() => copy(k.publicKey!, `pub:${k.privatePath}`)}>
                        {copied === `pub:${k.privatePath}` ? t('remote.copied') : t('remote.keys.copyPublic')}
                      </button>
                    )}
                    <Menu
                      triggerClass="btn-ghost small rv-icon-btn"
                      triggerTitle={t('remote.more')}
                      ariaLabel={t('remote.more')}
                      triggerContent={<MoreIcon />}
                      items={[
                        {
                          label: copied === `cmd:${k.privatePath}` ? t('remote.copied') : t('remote.keys.copyInstall'),
                          disabled: !oneLiner,
                          onClick: () => oneLiner && copy(oneLiner, `cmd:${k.privatePath}`)
                        },
                        {
                          label: copied === `path:${k.privatePath}` ? t('remote.copied') : t('remote.keys.copyPrivatePath'),
                          onClick: () => copy(k.privatePath, `path:${k.privatePath}`)
                        }
                      ]}
                    />
                  </span>
                </div>
              )
            })}

            <div className="eyebrow rv-eyebrow">{t('remote.keys.generateTitle')}</div>
            <div className="rv-gen">
              <input
                className="text-input mono"
                placeholder="id_ed25519_new"
                aria-label={t('remote.keys.newName')}
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && generate()}
              />
              <button type="button" className="btn-primary small" onClick={generate} disabled={genProblem !== null || generating}>
                {generating ? t('remote.keys.generating') : t('remote.keys.generate')}
              </button>
            </div>
            <p className="help">{t('remote.keys.generateHelp')}</p>
            <div className="rv-gen">
              <input
                className="text-input"
                type="password"
                autoComplete="new-password"
                placeholder={t('remote.keys.passphraseOptional')}
                aria-label={t('remote.keys.passphrase')}
                value={newKeyPassphrase}
                onChange={(e) => {
                  setNewKeyPassphrase(e.target.value)
                  if (e.target.value === '') setNewKeyConfirm('')
                }}
                onKeyDown={(e) => e.key === 'Enter' && generate()}
              />
              {newKeyPassphrase !== '' && (
                <input
                  className="text-input"
                  type="password"
                  autoComplete="new-password"
                  placeholder={t('remote.keys.passphraseConfirm')}
                  aria-label={t('remote.keys.passphraseConfirm')}
                  value={newKeyConfirm}
                  onChange={(e) => setNewKeyConfirm(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && generate()}
                />
              )}
            </div>
            <p className="help">{t('remote.keys.passphraseHelp')}</p>
            {genProblem === 'mismatch' && newKeyConfirm !== '' && <p className="rv-error-text">{t('remote.keys.passphraseMismatch')}</p>}
            {genProblem === 'tooLong' && <p className="rv-error-text">{t('remote.keys.passphraseTooLong')}</p>}
            {genError && <p className="rv-error-text">{genError}</p>}
            <TrustedHostKeys />
          </div>
        </div>
      </div>
    )
  }

  // ── The column ─────────────────────────────────────────────────────────────
  const column = (): ReactNode => {
    if (!selDistro && !selHost) {
      return <div className="rv-col-empty">{t('remote.col.empty')}</div>
    }
    const sel: Selection = selDistro ? { kind: 'wsl', name: selDistro.name } : { kind: 'ssh', id: selHost!.id }
    const key = keyOf(sel)
    const p = probes[key] ?? {}
    const busy = probing === key
    const dot = selDistro ? wslDotState(selDistro) : hostDotState(selHost!)
    const name = selDistro ? selDistro.name : selHost!.name

    const state = (() => {
      if (busy) return t('remote.col.state.checking')
      if (dot === 'live') return t('remote.col.state.live')
      if (p.conn) return p.conn.ok ? t('remote.col.state.reachableIn', { seconds: (p.conn.ms / 1000).toFixed(1) }) : t('remote.col.state.failed')
      if (selHost && failedSshSessions.includes(selHost.id)) return t('remote.col.state.failed')
      if (selDistro?.running) return t('remote.col.state.running')
      if (selHost && wasLiveSsh.includes(selHost.id)) return t('remote.col.state.reachable')
      return t('remote.col.state.untested')
    })()

    const meta = selDistro
      ? t(selDistro.isDefault ? 'remote.col.metaWslDefault' : 'remote.col.metaWsl', { name: selDistro.name })
      : t('remote.col.metaSsh', {
          user: selHost!.username,
          host: selHost!.host,
          port: selHost!.port,
          auth:
            selHost!.authType === 'key'
              ? t('remote.col.metaKey', { path: selHost!.privateKeyPath ? shortKeyPath(selHost!.privateKeyPath) : t('remote.col.defaultKey') })
              : t(AUTH_CHIP[selHost!.authType])
        })

    // The one tinted block: the last test or check that failed, or an open session that
    // could not connect.
    const failure: { title: string; reason: string; retry: 'conn' | 'claude' } | null =
      p.conn && !p.conn.ok
        ? { title: t('remote.col.failConnect'), reason: p.conn.message, retry: 'conn' }
        : !p.conn && selHost && failedSshSessions.includes(selHost.id)
          ? { title: t('remote.col.failConnect'), reason: t('remote.col.failSession'), retry: 'conn' }
          : p.claude && !p.claude.ok
            ? { title: t('remote.col.failClaude'), reason: p.claude.message, retry: 'claude' }
            : null

    const lastChecked = Math.max(p.conn?.at ?? 0, p.claude?.at ?? 0)
    const cwd = selDistro ? wslPaths[selDistro.name] ?? '' : ''
    const acct = selDistro ? accountFor(selDistro.name) : undefined
    const claudeValue = p.claude ? (
      p.claude.ok ? (
        // The check only returns `claude --version`; the account comes from the distro's
        // .claude.json, read with the sources.
        <span>{acct?.email ? `${p.claude.message} · ${acct.email}` : p.claude.message}</span>
      ) : (
        <span className="rv-dd-err">{t('remote.col.checkFailed')}</span>
      )
    ) : (
      <span className="rv-dd-muted">{t('remote.col.notChecked')}</span>
    )

    const connect = () => (selDistro ? onOpenWslSession(selDistro.name, true) : onOpenSession(selHost!, true))
    const newTerminal = () => (selDistro ? onConnectWsl(selDistro.name, cwd || undefined) : onConnect(selHost!))
    const isOpen = selDistro ? openWslSessions.includes(selDistro.name) : openSshSessions.includes(selHost!.id)

    const todayRuns = runs.filter((r) => new Date(r.startedAt).toDateString() === new Date().toDateString())
    const allReadOnly = selHostRunbooks.every((r) => r.summary.mutates === 0)
    const allStrict = selHostRunbooks.every((r) => r.strict)

    return (
      <>
        <section className="rv-sec">
          <div className="rv-col-title">
            <Dot state={dot} />
            <h2>{name}</h2>
            <span className="rv-col-state">{state}</span>
          </div>
          <div className="rv-col-meta">{meta}</div>
          <div className="rv-col-actions">
            <button type="button" className="btn-primary rv-connect" onClick={connect} title={isOpen ? t('remote.col.openAnother') : t('remote.col.connectTo', { name })}>
              <PlayIcon />
              {t('remote.col.connect')}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={newTerminal}
              title={selHost ? t('remote.col.newTerminalSsh') : t('remote.col.newTerminalWsl')}
            >
              {t('remote.col.newTerminal')}
            </button>
            {selHost && onOps && selHostRunbooks.length > 0 && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => onOps(selHost)}
                title={t('remote.col.newInterventionTitle')}
              >
                {t('remote.col.newIntervention')}
              </button>
            )}
          </div>
        </section>

        {failure && (
          <div className="block err rv-fail" role="alert">
            <span className="rv-fail-title">{failure.title}</span>
            <span className="rv-fail-reason">{failure.reason}</span>
            <div>
              <button type="button" className="btn-ghost small" onClick={() => probe(sel, failure.retry)} disabled={busy}>
                {busy ? t('remote.col.testing') : t('remote.col.testAgain')}
              </button>
            </div>
          </div>
        )}

        <section className="rv-sec">
          <div className="eyebrow">{t('remote.col.details')}</div>
          <dl className="rv-dl">
            {selHost ? (
              <>
                {selHost.groupId && groups.some((g) => g.id === selHost.groupId) && (
                  <>
                    <dt>{t('remote.col.group')}</dt>
                    <dd>{groups.find((g) => g.id === selHost.groupId)?.name}</dd>
                  </>
                )}
                {!labs ? null : selHost.authSource === 'group' ? (
                  <>
                    <dt>{t('remote.col.credential')}</dt>
                    <dd>
                      {selHost.credentialMissing ? (
                        <span className="rv-dd-err">{t('remote.col.groupCredentialMissing')}</span>
                      ) : (
                        t('remote.col.credentialInherited', { credential: selHost.credentialName ?? '', group: selHost.groupName ?? '' })
                      )}
                    </dd>
                  </>
                ) : (
                  selHost.credentialId && (
                    <>
                      <dt>{t('remote.col.credential')}</dt>
                      <dd>
                        {selHost.credentialMissing ? (
                          <span className="rv-dd-err">{t('remote.col.credentialMissing')}</span>
                        ) : (
                          selHost.credentialName
                        )}
                      </dd>
                    </>
                  )
                )}
                {(selHost.jumpHostName || selHost.jumpMissing) && (
                  <>
                    <dt>{t('remote.col.gateway')}</dt>
                    <dd>
                      {selHost.jumpMissing ? (
                        <span className="rv-dd-err">{t('remote.col.gatewayMissing')}</span>
                      ) : selHost.jumpSource === 'group' ? (
                        t('remote.col.gatewayFromGroup', { name: selHost.jumpHostName ?? '' })
                      ) : (
                        selHost.jumpHostName
                      )}
                    </dd>
                  </>
                )}
                {labs && (selHost.vpnName || selHost.vpnMissing) && (
                  <>
                    <dt>{t('remote.vpn.needed')}</dt>
                    <dd>
                      {selHost.vpnMissing ? (
                        <span className="rv-dd-err">{t('remote.vpn.missingRow')}</span>
                      ) : (
                        <>
                          {selHost.jumpViaId && selHost.vpnViaId && <VpnDot ev={vpnStates[vpnKey(selHost.jumpViaId, selHost.vpnViaId)]} />}{' '}
                          {selHost.vpnSource === 'group' ? t('remote.col.gatewayFromGroup', { name: selHost.vpnName ?? '' }) : selHost.vpnName}
                        </>
                      )}
                    </dd>
                  </>
                )}
                <dt>{t('remote.col.authentication')}</dt>
                <dd>
                  {t(AUTH_LABEL[selHost.authType])}
                  {selHost.authType === 'key' && selHost.privateKeyPath && (
                    <span className="rv-dd-mono rv-dd-muted"> {shortKeyPath(selHost.privateKeyPath)}</span>
                  )}
                </dd>
                <dt>{t('remote.col.remotePath')}</dt>
                <dd>{selHost.remotePath ? <span className="rv-dd-mono">{selHost.remotePath}</span> : <span className="rv-dd-muted">{t('remote.col.homeFolder')}</span>}</dd>
              </>
            ) : (
              <>
                <dt>{t('remote.col.workingDir')}</dt>
                <dd>
                  {editingCwd ? (
                    <span className="rv-cwd-edit">
                      <input
                        className="text-input mono"
                        autoFocus
                        placeholder="/home/you/repo"
                        aria-label={t('remote.col.workingDir')}
                        value={cwd}
                        onChange={(e) => setWslPaths((prev) => ({ ...prev, [selDistro!.name]: e.target.value }))}
                        onKeyDown={(e) => e.key === 'Enter' && setEditingCwd(false)}
                      />
                      <button type="button" className="btn-ghost small" onClick={() => setEditingCwd(false)}>
                        {t('remote.col.done')}
                      </button>
                    </span>
                  ) : cwd ? (
                    <span className="rv-dd-mono">{cwd}</span>
                  ) : (
                    <span className="rv-dd-muted">{t('remote.col.homeFolder')}</span>
                  )}
                </dd>
                <dt>{t('remote.col.account')}</dt>
                <dd>{acct?.email ?? <span className="rv-dd-muted">{t('remote.col.notLoggedIn')}</span>}</dd>
              </>
            )}
            {/* WSL only: a distro runs Claude Code inside it, so whether it is installed there
                matters. SSH hosts are worked through Operations, which runs it on this machine. */}
            {selDistro && (
              <>
                <dt>Claude Code</dt>
                <dd>{claudeValue}</dd>
              </>
            )}
            <dt>{t('remote.col.checked')}</dt>
            <dd>{lastChecked ? relativeTime(lastChecked, t, locale) : <span className="rv-dd-muted">{t('remote.col.never')}</span>}</dd>
          </dl>
          <div className="rv-col-actions">
            <button type="button" className="btn-ghost small" onClick={() => probe(sel, 'conn')} disabled={busy}>
              {busy ? t('remote.col.testing') : t('remote.col.testConnection')}
            </button>
            {selDistro && (
              <button type="button" className="btn-ghost small" onClick={() => probe(sel, 'claude')} disabled={busy}>
                {t('remote.col.checkClaude')}
              </button>
            )}
            {selHost ? (
              <button
                type="button"
                className="btn-ghost small"
                onClick={() => openEditor(hostToInput(selHost))}
              >
                {t('remote.col.editHost')}
              </button>
            ) : (
              !editingCwd && (
                <button type="button" className="btn-ghost small" onClick={() => setEditingCwd(true)}>
                  {t('remote.col.setWorkingDir')}
                </button>
              )
            )}
          </div>
        </section>

        {labs && selHost && (selHost.vpns?.length ?? 0) > 0 && <GatewayVpnsSection host={selHost} states={vpnStates} />}

        {labs && selHost && (
          <section className="rv-sec">
            <div className="eyebrow">{t('remote.col.notes')}</div>
            {selHost.notes ? (
              <div className="rv-notes">
                <Markdown content={selHost.notes} />
              </div>
            ) : (
              <span className="rv-dd-muted">{t('remote.col.noNotes')}</span>
            )}
            <div className="rv-col-actions">
              <button type="button" className="btn-ghost small" onClick={() => openEditor(hostToInput(selHost), true)}>
                {t('remote.col.editNotes')}
              </button>
            </div>
          </section>
        )}

        {selHost && selHostRunbooks.length > 0 && (
          <section className="rv-sec">
            <div className="eyebrow">{t('remote.ops.title')}</div>
            <div className="rv-ops-line">
              <span>
                {plural(t, 'remote.ops.runbooksApply', selHostRunbooks.length)}
              </span>
              <span className="rv-ops-mode">
                {allReadOnly ? t('remote.ops.readOnly') : t('remote.ops.canChange')}
                {allStrict ? ` · ${t('remote.ops.strict')}` : ''}
              </span>
            </div>
            {todayRuns.length > 0 && (
              <>
                <div className="divider-caption rv-divcap">
                  {plural(t, 'remote.ops.earlierToday', todayRuns.length)}
                </div>
                {todayRuns.map((r) => (
                  <div key={r.runId} className="rv-run">
                    <span className="rv-run-what" title={r.task || undefined}>
                      {t('remote.ops.runLine', {
                        time: clock(r.startedAt, locale),
                        name: baseName(r.runbook),
                        outcome: runOutcome(r, t),
                        calls: plural(t, 'remote.ops.calls', r.calls)
                      })}
                    </span>
                    <button
                      type="button"
                      className="rv-run-report"
                      onClick={() => setReportFor({ runId: r.runId, runbookPath: runbookDirFor(r), appSessionId: r.appSessionId })}
                    >
                      {t('remote.ops.report')}
                    </button>
                  </div>
                ))}
              </>
            )}
          </section>
        )}

        <footer className="rv-foot">
          {selHost ? (
            confirmDelete ? (
              <>
                {writeError ? (
                  <span className="rv-error-text">{writeError}</span>
                ) : (
                  <span className="help">{t('remote.foot.confirmDelete', { name: selHost.name })}</span>
                )}
                <button type="button" className="btn-ghost small" onClick={() => {
                    setConfirmDelete(false)
                    setWriteError(null)
                  }}
                  autoFocus
                >
                  {t('remote.foot.keep')}
                </button>
                <button type="button" className="btn-primary small danger" onClick={() => remove(selHost.id)}>
                  {t('common.delete')}
                </button>
              </>
            ) : (
              <>
                <span className="help">{t('remote.foot.removeNote')}</span>
                <button type="button" className="btn-text danger" onClick={() => setConfirmDelete(true)}>
                  {t('remote.foot.deleteHost')}
                </button>
              </>
            )
          ) : (
            <>
              <span className="help">{t('remote.foot.hiddenNote')}</span>
              <button
                type="button"
                className="btn-text"
                onClick={() => {
                  void setDistroHidden(selDistro!.name, true)
                  select(null)
                }}
              >
                {t('remote.foot.hide')}
              </button>
            </>
          )}
        </footer>
      </>
    )
  }

  // ── Targets screen ─────────────────────────────────────────────────────────
  return (
    <div className="view rv">
      <div className="rv-head">
        <div className="rv-head-text">
          <h1>{t(IS_DARWIN ? 'remote.titleMac' : 'remote.title')}</h1>
          <p className="rv-sub">{t(IS_DARWIN ? 'remote.subMac' : 'remote.sub')}</p>
        </div>
        <ActiveTunnels hosts={hosts} />
        <button type="button" className="btn-ghost" onClick={() => setScreen('keys')}>
          <KeyIcon />
          {t('remote.keys.title')}
        </button>
        {labs && (
          <button type="button" className="btn-ghost" onClick={() => setCredSheet({ kind: 'list' })}>
            <UserIcon />
            {t('remote.creds.button')}
          </button>
        )}
        <button type="button" className="btn-ghost" onClick={() => setGroupSheet({ kind: 'list' })}>
          <FolderIcon />
          {t('remote.groups.button')}
        </button>
        <button type="button" className="btn-ghost" onClick={() => openEditor(emptyHost())}>
          <PlusIcon />
          {t('remote.addHost')}
        </button>
      </div>

      {loadError !== null && <LoadError inline title={t('remote.loadFailed')} cause={loadError} onRetry={() => void load()} />}

      <div className="rv-page">
        <div className="rv-list">
          <div className="rv-filter">
            <div className="rv-search">
              <span className="rv-search-icon">
                <SearchIcon />
              </span>
              <input
                className="text-input"
                placeholder={t('remote.filter.placeholder')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={t('remote.filter.placeholder')}
              />
              {query && (
                <button type="button" className="rv-search-clear" onClick={() => setQuery('')} aria-label={t('remote.filter.clear')} title={t('remote.filter.clear')}>
                  <XIcon />
                </button>
              )}
            </div>
            <div className="seg-control">
              {(
                [
                  ['all', t('remote.filter.all'), visibleDistros.length + hosts.length + local.count],
                  ['wsl', 'WSL', visibleDistros.length],
                  ['ssh', 'SSH', hosts.length],
                  ...(local.runtime ? [['docker', 'Docker', local.count]] : [])
                ] as [Kind, string, number][]
              ).map(([k, label, n]) => (
                <button type="button" key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                  {label} <em>{n}</em>
                </button>
              ))}
            </div>
          </div>

          {labs && tagChoices.length > 0 && (
            <div className="rv-tagbar" role="group" aria-label={t('remote.filter.tags')}>
              {tagChoices.map((tag) => {
                const on = activeTags.some((x) => x.toLowerCase() === tag.toLowerCase())
                return (
                  <button
                    type="button"
                    key={tag}
                    className={`chip rv-tag-filter${on ? ' on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleTag(tag)}
                  >
                    {tag}
                  </button>
                )
              })}
              {activeTags.length > 0 && (
                <button type="button" className="btn-text rv-tag-clear" onClick={() => setSelectedTags([])}>
                  {t('remote.filter.clearTags')}
                </button>
              )}
            </div>
          )}

          {nothingMatches && <p className="rv-nothing">{q ? t('remote.filter.nothing', { query }) : t('remote.filter.none')}</p>}

          {shownDistros.length > 0 && (
            <>
              <div className="eyebrow rv-eyebrow">{t('remote.list.wsl')}</div>
              <div role="listbox" aria-label={t('remote.list.wsl')} className="rv-rows">
                {shownDistros.map((d) => {
                  const claude = probes[`wsl:${d.name}`]?.claude
                  const conn = probes[`wsl:${d.name}`]?.conn
                  return (
                    <div key={d.name} {...rowProps({ kind: 'wsl', name: d.name }, () => onOpenWslSession(d.name), d.name)}>
                      <Dot state={wslDotState(d)} />
                      <span className="rv-name">{d.name}</span>
                      {d.isDefault && <span className="chip">{t('remote.list.default')}</span>}
                      <span className="rv-row-right">
                        {conn && !conn.ok ? (
                          <span className="rv-row-err">{t('remote.list.couldNotConnect')}</span>
                        ) : (
                          claude && !claude.ok && <span className="rv-row-note">{t('remote.list.noClaude')}</span>
                        )}
                        <span className="rv-row-meta">wsl -d {d.name}</span>
                      </span>
                    </div>
                  )
                })}
              </div>
            </>
          )}

          {/* Hidden distros are noise on the main list: one disclosure line, since the only
              thing you can do with them is show them again. */}
          {(kind === 'all' || kind === 'wsl') && hiddenDistros.length > 0 && (
            <div className="rv-hidden">
              <button type="button" className="rv-hidden-toggle" onClick={() => setShowHidden((v) => !v)} aria-expanded={showHidden}>
                <ChevronRight className={showHidden ? 'open' : ''} />
                {plural(t, 'remote.list.hidden', hiddenDistros.length)}
              </button>
              {showHidden &&
                hiddenDistros.map((d) => (
                  <div key={d.name} className="rv-row muted">
                    <span className="rv-name">{d.name}</span>
                    <span className="rv-row-right">
                      <span className="rv-row-note">{t('remote.list.outOfUsage')}</span>
                      <button type="button" className="btn-ghost small" onClick={() => setDistroHidden(d.name, false)}>
                        {t('remote.list.show')}
                      </button>
                    </span>
                  </div>
                ))}
            </div>
          )}

          {shownHosts.length > 0 && (
            <>
              <div className="eyebrow rv-eyebrow">{t('remote.list.ssh')}</div>
              {hostSections.length === 0 ? (
                <div role="listbox" aria-label={t('remote.list.ssh')} className="rv-rows">
                  {shownHosts.map(hostRow)}
                </div>
              ) : (
                hostSections.map(({ group, hosts: members }) => {
                  const key = group ? group.id : UNGROUPED_KEY
                  const label = group ? group.name : t('remote.groups.ungrouped')
                  // A filter shows its matches even inside a folded group.
                  const open = filtering || !foldedGroups.has(key)
                  return (
                    <div key={key} className="ctr-group rv-group">
                      <div className="rv-group-head">
                        <button type="button" className="ctr-group-head rv-group-toggle" aria-expanded={open} onClick={() => toggleGroupFold(key)}>
                          <ChevronRight className={`ctr-chevron${open ? ' open' : ''}`} />
                          <span className="ctr-group-name" title={label}>
                            {label}
                          </span>
                          {labs && group?.credentialId && (
                            <span className="ctr-group-icon" title={t('remote.groups.carries', { name: group.credentialName ?? '' })}>
                              <KeyIcon />
                            </span>
                          )}
                          <span className="ctr-group-count">{members.length}</span>
                        </button>
                        {group && (
                          <Menu
                            triggerClass="btn-ghost small rv-icon-btn"
                            triggerTitle={t('remote.groups.menu')}
                            ariaLabel={t('remote.groups.menu')}
                            triggerContent={<MoreIcon />}
                            items={[
                              { label: t('remote.groups.edit'), onClick: () => setGroupSheet({ kind: 'edit', id: group.id }) },
                              { label: t('remote.groups.deleteGroup'), danger: true, onClick: () => setGroupSheet({ kind: 'delete', id: group.id }) }
                            ]}
                          />
                        )}
                      </div>
                      {open && members.length > 0 && (
                        <div role="listbox" aria-label={label} className="rv-rows ctr-group-rows">
                          {members.map(hostRow)}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </>
          )}

          {/* Mounted even while filtered out or absent, so switching the filter does not list
              again, and so it finds out whether this computer has a runtime at all. */}
          <div style={{ display: showLocal ? undefined : 'none' }}>
            <ContainersPanel
              source={LOCAL_SOURCE}
              ready
              query={q}
              onOpen={(c, name, mode) => onOpenLocalContainer?.(c, name, mode)}
              onState={setLocal}
            />
          </div>
        </div>

        <div className={`slide-col ${colOpen ? 'open' : ''}`}>
          {(selDistro || selHost) && (
            <aside className="rv-col" aria-label={t('remote.col.aria')} ref={colRef}>
              {column()}
            </aside>
          )}
        </div>
      </div>

      {/* The host sheet steps aside while a credential opened from it is edited: two stacked
          sheets would both close on one Esc. Its state stays in `editing`. */}
      {editing && !credSheet && !groupSheet && (
        <Sheet
          title={editing.id ? t('remote.col.editHost') : t('remote.addHost')}
          width={520}
          onClose={() => setEditing(null)}
          footer={
            <>
              {writeError ? (
                <span className="rv-error-text rv-sheet-help" role="alert">
                  {writeError}
                </span>
              ) : (
                <span className="help rv-sheet-help">{t('remote.form.keys')}</span>
              )}
              <button type="button" className="btn-ghost" onClick={() => setEditing(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="btn-primary" onClick={save} disabled={!hostValid || saving}>
                {t('common.save')}
              </button>
            </>
          }
        >
          <div className="rv-form" onKeyDown={onFormKey}>
            <div className="form-group">
              <label>{t('remote.form.name')}</label>
              <input className="text-input" value={editing.name} placeholder={t('remote.form.namePlaceholder')} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus />
            </div>
            <div className="rv-form-row">
              <div className="form-group grow">
                <label>{t('remote.form.host')}</label>
                <input
                  className="text-input mono"
                  value={editing.host}
                  placeholder={t('remote.form.hostPlaceholder')}
                  onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                />
              </div>
              <div className="form-group rv-port">
                <label>{t('remote.form.port')}</label>
                <input
                  className="text-input mono"
                  type="number"
                  value={editing.port}
                  onChange={(e) => setEditing({ ...editing, port: Number(e.target.value) || 22 })}
                />
              </div>
            </div>
            <div className="form-group">
              <label>
                {t('remote.form.group')}
                <span className="optional">{t('remote.form.optional')}</span>
              </label>
              <Select
                value={editingGroup ? editingGroup.id : ''}
                disabled={groupLocked}
                onChange={(e) => {
                  if (e.target.value === NEW_GROUP) setGroupSheet({ kind: 'new' })
                  else setEditing({ ...editing, groupId: e.target.value || undefined })
                }}
              >
                <option value="">{t('remote.form.groupNone')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
                <option value={NEW_GROUP}>{t('remote.form.groupNew')}</option>
              </Select>
              {groupLocked && <p className="help">{t('remote.form.groupLocked')}</p>}
              {routeNote && <p className="help">{routeNote}</p>}
            </div>
            <div className="form-group">
                  <label>{t('remote.form.jump')}</label>
                  <Select
                    value={jumpValue}
                    disabled={isGateway && jumpValue === DIRECT_JUMP}
                    onChange={(e) => setEditing({ ...editing, jumpHostId: pickJump(e.target.value) })}
                  >
                    {editingGroup?.jumpHostId && (
                      <option value={INHERIT_JUMP}>
                        {t('remote.form.jumpInherit', { group: editingGroup.name, name: groupJump?.name ?? t('remote.form.jumpMissing') })}
                      </option>
                    )}
                    <option value={DIRECT_JUMP}>{t('remote.form.jumpDirect')}</option>
                    {jumpUnknown && <option value={jumpValue}>{t('remote.form.jumpMissing')}</option>}
                    {jumpChoices.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name}
                      </option>
                    ))}
                  </Select>
                  {jumpUnknown ? (
                    <p className="help rv-error-text">{t('remote.form.jumpMissing')}</p>
                  ) : (
                    <p className="help">{isGateway ? t('remote.form.jumpIsGateway') : t('remote.form.jumpHelp')}</p>
                  )}
            </div>
            {labs && (formGateway || editing.vpnId) && (
                  <VpnNeededField
                    gateway={formGateway}
                    value={vpnValue}
                    autoUp={!!editing.vpnAutoUp}
                    inherit={
                      editingGroup?.vpnId
                        ? { group: editingGroup.name, name: groupVpn?.name ?? t('remote.vpn.neededMissing'), autoUp: !!editingGroup.vpnAutoUp }
                        : undefined
                    }
                    help={t('remote.vpn.neededHelp')}
                    onChange={(value, autoUp) => {
                      const vpnId = pickVpn(value)
                      setEditing({ ...editing, vpnId, vpnAutoUp: vpnId ? autoUp : undefined })
                    }}
                  />
            )}
            {labs && (
              <div className="form-group">
                <label>{t('remote.form.authSource')}</label>
                <div className="seg-control">
                  <button type="button" className={source === 'own' ? 'on' : ''} onClick={() => source !== 'own' && setEditing(ownLoginFrom(editing))}>
                    {t('remote.form.authSource.own')}
                  </button>
                  <button
                    type="button"
                    className={linking ? 'on' : ''}
                    onClick={() => !linking && setEditing({ ...editing, authSource: 'credential', credentialId: editing.credentialId || (credentials[0]?.id ?? '') })}
                  >
                    {t('remote.form.authSource.shared')}
                  </button>
                  {/* Offered only in a group that carries a credential, or to show a host that
                      still inherits from one that no longer does. */}
                  {(inheriting || (editingGroup && groupCred)) && (
                    <button
                      type="button"
                      className={inheriting ? 'on' : ''}
                      title={
                        editingGroup && groupCred
                          ? t('remote.form.authSource.groupTitle', { group: editingGroup.name, credential: groupCred.name })
                          : undefined
                      }
                      onClick={() => !inheriting && setEditing({ ...editing, authSource: 'group', credentialId: undefined })}
                    >
                      {t('remote.form.authSource.group')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {!labs && (linking || inheriting) ? (
              // Set up with the features on: shown, not editable, and saved as it is.
              shownCred ? (
                <div className="form-group">
                  <label>{t('remote.form.credential')}</label>
                  <div className="rv-cred-summary">
                    <span>{shownCred.name}</span>
                    <span className="rv-cred-user">{shownCred.username}</span>
                    <span className="chip">{t(AUTH_CHIP[shownCred.authType])}</span>
                  </div>
                  <p className="help">{t(inheriting ? 'remote.form.inheritHelp' : 'remote.form.credentialHelp')}</p>
                </div>
              ) : (
                <p className="help rv-error-text">{t('remote.col.credentialMissing')}</p>
              )
            ) : inheriting ? (
              editingGroup && groupCred ? (
                <div className="form-group">
                  <div className="rv-cred-summary">
                    <span>{t('remote.form.authSource.groupTitle', { group: editingGroup.name, credential: groupCred.name })}</span>
                    <span className="rv-cred-user">{groupCred.username}</span>
                    <span className="chip">{t(AUTH_CHIP[groupCred.authType])}</span>
                  </div>
                  <p className="help">{t('remote.form.inheritHelp')}</p>
                </div>
              ) : (
                <p className="help rv-error-text">{t('remote.form.inheritUnavailable')}</p>
              )
            ) : linking ? (
              <>
                <div className="form-group">
                  <label>{t('remote.form.credential')}</label>
                  <Select
                    value={linkedCred ? linkedCred.id : ''}
                    onChange={(e) => {
                      if (e.target.value === NEW_CREDENTIAL) setCredSheet({ kind: 'new' })
                      else setEditing({ ...editing, credentialId: e.target.value })
                    }}
                  >
                    {!linkedCred && <option value="">{t('remote.form.credentialPick')}</option>}
                    {credentials.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                    <option value={NEW_CREDENTIAL}>{t('remote.form.credentialNew')}</option>
                  </Select>
                  {editing.credentialId && !linkedCred && <p className="help rv-error-text">{t('remote.col.credentialMissing')}</p>}
                </div>
                {linkedCred && (
                  <div className="form-group">
                    <div className="rv-cred-summary">
                      <span className="rv-cred-user">{linkedCred.username}</span>
                      <span className="chip">{t(AUTH_CHIP[linkedCred.authType])}</span>
                      <button type="button" className="btn-ghost small" onClick={() => setCredSheet({ kind: 'edit', id: linkedCred.id })}>
                        {t('remote.form.credentialEdit')}
                      </button>
                    </div>
                    <p className="help">{t('remote.form.credentialHelp')}</p>
                  </div>
                )}
              </>
            ) : (
              <LoginFields
                value={editing}
                onChange={(patch: Partial<LoginValue>) => setEditing({ ...editing, ...patch })}
                saved={savedOwnLogin}
                keys={keys}
                secretsEncrypted={secretsEncrypted}
              />
            )}
            <div className="form-group">
              <label>
                {t('remote.form.remotePath')}<span className="optional">{t('remote.form.optional')}</span>
              </label>
              <input
                className="text-input mono"
                value={editing.remotePath ?? ''}
                placeholder="/home/you/myrepo"
                onChange={(e) => setEditing({ ...editing, remotePath: e.target.value })}
              />
            </div>
            <div className="form-group">
              <label>
                {t('remote.form.claudePath')}<span className="optional">{t('remote.form.optional')}</span>
              </label>
              <input
                className="text-input mono"
                value={editing.claudePath ?? ''}
                placeholder="claude"
                onChange={(e) => setEditing({ ...editing, claudePath: e.target.value })}
              />
              <p className="help">{t('remote.form.claudePathHelp')}</p>
              {labs && <p className="help">{t('remote.form.cliPathHelp')}</p>}
            </div>
            {labs &&
              ([
                { field: 'codexPath', label: t('remote.form.codexPath'), command: 'codex' },
                { field: 'agyPath', label: t('remote.form.agyPath'), command: 'agy' }
              ] as const).map((c) => (
                <div className="form-group" key={c.field}>
                  <label>
                    {c.label}<span className="optional">{t('remote.form.optional')}</span>
                  </label>
                  <input
                    className="text-input mono"
                    value={editing[c.field] ?? ''}
                    placeholder={c.command}
                    onChange={(e) => setEditing({ ...editing, [c.field]: e.target.value })}
                  />
                  <p className="help">{t('remote.form.cliPathHelp')}</p>
                </div>
              ))}
            {labs && (
              <div className="form-group rv-toggle-row">
                <label>{t('remote.form.favorite')}</label>
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    checked={!!editing.favorite}
                    onChange={(e) => setEditing({ ...editing, favorite: e.target.checked })}
                    aria-label={t('remote.form.favorite')}
                  />
                  <span className="toggle-track">
                    <span className="toggle-thumb" />
                  </span>
                </label>
              </div>
            )}
            <div className="form-group rv-toggle-row">
              <label>{t('remote.form.production')}</label>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={!!editing.production}
                  onChange={(e) => setEditing({ ...editing, production: e.target.checked })}
                  aria-label={t('remote.form.production')}
                />
                <span className="toggle-track">
                  <span className="toggle-thumb" />
                </span>
              </label>
            </div>
            <p className="help rv-toggle-help">{t('remote.form.productionHelp')}</p>
            {labs && (
              <>
                <div className="form-group">
                  <label>
                    {t('remote.form.tags')}<span className="optional">{t('remote.form.optional')}</span>
                  </label>
                  <input
                    className="text-input"
                    value={tagsText}
                    placeholder={t('remote.form.tagsPlaceholder')}
                    onChange={(e) => setTagsText(e.target.value)}
                  />
                  <p className="help">{t('remote.form.tagsHelp')}</p>
                </div>
                <div className="form-group">
                  <label>
                    {t('remote.form.statusServices')}<span className="optional">{t('remote.form.optional')}</span>
                  </label>
                  <input
                    className="text-input mono"
                    value={statusServicesText}
                    placeholder={t('remote.form.statusServicesPlaceholder')}
                    onChange={(e) => setStatusServicesText(e.target.value)}
                    spellCheck={false}
                  />
                  <p className="help">{t('remote.form.statusServicesHelp')}</p>
                </div>
                <div className="form-group">
                  <label>
                    {t('remote.form.notes')}<span className="optional">{t('remote.form.optional')}</span>
                  </label>
                  <textarea
                    className="text-input rv-notes-input"
                    value={editing.notes ?? ''}
                    rows={6}
                    maxLength={20000}
                    placeholder={t('remote.form.notesPlaceholder')}
                    ref={(el) => {
                      if (el && focusNotesRef.current) {
                        focusNotesRef.current = false
                        el.focus()
                        el.scrollIntoView({ block: 'nearest' })
                      }
                    }}
                    onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                  />
                  <p className="help">{t('remote.form.notesHelp')}</p>
                </div>
              </>
            )}
            <PortForwardsEditor value={editing.forwards} onChange={(forwards) => setEditing({ ...editing, forwards })} />
            {labs && (
              <>
                {/* A gateway connects directly, so only a direct host offers VPNs (one that already
                    carries some keeps showing them, so they can be removed). */}
                {(jumpValue === DIRECT_JUMP || (editing.vpns?.length ?? 0) > 0) && (
                  <VpnProfilesEditor value={editing.vpns} onChange={(vpns) => setEditing({ ...editing, vpns })} />
                )}
              </>
            )}
          </div>
        </Sheet>
      )}

      {credSheet && (
        <CredentialsSheet
          start={credSheet}
          credentials={credentials}
          keys={keys}
          secretsEncrypted={secretsEncrypted}
          onClose={() => setCredSheet(null)}
          onChanged={credentialsChanged}
        />
      )}

      {groupSheet && (
        <GroupsSheet
          start={groupSheet}
          groups={groups}
          credentials={credentials}
          hosts={hosts}
          onClose={() => setGroupSheet(null)}
          onChanged={groupsChanged}
          onHostsChanged={setHosts}
        />
      )}

      {reportFor && (
        <OpsReportSheet
          runId={reportFor.runId}
          appSessionId={reportFor.appSessionId}
          runbookPath={reportFor.runbookPath}
          onClose={() => setReportFor(null)}
        />
      )}
    </div>
  )
}
