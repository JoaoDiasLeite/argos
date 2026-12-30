import * as pty from 'node-pty'
import { isOnPath } from './local-exe'
import { resolveExe } from './local-exe-pure'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { buildSubprocessEnv } from './auth'
import { cliShellArgs, unixShell } from './shell-env-pure'
import { t } from './i18n'
import { isLabsOn } from './labs'
import { chatLoginAnswered } from './labs-pure'
import { accountConfigDir, resolveClaudeBin } from './accounts'
import { providerAccountEnv } from './provider-accounts'
import { resolveCodex } from './providers/cli-resolve'
import { prepareCodexHomeFromToml } from './providers/codex'
import { getJumpFor, getSshTerminalCommand } from './ssh'
import { getHostWithSessionSecrets } from './sftp'
import type { SendSecretResult } from './remote-shell'
import { remoteCommandWord } from './ssh-host-pure'
import { trustAlias, trustKey } from './ssh-trust-pure'
import {
  appendTail,
  decideSecretSend,
  LoginChain,
  LAUNCH_LAST_RESORT_MS,
  LaunchHold,
  LoginHold,
  LOGIN_WINDOW_MS,
  matchSecretPrompt,
  secretHintFor,
  type HeldWriteSource,
  type LoginStep,
  SecretSendGuard,
  wantsForce,
  type PromptSelf,
  type SecretPromptKind
} from './secret-prompt-pure'
import { COALESCE_DELAY_MS, COALESCE_MAX_CHARS, OutputCoalescer } from './terminal-coalesce-pure'
import { BusyTracker, isMouseClick, isTerminalReport } from './terminal-busy-pure'
import { isApprovalNotification, OSC_NOTIFY_CODE, OscScanner } from './terminal-osc-pure'
import { isStatusQuery, OSC_STATUS_CODE, statusAnswer, waitReasonOf } from './terminal-status-pure'
import type { WaitReason } from '../shared/wait-reason'
import {
  agyEnsured,
  agyLaunch,
  claudeChain,
  claudeOpsFlags,
  INITIAL_PROMPT_ENV,
  initialPromptValue,
  RESUME_PROMPT_ENV,
  isOpsLaunch,
  OPS_LOCAL_ONLY_ERROR,
  OPS_NO_ANTIGRAVITY_ERROR,
  OPS_SETTINGS_FILE,
  opsPluginSettings,
  opsCliRefusal,
  opsLaunchRefusal,
  parseWslUnc,
  quoteArgs,
  quoteUnix,
  safeResumeId,
  typedLaunchLine,
  UnsafeShellArgError,
  withOpsEnvPrefix,
  type AgyLineMode,
  type OpsTerminalLaunch,
  type ShellKind
} from './terminal-ops-pure'
import { agyLineModeForLaunch } from './agy-install'

import { builtinRunbookDir } from './ops-builtin'
import { claudeSupportsOpsTools } from './claude-ops-probe'

export type { OpsTerminalLaunch } from './terminal-ops-pure'

/**
 * Embedded real terminal (PTY) support, so the user can run the actual interactive
 * `claude` CLI inside the app, reusing their existing Claude Code login/accounts.
 *
 * Terminals are keyed by a renderer-supplied id, always validated against a strict
 * charset before touching either map. Nothing in here ever throws across the IPC
 * boundary — every function is defensive and returns a failure shape instead.
 */

const terminals = new Map<string, pty.IPty>()
const shellKinds = new Map<string, ShellKind>()
// Remote-path/claude-path hints for SSH terminals, used by startCliInTerminal.
const sshMeta = new Map<string, { remotePath?: string; claudePath?: string }>()
// Deferred kills scheduled by a renderer effect cleanup. A StrictMode dev remount
// (mount -> cleanup -> mount) cancels its own deferred kill when create() reuses the
// still-live pty; a real close/switch has no follow-up create, so the kill fires.
const pendingKills = new Map<string, ReturnType<typeof setTimeout>>()
// Ids whose pty has already had its provider CLI auto-started, so a second
// terminalStartCli call against the same live pty (e.g. from a StrictMode remount) is a
// no-op instead of typing the launch command twice.
const launched = new Set<string>()
// Everything the pty has ever emitted, per id, capped at MAX_BUFFER_CHARS (oldest dropped).
// The renderer's xterm instance dies on unmount, so this is what a reattaching terminal
// replays to repaint its scrollback — the pty itself keeps running throughout.
const outputBuffers = new Map<string, string>()

// Output on its way to the renderer, held for about a frame so a burst of small pty chunks
// is one IPC message. The replay buffer above and the busy/OSC trackers still see every
// chunk at once; only the send is delayed.
const coalescers = new Map<string, OutputCoalescer>()

/** The replay buffer for a reattaching terminal. What is still waiting to be sent is already
 *  in it, so it is dropped rather than sent a second time to the terminal about to replay. */
function replayBuffer(id: string): string {
  coalescers.get(id)?.discard()
  return outputBuffers.get(id) ?? ''
}

function dropCoalescer(id: string): void {
  coalescers.get(id)?.discard()
  coalescers.delete(id)
}

// The ops launch each ops terminal was created with (OPS_AGENT_PLAN.md §9, batch 5b), so
// startCliInTerminal can apply it to a CLI it types in later, and the Codex CODEX_HOME
// overlay built for it, removed when the pty goes. Both are dropped by forgetOps.
const opsLaunches = new Map<string, OpsTerminalLaunch>()
const opsCleanups = new Map<string, () => void>()

function forgetOps(id: string): void {
  opsLaunches.delete(id)
  const cleanup = opsCleanups.get(id)
  opsCleanups.delete(id)
  try {
    cleanup?.()
  } catch {
    // best-effort
  }
}

// What each live pty was created with, so a re-create can tell "reattach to this" from
// "the chat's environment changed, respawn it" — see createTerminal.
const configs = new Map<string, string>()

// Is the CLI in each pty working? Every decision lives in terminal-busy-pure.ts — see
// there for why output is a sound proxy, and for the measurement behind it.
const busy = new BusyTracker()

// Notifications the CLI writes into its own pty — see terminal-osc-pure.ts.
const osc = new OscScanner()
const OSC_CODES = [OSC_NOTIFY_CODE, OSC_STATUS_CODE]

/** Ptys whose CLI reports its own state (terminal-status-pure.ts). Its word is exact, so
 *  for these neither OSC 9 nor the pty's output is read for the same thing. */
const reportsStatus = new Set<string>()

/**
 * Which ptys have asked for the user and not been answered yet, what each asked for, and
 * how its changes are announced.
 *
 * The renderer used to hold this alone, and clear it when the CLI looked busy again.
 * That reads the answer far too late, and often not at all: Codex keeps its elapsed-time
 * line ticking underneath the approval prompt, so the pty never falls quiet, and a chat
 * that never went idle has no idle->busy transition to notice when you answer it. The
 * mark then sat there for the rest of the turn — drawn on a chat that was already working
 * again. Here, the answer is in hand: it is a keystroke routed through writeTerminal, and
 * a keystroke is the first moment the user is demonstrably dealing with the prompt.
 */
const waiting = new Map<string, WaitReason>()
const notifiers = new Map<string, (id: string, reason: WaitReason | null) => void>()

/** Announce a change of state, and only a change — nothing downstream needs to hear that
 *  a chat which was not waiting is still not waiting. */
function setWaiting(id: string, reason: WaitReason | null): void {
  if ((waiting.get(id) ?? null) === reason) return
  if (reason) waiting.set(id, reason)
  else waiting.delete(id)
  notifiers.get(id)?.(id, reason)
}

/** What the CLI said about itself in one chunk of output, and the answer when it asked. */
function readCliSignals(id: string, p: pty.IPty, provider: 'claude' | 'codex' | 'gemini', chunk: string): void {
  for (const { code, payload } of osc.read(id, chunk, OSC_CODES)) {
    if (code === OSC_NOTIFY_CODE) {
      if (!reportsStatus.has(id)) setWaiting(id, isApprovalNotification(payload) ? 'permission' : null)
    } else if (isStatusQuery(payload)) {
      const answer = statusAnswer(process.platform, provider)
      try {
        if (answer) p.write(answer)
      } catch {
        // The pty went away as it asked; its exit is handled on its own.
      }
    } else {
      const reason = waitReasonOf(payload)
      if (reason === undefined) continue
      reportsStatus.add(id)
      setWaiting(id, reason)
    }
  }
}

/** The pty is gone. Drops the mark if it died while waiting, so a killed chat does not go
 *  on asking for an answer nothing can take. */
function forgetWaiting(id: string): void {
  setWaiting(id, null)
  notifiers.delete(id)
  reportsStatus.delete(id)
}

/** The ptys currently waiting on the user. */
export function waitingTerminals(): string[] {
  return [...waiting.keys()]
}

/** The same with what each waits for, for the renderer to seed itself from. */
export function waitingReasons(): { id: string; reason: WaitReason }[] {
  return Array.from(waiting, ([id, reason]) => ({ id, reason }))
}

/**
 * What main knows about a remote chat's ssh terminal, for its saved password: the host it was
 * spawned for (never taken from the renderer), the escape-free tail of its output, the last
 * prompt hint sent, and the one automatic login answer while it is still armed. The same
 * guard and choice as the Remote Session shells (remote-shell.ts) sit behind it, in
 * secret-prompt-pure.ts. Tied to the pty, so a replacement under the same id starts clean.
 */
interface SshSecretState {
  pty: pty.IPty
  hostId: string
  /** The host's user and address (not secret), for `user@host's password:`. */
  self: PromptSelf
  /** The host's key file with `~` expanded, as ssh names it in its passphrase prompt. */
  keyPath?: string
  tail: string
  hint: SecretPromptKind | null
  /** Every host the login goes through, the gateway first: whose prompt a line is. */
  steps: LoginStep[]
  login: LoginChain | null
  /** Holds the renderer's writes (the launch line above all) until the login settles; only
   *  when the login answer was armed at spawn, null once open. */
  hold: LoginHold | null
  holdTimer: ReturnType<typeof setTimeout> | null
  /** Holds the launch line alone while the user answers ssh themselves: whenever there is no
   *  `hold`. Null once the line went out. */
  launch: LaunchHold | null
  launchTimer: ReturnType<typeof setTimeout> | null
}

const sshSecrets = new Map<string, SshSecretState>()
const secretGuard = new SecretSendGuard()

export type TerminalSecretHintSink = (id: string, kind: SecretPromptKind | null) => void
let secretHintSink: TerminalSecretHintSink = () => {}

/** Where `terminal:secret-hint` events go (index.ts). A kind, never any text. */
export function setTerminalSecretHintSink(sink: TerminalSecretHintSink): void {
  secretHintSink = sink
}

function setSecretHint(id: string, st: SshSecretState, kind: SecretPromptKind | null): void {
  if (st.hint === kind) return
  st.hint = kind
  secretHintSink(id, kind)
}

function forgetSshSecrets(id: string): void {
  const st = sshSecrets.get(id)
  if (st?.holdTimer) clearTimeout(st.holdTimer)
  if (st?.launchTimer) clearTimeout(st.launchTimer)
  sshSecrets.delete(id)
  secretGuard.forget(id)
}

/** Writes what the hold released, in order. */
function flushHeld(st: SshSecretState, out: string[] | null): void {
  if (!out) return
  if (st.hold?.open) {
    st.hold = null
    if (st.holdTimer) clearTimeout(st.holdTimer)
    st.holdTimer = null
  }
  for (const data of out) {
    try {
      st.pty.write(data)
    } catch {
      // no-op
    }
  }
}

/** Types the launch line a LaunchHold let go, and drops the hold. */
function flushLaunch(st: SshSecretState, out: string[] | null): void {
  if (!out) return
  st.launch = null
  if (st.launchTimer) clearTimeout(st.launchTimer)
  st.launchTimer = null
  if (st.holdTimer) clearTimeout(st.holdTimer)
  st.holdTimer = null
  for (const data of out) {
    try {
      st.pty.write(data)
    } catch {
      // no-op
    }
  }
}

/** Looks again once the output has been still for long enough to type the launch line. */
function scheduleLaunch(id: string, st: SshSecretState): void {
  if (st.launchTimer) clearTimeout(st.launchTimer)
  st.launchTimer = null
  const wait = st.launch?.dueIn(Date.now())
  if (wait === null || wait === undefined) return
  st.launchTimer = setTimeout(() => {
    st.launchTimer = null
    if (sshSecrets.get(id) !== st || !st.launch) return
    flushLaunch(st, st.launch.settle(Date.now()))
    if (st.launch) scheduleLaunch(id, st)
  }, wait)
}

/** Whether a write to `p` may go now, or was queued by a login hold. */
function passesHold(id: string, p: pty.IPty, data: string, source: HeldWriteSource): boolean {
  const st = sshSecrets.get(id)
  if (!st || st.pty !== p) return true
  if (st.hold) return st.hold.write(data, source)
  if (!st.launch) return true
  if (source !== 'launch') {
    if (source === 'user') {
      st.launch.userWrote(data)
      scheduleLaunch(id, st)
    }
    return true
  }
  if (st.launch.write(data)) return true
  scheduleLaunch(id, st)
  return false
}

/** The CLI launch line (startCliInTerminal): straight to the pty, unless an ssh login is still
 *  being answered, in which case it waits for the shell (LoginHold). */
function writeLaunch(id: string, p: pty.IPty, data: string): void {
  if (passesHold(id, p, data, 'launch')) p.write(data)
}

/** Writes a secret to the ssh pty and treats the prompt as answered, so the next click needs a
 *  fresh prompt. Never logs or rethrows anything that could carry it. */
function writeSshSecret(id: string, st: SshSecretState, data: string): boolean {
  try {
    st.pty.write(data)
  } catch {
    return false
  }
  secretGuard.noteSent(id, Date.now())
  // A secret sent on a click answers the question on screen, as Enter from the user does.
  st.launch?.userWrote('\r')
  st.tail = ''
  setSecretHint(id, st, null)
  return true
}

/** A host's part in an ssh login: who its prompt names, and whether a saved secret (the
 *  password of a password host, the passphrase of a key host) can answer it. */
function loginStepFor(hostId: string, viaGatewayId?: string): LoginStep | null {
  const h = getHostWithSessionSecrets(hostId)
  if (!h) return null
  const keyPath = h.privateKeyPath ? h.privateKeyPath.replace(/^~(?=[\\/]|$)/, os.homedir()) : undefined
  const canAnswer = (h.authType === 'password' && !!h.password) || (h.authType === 'key' && !!h.passphrase && !!keyPath)
  // Behind a gateway ssh runs with HostKeyAlias, and names the alias in its prompt
  // (`user@argos-jump-…'s password:`), not the address.
  const scoped = viaGatewayId ? trustKey(h.host, h.port || 22, viaGatewayId) : null
  const shownHost = scoped ? trustAlias(scoped) : h.host
  return { hostId, self: { username: h.username, host: shownHost }, keyPath, canAnswer }
}

/** Starts tracking a freshly spawned ssh pty. The login answers are armed only when a host
 *  it logs in to (its gateway, then itself) has a secret ssh could ask for at login. */
function trackSshTerminal(id: string, p: pty.IPty, hostId: string): void {
  const lookup = getJumpFor(hostId)
  const gatewayId = lookup.ok && lookup.jump ? lookup.jump.id : undefined
  const target = loginStepFor(hostId, gatewayId)
  if (!target) return
  const gateway = gatewayId ? loginStepFor(gatewayId) : null
  const steps = gateway ? [gateway, target] : [target]
  const login = new LoginChain(steps, Date.now())
  // Answering ssh's login and holding the launch line are experimental: without them ssh asks
  // and the user types, as before 3.9.0. Tracked either way, for the prompt hint.
  const canAnswer = chatLoginAnswered(isLabsOn(), login.expected)
  const st: SshSecretState = {
    pty: p,
    hostId,
    self: target.self,
    keyPath: target.keyPath,
    tail: '',
    hint: null,
    steps,
    login: canAnswer ? login : null,
    // Nothing to answer keeps today's behaviour: no hold.
    hold: canAnswer ? new LoginHold(login.expected) : null,
    holdTimer: null,
    // Nothing answered for the user: only the launch line waits, for the shell.
    launch: canAnswer ? null : new LaunchHold(),
    launchTimer: null
  }
  if (st.hold) {
    st.holdTimer = setTimeout(() => {
      st.holdTimer = null
      if (sshSecrets.get(id) !== st || !st.hold) return
      flushHeld(st, st.hold.expire(promptOnTail(st) !== null))
    }, LOGIN_WINDOW_MS)
  } else {
    const expire = (last: boolean): void => {
      st.holdTimer = null
      if (sshSecrets.get(id) !== st || !st.launch) return
      flushLaunch(st, st.launch.expire(promptOnTail(st) !== null, last))
      // Still asked something: once more, past the time a server waits for a login.
      if (st.launch && !last) st.holdTimer = setTimeout(() => expire(true), LAUNCH_LAST_RESORT_MS - LOGIN_WINDOW_MS)
    }
    st.holdTimer = setTimeout(() => expire(false), LOGIN_WINDOW_MS)
  }
  sshSecrets.set(id, st)
}

/** The password prompt the tail ends on, the gateway's included. */
function promptOnTail(st: SshSecretState): ReturnType<typeof matchSecretPrompt> {
  if (st.login) return st.login.match(st.tail)
  for (const s of st.steps) {
    const m = matchSecretPrompt(st.tail, s.self)
    if (m) return m
  }
  return null
}

/** Output from an ssh pty: update the tail and the hint, and give a login answer if this is
 *  ssh's own login prompt (the gateway's or the target's) inside the window. */
function feedSshOutput(id: string, st: SshSecretState, data: string): void {
  st.tail = appendTail(st.tail, data)
  const prompt = promptOnTail(st)
  if (st.login) {
    const now = Date.now()
    // The store is read only when the last line looks like a prompt at all.
    const found = prompt ? st.login.answer(now, st.tail, (hostId) => getHostWithSessionSecrets(hostId)) : null
    if (!st.login.armed(now)) st.login = null
    if (found && writeSshSecret(id, st, found.secret + '\r')) {
      st.hold?.answered()
      return
    }
  }
  if (st.hold) flushHeld(st, st.hold.output(data, prompt !== null))
  if (st.launch) {
    flushLaunch(st, st.launch.output(data, st.tail, Date.now()))
    if (st.launch) scheduleLaunch(id, st)
  }
  // The hint lights "Send password", which sends this host's own secret: only its prompts.
  setSecretHint(id, st, secretHintFor(matchSecretPrompt(st.tail, st.self)))
}

/**
 * "Send password" in a remote chat's ssh terminal: the same decision as the Remote Session
 * shells (decideSecretSend), written to the pty. The secret is read from the store here,
 * written and dropped: never returned, logged or put in an event.
 */
export function terminalSendSecret(id: unknown, opts: unknown): SendSecretResult {
  if (!isSafeId(id)) return { ok: false, reason: 'unknown-shell' }
  const p = terminals.get(id)
  if (!p) return { ok: false, reason: 'unknown-shell' }
  const st = sshSecrets.get(id)
  if (!st || st.pty !== p) return { ok: false, reason: 'not-a-host-shell' }
  const now = Date.now()
  // Under the name ssh prints for this host (its HostKeyAlias behind a gateway).
  const h = getHostWithSessionSecrets(st.hostId)
  const decision = decideSecretSend(secretGuard, id, st.tail, h ? { ...h, host: st.self.host } : null, wantsForce(opts), now)
  if ('reason' in decision) return { ok: false, reason: decision.reason }
  // A click is the user taking over: no automatic answer after it.
  st.login = null
  return writeSshSecret(id, st, decision.write) ? { ok: true } : { ok: false, reason: 'unknown-shell' }
}

/**
 * Make the Codex TUI announce itself through OSC 9.
 *
 * `notification_method=osc9` is what puts the notification into the pty, where Argos can
 * see it, instead of into a desktop notifier it cannot. `notification_condition=always`
 * is the other half: the default notifies only while the terminal is unfocused, and an
 * embedded terminal's focus is not something the CLI can read reliably — a chat waiting
 * on approval in a pane you are not looking at would go unmarked.
 *
 * Passed per launch with `-c` and never written into the user's config.toml: this is
 * what Argos needs from the terminals it starts, not a change to how their codex behaves
 * everywhere else.
 */
const CODEX_NOTIFY_ARGS = [
  '-c',
  'tui.notification_method=osc9',
  '-c',
  'tui.notification_condition=always'
]

/** The ptys currently producing output, for the renderer to seed itself from. */
export function busyTerminals(): string[] {
  return busy.busyIds()
}

/**
 * Enough about each live pty to describe it in a list, kept beside the pty itself so
 * a listing never has to reach into the renderer for the labels.
 *
 * Deliberately not the full options object: this exists to be shown, and a listing
 * that carried the environment would be a listing that leaked an account id into the
 * renderer for every terminal at once.
 */
export interface TerminalInfo {
  id: string
  cwd: string
  provider: 'claude' | 'codex' | 'gemini'
  shell: ShellKind
  wslDistro?: string
  remoteHostId?: string
  createdAt: number
}
const terminalInfo = new Map<string, TerminalInfo>()

/**
 * Every pty this process currently holds.
 *
 * Note what is NOT needed here: any notion of how many panels are watching a given
 * terminal. FRIDAY counted sockets and closing one panel killed the stream for every
 * other one — the defect PLAN.md's "count consumers, not sockets" rule comes from.
 * Argos cannot have it, because unmounting a terminal view never kills anything: a
 * pty is torn down only by an explicit Restart, deleting its chat, or app quit (see
 * the cleanup comment in ChatTerminal). Several views can show one terminal and the
 * last one to leave takes nothing with it.
 */
export function listTerminals(): TerminalInfo[] {
  const out: TerminalInfo[] = []
  for (const id of terminals.keys()) {
    const info = terminalInfo.get(id)
    if (info) out.push(info)
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * Which providers have a live terminal in which environment: 'local' for this machine, or
 * the WSL distro's name. The CLI updater (cli-updates.ts) leaves a CLI alone while one of
 * these may be running it, since replacing its files under a running process can break the
 * session, and on Windows npm cannot overwrite files a running CLI holds open.
 *
 * SSH terminals are left out: their CLI runs on the server, which the updater never touches.
 * A WSL terminal opened on a share path got its distro from the path, not from the options,
 * so the path is read again the same way the spawn read it.
 */
export function liveTerminalEnvs(): { env: string; provider: TerminalInfo['provider'] }[] {
  const out: { env: string; provider: TerminalInfo['provider'] }[] = []
  for (const id of terminals.keys()) {
    const info = terminalInfo.get(id)
    if (!info || info.shell === 'ssh') continue
    if (info.shell === 'wsl') {
      const distro = info.wslDistro || parseWslUnc(info.cwd)?.distro
      if (distro) out.push({ env: distro, provider: info.provider })
    } else {
      out.push({ env: 'local', provider: info.provider })
    }
  }
  return out
}

/**
 * The pid of each named terminal's own pty process, for local shells only.
 *
 * Local only because this number is only useful next to this machine's process table:
 * a WSL or SSH terminal's CLI runs in a PID space where the same number belongs to an
 * unrelated process, and reading it as a relationship is exactly the mistake the
 * foreign-pid guards elsewhere exist to prevent. An id with no live pty is left out
 * rather than reported as 0.
 */
export function localTerminalPids(ids: string[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const id of ids) {
    if (!isSafeId(id)) continue
    const kind = shellKinds.get(id)
    if (kind !== 'pwsh' && kind !== 'powershell' && kind !== 'cmd' && kind !== 'unix') continue
    const pid = terminals.get(id)?.pid
    if (typeof pid === 'number' && pid > 0) out.set(id, pid)
  }
  return out
}

// The settings baked into a pty at spawn time (env, cwd, shell). cols/rows are deliberately
// excluded: a resize is handled by terminal:resize and is never a reason to respawn.
function configSignature(opts: CreateTerminalOptions): string {
  return JSON.stringify([
    opts.cwd ?? '',
    opts.accountId ?? '',
    opts.wslDistro ?? '',
    opts.remoteHostId ?? '',
    opts.provider ?? 'claude',
    // Whether this is an ops terminal, and for which config — but not the token: a
    // reattach that minted a fresh token must reuse the live pty, not end its run.
    opts.ops?.mcpConfigPath ?? ''
  ])
}

const MAX_BUFFER_CHARS = 200_000

function appendToBuffer(id: string, data: string): void {
  const next = (outputBuffers.get(id) ?? '') + data
  outputBuffers.set(id, next.length > MAX_BUFFER_CHARS ? next.slice(next.length - MAX_BUFFER_CHARS) : next)
}

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/

function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && SAFE_ID_RE.test(id)
}

export interface CreateTerminalOptions {
  cwd?: string
  /** The account id for the chat's provider (Claude account, CODEX_HOME account, or Gemini account). */
  accountId?: string
  /** If set, run the shell inside this WSL distro (matches a WSL chat's environment). */
  wslDistro?: string
  /** If set, connect over SSH to this stored host id (matches a remote chat's environment). */
  remoteHostId?: string
  /** Which CLI this terminal is for. Defaults to 'claude'. */
  provider?: 'claude' | 'codex' | 'gemini'
  /** The chat's Claude Code session id, when it HAS one — a conversation already exists
   *  under it, so launching claude should resume it. */
  resumeSessionId?: string
  /** The id this chat has reserved for a conversation that does not exist yet. Launching
   *  claude should CREATE under it (--session-id), not try to resume it. */
  pinSessionId?: string
  /** Launch the CLI as an ops client: the gate's env on the pty, and the CLI pointed at
   *  the ops MCP server only. Local shells only in this version — see opsLaunchRefusal. */
  ops?: OpsTerminalLaunch
  /** The chat's first message. A local Claude terminal that is about to CREATE its
   *  session puts it on the CLI's command line (see claudeChain) and says so in
   *  promptOnCommandLine; any other terminal ignores it and the renderer types it in.
   *  An ops terminal that RESUMES a session (a resumed intervention) puts it on the
   *  --resume step instead, and `resumeFallbackPrompt` on the create step behind it. */
  initialPrompt?: string
  /** Ops resume only: the first message for the chain's create step, should the resume
   *  fail (the variant for a model that remembers nothing). Set by main, not the renderer. */
  resumeFallbackPrompt?: string
  cols: number
  rows: number
}

let pwshAvailable: boolean | null = null

function hasPwsh(): boolean {
  // Looked up on PATH by Argos itself: `where` searches the current directory first.
  if (pwshAvailable === null) pwshAvailable = isOnPath('pwsh.exe')
  return pwshAvailable
}

// Best-effort PATH lookup for a bare command, used only for a diagnostic message —
// never for deciding whether to launch (that check would race the pty's own PATH).
function hasCommand(cmd: string): boolean {
  return isOnPath(cmd)
}

/**
 * Absolute path for a bare Windows executable name, so node-pty never has to resolve it.
 *
 * node-pty resolves a relative name itself, and gets it wrong in one specific case: if the
 * name also exists relative to *our own* process's current directory, it returns an empty
 * path and the spawn dies with a bare "File not found:". Argos auto-starts at login, and the
 * Run key hands the process C:/Windows/System32 as its cwd — so every shell that lives in
 * System32 (wsl.exe, cmd.exe) hit exactly that case while pwsh.exe, which does not, worked.
 * Resolving here leaves node-pty nothing to guess at.
 *
 * System32 first, then the absolute PATH entries (a relative one means "the current
 * directory" and is skipped; see local-exe-pure.ts). Not found keeps the bare name, which
 * is node-pty's own lookup: this is a shell the user asked for, not a helper Argos runs.
 */
export function resolveWindowsExe(name: string): string {
  if (process.platform !== 'win32' || path.isAbsolute(name)) return name
  const system32 = path.join(process.env.SystemRoot || 'C:/Windows', 'System32')
  // A bare name (`ssh`, as the remote chat terminal asks for) is looked up as `ssh.exe` too:
  // left to node-pty, it failed with "File not found" when the cwd was a home folder whose
  // name has a non-ASCII letter.
  const found = resolveExe(name, {
    path: [system32, process.env.PATH ?? process.env.Path ?? ''].join(';'),
    pathExt: '.exe;.com',
    platform: 'win32',
    exists: (file) => {
      try {
        return fs.statSync(file).isFile()
      } catch {
        return false // missing or unreadable PATH entry — keep looking
      }
    }
  })
  return found.ok ? found.path : name
}

/**
 * Where a local chat with no folder of its own starts: `~/argos`, made on first use.
 *
 * Not the home folder itself, on purpose. Claude Code never saves trust for the home
 * directory ("trust lasts for this run only"), so a chat started there met the trust
 * dialog every single time. A folder one level down is trusted once and remembered.
 * Falls back to home if the folder cannot be made — a prompt beats no terminal.
 */
/** Where an ops terminal's plugin overlay goes: beside its MCP config, removed with it. */
function opsSettingsPath(ops: OpsTerminalLaunch): string {
  return path.join(path.dirname(ops.mcpConfigPath), OPS_SETTINGS_FILE)
}

/**
 * Write the ops Claude's plugin overlay (opsPluginSettings) from the account's own
 * settings.json. Best-effort: unreadable settings or a failed write leave no file, and
 * the launch then goes without `--settings` rather than not at all.
 */
function writeOpsSettings(ops: OpsTerminalLaunch, configDir: string | null): void {
  const target = opsSettingsPath(ops)
  try {
    fs.rmSync(target, { force: true })
    const user = JSON.parse(fs.readFileSync(path.join(configDir ?? path.join(os.homedir(), '.claude'), 'settings.json'), 'utf8').replace(/^﻿/, ''))
    const overlay = opsPluginSettings(user)
    if (overlay) fs.writeFileSync(target, JSON.stringify(overlay), { encoding: 'utf-8', mode: 0o600 })
  } catch {
    // no settings, or not writable: no overlay
  }
}

/** The ops flags for this terminal, with `--settings` only when its overlay was written,
 *  and the base intervention's folder when the runbook runs added to it. */
function opsFlags(ops: OpsTerminalLaunch): string[] {
  const settings = opsSettingsPath(ops)
  return claudeOpsFlags(
    ops.mcpConfigPath,
    fs.existsSync(settings) ? settings : undefined,
    ops.onBase ? [builtinRunbookDir('intervention')] : [],
    process.platform
  )
}

function defaultChatDir(): string {
  const dir = path.join(os.homedir(), 'argos')
  try {
    fs.mkdirSync(dir, { recursive: true })
    return dir
  } catch {
    return os.homedir()
  }
}

function pickShell(): { shell: string; kind: ShellKind } {
  if (process.platform === 'win32') {
    if (hasPwsh()) return { shell: 'pwsh.exe', kind: 'pwsh' }
    return { shell: 'powershell.exe', kind: 'powershell' }
  }
  return { shell: unixShell(process.platform, process.env.SHELL), kind: 'unix' }
}

// parseWslUnc (terminal-ops-pure.ts) recognises a WSL share path, so a local chat pointed
// at a WSL folder still opens a terminal inside that distro (a local shell can't cd into a
// UNC path, and the session lives in WSL, not Windows).

export async function createTerminal(
  id: string,
  opts: CreateTerminalOptions,
  onData: (id: string, data: string) => void,
  onExit: (id: string, exitCode: number) => void,
  onBusy: (id: string, busy: boolean) => void,
  onNotify: (id: string, reason: WaitReason | null) => void
): Promise<{
  ok: boolean
  shell?: string
  cliLaunched?: boolean
  reused?: boolean
  buffer?: string
  error?: string
  promptOnCommandLine?: boolean
}> {
  if (!isSafeId(id)) return { ok: false, error: t('main.terminal.invalidId', { id: String(id) }) }
  // An ops chat must never fall back to an ungated CLI: a malformed launch, one on a CLI
  // that cannot be handed the ops server, or one in a shell the relay cannot reach Argos
  // from, is refused outright.
  if (opts.ops !== undefined && !isOpsLaunch(opts.ops)) {
    return { ok: false, error: t('main.terminal.invalidOpsLaunch') }
  }
  const opsRefusal = opsLaunchRefusal(opts, process.platform)
  if (opsRefusal) {
    const error =
      opsRefusal === OPS_LOCAL_ONLY_ERROR
        ? t('main.terminal.opsLocalOnly')
        : opsRefusal === OPS_NO_ANTIGRAVITY_ERROR
          ? t('main.terminal.opsNoAntigravity')
          : opsRefusal
    return { ok: false, error }
  }
  // Claude Code is launched behind a tool allowlist (claudeOpsFlags): one that cannot take
  // it is turned away, never started with the denylist alone. Only local shells get here.
  if (opts.ops && (opts.provider ?? 'claude') === 'claude') {
    const hasTools = await claudeSupportsOpsTools(resolveClaudeBin(), buildSubprocessEnv())
    if (opsCliRefusal(opts.provider, hasTools)) return { ok: false, error: t('main.terminal.opsCliTooOld') }
  }
  const ops = opts.ops

  const pendingKill = pendingKills.get(id)
  if (pendingKill) {
    // A pending deferred kill that gets cancelled here means the pty is being reused, so its
    // buffer must survive — only a kill that actually fires clears it.
    clearTimeout(pendingKill)
    pendingKills.delete(id)
  }
  const sig = configSignature(opts)
  const existing = terminals.get(id)
  if (existing) {
    if (configs.get(id) === sig) {
      // Benign re-create for an id that already has a live pty (StrictMode remount, a
      // redundant renderer create call, or a renderer reattaching after navigating away).
      // Reuse it rather than spawning a duplicate, and hand back the scrollback so the fresh
      // xterm instance can repaint what it missed.
      return {
        ok: true,
        shell: shellKinds.get(id),
        cliLaunched: launched.has(id),
        reused: true,
        buffer: replayBuffer(id)
      }
    }
    // Same id, different environment — the chat switched account/provider/distro/host/folder.
    // The live pty has the old one baked into its env and cwd, so reattaching would silently
    // keep running under the account the user just switched away from. Replace it instead.
    killTerminal(id)
  }
  launched.delete(id)
  // Fresh spawn — any buffer left over from a previous pty on this id is stale history.
  outputBuffers.delete(id)

  // What we were about to run, kept outside the try so the catch below can name it: node-pty
  // messages ("File not found:") say nothing about which shell or directory they refer to.
  let attempted = ''

  try {
    const env: Record<string, string> = { ...buildSubprocessEnv() }
    // Strip Claude Code's own runtime/session env vars. Otherwise a `claude` launched in
    // this terminal inherits the GUI's agent context (CLAUDECODE, entrypoint, SSE port,
    // a stray CLAUDE_CONFIG_DIR, etc.) and behaves as a nested session. Account config dir
    // is re-set explicitly below (local shells only).
    for (const k of Object.keys(env)) {
      if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE') || k === 'CLAUDE_CONFIG_DIR') {
        delete env[k]
      }
    }
    // Set below only when this launch carries a prompt, never inherited from Argos's own env.
    delete env[INITIAL_PROMPT_ENV]
    delete env[RESUME_PROMPT_ENV]
    let promptOnCommandLine = false

    const cols = Number.isInteger(opts.cols) && opts.cols > 0 ? opts.cols : 80
    const rows = Number.isInteger(opts.rows) && opts.rows > 0 ? opts.rows : 24

    let shell: string
    let shellArgs: string[] = []
    let kind: ShellKind
    let spawnCwd: string

    // Resolve the effective WSL target: an explicit WSL chat, or a folder that is a WSL
    // share (\\wsl.localhost\<distro>\..). The share form also gives us the Linux path.
    const fromUnc = process.platform === 'win32' ? parseWslUnc(opts.cwd) : null
    const wslDistro = opts.wslDistro || fromUnc?.distro
    const wslCwd = fromUnc
      ? fromUnc.linuxPath
      : opts.cwd && opts.cwd.startsWith('/')
        ? opts.cwd
        : undefined

    if (opts.remoteHostId) {
      // Remote SSH → hand off to the system ssh CLI with the stored host's connection
      // details. Windows/WSL env (CLAUDE_CONFIG_DIR, CLAUDE_BIN, provider account env) is
      // meaningless on the remote box, so leave it unset; the remote's own PATH/login
      // resolves the CLI.
      // Async: a server whose key Argos has not stored yet is checked (and trusted, through
      // the usual prompt) first. A refusal throws, and the catch below reports it.
      // The resolved ssh.exe, so a gateway's ProxyCommand runs the very same client.
      const ssh = await getSshTerminalCommand(opts.remoteHostId, process.platform === 'win32' ? resolveWindowsExe('ssh') : 'ssh')
      if (!ssh) {
        return {
          ok: false,
          error: t('main.terminal.noSshHost', { id: opts.remoteHostId })
        }
      }
      // Another create for this id (a remount, a redundant call) may have spawned while this
      // one waited on the trust check: reuse it, or replace it, as the check above would have.
      const raced = terminals.get(id)
      if (raced) {
        if (configs.get(id) === sig) {
          return { ok: true, shell: shellKinds.get(id), cliLaunched: launched.has(id), reused: true, buffer: replayBuffer(id) }
        }
        killTerminal(id)
      }
      shell = ssh.shell
      shellArgs = ssh.args
      kind = 'ssh'
      spawnCwd = os.homedir()
      sshMeta.set(id, { remotePath: ssh.remotePath, claudePath: ssh.claudePath })
    } else if (wslDistro && process.platform === 'win32') {
      // WSL → run inside that distro so it uses the distro's own claude, login, and session.
      // Windows CLAUDE_CONFIG_DIR/CLAUDE_BIN are meaningless in WSL, so leave them unset.
      shell = 'wsl.exe'
      shellArgs = ['-d', wslDistro]
      // No folder of its own (a remote session's shell): start in the distro user's
      // home, as a login would — wsl.exe would otherwise put it on /mnt/c/Users/<you>.
      shellArgs.push('--cd', wslCwd ?? '~')
      kind = 'wsl'
      spawnCwd = os.homedir()
    } else {
      const picked = pickShell()
      shell = picked.shell
      kind = picked.kind
      spawnCwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : defaultChatDir()
      const provider = opts.provider ?? 'claude'
      // Antigravity missing from this machine: the installer is run only once the user has
      // agreed (agy-install.ts), so the question comes before anything is spawned.
      let agyMode: AgyLineMode = 'launch'
      if (provider === 'gemini') {
        agyMode = await agyLineModeForLaunch()
        // Another create for this id may have spawned while the question was open.
        const raced = terminals.get(id)
        if (raced) {
          if (configs.get(id) === sig) {
            return { ok: true, shell: shellKinds.get(id), cliLaunched: launched.has(id), reused: true, buffer: replayBuffer(id) }
          }
          killTerminal(id)
        }
      }
      if (provider === 'claude') {
        const configDir = accountConfigDir(opts.accountId)
        if (configDir) {
          env.CLAUDE_CONFIG_DIR = configDir
          delete env.ANTHROPIC_API_KEY
        }
        env.CLAUDE_BIN = resolveClaudeBin()
      } else {
        Object.assign(env, providerAccountEnv(provider, opts.accountId))
      }

      if (ops) {
        // The relay the CLI spawns inherits this env, and finds Argos through it.
        Object.assign(env, ops.env)
        if (provider === 'codex') {
          // Codex reads MCP servers only from CODEX_HOME/config.toml, so the ops config
          // goes into an overlay home beside a copy of the account's login — the same
          // mechanism as the headless engine's MCP path. No overlay, no ops server: refuse
          // rather than start a codex that has its shell and not the gate.
          let toml: string
          try {
            toml = fs.readFileSync(ops.mcpConfigPath, 'utf8')
          } catch {
            return { ok: false, error: t('main.terminal.opsConfigUnreadable', { path: ops.mcpConfigPath }) }
          }
          const overlay = prepareCodexHomeFromToml(toml, env.CODEX_HOME || undefined, { persistAuth: true })
          if (!overlay.codexHome) {
            return { ok: false, error: t('main.terminal.codexHomeFailed') }
          }
          env.CODEX_HOME = overlay.codexHome
          opsCleanups.set(id, overlay.cleanup)
        } else {
          // Claude Code. Antigravity never gets here: opsLaunchRefusal turned it away.
          writeOpsSettings(ops, accountConfigDir(opts.accountId))
        }
      }

      // Local shell → run the provider CLI directly as the pty's own process, via the
      // shell's non-interactive mode, instead of spawning an interactive shell and typing
      // the launch command into it afterwards. Non-interactive mode prints no banner (no
      // "Windows PowerShell / Copyright…") and no command echo, so the very first pty
      // output is the CLI itself — nothing for the loading overlay to have to hide.
      // Resume what exists; create what doesn't. Both arrive as ids and look alike, so
      // which one the caller sent is the only thing that says which way round to try.
      const resumeId = safeResumeId(opts.resumeSessionId) || ''
      const pinId = resumeId ? '' : safeResumeId(opts.pinSessionId) || ''
      // The first message rides on the command line only when this launch creates the
      // session: never on a chat's resume, which already has its task. Codex and Gemini
      // type it (for Antigravity on purpose: see agyLaunch). The exception is an ops resume (a resumed intervention): a new run in an
      // old conversation, whose message goes on the --resume step, with the fallback
      // variant on the create step behind it (claudeChain's withResumePrompt).
      const opsResume = provider === 'claude' && !!resumeId && !!ops
      const prompt = provider === 'claude' && !resumeId ? initialPromptValue(kind, opts.initialPrompt) : null
      const resumePrompt = opsResume ? initialPromptValue(kind, opts.initialPrompt) : null
      const fallbackPrompt = resumePrompt ? initialPromptValue(kind, opts.resumeFallbackPrompt) : null
      const createPrompt = prompt ?? fallbackPrompt
      const cliCmd = buildCliInvocation(kind, provider, resumeId || pinId, id, !resumeId && !!pinId, ops, !!createPrompt, !!resumePrompt, agyMode)
      if (cliCmd && createPrompt) env[INITIAL_PROMPT_ENV] = createPrompt
      if (cliCmd && resumePrompt) env[RESUME_PROMPT_ENV] = resumePrompt
      if (cliCmd && (prompt || resumePrompt)) promptOnCommandLine = true
      if (cliCmd) {
        if (kind === 'pwsh' || kind === 'powershell') {
          shellArgs = ['-NoLogo', '-NoProfile', '-Command', cliCmd]
        } else if (kind === 'cmd') {
          shell = 'cmd.exe'
          shellArgs = ['/d', '/q', '/c', cliCmd]
        } else {
          // macOS: a login shell, as Terminal.app starts one; Linux: plain `-c`, with the
          // rc files' PATH already merged into env (see cliShellArgs).
          shellArgs = cliShellArgs(process.platform, shell, cliCmd)
        }
        // The CLI is launched as part of this very spawn — a subsequent startCliInTerminal
        // call for this id (e.g. a stray renderer call, or a StrictMode remount) is a no-op.
        launched.add(id)
      }
    }

    // macOS: a plain local shell also starts as a login shell (`zsh -l`), as in Terminal.app.
    if (process.platform === 'darwin' && kind === 'unix' && shellArgs.length === 0) shellArgs = ['-l']

    const cliLaunched = launched.has(id)

    let p: pty.IPty
    attempted = `${shell} in ${spawnCwd}`
    try {
      p = pty.spawn(resolveWindowsExe(shell), shellArgs, { name: 'xterm-color', cols, rows, cwd: spawnCwd, env })
    } catch (err) {
      // conpty resolves the shell by name through the pty's own PATH, so a shell `where`
      // claimed to exist can still fail here — a Store app-execution alias for pwsh is a
      // reparse-point stub that spawns as "File not found". Fall back to the shell Windows
      // always ships rather than leaving the chat with no terminal at all.
      if (kind !== 'pwsh') throw err
      pwshAvailable = false
      shell = 'powershell.exe'
      kind = 'powershell'
      p = pty.spawn(resolveWindowsExe(shell), shellArgs, { name: 'xterm-color', cols, rows, cwd: spawnCwd, env })
    }

    notifiers.set(id, onNotify)
    // Everything this pty is about to print — the interactive shell's banner, or the whole
    // start-up paint of a CLI launched as the pty's own process — it prints because we just
    // spawned it, and it has been given nothing to do. Opening a chat, or restoring a
    // window full of them, is not those chats working.
    busy.noteLaunch(id)
    busy.watch(id, (tid, working) => {
      // Output starting again after a silence is the backstop for an answer that reached
      // the CLI without passing through writeTerminal — an approval that timed out, or one
      // answered in a terminal Argos is not the one writing to. Safe against the
      // notification's own frame: noteOutput runs before osc.feed below, so the chunk that
      // raises the mark has already been counted as work by the time it is raised.
      // A CLI that reports its own state says so itself, and may well paint while it waits.
      if (working && !reportsStatus.has(tid)) setWaiting(tid, null)
      onBusy(tid, working)
    })
    dropCoalescer(id)
    const coal = new OutputCoalescer((data) => onData(id, data), {
      delayMs: COALESCE_DELAY_MS,
      maxChars: COALESCE_MAX_CHARS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    coalescers.set(id, coal)
    p.onData((d) => {
      // A superseded pty (replaced above because the environment changed) can still flush a
      // final chunk as it dies. Dropping it keeps the replacement's buffer and screen clean.
      if (terminals.get(id) !== p) return
      appendToBuffer(id, d)
      busy.noteOutput(id)
      readCliSignals(id, p, opts.provider ?? 'claude', d)
      const sshState = sshSecrets.get(id)
      if (sshState && sshState.pty === p) feedSshOutput(id, sshState, d)
      coal.push(d)
    })
    p.onExit((e) => {
      // Exit arrives asynchronously, so a pty we replaced can report its death *after* its
      // replacement is already registered under the same id. Cleaning up here would then wipe
      // the live pty's state and tell the renderer the new terminal had exited, so only the
      // pty currently registered for this id is allowed to.
      if (terminals.get(id) !== p) return
      busy.forget(id)
      osc.forget(id)
      forgetWaiting(id)
      // The last of the output goes out before the exit, so the screen is complete when the
      // renderer is told the process is gone.
      coalescers.get(id)?.flush()
      coalescers.delete(id)
      onExit(id, e.exitCode)
      forgetOps(id)
      terminals.delete(id)
      shellKinds.delete(id)
      sshMeta.delete(id)
      forgetSshSecrets(id)
      launched.delete(id)
      outputBuffers.delete(id)
      configs.delete(id)
      terminalInfo.delete(id)
      const t = pendingKills.get(id)
      if (t) {
        clearTimeout(t)
        pendingKills.delete(id)
      }
    })

    terminals.set(id, p)
    shellKinds.set(id, kind)
    // A fresh ssh pty (never a reused one, which returned above): its login may be answered.
    if (kind === 'ssh' && opts.remoteHostId) trackSshTerminal(id, p, opts.remoteHostId)
    if (ops) opsLaunches.set(id, ops)
    configs.set(id, sig)
    terminalInfo.set(id, {
      id,
      cwd: opts.cwd ?? '',
      provider: opts.provider ?? 'claude',
      shell: kind,
      wslDistro: opts.wslDistro,
      remoteHostId: opts.remoteHostId,
      createdAt: Date.now()
    })

    return { ok: true, shell: kind, cliLaunched, ...(promptOnCommandLine ? { promptOnCommandLine } : {}) }
  } catch (err) {
    // The spawn failed after the Codex overlay (if any) was made, and no exit will come
    // to remove it — do it here.
    forgetOps(id)
    // A value the launch line could not carry whole: refused before anything was spawned.
    if (err instanceof UnsafeShellArgError) return { ok: false, error: t('main.terminal.unsafeArgument', { arg: err.arg }) }
    const msg = err instanceof Error ? err.message.trim() : String(err)
    const reason = msg.replace(/:$/, '') || t('main.terminal.spawnFailed')
    return { ok: false, error: attempted ? `${reason} (${attempted})` : reason }
  }
}

export function writeTerminal(id: string, data: string): void {
  if (!isSafeId(id)) return
  if (typeof data !== 'string') return
  const p = terminals.get(id)
  if (!p) return
  if (isTerminalReport(data)) {
    // Not typing: xterm telling the CLI it was focused, where the pointer is, or answering
    // one of its queries. What the CLI paints in reply is a redraw, and it says nothing
    // about an approval having been answered — unless it is a click, which in a
    // full-screen CLI can pick an option.
    busy.noteReport(id)
    if (isMouseClick(data)) setWaiting(id, null)
  } else {
    busy.noteWrite(id)
    // Typing into a chat that was waiting on you IS the answer — whatever the keystroke
    // means to the CLI, the user is there dealing with it, so the mark has done its job
    // and comes off now rather than whenever the CLI next happens to look busy.
    setWaiting(id, null)
    // The same goes for an ssh login: once the user types, the prompt is theirs to answer.
    const sshState = sshSecrets.get(id)
    if (sshState) sshState.login = null
  }
  // While an ssh login is held, keys wait for the shell (or, at a prompt the auto-answer left
  // to the user, go straight to it: they are the password), and query answers are dropped.
  if (!passesHold(id, p, data, isTerminalReport(data) ? 'report' : 'user')) return
  try {
    p.write(data)
  } catch {
    // no-op
  }
}

export function resizeTerminal(id: string, cols: number, rows: number): void {
  if (!isSafeId(id)) return
  if (!Number.isInteger(cols) || cols <= 0) return
  if (!Number.isInteger(rows) || rows <= 0) return
  const p = terminals.get(id)
  if (!p) return
  // A full-screen CLI answers SIGWINCH by repainting everything, and the renderer resizes
  // on every mount, pane-splitter drag and font change — ChatTerminal even nudges the size
  // twice on reattach precisely to force that repaint. None of it is the CLI working.
  busy.noteRedraw(id)
  try {
    p.resize(cols, rows)
  } catch {
    // no-op
  }
}

export function killTerminal(id: string): { ok: boolean } {
  if (!isSafeId(id)) return { ok: false }
  const t = pendingKills.get(id)
  if (t) {
    clearTimeout(t)
    pendingKills.delete(id)
  }
  launched.delete(id)
  // The terminal is genuinely going away (this also covers the deferred kill, which fires
  // through here), so its replay history goes with it.
  outputBuffers.delete(id)
  dropCoalescer(id)
  configs.delete(id)
  const p = terminals.get(id)
  if (!p) {
    forgetOps(id)
    return { ok: false }
  }
  try {
    p.kill()
  } catch {
    // no-op
  }
  // killTerminal drops the pty from `terminals` itself, so the onExit handler above bails
  // out before it can clean up — the busy state has to be cleared from here.
  busy.forget(id)
  osc.forget(id)
  forgetWaiting(id)
  terminals.delete(id)
  shellKinds.delete(id)
  sshMeta.delete(id)
  forgetSshSecrets(id)
  terminalInfo.delete(id)
  forgetOps(id)
  return { ok: true }
}

// quoteArgs / quoteUnix live in terminal-ops-pure.ts, beside their tests.

// Build the command line to run the provider CLI directly as the pty's own process (local
// shell kinds only — pwsh/powershell/cmd/unix). Unlike claudeLaunchCommand below, there's no
// interactive shell session to clear first: the shell never gets to print a banner or echo a
// command, because it's invoked non-interactively (-Command / /c / -c) purely to exec the CLI.
// Returns null for a kind this isn't meant for (wsl/ssh use the interactive startCliInTerminal
// path instead).
function buildCliInvocation(
  kind: ShellKind,
  provider: 'claude' | 'codex' | 'gemini',
  sessionId: string,
  id: string,
  createFirst = false,
  ops?: OpsTerminalLaunch,
  withPrompt = false,
  withResumePrompt = false,
  agyMode: AgyLineMode = 'launch'
): string | null {
  if (kind !== 'pwsh' && kind !== 'powershell' && kind !== 'cmd' && kind !== 'unix') return null

  if (provider === 'claude') {
    // Pin the chat's identity with a three-step chain, not just a resume-or-fresh pair:
    // `--resume` fails on a session id nothing has written yet, and `--session-id` fails on
    // one that already exists, so trying both covers whichever direction this id is in. The
    // trailing bare `claude` is only for a CLI too old to know `--session-id` — it still
    // gets a working terminal instead of an error, just without the pinned id.
    //
    // `createFirst` decides which end of the chain is tried first, and it is not a
    // micro-optimisation: the step that loses prints its refusal into the terminal before
    // the next one runs, so a brand-new chat led with --resume greeted the user with a red
    // “No conversation found with session ID: …” every single time. Leading with the step
    // expected to succeed keeps the fallback for what it is — a fallback.
    //
    // An ops launch adds its flags to every step of the chain (claudeChain), so no
    // fallback can start a Claude that has its own shell and not the ops server.
    //
    // `withPrompt`: the chat's first message, read from INITIAL_PROMPT_ENV on the pty, goes
    // to the create step as Claude Code's own positional prompt. The CLI submits it itself
    // once it is ready (after the folder-trust question, if any), where typing it into the
    // TUI raced the input box's mount. `withResumePrompt` (ops resume only): the same for
    // the --resume step, from RESUME_PROMPT_ENV.
    const extra = ops ? quoteArgs(kind, opsFlags(ops)) : ''
    return claudeChain(kind, sessionId, createFirst, extra, undefined, withPrompt, withResumePrompt)
  }

  if (provider === 'gemini') {
    // Gemini chats open Antigravity (Google's latest agentic CLI) instead of the older
    // `gemini` CLI. Its launch command is `agy` — a bare command resolved from the shell's
    // own PATH (including a Windows .cmd shim), so no node-entry resolution is needed.
    // `sessionId` is a conversation to resume only when it is not a pinned id to create
    // under (createFirst): agy takes no id for a new conversation, so a pin means nothing
    // to it.
    // Behind a check that installs it first when this machine does not have it (agyEnsured),
    // as far as the user agreed to that (agyMode: agy-install.ts).
    return agyEnsured(kind, agyLaunch(createFirst ? '' : sessionId), agyMode)
  }

  // codex
  const { command, prefixArgs } = resolveCodex()
  // A bare `codex` (no resolved node entry) depends on it being on this process's PATH —
  // silently unlike the npm-entry path. We can't inject a diagnostic into the CLI's own
  // stdout with a direct spawn (there's no interactive shell to type into first), so just
  // proceed: the shell itself will print its own "not recognized"/"command not found" error,
  // which is visible and good enough. `id` is unused here but kept for signature symmetry
  // with the interactive path (sshMeta-style per-terminal lookups would key off it).
  void id
  const argv = [command, ...prefixArgs, ...CODEX_NOTIFY_ARGS]
  // A bare `codex` may be npm's codex.cmd; `node` is node.exe, which reads its arguments once.
  const line = quoteArgs(kind, argv, command !== 'node')
  return kind === 'pwsh' || kind === 'powershell' ? `& ${line}` : line
}

// Build the shell-specific command line that launches claude, clearing the shell's
// screen first (so the shell banner and the echoed launch command never show through the
// loading overlay) and, when the chat has an id, pinning the CLI to it — see the chain in
// buildCliInvocation above for why it is resume-then-create-then-bare rather than a pair.
// All of it happens at the shell level, before the overlay is ever lifted. Shared by the
// initial launch in startCliInTerminal below.
function claudeLaunchCommand(
  kind: ShellKind,
  id: string,
  sessionId: string,
  createFirst = false,
  ops?: OpsTerminalLaunch
): string {
  // Same ordering question as buildCliInvocation, for the same reason: whichever step
  // goes first prints its refusal into the terminal when it is the wrong one. The chain
  // itself is claudeChain's, with the ops flags (if any) on every step.
  const extra = ops ? quoteArgs(kind, opsFlags(ops)) : ''
  if (kind === 'pwsh' || kind === 'powershell') {
    return `Clear-Host; ${claudeChain(kind, sessionId, createFirst, extra)}\r`
  }
  if (kind === 'cmd') {
    return `cls & ${claudeChain(kind, sessionId, createFirst, extra)}\r`
  }
  // wsl and ssh: the pty's env stays on this side of the hop, so the ops env travels as
  // assignments in front of every step. Unreachable in this version — createTerminal
  // refuses ops there, because a WSL distro cannot open a Windows named pipe and the relay
  // never runs on a server — but kept so lifting that refusal cannot drop the token.
  // Both are typed into an interactive shell, which typedLaunchLine ends with the chain.
  if (kind === 'wsl') {
    const bin = ops ? withOpsEnvPrefix('claude', ops.env) : 'claude'
    return typedLaunchLine(claudeChain(kind, sessionId, createFirst, extra, bin))
  }
  if (kind === 'ssh') {
    // Remote box has no CLAUDE_BIN — use the host's configured claude path (or bare
    // `claude` on its PATH), from the working directory the host was set up for.
    const meta = sshMeta.get(id)
    // Both are typed into the remote shell: the path is one quoted word, and `--` keeps a
    // folder that starts with `-` from reading as a cd option.
    const base = meta?.claudePath ? remoteCommandWord(meta.claudePath) : 'claude'
    const bin = ops ? withOpsEnvPrefix(base, ops.env) : base
    const cd = meta?.remotePath ? `cd -- ${quoteUnix(meta.remotePath)} && ` : ''
    const chain = claudeChain(kind, sessionId, createFirst, extra, bin)
    if (!sessionId) return typedLaunchLine(`${cd}${chain}`)
    // Wrap the whole chain in parens so it runs as a single unit after the one-time cd,
    // rather than re-prefixing cd onto each fallback.
    return typedLaunchLine(cd ? `${cd}( ${chain} )` : chain)
  }
  return `clear; ${claudeChain(kind, sessionId, createFirst, extra)}\n`
}

/**
 * What startCliInTerminal's Antigravity line is to do about a missing `agy`, asked of the
 * user first when it matters: only a local shell whose CLI has not been launched yet. A
 * WSL distro or an SSH host never gets the installer, so nothing is asked for them.
 */
export async function agyModeForTerminal(id: string): Promise<AgyLineMode> {
  const kind = shellKinds.get(id)
  if (!kind || kind === 'wsl' || kind === 'ssh' || launched.has(id)) return 'launch'
  return agyLineModeForLaunch()
}

export function startCliInTerminal(
  id: string,
  provider: 'claude' | 'codex' | 'gemini',
  resumeSessionId?: string,
  pinSessionId?: string,
  agyMode: AgyLineMode = 'launch'
): { ok: boolean } {
  if (!isSafeId(id)) return { ok: false }
  const p = terminals.get(id)
  const kind = shellKinds.get(id)
  if (!p || !kind) return { ok: false }
  if (launched.has(id)) return { ok: true }
  const ops = opsLaunches.get(id)
  // Codex and Gemini find their ops server through the pty's env (the CODEX_HOME overlay,
  // the system settings path), which does not cross a wsl/ssh hop. Unreachable today —
  // createTerminal refuses ops off a local shell, and launches local CLIs itself — but a
  // CLI typed in over a hop without its ops config would be an ungated one, so refuse.
  if (ops && provider !== 'claude' && (kind === 'wsl' || kind === 'ssh')) return { ok: false }
  launched.add(id)
  // The CLI's start-up paint (and the echo of the command below) belongs to the launch,
  // not to a turn — the wsl/ssh counterpart of the noteLaunch in createTerminal, and the
  // one that matters most there: the CLI starts over a distro or an SSH hop, so its paint
  // arrives late and in pieces.
  busy.noteLaunch(id)
  try {
    if (provider === 'claude') {
      // Pin the CLI to the chat's own Claude Code session id when we have one, else start
      // fresh. Which of resume and create applies is decided by the shell command line
      // itself (see claudeLaunchCommand) — no need to watch the pty's output from here.
      const resumeId = safeResumeId(resumeSessionId) || ''
      const pinId = resumeId ? '' : safeResumeId(pinSessionId) || ''
      writeLaunch(id, p, claudeLaunchCommand(kind, id, resumeId || pinId, !resumeId && !!pinId, ops))
      return { ok: true }
    }

    // Codex/Gemini launch fresh — no resume support in these CLIs' interactive mode.

    // Gemini chats open Antigravity (Google's latest agentic CLI) instead of the older
    // `gemini` CLI. Its launch command is `agy` — a bare command resolved from PATH by
    // the interactive shell (including a Windows .cmd shim), so no node-entry resolution
    // is needed.
    // Clear the shell screen before typing any launch command below, so the shell banner
    // (and the echoed command itself) never shows through the loading overlay — same
    // reasoning as claudeLaunchCommand's Clear-Host/cls/clear prefix.
    const clear =
      kind === 'pwsh' || kind === 'powershell' ? 'Clear-Host; ' : kind === 'cmd' ? 'cls & ' : 'clear; '

    if (provider === 'gemini') {
      // Over a wsl/ssh hop the shell ends with the CLI, as for claude (typedLaunchLine).
      if (kind === 'wsl' || kind === 'ssh') writeLaunch(id, p, typedLaunchLine('agy'))
      else p.write(`${clear}${agyEnsured(kind, 'agy', agyMode)}${kind === 'unix' ? '\n' : '\r'}`)
      return { ok: true }
    }

    if (kind === 'wsl' || kind === 'ssh') {
      // Use the distro's/remote's own CLI on PATH — the Windows node-entry resolution
      // doesn't apply there. Only codex reaches this: claude and gemini both returned
      // above. The notification flags come along for the same reason they do locally,
      // and are safe against an older CLI over there — codex ignores a config key it
      // does not recognise, and refuses only a bad value for one it does.
      writeLaunch(id, p, typedLaunchLine([provider, ...CODEX_NOTIFY_ARGS].map(quoteUnix).join(' ')))
      return { ok: true }
    }

    const { command, prefixArgs } = resolveCodex()
    // A bare `codex` (no resolved node entry) depends on it being on this process's PATH —
    // silently unlike the npm-entry path, so check and say so instead of a bare shell.
    if (command === 'codex' && prefixArgs.length === 0 && !hasCommand('codex')) {
      p.write(`\r\n\x1b[33mcodex not found on PATH — install with: npm i -g @openai/codex\x1b[0m\r\n`)
    }
    const argv = [command, ...prefixArgs, ...CODEX_NOTIFY_ARGS]
    const line = quoteArgs(kind, argv, command !== 'node')
    if (kind === 'pwsh' || kind === 'powershell') {
      p.write(`${clear}& ${line}\r`)
    } else if (kind === 'cmd') {
      p.write(`${clear}${line}\r`)
    } else {
      p.write(`${clear}${line}\n`)
    }
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

export function killAllTerminals(): void {
  for (const t of pendingKills.values()) clearTimeout(t)
  pendingKills.clear()
  launched.clear()
  outputBuffers.clear()
  for (const id of [...coalescers.keys()]) dropCoalescer(id)
  configs.clear()
  for (const [id, p] of terminals) {
    try {
      p.kill()
    } catch {
      // no-op
    }
    terminals.delete(id)
    shellKinds.delete(id)
    sshMeta.delete(id)
    forgetSshSecrets(id)
    forgetOps(id)
  }
}
