import { app, dialog } from 'electron'
import { createHash, randomUUID } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { t } from './i18n'
import { keyTypeOf, knownHostsFile, parseTrustEntry, trustKey, type TrustEntry } from './ssh-trust-pure'
import {
  changedKeyDialogText,
  createRefusalMemory,
  createTrustGate,
  forgetRecordedKey,
  replaceChangedKey,
  trustListView,
  type HostKeyChangeRecord,
  type TrustListHost,
  type TrustListItem
} from './ssh-trust-pure'

// One trust question per endpoint at a time, first use and changed key alike.
const gate = createTrustGate()

// "Keep refusing" on a changed key, until the app closes (see createRefusalMemory).
const refusals = createRefusalMemory()

/**
 * Lets the next attempt on this endpoint ask about a changed key again, after "Keep
 * refusing": for what the operator starts on purpose (opening a terminal or a Remote
 * Session, Test connection), never for a background check.
 */
export function askAgainAboutHostKey(host: string, port: number, gatewayId?: string): void {
  const key = trustKey(host, port, gatewayId)
  if (key) refusals.askAgain(key)
}

/** Test hook: forget every remembered refusal, as a restart does. */
export function resetHostKeyRefusals(): void {
  refusals.clearAll()
}

// Where a replaced or forgotten key is recorded (the ops audit log, wired in index.ts).
// Without it nothing is replaced or forgotten: no trust change goes unrecorded.
let auditSink: ((change: HostKeyChangeRecord) => Promise<boolean>) | null = null

export function setHostKeyAuditSink(sink: ((change: HostKeyChangeRecord) => Promise<boolean>) | null): void {
  auditSink = sink
}

async function recordChange(change: HostKeyChangeRecord): Promise<boolean> {
  try {
    if (auditSink && (await auditSink(change))) return true
  } catch (error) {
    console.error(`[ssh-trust] could not record the key change for ${change.storeKey}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return false
}

export function hostFingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`
}

const storePath = (): string => path.join(app.getPath('userData'), 'ssh-trust.json')

/** The gateway a host is reached through, for trust scoped by gateway (see trustKey). */
export interface TrustVia {
  id: string
  name: string
}

/** The store key for an endpoint, scoped by its gateway when it has one. Throws on a gateway
 *  id that cannot be a scope, rather than falling back to the unscoped key. */
function storeKeyOf(host: string, port: number, via?: TrustVia): string {
  const key = trustKey(host, port, via?.id)
  if (!key) throw new Error(t('main.sshTrust.storeUnreadable'))
  return key
}

/** The raw store; a missing file is empty, anything else unreadable is an error. */
function readStore(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath(), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(t('main.sshTrust.storeUnreadable'))
  }
}

function writeAtomic(filename: string, data: string, mode?: number): void {
  const tmp = `${filename}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, data, { flag: 'wx', ...(mode !== undefined ? { mode } : {}) })
  fs.renameSync(tmp, filename)
}

/** The entry to store for a key just seen: its type and full blob come along when the
 *  blob parses, so a known_hosts line can be written from it later. */
function entryFor(key: Buffer, fingerprint: string): TrustEntry {
  const type = keyTypeOf(key)
  return type ? { fp: fingerprint, type, key: key.toString('base64') } : { fp: fingerprint }
}

/** Trust belongs to a network endpoint, independently of account and saved-host ids; behind a
 *  gateway, to that endpoint as seen from that gateway (`via`). `serverName`, the saved
 *  server's name, is only for the changed-key dialog. */
export async function verifyHostKey(host: string, port: number, key: Buffer, via?: TrustVia, serverName?: string): Promise<boolean> {
  const endpoint = storeKeyOf(host, port, via)
  // What the dialogs name: the address, and the gateway it is reached through.
  const shown = via ? t('main.sshTrust.via', { endpoint: `${host.toLowerCase()}:${port}`, gateway: via.name }) : endpoint
  const fingerprint = hostFingerprint(key)
  const known = parseTrustEntry(readStore()[endpoint])
  if (known) {
    if (known.fp === fingerprint) {
      // A legacy fingerprint-only entry (or one missing its key) is upgraded now that the
      // full key is in hand. Failing to write that is not a reason to refuse the server.
      const fresh = entryFor(key, fingerprint)
      if (fresh.key && (known.type !== fresh.type || known.key !== fresh.key)) {
        try {
          const latest = readStore()
          if (parseTrustEntry(latest[endpoint])?.fp === fingerprint) {
            latest[endpoint] = fresh
            writeAtomic(storePath(), JSON.stringify(latest, null, 2))
          }
        } catch (error) {
          console.error(`[ssh-trust] could not record the key for ${endpoint}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return true
    }
    // A changed key: the operator compares both fingerprints and may replace the stored one
    // for this endpoint and scope only, which this attempt then goes on with. Refusing is
    // the default and Esc; there is no "don't ask again". A refusal is remembered for this
    // key until the app closes, so background checks that retry the server stay quiet.
    if (refusals.isRefused(endpoint, fingerprint)) return false
    const presented = entryFor(key, fingerprint)
    return gate.run(
      endpoint,
      fingerprint,
      async () => {
        const replaced = await replaceChangedKey(
          {
            ask: async () => {
              const text = changedKeyDialogText(t, { shown, serverName, known, presented })
              const result = await dialog.showMessageBox({ type: 'warning', title: text.title, message: text.message, detail: text.detail, buttons: text.buttons, defaultId: 0, cancelId: 0, noLink: true })
              if (result.response === 1) return true
              refusals.remember(endpoint, fingerprint)
              return false
            },
            read: readStore,
            write: (store) => writeAtomic(storePath(), JSON.stringify(store, null, 2)),
            record: async (change) => {
              if (await recordChange(change)) return true
              await dialog.showMessageBox({ type: 'error', title: t('main.sshTrust.changed.title'), message: t('main.sshTrust.changed.notRecorded'), buttons: [t('common.close')] })
              return false
            },
            undo: recordChange,
            notSaved: async (undone) => {
              await dialog.showMessageBox({ type: 'error', title: t('main.sshTrust.changed.title'), message: notSavedMessage(undone), buttons: [t('common.close')] })
            },
            refreshKnownHosts: trustedKnownHostsPath
          },
          { storeKey: endpoint, serverName, gatewayName: via?.name, known, presented }
        )
        if (replaced) refusals.askAgain(endpoint)
        return replaced
      },
      () => verifyHostKey(host, port, key, via, serverName)
    )
  }
  return gate.run(
    endpoint,
    fingerprint,
    async () => {
      const result = await dialog.showMessageBox({ type: 'question', title: t('main.sshTrust.verify.title'), message: t('main.sshTrust.verify.message', { endpoint: shown }), detail: t('main.sshTrust.verify.detail', { fingerprint }), buttons: [t('common.cancel'), t('main.sshTrust.verify.trust')], defaultId: 0, cancelId: 0, noLink: true })
      if (result.response !== 1) return false
      const latest = readStore()
      const current = parseTrustEntry(latest[endpoint])
      if (current && current.fp !== fingerprint) return false
      latest[endpoint] = entryFor(key, fingerprint)
      writeAtomic(storePath(), JSON.stringify(latest, null, 2))
      return true
    },
    () => verifyHostKey(host, port, key, via, serverName)
  )
}

/** Every trusted endpoint, named by the saved servers it belongs to; never a key blob. */
export function listTrustedKeys(hosts: TrustListHost[]): { ok: true; items: TrustListItem[] } | { ok: false; error: string } {
  try {
    return { ok: true, items: trustListView(readStore(), hosts) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** What the operator is told when a recorded change could not be saved: the key is as it
 *  was, and whether the audit log says so too. */
function notSavedMessage(undone: boolean): string {
  return undone ? t('main.sshTrust.changed.notSaved') : t('main.sshTrust.changed.notSavedNotUndone')
}

/**
 * Forgets one trusted endpoint (an exact store key), so its next connection asks as a first
 * connection does. Recorded in the audit log first; not forgotten when that fails, and a
 * second line undoes the first when the store then cannot be saved. The known_hosts file is
 * rewritten without it.
 */
export async function forgetTrustedKey(storeKey: string, hosts: TrustListHost[]): Promise<{ ok: true } | { ok: false; error: string }> {
  let undone = false
  try {
    const outcome = await forgetRecordedKey(
      {
        read: readStore,
        write: (store) => writeAtomic(storePath(), JSON.stringify(store, null, 2)),
        record: recordChange,
        undo: recordChange,
        notSaved: async (u) => void (undone = u),
        refreshKnownHosts: trustedKnownHostsPath
      },
      storeKey,
      (store) => {
        const item = trustListView({ [storeKey]: store[storeKey] }, hosts)[0]
        return { serverName: item?.servers[0]?.name, gatewayName: item?.gatewayName }
      }
    )
    if (outcome === 'notFound') return { ok: false, error: t('main.sshTrust.forget.notFound') }
    if (outcome === 'notRecorded') return { ok: false, error: t('main.sshTrust.changed.notRecorded') }
    if (outcome === 'notSaved') return { ok: false, error: notSavedMessage(undone) }
    refusals.askAgain(storeKey)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Whether this endpoint's full key (not only its fingerprint) is in the store, under its
 *  gateway's scope when it has one. */
export function isEndpointKeyStored(host: string, port: number, gatewayId?: string): boolean {
  try {
    const k = trustKey(host, port, gatewayId)
    if (!k) return false
    const entry = parseTrustEntry(readStore()[k])
    return !!(entry?.type && entry.key)
  } catch {
    return false
  }
}

/**
 * Writes `userData/ssh-known-hosts` from the store, for the `ssh` CLI to take as its
 * `UserKnownHostsFile`, and returns its path; null when the store or the file cannot be
 * read or written.
 */
export async function trustedKnownHostsPath(): Promise<string | null> {
  try {
    const store: Record<string, TrustEntry> = {}
    for (const [endpoint, raw] of Object.entries(readStore())) {
      const entry = parseTrustEntry(raw)
      if (entry) store[endpoint] = entry
    }
    const filename = path.join(app.getPath('userData'), 'ssh-known-hosts')
    writeAtomic(filename, knownHostsFile(store), 0o600)
    try { fs.chmodSync(filename, 0o600) } catch { /* best effort; Windows ignores most of it */ }
    return filename
  } catch (error) {
    console.error(`[ssh-trust] could not write the known_hosts file: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
