/**
 * The pure half of the SSH host-key trust store (ssh-trust.ts): entry shapes and the
 * OpenSSH known_hosts text derived from them. No Electron, no fs.
 */
import { createHash } from 'crypto'
import type { TFunction } from '../shared/i18n'
import type { OpsAuditEvent } from './ops-types'
import { isSafeSshHost } from './ssh-host-pure'

/**
 * One trusted endpoint. `fp` is `SHA256:<base64, no padding>` of the wire key blob; `type`
 * (e.g. `ssh-ed25519`) and `key` (the whole blob, base64) are what a known_hosts line needs.
 * Older entries hold only the fingerprint, stored as a bare string.
 */
export type TrustEntry = { fp: string; type?: string; key?: string }

/** The key type of an SSH wire-format public key blob: its first length-prefixed string. */
export function keyTypeOf(blob: Buffer): string | null {
  if (blob.length < 4) return null
  const len = blob.readUInt32BE(0)
  if (len === 0 || len > 64 || 4 + len > blob.length) return null
  const type = blob.subarray(4, 4 + len).toString('latin1')
  return /^[\x21-\x7e]+$/.test(type) ? type : null
}

/** One OpenSSH known_hosts line; a non-default port takes the `[host]:port` form. */
export function knownHostsLine(host: string, port: number, type: string, keyB64: string): string {
  const name = port === 22 ? host : `[${host}]:${port}`
  return `${name} ${type} ${keyB64}`
}

/** A stored value in either shape: the legacy fingerprint string or the object form. */
export function parseTrustEntry(raw: unknown): TrustEntry | null {
  if (typeof raw === 'string') return raw ? { fp: raw } : null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.fp !== 'string' || !o.fp) return null
  const entry: TrustEntry = { fp: o.fp }
  if (typeof o.type === 'string' && o.type) entry.type = o.type
  if (typeof o.key === 'string' && o.key) entry.key = o.key
  return entry
}

/**
 * Trust scoped by gateway. Each client is reached through its own VPN on a gateway, and two
 * clients' private addresses can be the same (10.0.0.5 at both), so a host reached through a
 * gateway is trusted under that gateway as well:
 *  - direct: `host:port`, the host lowercased (unchanged, so nothing already trusted breaks);
 *  - through a gateway: `<gatewayHostId>/host:port`. The gateway's saved-host id, not its
 *    address: editing the gateway's address keeps its clients' keys, and two gateways never
 *    share one. An id that is not plain `[A-Za-z0-9_-]` is refused (null).
 * The ssh CLI looks such a host up by `HostKeyAlias` (trustAlias), written into the generated
 * known_hosts in place of `[host]:port`.
 */
export function trustKey(host: string, port: number, gatewayId?: string): string | null {
  const ep = `${host.toLowerCase()}:${port}`
  if (gatewayId === undefined) return ep
  return /^[A-Za-z0-9_-]{1,100}$/.test(gatewayId) ? `${gatewayId}/${ep}` : null
}

/** A store key split into its gateway scope (if any) and the `host:port` after it. */
export function splitTrustKey(key: string): { gatewayId?: string; endpoint: string } {
  const slash = key.indexOf('/')
  return slash > 0 ? { gatewayId: key.slice(0, slash), endpoint: key.slice(slash + 1) } : { endpoint: key }
}

/**
 * The `HostKeyAlias` the ssh CLI uses for a scoped key: `argos-jump-` and the first 32 hex
 * digits of the key's SHA-256. Only letters, digits and `-`, so it is safe as an argument and
 * as a known_hosts host field, and the same key always gives the same alias.
 */
export function trustAlias(scopedKey: string): string {
  return `argos-jump-${createHash('sha256').update(scopedKey).digest('hex').slice(0, 32)}`
}

/** Splits a `host:port` store key on its last ':' (an IPv6 host keeps its own colons). */
export function splitEndpoint(endpoint: string): { host: string; port: number } | null {
  const i = endpoint.lastIndexOf(':')
  if (i <= 0) return null
  const port = Number(endpoint.slice(i + 1))
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { host: endpoint.slice(0, i), port }
}

const SAFE_TYPE = /^[\x21-\x7e]+$/
const SAFE_B64 = /^[A-Za-z0-9+/]+=*$/

/**
 * The store key itself, when it is exactly what trustKey writes for a literal host: a DNS
 * name or an IP address (isSafeSshHost, unbracketed), lowercased, with a plain decimal port.
 * Anything else is null. This keeps known_hosts patterns (`*`, `?`, `!`), markers
 * (`@cert-authority`, `@revoked`), comma lists and hashed `|1|` names out, and makes
 * `Host.example:22`, `host.example:022` and `host.example:22` one endpoint, not three.
 */
export function canonicalTrustKey(storeKey: string): string | null {
  const { gatewayId, endpoint } = splitTrustKey(storeKey)
  const ep = splitEndpoint(endpoint)
  if (!ep || ep.host.startsWith('[') || !isSafeSshHost(ep.host)) return null
  const key = trustKey(ep.host, ep.port, gatewayId)
  return key === storeKey ? key : null
}

/** The host key types ssh2 can be handed by a server (its SUPPORTED_SERVER_HOST_KEY, with the
 *  rsa-sha2-* algorithms carrying an `ssh-rsa` blob): the only types verifyHostKey stores. */
const HOST_KEY_TYPES = new Set(['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa', 'ssh-dss'])
/** `SHA256:` and 43 unpadded base64 characters, as hostFingerprint writes. */
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/

/** hostFingerprint's value for a wire key blob. */
export function fingerprintOf(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/**
 * A stored value as a first connection could have left it, or null. The object form must
 * carry a key type from HOST_KEY_TYPES and a strict base64 blob whose own type string is that
 * type and whose fingerprint is `fp`. The legacy fingerprint-only form cannot be checked
 * against a key, so only its shape is: it never reaches known_hosts.
 */
export function verifiedTrustEntry(raw: unknown): TrustEntry | null {
  const entry = parseTrustEntry(raw)
  if (!entry || !FINGERPRINT.test(entry.fp)) return null
  if (entry.type === undefined && entry.key === undefined) return { fp: entry.fp }
  if (!entry.type || !entry.key || !HOST_KEY_TYPES.has(entry.type) || entry.key.length > 16384) return null
  const blob = Buffer.from(entry.key, 'base64')
  // Buffer.from skips what is not base64; re-encoding must give the same text back.
  if (blob.toString('base64') !== entry.key) return null
  if (keyTypeOf(blob) !== entry.type || fingerprintOf(blob) !== entry.fp) return null
  return { fp: entry.fp, type: entry.type, key: entry.key }
}

/** The known_hosts text for every entry that carries its full key; one line each. Only a
 *  store key canonicalTrustKey accepts is written, whatever put it in the store. */
export function knownHostsFile(store: Record<string, TrustEntry>): string {
  const lines: string[] = []
  for (const [storeKey, entry] of Object.entries(store)) {
    if (!entry?.type || !entry.key) continue
    const { gatewayId, endpoint } = splitTrustKey(storeKey)
    const ep = splitEndpoint(endpoint)
    if (!ep || canonicalTrustKey(storeKey) === null || !SAFE_TYPE.test(entry.type) || !SAFE_B64.test(entry.key)) continue
    // A host behind a gateway is listed under its alias only: `[10.0.0.5]:22` would match
    // the same address at every client.
    if (gatewayId !== undefined) lines.push(`${trustAlias(storeKey)} ${entry.type} ${entry.key}`)
    else lines.push(knownHostsLine(ep.host, ep.port, entry.type, entry.key))
  }
  return lines.length ? lines.join('\n') + '\n' : ''
}

/**
 * A file path as the value of an `ssh -o Option=value` argument. This is not shell quoting
 * (the argument already travels as one argv element): ssh itself splits the value of
 * `UserKnownHostsFile` on whitespace and expands `%` tokens in it, so a space-bearing path
 * is wrapped in ssh's own double quotes and a literal `%` is doubled.
 */
export function sshOptionPath(p: string): string {
  const escaped = p.replace(/%/g, '%%')
  return /\s/.test(escaped) ? `"${escaped}"` : escaped
}

// ─── A changed key: replace it, forget it, list what is trusted (PROD-09, SEC-15) ─────────

/**
 * The text of the dialog shown when a trusted endpoint presents a different key: both
 * fingerprints and key types side by side, and what a change can mean. `shown` is the
 * endpoint as the dialogs name it (with its gateway); `serverName` the saved server's name
 * when the caller knows it. Buttons: [keep refusing, replace]; the first is the default.
 */
export function changedKeyDialogText(
  t: TFunction,
  c: { shown: string; serverName?: string; known: TrustEntry; presented: TrustEntry }
): { title: string; message: string; detail: string; buttons: [string, string] } {
  // An entry stored before key types were kept has none.
  const typeName = (type: string | undefined): string => type || t('main.sshTrust.changed.typeUnknown')
  return {
    title: t('main.sshTrust.changed.title'),
    message: c.serverName
      ? t('main.sshTrust.changed.messageNamed', { name: c.serverName, endpoint: c.shown })
      : t('main.sshTrust.changed.messageBare', { endpoint: c.shown }),
    detail: t('main.sshTrust.changed.compare', {
      knownType: typeName(c.known.type),
      known: c.known.fp,
      type: typeName(c.presented.type),
      fingerprint: c.presented.fp
    }),
    buttons: [t('main.sshTrust.changed.keep'), t('main.sshTrust.changed.replace')]
  }
}

/**
 * The store with `storeKey` set to `entry`, only when that key's current entry is still the
 * one the operator compared against (`expectedFp`); null otherwise, so a store that changed
 * while the dialog was open is never overwritten. No other key is touched: a replacement is
 * for that exact endpoint and gateway scope.
 */
export function replaceTrustEntry(
  store: Record<string, unknown>,
  storeKey: string,
  expectedFp: string,
  entry: TrustEntry
): Record<string, unknown> | null {
  if (parseTrustEntry(store[storeKey])?.fp !== expectedFp) return null
  return { ...store, [storeKey]: entry }
}

/** The store without `storeKey`, and the entry it held; null when it held none. */
export function forgetTrustEntry(
  store: Record<string, unknown>,
  storeKey: string
): { store: Record<string, unknown>; removed: TrustEntry } | null {
  const removed = parseTrustEntry(store[storeKey])
  if (!removed || !Object.prototype.hasOwnProperty.call(store, storeKey)) return null
  const next = { ...store }
  delete next[storeKey]
  return { store: next, removed }
}

/** The fields of a saved server the trust list needs to name an entry. */
export interface TrustListHost {
  id: string
  name: string
  host: string
  port: number
  /** The gateway it is reached through (its effective one, own or its group's). */
  jumpViaId?: string
}

/** One trusted endpoint as the renderer sees it. Never the key blob. */
export interface TrustListItem {
  /** The store key: `host:port`, or `<gatewayId>/host:port`. What ssh:trust-forget takes. */
  storeKey: string
  host: string
  port: number
  gatewayId?: string
  gatewayName?: string
  /** The saved servers this entry belongs to (same address, port and gateway scope). */
  servers: { id: string; name: string }[]
  type?: string
  fingerprint: string
}

/**
 * Every trusted endpoint, sorted by its first server's name (unnamed ones last, by key). A
 * server matches on address, port and gateway scope together: 10.0.0.5 behind one client's
 * gateway is not the same machine as 10.0.0.5 behind another's.
 */
export function trustListView(store: Record<string, unknown>, hosts: TrustListHost[]): TrustListItem[] {
  const items: TrustListItem[] = []
  for (const [storeKey, raw] of Object.entries(store)) {
    const entry = parseTrustEntry(raw)
    if (!entry) continue
    const { gatewayId, endpoint } = splitTrustKey(storeKey)
    const ep = splitEndpoint(endpoint)
    if (!ep) continue
    const servers = hosts
      .filter((h) => trustKey(h.host, h.port || 22, h.jumpViaId) === storeKey)
      .map((h) => ({ id: h.id, name: h.name }))
    const gateway = gatewayId !== undefined ? hosts.find((h) => h.id === gatewayId) : undefined
    items.push({
      storeKey,
      host: ep.host,
      port: ep.port,
      ...(gatewayId !== undefined ? { gatewayId } : {}),
      ...(gateway ? { gatewayName: gateway.name } : {}),
      servers,
      ...(entry.type ? { type: entry.type } : {}),
      fingerprint: entry.fp
    })
  }
  const label = (i: TrustListItem): string => i.servers[0]?.name.toLowerCase() ?? ''
  return items.sort((a, b) => {
    const la = label(a)
    const lb = label(b)
    if (!la !== !lb) return la ? -1 : 1
    return la < lb ? -1 : la > lb ? 1 : a.storeKey < b.storeKey ? -1 : a.storeKey > b.storeKey ? 1 : 0
  })
}

/**
 * One trust question per endpoint at a time. An attempt that arrives while a question is
 * open waits for it: when it was presented the same key and the answer was no, it is
 * refused with that answer; otherwise it starts over (`again`), reading the store anew, so
 * a key just trusted is found there and a different key gets its own question. Nothing is
 * ever answered without a question: the only way to true is `ask` or the store.
 */
export function createTrustGate(): {
  run(endpoint: string, fingerprint: string, ask: () => Promise<boolean>, again: () => Promise<boolean>): Promise<boolean>
} {
  const open = new Map<string, { fingerprint: string; answer: Promise<boolean> }>()
  return {
    async run(endpoint, fingerprint, ask, again) {
      const current = open.get(endpoint)
      if (current) {
        const answer = await current.answer.catch(() => false)
        if (current.fingerprint === fingerprint && !answer) return false
        return again()
      }
      const answer = ask()
      open.set(endpoint, { fingerprint, answer })
      try {
        return await answer
      } finally {
        if (open.get(endpoint)?.answer === answer) open.delete(endpoint)
      }
    }
  }
}

/**
 * What the audit log records of a replaced or forgotten key. English, as every ledger line.
 * `replace-failed` / `forget-failed` follow a `replaced` / `forgotten` line whose change was
 * then not saved (the store could not be written, or changed meanwhile): the first line is
 * written before doing, so this one says it did not happen. `error` is why.
 */
export interface HostKeyChangeRecord {
  action: 'replaced' | 'forgotten' | 'replace-failed' | 'forget-failed'
  storeKey: string
  serverName?: string
  gatewayName?: string
  oldFingerprint: string
  oldType?: string
  newFingerprint?: string
  newType?: string
  error?: string
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Saves a change whose line is already in the audit log. When it cannot be saved, a second
 * line undoes the claim (`undo`, false when even that could not be written) and the operator
 * is told the key was not changed (`notSaved`). `save` returns null when the store no longer
 * holds what was recorded, or throws when it cannot be read or written.
 */
async function saveRecordedChange(
  deps: {
    undo: (change: HostKeyChangeRecord) => Promise<boolean>
    notSaved: (undone: boolean) => Promise<void>
  },
  change: HostKeyChangeRecord,
  save: () => true | null
): Promise<boolean> {
  let error: string
  try {
    if (save()) return true
    error = 'the trusted key changed meanwhile'
  } catch (e) {
    error = messageOf(e)
  }
  const failed: HostKeyChangeRecord = { ...change, action: change.action === 'replaced' ? 'replace-failed' : 'forget-failed', error }
  const undone = await deps.undo(failed).catch(() => false)
  await deps.notSaved(undone)
  return false
}

/**
 * Replaces a changed key once the operator said so. The order is the point: ask, then check
 * the store still holds the key that was compared, then record it, and only then write. A
 * replacement that cannot be recorded is not made (the connection stays refused), and the
 * known_hosts file the ssh CLI reads is rewritten after the store. A replacement recorded
 * and then not saved gets its undo line (see saveRecordedChange) and stays refused.
 */
export async function replaceChangedKey(
  deps: {
    ask: () => Promise<boolean>
    read: () => Record<string, unknown>
    write: (store: Record<string, unknown>) => void
    record: (change: HostKeyChangeRecord) => Promise<boolean>
    undo: (change: HostKeyChangeRecord) => Promise<boolean>
    notSaved: (undone: boolean) => Promise<void>
    refreshKnownHosts: () => Promise<unknown>
  },
  c: { storeKey: string; serverName?: string; gatewayName?: string; known: TrustEntry; presented: TrustEntry }
): Promise<boolean> {
  if (!(await deps.ask())) return false
  if (!replaceTrustEntry(deps.read(), c.storeKey, c.known.fp, c.presented)) return false
  const change: HostKeyChangeRecord = {
    action: 'replaced',
    storeKey: c.storeKey,
    ...(c.serverName ? { serverName: c.serverName } : {}),
    ...(c.gatewayName ? { gatewayName: c.gatewayName } : {}),
    oldFingerprint: c.known.fp,
    ...(c.known.type ? { oldType: c.known.type } : {}),
    newFingerprint: c.presented.fp,
    ...(c.presented.type ? { newType: c.presented.type } : {})
  }
  if (!(await deps.record(change))) return false
  // Read again after the (queued) audit write: another endpoint trusted meanwhile is kept,
  // and this one is replaced only if it still holds the key that was compared.
  const saved = await saveRecordedChange(deps, change, () => {
    const next = replaceTrustEntry(deps.read(), c.storeKey, c.known.fp, c.presented)
    if (!next) return null
    deps.write(next)
    return true
  })
  if (!saved) return false
  await deps.refreshKnownHosts()
  return true
}

/**
 * Forgets one trusted endpoint, recorded first: the entry `read` holds now is the one named
 * in the audit line, and only that one is removed (a key trusted anew meanwhile stays, and
 * the forget counts as not saved). A forget recorded and then not saved gets its undo line.
 * `describe` names the entry for the line (its server and gateway).
 */
export async function forgetRecordedKey(
  deps: {
    read: () => Record<string, unknown>
    write: (store: Record<string, unknown>) => void
    record: (change: HostKeyChangeRecord) => Promise<boolean>
    undo: (change: HostKeyChangeRecord) => Promise<boolean>
    notSaved: (undone: boolean) => Promise<void>
    refreshKnownHosts: () => Promise<unknown>
  },
  storeKey: string,
  describe: (store: Record<string, unknown>) => { serverName?: string; gatewayName?: string }
): Promise<'forgotten' | 'notFound' | 'notRecorded' | 'notSaved'> {
  const store = deps.read()
  const forgotten = forgetTrustEntry(store, storeKey)
  if (!forgotten) return 'notFound'
  const names = describe(store)
  const change: HostKeyChangeRecord = {
    action: 'forgotten',
    storeKey,
    ...(names.serverName ? { serverName: names.serverName } : {}),
    ...(names.gatewayName ? { gatewayName: names.gatewayName } : {}),
    oldFingerprint: forgotten.removed.fp,
    ...(forgotten.removed.type ? { oldType: forgotten.removed.type } : {})
  }
  if (!(await deps.record(change))) return 'notRecorded'
  const saved = await saveRecordedChange(deps, change, () => {
    const latest = forgetTrustEntry(deps.read(), storeKey)
    if (!latest || latest.removed.fp !== forgotten.removed.fp) return null
    deps.write(latest.store)
    return true
  })
  if (!saved) return 'notSaved'
  await deps.refreshKnownHosts()
  return 'forgotten'
}

/**
 * "Keep refusing" on a changed key, remembered in memory until the app closes, so the
 * background checks that retry a server (status, forwards, VPN) do not ask again and again.
 * Only for that exact store key and presented fingerprint: a different key is a new
 * question. Cleared when the key is replaced or forgotten, and before an attempt the
 * operator starts on purpose (askAgain). Never written to disk.
 */
export function createRefusalMemory(): {
  remember(storeKey: string, fingerprint: string): void
  isRefused(storeKey: string, fingerprint: string): boolean
  askAgain(storeKey: string): void
  clearAll(): void
} {
  const refused = new Map<string, string>()
  return {
    remember: (storeKey, fingerprint) => void refused.set(storeKey, fingerprint),
    isRefused: (storeKey, fingerprint) => refused.get(storeKey) === fingerprint,
    askAgain: (storeKey) => void refused.delete(storeKey),
    clearAll: () => refused.clear()
  }
}

/** What a key-only look at a server found: the verifier's verdict, or no verdict at all
 *  (unreachable, a gateway that could not be reached without asking, a timeout). */
export type HostKeyProbe = { reached: true; trusted: boolean } | { reached: false; error: string }

/**
 * Before the ssh CLI opens a terminal on an endpoint (a server, or the gateway it goes
 * through). The CLI checks the key strictly against the generated known_hosts and fails with
 * its own message, so Argos looks first:
 *  - a key not stored yet: the existing first-use check (`learn`), which prompts as every
 *    first use does; afterwards the key must be stored;
 *  - a stored key: a key-only look (`probe`), which shows the changed-key dialog when it
 *    differs. A refusal stops the launch; a replacement is in known_hosts by then. No verdict
 *    lets the launch go on: the CLI still refuses a key that does not match.
 */
export async function preflightTerminalKey(deps: {
  stored: () => boolean
  learn: () => Promise<{ ok: boolean; message: string }>
  probe: () => Promise<HostKeyProbe>
}): Promise<{ ok: true } | { ok: false; refused: true } | { ok: false; refused: false; message?: string }> {
  if (!deps.stored()) {
    const check = await deps.learn()
    if (deps.stored()) return { ok: true }
    return check.ok ? { ok: false, refused: false } : { ok: false, refused: false, message: check.message }
  }
  const look = await deps.probe()
  return look.reached && !look.trusted ? { ok: false, refused: true } : { ok: true }
}

/** The runId every host-key line of the audit log carries; there is never a run.start for it. */
export const SSH_TRUST_AUDIT_RUN_ID = 'argos-ssh-trust' as const

/** The audit log line for a replaced or forgotten key, or for one that was then not saved;
 *  `by` is the OS account running Argos. */
export function hostKeyAuditEvent(change: HostKeyChangeRecord, by: string): OpsAuditEvent {
  return {
    kind: `hostkey.${change.action}`,
    runId: SSH_TRUST_AUDIT_RUN_ID,
    endpoint: change.storeKey,
    ...(change.serverName ? { serverName: change.serverName } : {}),
    ...(change.gatewayName ? { gatewayName: change.gatewayName } : {}),
    oldFingerprint: change.oldFingerprint,
    ...(change.oldType ? { oldType: change.oldType } : {}),
    ...(change.newFingerprint ? { newFingerprint: change.newFingerprint } : {}),
    ...(change.newType ? { newType: change.newType } : {}),
    ...(change.error ? { error: change.error } : {}),
    by
  }
}

/**
 * The `ssh` CLI options that make Argos' generated known_hosts the only trust, as argv
 * elements. GlobalKnownHostsFile is pointed at the same file rather than at `none`, which
 * OpenSSH documents only for UserKnownHostsFile: elsewhere it would be a file named `none`
 * in the working folder. Either way /etc/ssh/ssh_known_hosts (or ProgramData's) is not read.
 */
export function trustedKnownHostsOptions(knownHostsPath: string): string[] {
  const p = sshOptionPath(knownHostsPath)
  return ['-o', `UserKnownHostsFile=${p}`, '-o', `GlobalKnownHostsFile=${p}`, '-o', 'StrictHostKeyChecking=yes']
}
