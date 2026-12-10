import { app, safeStorage } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { Client, ConnectConfig } from 'ssh2'
import { randomUUID } from 'crypto'
import { isEndpointKeyStored, trustedKnownHostsPath, verifyHostKey } from './ssh-trust'
import { sshOptionPath } from './ssh-trust-pure'
import { t } from './i18n'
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

/** The hosts as the renderer sees them, never a secret. */
export function listHosts(): SshHostPublic[] {
  return hostStore.readOrEmpty().map((h) => toPublicHost(h))
}

function genId(): string {
  return `ssh_${randomUUID()}`
}

export function saveHost(raw: SshHostInput): HostsWriteResult {
  const fields = stripSecrets(cleanHostFields({ ...raw, username: typeof raw.username === 'string' ? raw.username : '' }))
  const problem = hostFieldProblem(fields)
  if (problem) return { ok: false, error: t(hostFieldProblemKey(problem)) }
  const id = fields.id || genId()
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

export function deleteHost(id: string): HostsWriteResult {
  return updateHosts((hosts) => hosts.filter((h) => h.id !== id))
}

export function buildConnectConfig(h: SshHost): ConnectConfig {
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
      verifyHostKey(h.host, h.port || 22, key).then(callback, () => callback(false))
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
 *  unreadable or unparsable key). */
export function connectClient(conn: Client, h: SshHost): void {
  conn.connect(buildConnectConfig(h))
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
  const port = h.port || 22
  if (!isEndpointKeyStored(h.host, port)) {
    // The verifier records the key before authentication, so a check that then fails to
    // log in (a password the terminal will ask for) still leaves the server trusted.
    const check = await testConnection(hostId)
    if (!isEndpointKeyStored(h.host, port)) {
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
    dialForCheck(conn, host, (message) => done({ ok: false, message }))
  })
}

/** Starts a background check's connection. `failed` gets the message of a failure before
 *  the dial (an unreadable key). */
function dialForCheck(conn: Client, host: SshHost, failed: (message: string) => void): void {
  try {
    connectClient(conn, host)
  } catch (e) {
    failed(explainCheckFailure(host, e instanceof Error ? e.message : String(e)))
  }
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
    dialForCheck(conn, host, (message) => done({ ok: false, message }))
  })
}
