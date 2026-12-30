/**
 * What each of the app's windows may ask main for, kept free of Electron so it is tested.
 *
 * Every window loads the same preload, so the pill, the toast, the pet, the assistant and a
 * popped-out chat could all reach every channel. None of them needs the ones listed here:
 * they answer ops prompts or drive an intervention, touch files on this computer or a server,
 * store secrets, or change what an agent CLI runs. Those are served to the main window only (and the toast for the
 * approvals it shows). The list is closed on purpose: a channel not named here is open to
 * every window, as before, and a new window gets nothing from this list until it is added.
 */

/** Which window a call came from, as far as these rules care. */
export type WindowKind = 'main' | 'toast' | 'server' | 'other'

const MAIN: readonly WindowKind[] = ['main']
const MAIN_AND_TOAST: readonly WindowKind[] = ['main', 'toast']
// A server's own window (server-window.ts): its files, its shell and its readings, and only
// for the server it was opened on (SERVER_HOST_ARG below).
const MAIN_AND_SERVER: readonly WindowKind[] = ['main', 'server']

/** Channel -> the windows that may call it. */
export const GUARDED_CHANNELS: ReadonlyMap<string, readonly WindowKind[]> = new Map<string, readonly WindowKind[]>([
  // Ops prompts: the toast shows tool approvals while the main window is away, never a
  // password or an operator ask.
  ['agent:approval-response', MAIN_AND_TOAST],
  ['ops:pending', MAIN_AND_TOAST],
  // The interventions still running, read back by a reloaded main window: their tasks and
  // the terminals their prompts are keyed by. The toast shows approvals, not workspaces.
  ['ops:running', MAIN],
  ['ops:secret-response', MAIN],
  ['ops:operator-response', MAIN],
  // "Run on the server" on an operator ask: opens the operator's own terminal on a server
  // with a command on its line, so only a click in the main window, where the card is.
  ['ops:operator-terminal', MAIN],
  ['ssh:secret-response', MAIN],
  // The rest of the interventions: opening a run on a terminal (it hands back the relay's
  // token), stopping one, the Scripts list and a reference typed into a live run, the
  // runbooks and the ledger read back, the reports saved, the files, folders and links
  // opened, and a model asked to explain a command. Only the main window shows the
  // Interventions workspace, its start screen and the Settings that read the ledger.
  ['ops:terminal-session', MAIN],
  ['ops:stop', MAIN],
  ['ops:scripts', MAIN],
  ['ops:script-source', MAIN],
  ['ops:reference', MAIN],
  ['ops:explain-command', MAIN],
  ['ops:builtin-runbook', MAIN],
  ['ops:load-runbook', MAIN],
  ['ops:scan-runbooks', MAIN],
  ['ops:open-runbook-file', MAIN],
  ['ops:open-folder', MAIN],
  ['ops:runs', MAIN],
  ['ops:session-events', MAIN],
  ['ops:report', MAIN],
  ['ops:save-report', MAIN],
  ['ops:verify', MAIN],
  ['ops:ledger-info', MAIN],
  ['ops:base-proposal', MAIN],
  ['ops:open-base-issue', MAIN],
  // A long prompt written to a file a chat's terminal is told to read: the main window's
  // chats (the standup), not a popped-out one.
  ['prompts:write', MAIN],
  // Files on this computer.
  ['fs:read-dir', MAIN],
  ['fs:read-text', MAIN],
  ['fs:write-file', MAIN],
  ['fs:mkdir', MAIN],
  ['fs:rename', MAIN],
  ['fs:delete', MAIN],
  // Files and shells on a server.
  ['sftp:upload', MAIN_AND_SERVER],
  ['sftp:download', MAIN_AND_SERVER],
  ['sftp:read', MAIN_AND_SERVER],
  ['sftp:write', MAIN_AND_SERVER],
  ['sftp:mkdir', MAIN_AND_SERVER],
  ['sftp:rename', MAIN_AND_SERVER],
  ['sftp:delete', MAIN_AND_SERVER],
  // Dropping a server's connection: the main window's, once its last tab on it closes.
  ['sftp:disconnect', MAIN],
  ['remote-shell:write', MAIN_AND_SERVER],
  // A reading of a server (the Status pane and the server sheet), and starting, stopping or
  // measuring its containers: the main window, or the window of that very server.
  ['remote:status', MAIN_AND_SERVER],
  ['remote:specs', MAIN_AND_SERVER],
  ['remote:activity', MAIN_AND_SERVER],
  ['containers:action', MAIN_AND_SERVER],
  ['containers:compose-action', MAIN_AND_SERVER],
  ['containers:stats', MAIN_AND_SERVER],
  // Opening a server in a window of its own: asked from the main window only.
  ['server-window:open', MAIN],
  ['remote-shell:send-secret', MAIN],
  ['remote-shell:elevate', MAIN],
  // Saved servers, their secrets and keys.
  ['ssh:save', MAIN],
  ['ssh:delete', MAIN],
  ['ssh:credential-save', MAIN],
  ['ssh:credential-delete', MAIN],
  ['ssh:keys-generate', MAIN],
  ['ssh:trust-forget', MAIN],
  ['vpn:up', MAIN],
  // What the agent CLIs run and log in with.
  ['config:set-hooks', MAIN],
  ['config:set-permissions', MAIN],
  ['cc:project-rule-set', MAIN],
  ['mcp:upsert', MAIN],
  ['mcp:remove', MAIN],
  ['notify-hook:install', MAIN],
  ['auth:set-api-key', MAIN],
  ['accounts:add', MAIN],
  ['accounts:remove', MAIN],
  ['provider-accounts:add', MAIN],
  ['provider-accounts:remove', MAIN],
  // The default model every new chat starts on, and the spending limits: set from the main
  // window's settings and usage view only.
  ['config:set-default-model', MAIN],
  ['config:set-limits', MAIN],
  // The Planner's and the sprint board's model runs (paid, and the backlog import reads the
  // forge through the user's own MCP server), and stopping one; the week and the sprints
  // as saved. Only the main window shows the Planner, so only it starts, stops or saves.
  ['planner:assist', MAIN],
  ['standup:generate', MAIN],
  ['sprint:backfill', MAIN],
  ['planner:cancel', MAIN],
  ['planner:save', MAIN],
  ['sprint:save', MAIN],
  ['sprint:delete', MAIN],
  // The whole profile in or out.
  ['profile:export', MAIN],
  ['profile:import', MAIN]
])

/** Whether a window of `kind` may call `channel`. Channels outside the list stay open. */
export function senderMayUse(channel: string, kind: WindowKind): boolean {
  const allowed = GUARDED_CHANNELS.get(channel)
  return !allowed || allowed.includes(kind)
}

/**
 * The channels that name a server, and where: the position of the server's id among the
 * arguments. A server window is bound to one server when main opens it, and may name no other
 * on any of these, the unguarded ones included (connecting, listing, the containers).
 */
export const SERVER_HOST_ARG: ReadonlyMap<string, number> = new Map<string, number>([
  ['sftp:connect', 0],
  ['sftp:list', 0],
  ['sftp:read', 0],
  ['sftp:write', 0],
  ['sftp:mkdir', 0],
  ['sftp:rename', 0],
  ['sftp:delete', 0],
  ['sftp:download', 0],
  ['sftp:upload', 0],
  ['sftp:history', 0],
  ['remote:containers', 0],
  ['remote:status', 0],
  ['remote:specs', 0],
  ['remote:activity', 0],
  ['containers:action', 0],
  ['containers:compose-action', 0],
  ['containers:stats', 0],
  ['ssh:secret-flags', 0],
  ['ssh:forward-stop', 0],
  ['remote-shell:create', 1]
])

/**
 * Whether a server window bound to `boundHost` may make this call: on a channel that names a
 * server, only its own. Other channels are not this rule's to decide. A window with no server
 * (`boundHost` empty) passes none of them.
 */
export function serverWindowMayCall(channel: string, boundHost: string | null, args: readonly unknown[]): boolean {
  const at = SERVER_HOST_ARG.get(channel)
  if (at === undefined) return true
  return !!boundHost && args[at] === boundHost
}

/** Thrown back to a window that called a channel it may not: its invoke rejects. */
export const REFUSED_MESSAGE = 'not available in this window'

type Listener = (event: { sender: unknown }, ...args: unknown[]) => unknown

/** The two registration methods of ipcMain this guards (the shape, so a fake can stand in). */
export interface IpcRegistrar {
  handle(channel: string, listener: Listener): void
  on(channel: string, listener: Listener): unknown
}

/**
 * Makes every later `handle`/`on` registration of a guarded channel check its caller first:
 * an invoke from a window that may not use it rejects, a send is dropped. Other channels are
 * registered untouched (the same listener, so removeListener still finds it). A server window
 * is held to its own server on every channel that names one. Installed once,
 * before the handlers register; one place, so the modules that own the handlers keep theirs.
 */
export function guardRegistrar(
  target: IpcRegistrar,
  kindOf: (sender: unknown) => WindowKind,
  serverHostOf: (sender: unknown) => string | null = () => null
): void {
  const guarded = (channel: string): boolean => GUARDED_CHANNELS.has(channel) || SERVER_HOST_ARG.has(channel)
  const allowed = (channel: string, sender: unknown, args: readonly unknown[]): boolean => {
    const kind = kindOf(sender)
    if (!senderMayUse(channel, kind)) return false
    return kind !== 'server' || serverWindowMayCall(channel, serverHostOf(sender), args)
  }
  const handle = target.handle.bind(target)
  const on = target.on.bind(target)
  target.handle = (channel, listener) => {
    if (!guarded(channel)) return handle(channel, listener)
    return handle(channel, (event, ...args) => {
      if (!allowed(channel, event.sender, args)) throw new Error(REFUSED_MESSAGE)
      return listener(event, ...args)
    })
  }
  target.on = (channel, listener) => {
    if (!guarded(channel)) return on(channel, listener)
    return on(channel, (event, ...args) => {
      if (!allowed(channel, event.sender, args)) return
      return listener(event, ...args)
    })
  }
}

// ─── Ops prompts, per request ──────────────────────────────────────────────────

/** An approval is answered by the main window, or by the toast while the toast shows it. */
export function approvalAnswerAllowed(kind: WindowKind, shownInToast: boolean): boolean {
  return kind === 'main' || (kind === 'toast' && shownInToast)
}

export interface PendingPrompts {
  approvals: Record<string, unknown>[]
  secrets: Record<string, unknown>[]
  hostSecrets: Record<string, unknown>[]
  operatorAsks: Record<string, unknown>[]
  toastApprovalIds: string[]
}

/** What `ops:pending` hands a window: everything to the main one, only the approvals it shows
 *  to the toast, nothing to any other. */
export function pendingFor(kind: WindowKind, all: PendingPrompts): PendingPrompts {
  if (kind === 'main') return all
  const onToast = kind === 'toast' ? new Set(all.toastApprovalIds) : new Set<string>()
  return {
    approvals: all.approvals.filter((a) => typeof a.approvalId === 'string' && onToast.has(a.approvalId)),
    secrets: [],
    hostSecrets: [],
    operatorAsks: [],
    toastApprovalIds: [...onToast]
  }
}

// ─── Web permissions ───────────────────────────────────────────────────────────

/**
 * The web permissions a page may get without asking anyone, besides the microphone (which has
 * its own rules, assistant-speech-pure.ts): copying to the clipboard, which the terminals and
 * every "Copy" button do. Anything else a page asks for is refused.
 */
const GRANTED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write'])

export function permissionGranted(permission: string): boolean {
  return GRANTED_PERMISSIONS.has(permission)
}

// ─── Navigation ────────────────────────────────────────────────────────────────

// Schemes that are safe to hand to the OS. Anything else — file:, smb:, or an
// arbitrary registered protocol handler (ms-msdt:, search-ms:, …) — can execute
// code on click, and chat markdown links come straight from model output.
const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function isSafeExternalUrl(url: string): boolean {
  try {
    return SAFE_EXTERNAL_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return false
  }
}

/**
 * Whether an in-window navigation to `url` stays in the app: only a dev build's reload of its
 * own dev server. A packaged build loads files and never follows the dev variable, whatever
 * the environment says.
 */
export function navigationStaysInApp(url: string, devUrl: string | undefined, isDev: boolean): boolean {
  return isDev && !!devUrl && url.startsWith(devUrl)
}
