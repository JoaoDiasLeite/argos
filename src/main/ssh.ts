import { app, safeStorage } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { Client, ConnectConfig } from 'ssh2'
import { randomUUID } from 'crypto'
import { isEndpointKeyStored, trustedKnownHostsPath, verifyHostKey, type TrustVia } from './ssh-trust'
import { sshOptionPath, trustAlias, trustKey } from './ssh-trust-pure'
import { t } from './i18n'
import { plural } from '../shared/i18n'
import { keyNeedsPassphrase } from './connect-auth-pure'
import { createEncryptedListStore } from './encrypted-list-store'
import {
  cleanHostFields,
  hostFieldProblem,
  hostFieldProblemKey,
  mergeSecrets,
  stripSecrets,
  toPublicHost,
  remoteCommandWord,
  sshDestinationArgs,
  type HostsRead,
  type SecretField,
  type SshHost,
  type SshHostPublic
} from './ssh-host-pure'
import {
  buildProxyCommand,
  hostIdsUsingJump,
  jumpSaveProblem,
  resolveJump,
  type JumpProblem,
  type JumpSaveProblem
} from './ssh-jump-pure'
import type { Duplex } from 'stream'

export type { SshAuthType, SshHost, SshHostPublic } from './ssh-host-pure'

/** What the renderer sends: `undefined` keeps a stored secret, `null` clears it. */
export type SshHostInput = Omit<SshHost, 'id' | SecretField> & {
  id?: string
} & { [K in SecretField]?: string | null }

const hostStore = createEncryptedListStore<SshHost>(path.join(app.getPath('userData'), 'ssh-hosts.bin'), 'ssh', {
  unreadable: 'main.ssh.hostsUnreadable',
  saveFailed: 'main.ssh.hostsSaveFailed'
})

export type HostsWriteResult = { ok: true; hosts: SshHostPublic[] } | { ok: false; error: string }

function updateHosts(mutate: (hosts: SshHost[]) => SshHost[]): HostsWriteResult {
  const res = hostStore.update(mutate)
  return res.ok ? { ok: true, hosts: listHosts() } : res
}

/** Whether saved secrets are really encrypted: on Linux without a keyring Electron reports
 * encryption as available but uses a hard-coded key ('basic_text'). */
export function secretStorageState(): { encrypted: boolean; backend?: string } {
  const available = safeStorage.isEncryptionAvailable()
  if (process.platform !== 'linux') return { encrypted: available }
  let backend: string | undefined
  try {
    backend = safeStorage.getSelectedStorageBackend()
  } catch {
    backend = undefined
  }
  return { encrypted: available && backend !== 'basic_text', backend }
}

/** The hosts as the renderer sees them, never a secret, with the name of the gateway each
 *  one goes through (or that the one it names cannot be used). */
export function listHosts(): SshHostPublic[] {
  const stored = hostStore.readOrEmpty()
  return stored.map((h) => {
    const pub = toPublicHost(h)
    const jump = resolveJump(h, stored)
    if (!jump.ok) return { ...pub, jumpMissing: true }
    if (!jump.jump) return pub
    return { ...pub, jumpHostName: jump.jump.name, jumpViaId: jump.jump.id }
  })
}

/** The message for a jump that does not resolve. */
function jumpProblemMessage(problem: JumpProblem | JumpSaveProblem, hosts: readonly SshHost[], jumpHostId?: string, riders = 0): string {
  if (problem === 'self') return t('main.ssh.jump.self')
  if (problem === 'unknown') return t('main.ssh.jump.unknown')
  if (problem === 'isGateway') return plural(t, 'main.ssh.jump.isGateway', riders)
  const name = hosts.find((h) => h.id === jumpHostId)?.name ?? ''
  return t('main.ssh.jump.chained', { name })
}

/**
 * The save's jump check, on the list as it would be after the save (the host replaced or
 * added): its own gateway must resolve, and a host other servers go through must stay direct.
 * An unreadable hosts file is left to the write itself, which refuses it.
 */
function checkJumpOnSave(next: SshHost): string | null {
  const read = hostStore.read()
  if (!read.ok) return null
  const after = read.hosts.some((h) => h.id === next.id) ? read.hosts.map((h) => (h.id === next.id ? next : h)) : [...read.hosts, next]
  const problem = jumpSaveProblem(next.id, after)
  if (!problem) return null
  const named = resolveJump(next, after)
  return jumpProblemMessage(problem, after, named.ok ? undefined : named.jumpHostId, hostIdsUsingJump(next.id, after).length)
}

function genId(): string {
  return `ssh_${randomUUID()}`
}

export function saveHost(raw: SshHostInput): HostsWriteResult {
  const fields = stripSecrets(cleanHostFields({ ...raw, username: typeof raw.username === 'string' ? raw.username : '' }))
  const problem = hostFieldProblem(fields)
  if (problem) return { ok: false, error: t(hostFieldProblemKey(problem)) }
  // The id is settled before the write so the jump check can place the host in the list.
  const id = fields.id || genId()
  const jumpError = checkJumpOnSave({ ...fields, id })
  if (jumpError) return { ok: false, error: jumpError }
  return updateHosts((hosts) => {
    const idx = hosts.findIndex((h) => h.id === id)
    const prev = idx >= 0 ? hosts[idx] : undefined
    const secrets = mergeSecrets(prev, raw)
    if (idx >= 0) {
      hosts[idx] = { ...fields, id, ...secrets }
    } else {
      hosts.push({ ...fields, id, ...secrets })
    }
    return hosts
  })
}

/**
 * Deletes a host no other host goes through. A gateway still in use is refused: its riders
 * would be left pointing at nothing. Read strictly, so an unreadable file never passes for
 * "nobody uses it".
 */
export function deleteHost(id: string): HostsWriteResult {
  const read = hostStore.read()
  if (!read.ok) return { ok: false, error: t('main.ssh.hostsUnreadable', { error: read.error, file: hostStore.file }) }
  const riders = hostIdsUsingJump(id, read.hosts).length
  if (riders > 0) return { ok: false, error: plural(t, 'main.ssh.jump.inUse', riders) }
  return updateHosts((hosts) => hosts.filter((h) => h.id !== id))
}

/** The ids of the hosts that connect through `gatewayId`, for closing them with it. */
export function hostIdsBehindGateway(gatewayId: string): string[] {
  return hostIdsUsingJump(gatewayId, hostStore.readOrEmpty())
}

export interface ConnectOptions {
  /** The gateway the connection rides, so the host key is trusted under its scope. */
  via?: TrustVia
}

export function buildConnectConfig(h: SshHost, opts: ConnectOptions = {}): ConnectConfig {
  const conf: ConnectConfig = {
    host: h.host,
    port: h.port || 22,
    username: h.username,
    readyTimeout: 120000,
    // A session left idle (its tab in the background while you work in a chat) is what a
    // NAT drops first, and the shell channels and every process under them go with it.
    // ssh2 sends nothing on its own; this is `ServerAliveInterval 15` /
    // `ServerAliveCountMax 4` for the ssh CLI — one minute of silence before giving up.
    keepaliveInterval: 15000,
    keepaliveCountMax: 4,
    hostVerifier: (key: Buffer, callback: (valid: boolean) => void) => {
      verifyHostKey(h.host, h.port || 22, key, opts.via).then(callback, () => callback(false))
    }
  }
  if (h.authType === 'password') {
    conf.password = h.password
  } else if (h.authType === 'key' && h.privateKeyPath) {
    conf.privateKey = fs.readFileSync(h.privateKeyPath)
    if (h.passphrase) conf.passphrase = h.passphrase
  } else if (h.authType === 'agent') {
    conf.agent =
      process.env.SSH_AUTH_SOCK ||
      (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined)
  }
  return conf
}

/** Dials `conn` for `h`. Throws what buildConnectConfig or ssh2's connect throws (an
 *  unreadable or unparsable key). With `sock` (a channel through a gateway, see
 *  openJumpSocket) the connection rides it instead of dialling `h.host`; the host key is
 *  still checked against `h.host:h.port`, under the gateway's scope. */
export function connectClient(conn: Client, h: SshHost, opts: ConnectOptions = {}, sock?: Duplex): void {
  const conf = buildConnectConfig(h, opts)
  if (sock) conf.sock = sock
  conn.connect(conf)
}

// ─── Jump hosts (gateways) ──────────────────────────────────────────────────

/** Opens (or reuses) the pooled connection of a saved host. Set by sftp.ts, which owns the
 *  pool, so a gateway's connection is shared by everything that goes through it and keeps
 *  its own login, including a password asked for when it opened. */
export type JumpDialer = (hostId: string, interactive: boolean) => Promise<{ ok: true; conn: Client } | { ok: false; error: string }>
export interface JumpPool {
  dial: JumpDialer
  /** Whether the host has a pooled connection, live or still opening. */
  isPooled: (hostId: string) => boolean
  /** Closes a gateway's pooled connection that a background check opened, unless a session
   *  tab or a pooled rider holds it by now. */
  release: (hostId: string) => void
}
let jumpPool: JumpPool | null = null
export function setJumpPool(pool: JumpPool): void {
  jumpPool = pool
}

export type JumpLookup = { ok: true; jump: SshHost | null } | { ok: false; error: string }

/**
 * The gateway a saved host connects through, or null for direct. A jump that does not
 * resolve (itself, a deleted host, a gateway behind another gateway) is an error, checked
 * before anything dials: never silently direct, which would send the login to the wrong
 * network, and waiting on its own pooled entry would never end.
 */
export function getJumpFor(hostId: string): JumpLookup {
  const hosts = hostStore.readOrEmpty()
  const h = hosts.find((x) => x.id === hostId)
  if (!h) return { ok: true, jump: null }
  const res = resolveJump(h, hosts)
  if (!res.ok) return { ok: false, error: jumpProblemMessage(res.problem, hosts, res.jumpHostId) }
  return { ok: true, jump: res.jump }
}

export type JumpSocket = { ok: true; sock?: Duplex; gateway?: Client; via?: TrustVia } | { ok: false; error: string }

/**
 * The socket a connection to `host` rides: none for a direct host, or a channel opened from
 * its gateway's pooled connection to `host:port` (what `ssh -J` does). Each failure says which
 * hop failed. `interactive` is whether the gateway may ask for its password if it is not
 * connected yet; a background check that cannot connect it without asking reports it as not
 * connected instead.
 */
export async function openJumpSocket(host: SshHost, interactive: boolean): Promise<JumpSocket> {
  const gw = await reachGateway(host.id, interactive)
  if (!gw.ok) return gw
  if (!gw.gateway) return { ok: true }
  return forwardThroughGateway(gw.gateway, host)
}

/** A reached gateway: its pooled connection and name; or none for a direct host. */
export type GatewayReach = { ok: true; gateway?: { conn: Client; id: string; name: string } } | { ok: false; error: string }

/** The first half of openJumpSocket: the host's gateway connected (or reused), not yet any
 *  channel through it. Split so a Remote Session asks for the gateway's password before the
 *  target's, and holds no idle channel to the target while the user types. */
export async function reachGateway(hostId: string, interactive: boolean): Promise<GatewayReach> {
  const lookup = getJumpFor(hostId)
  if (!lookup.ok) return lookup
  const jump = lookup.jump
  if (!jump) return { ok: true }
  if (!jumpPool) return { ok: false, error: t('main.ssh.jump.gatewayFailed', { name: jump.name, error: 'not available' }) }
  const gw = await jumpPool.dial(jump.id, interactive)
  if (!gw.ok) {
    return {
      ok: false,
      error: interactive
        ? t('main.ssh.jump.gatewayFailed', { name: jump.name, error: gw.error })
        : t('main.ssh.jump.notConnected', { name: jump.name, error: gw.error })
    }
  }
  return { ok: true, gateway: { conn: gw.conn, id: jump.id, name: jump.name } }
}

/** The second half: a channel from the gateway to `host:port`, for the target's connection to
 *  ride. A refusal here is the target's (or the gateway's network's), and says so. */
export function forwardThroughGateway(gateway: { conn: Client; id: string; name: string }, host: SshHost): Promise<JumpSocket> {
  const port = host.port || 22
  return new Promise<JumpSocket>((resolve) => {
    const unreachable = (error: string): void =>
      resolve({ ok: false, error: t('main.ssh.jump.targetUnreachable', { name: gateway.name, target: `${host.host}:${port}`, error }) })
    try {
      // The gateway's sshd opens the TCP connection to the target; the originator address is
      // only informational for it.
      gateway.conn.forwardOut('127.0.0.1', 0, host.host, port, (err, stream) => {
        if (err) unreachable(err.message)
        else resolve({ ok: true, sock: stream, gateway: gateway.conn, via: { id: gateway.id, name: gateway.name } })
      })
    } catch (e) {
      // A gateway connection that closed between the pool handing it over and now.
      unreachable(e instanceof Error ? e.message : String(e))
    }
  })
}

/**
 * A clearer message for the background checks when the failure is a secret nobody saved: a
 * password host without its password, or an encrypted key without its passphrase. Those
 * hosts are asked for it when a session opens, so "authentication failed" would mislead.
 */
function explainCheckFailure(h: SshHost, message: string): string {
  // Only an authentication failure: an unreachable server must still say so.
  if (h.authType === 'password' && !h.password && /authentication/i.test(message)) return t('main.ssh.noSavedPassword')
  if (h.authType === 'key' && !h.passphrase && keyNeedsPassphrase(message)) return t('main.ssh.noSavedPassphrase')
  return message
}

/** Every saved host as stored, with its secrets, for a profile export. A failed read is an
 *  error, not an empty list. */
export function readHostsWithSecrets(): HostsRead<SshHost> {
  return hostStore.read()
}

/** Replace the saved hosts through `mutate`, re-encrypted for this machine. Fail-closed,
 *  like every other write here. For a profile import. */
export function updateHostsWith(mutate: (hosts: SshHost[]) => SshHost[]): HostsWriteResult {
  return updateHosts(mutate)
}

/** A saved host, with its secrets, for the paths that connect. */
export function getHost(id: string): SshHost | null {
  return hostStore.readOrEmpty().find((h) => h.id === id) ?? null
}

/**
 * Build an interactive `ssh` CLI invocation for a stored host, for the embedded terminal
 * to spawn directly (distinct from the headless ssh2 connection `runRemote` uses for
 * one-shot `claude -p` calls). Password auth has no non-interactive flag here — the user
 * is prompted by `ssh` itself inside the terminal.
 *
 * The CLI checks the server against the keys Argos trusts, not `~/.ssh/known_hosts`: an
 * endpoint whose full key is not stored yet goes through testConnection first (the same
 * trust prompt as every other first use), and a server Argos does not trust is an error
 * here rather than a terminal that opens anyway.
 */
export async function getSshTerminalCommand(
  hostId: string,
  sshPath = 'ssh'
): Promise<{ shell: string; args: string[]; remotePath?: string; claudePath?: string } | null> {
  const h = getHost(hostId)
  if (!h) return null
  // Checked again here, not only on save: a host can arrive through a profile import or a
  // hosts file written by an older version.
  const problem = hostFieldProblem(h)
  if (problem) throw new Error(t(hostFieldProblemKey(problem)))
  const lookup = getJumpFor(hostId)
  if (!lookup.ok) throw new Error(lookup.error)
  const jump = lookup.jump
  if (jump) {
    const jumpProblem = hostFieldProblem(jump)
    if (jumpProblem) throw new Error(t('main.ssh.jump.gatewayFailed', { name: jump.name, error: t(hostFieldProblemKey(jumpProblem)) }))
    // The inner ssh checks the gateway against the same trusted list, so its key must be
    // there first, learnt the usual way (the trust prompt) like the target's below.
    const jumpPort = jump.port || 22
    if (!isEndpointKeyStored(jump.host, jumpPort)) {
      const check = await testConnection(jump.id)
      if (!isEndpointKeyStored(jump.host, jumpPort)) {
        const why = check.ok ? t('main.ssh.notTrusted') : `${t('main.ssh.notTrusted')} (${check.message})`
        throw new Error(t('main.ssh.jump.gatewayFailed', { name: jump.name, error: why }))
      }
    }
  }
  const port = h.port || 22
  // Behind a gateway the target is trusted under that gateway's scope, and the ssh CLI finds
  // it by alias (the generated known_hosts lists it only that way).
  const scopedKey = jump ? trustKey(h.host, port, jump.id) : null
  if (jump && !scopedKey) throw new Error(t('main.ssh.notTrusted'))
  if (!isEndpointKeyStored(h.host, port, jump?.id)) {
    // The verifier records the key before authentication, so a check that then fails to
    // log in (a password the terminal will ask for) still leaves the server trusted.
    const check = await testConnection(hostId)
    if (!isEndpointKeyStored(h.host, port, jump?.id)) {
      throw new Error(check.ok ? t('main.ssh.notTrusted') : `${t('main.ssh.notTrusted')} (${check.message})`)
    }
  }
  const knownHosts = await trustedKnownHostsPath()
  if (!knownHosts) throw new Error(t('main.ssh.notTrusted'))
  const args: string[] = ['-t']
  if (port !== 22) args.push('-p', String(port))
  if (h.authType === 'key' && h.privateKeyPath) {
    args.push('-i', h.privateKeyPath, '-o', 'IdentitiesOnly=yes')
  }
  // One argv element each, never shell-quoted; sshOptionPath only applies ssh's own
  // option syntax (the userData path can hold spaces, `%` and non-ASCII characters).
  args.push('-o', `UserKnownHostsFile=${sshOptionPath(knownHosts)}`, '-o', 'StrictHostKeyChecking=yes')
  if (jump) {
    // ProxyCommand rather than -J: -J's inner ssh gets none of the -o options above (it would
    // check the gateway against ~/.ssh/known_hosts), and the -F file that could carry them is
    // passed on unquoted, which breaks on a path with a space. See buildProxyCommand.
    const proxy = buildProxyCommand({ sshPath, jump, knownHostsPath: knownHosts, platform: process.platform })
    if (!proxy.ok) {
      const why =
        proxy.problem === 'port'
          ? t('main.ssh.jump.badPort', { name: jump.name })
          : proxy.problem === 'host'
            ? t('main.ssh.invalid.host')
            : proxy.problem === 'username'
              ? t('main.ssh.invalid.username')
              : t('main.ssh.jump.unsafePath', {
                  name: jump.name,
                  path: proxy.problem === 'keyPath' ? jump.privateKeyPath ?? '' : proxy.problem === 'knownHosts' ? knownHosts : sshPath
                })
      throw new Error(why)
    }
    args.push('-o', `ProxyCommand=${proxy.command}`)
    // Letters, digits and `-` only (trustAlias): safe as one argv element.
    if (scopedKey) args.push('-o', `HostKeyAlias=${trustAlias(scopedKey)}`)
  }
  const destination = sshDestinationArgs(h.username, h.host)
  if (!destination) throw new Error(t('main.ssh.invalid.host'))
  args.push(...destination)
  return { shell: sshPath, args, remotePath: h.remotePath, claudePath: h.claudePath }
}

/** Upper bound for a whole check (handshake + exec); readyTimeout only covers the handshake. */
const CHECK_TIMEOUT_MS = 20_000

/**
 * Does this host accept an SSH connection? Nothing more — it authenticates, reports how
 * long that took, and hangs up. This is what the Remote & WSL list's status dot reflects,
 * so it deliberately does NOT care whether Claude Code is installed: a box can be perfectly
 * reachable without it, and conflating the two meant a green/red dot that answered the wrong
 * question. Use testClaude for that.
 */
export function testConnection(id: string): Promise<{ ok: boolean; message: string }> {
  const host = getHost(id)
  if (!host) return Promise.resolve({ ok: false, message: t('main.ssh.hostNotFound') })

  return new Promise((resolve) => {
    const conn = new Client()
    const startedAt = Date.now()
    let settled = false
    const done = (r: { ok: boolean; message: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.end()
      resolve(r)
    }
    const timer = setTimeout(() => done({ ok: false, message: t('main.ssh.timedOut') }), CHECK_TIMEOUT_MS)
    conn.on('ready', () =>
      done({
        ok: true,
        message: t('main.ssh.connectedAs', { user: host.username, host: host.host, port: host.port, ms: Date.now() - startedAt })
      })
    )
    // Still dialled without a saved password: the host key is recorded before
    // authentication, which getSshTerminalCommand relies on.
    conn.on('error', (e) => done({ ok: false, message: explainCheckFailure(host, e.message) }))
    // A server that drops the link without an error (one that took an unanswered prompt as
    // a protocol error) ends the check now rather than at the timeout. done ignores the close
    // its own conn.end() causes.
    conn.on('close', () => done({ ok: false, message: explainCheckFailure(host, t('main.ssh.closedEarly')) }))
    dialForCheck(conn, host, () => settled, (message) => done({ ok: false, message }))
  })
}

/**
 * Starts a background check's connection: through the host's gateway when it has one (only
 * if the gateway is pooled already or connects without asking), directly otherwise. `failed`
 * gets the message of a failure before the dial; `isSettled` stops a dial for a check that
 * already ended (its timeout) while the gateway was being reached.
 */
function dialForCheck(conn: Client, host: SshHost, isSettled: () => boolean, failed: (message: string) => void): void {
  void (async () => {
    // A gateway this check had to connect is closed again when the check ends, so a status
    // probe does not leave a session open on it that nothing would ever close.
    const lookup = getJumpFor(host.id)
    const gatewayId = lookup.ok ? lookup.jump?.id : undefined
    const opensGateway = !!gatewayId && !!jumpPool && !jumpPool.isPooled(gatewayId)
    const release = (): void => {
      if (opensGateway && gatewayId) jumpPool?.release(gatewayId)
    }
    const via = await openJumpSocket(host, false)
    if (!via.ok) {
      release()
      return failed(via.error)
    }
    if (isSettled()) {
      via.sock?.destroy()
      release()
      return
    }
    conn.once('close', release)
    try {
      connectClient(conn, host, { via: via.via }, via.sock)
    } catch (e) {
      via.sock?.destroy()
      release()
      failed(explainCheckFailure(host, e instanceof Error ? e.message : String(e)))
    }
  })()
}

/**
 * Connects and asks the host's `claude` for its version — the "is Claude Code actually
 * installed and runnable over there" check, which is a separate question from whether the
 * host is up (see testConnection).
 */
export function testClaude(id: string): Promise<{ ok: boolean; message: string }> {
  const host = getHost(id)
  if (!host) return Promise.resolve({ ok: false, message: t('main.ssh.hostNotFound') })
  const problem = hostFieldProblem(host)
  if (problem) return Promise.resolve({ ok: false, message: t(hostFieldProblemKey(problem)) })

  return new Promise((resolve) => {
    const conn = new Client()
    let settled = false
    const done = (r: { ok: boolean; message: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      conn.end()
      resolve(r)
    }
    const timer = setTimeout(() => done({ ok: false, message: t('main.ssh.timedOut') }), CHECK_TIMEOUT_MS)
    conn.on('ready', () => {
      // exec runs the line through the remote user's shell: the path is one quoted word.
      const claude = host.claudePath ? remoteCommandWord(host.claudePath) : 'claude'
      conn.exec(`${claude} --version`, (err, stream) => {
        if (err) return done({ ok: false, message: t('main.ssh.connectedBut', { error: err.message }) })
        let out = ''
        stream.on('data', (d: Buffer) => (out += d.toString()))
        stream.stderr.on('data', (d: Buffer) => (out += d.toString()))
        stream.on('close', () => {
          const text = out.trim()
          const firstLine = text.split('\n')[0] ?? ''
          // Previously this resolved ok:true whenever the stream closed, so a missing
          // `claude` reported success with "command not found" as its message.
          const looksLikeVersion = /\d+\.\d+\.\d+/.test(firstLine)
          if (looksLikeVersion) return done({ ok: true, message: firstLine })
          if (/not found|no such file/i.test(text)) {
            return done({
              ok: false,
              message: t('main.ssh.claudeNotFound', { path: host.claudePath || 'claude' })
            })
          }
          done({ ok: false, message: text.slice(0, 300) || t('main.ssh.claudeNoOutput') })
        })
      })
    })
    // Still dialled without a saved password: the host key is recorded before
    // authentication, which getSshTerminalCommand relies on.
    conn.on('error', (e) => done({ ok: false, message: explainCheckFailure(host, e.message) }))
    // A server that drops the link without an error (one that took an unanswered prompt as
    // a protocol error) ends the check now rather than at the timeout. done ignores the close
    // its own conn.end() causes.
    conn.on('close', () => done({ ok: false, message: explainCheckFailure(host, t('main.ssh.closedEarly')) }))
    dialForCheck(conn, host, () => settled, (message) => done({ ok: false, message }))
  })
}
