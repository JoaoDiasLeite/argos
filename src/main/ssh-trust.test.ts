import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// The store lives in userData: a temp folder per test. The dialog is a fake whose answers
// each test queues; nothing here opens a window or reads real user data.
let userData = ''
const answers: number[] = []
const shown: { type?: string; title?: string; message?: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number }[] = []
let release: (() => void) | null = null
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  dialog: {
    showMessageBox: async (opts: (typeof shown)[number]) => {
      shown.push(opts)
      if (release === null) {
        // Hold the dialog open until the test lets it go, so concurrent attempts can pile up.
        await new Promise<void>((r) => (release = r))
      }
      return { response: answers.shift() ?? 0 }
    }
  }
}))
vi.mock('./config', () => ({ getConfig: () => ({ ui: { language: 'en' } }) }))

import { askAgainAboutHostKey, forgetTrustedKey, hostFingerprint, listTrustedKeys, resetHostKeyRefusals, setHostKeyAuditSink, trustedKnownHostsPath, verifyHostKey } from './ssh-trust'
import { hostKeyAuditEvent, SSH_TRUST_AUDIT_RUN_ID, type HostKeyChangeRecord } from './ssh-trust-pure'
import { createLedger } from './ops-audit'
import type { OpsAuditEvent } from './ops-types'

function sshString(s: string | Buffer): Buffer {
  const body = typeof s === 'string' ? Buffer.from(s, 'latin1') : s
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length, 0)
  return Buffer.concat([len, body])
}
const keyOf = (fill: number): Buffer => Buffer.concat([sshString('ssh-ed25519'), sshString(Buffer.alloc(32, fill))])
const OLD = keyOf(1)
const NEW = keyOf(2)

const storeFile = (): string => path.join(userData, 'ssh-trust.json')
const readStore = (): Record<string, { fp: string; type?: string; key?: string }> => JSON.parse(fs.readFileSync(storeFile(), 'utf8'))
const writeStore = (s: Record<string, unknown>): void => fs.writeFileSync(storeFile(), JSON.stringify(s))
const entry = (k: Buffer) => ({ fp: hostFingerprint(k), type: 'ssh-ed25519', key: k.toString('base64') })

let records: HostKeyChangeRecord[] = []

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ssh-trust-'))
  answers.length = 0
  shown.length = 0
  release = () => {} // dialogs answer at once unless a test holds them
  records = []
  // Refusals live in memory for the app's life: each test starts as a fresh app does.
  resetHostKeyRefusals()
  setHostKeyAuditSink(async (c) => {
    records.push(c)
    return true
  })
})

afterEach(() => {
  setHostKeyAuditSink(null)
  fs.rmSync(userData, { recursive: true, force: true })
})

describe('a changed host key', () => {
  it('shows both fingerprints, defaults to refusing, and refuses on Keep refusing', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(0)
    expect(await verifyHostKey('web.example', 22, NEW, undefined, 'Web')).toBe(false)
    expect(shown).toHaveLength(1)
    expect(shown[0].message).toContain('Web (web.example:22)')
    expect(shown[0].detail).toContain(hostFingerprint(OLD))
    expect(shown[0].detail).toContain(hostFingerprint(NEW))
    expect(shown[0].buttons).toEqual(['Keep refusing', 'Replace the key'])
    expect(shown[0].defaultId).toBe(0)
    expect(shown[0].cancelId).toBe(0)
    expect(readStore()['web.example:22'].fp).toBe(hostFingerprint(OLD))
    expect(records).toEqual([])
  })

  it('on Replace: stores the new key for that endpoint only, records it, rewrites known_hosts and lets the attempt go on', async () => {
    writeStore({ 'web.example:22': entry(OLD), 'gw1/web.example:22': entry(OLD), 'other.example:22': entry(OLD) })
    await trustedKnownHostsPath()
    answers.push(1)
    expect(await verifyHostKey('web.example', 22, NEW, undefined, 'Web')).toBe(true)
    const store = readStore()
    expect(store['web.example:22']).toEqual(entry(NEW))
    expect(store['gw1/web.example:22']).toEqual(entry(OLD))
    expect(store['other.example:22']).toEqual(entry(OLD))
    expect(records).toEqual([
      { action: 'replaced', storeKey: 'web.example:22', serverName: 'Web', oldFingerprint: hostFingerprint(OLD), oldType: 'ssh-ed25519', newFingerprint: hostFingerprint(NEW), newType: 'ssh-ed25519' }
    ])
    const knownHosts = fs.readFileSync(path.join(userData, 'ssh-known-hosts'), 'utf8')
    expect(knownHosts).toContain(`web.example ssh-ed25519 ${NEW.toString('base64')}`)
    expect(knownHosts).not.toContain(`web.example ssh-ed25519 ${OLD.toString('base64')}`)
    // The next connection with the new key goes through without a question.
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(true)
    expect(shown).toHaveLength(1)
  })

  it('behind a gateway, replaces the key under that gateway only', async () => {
    writeStore({ '10.0.0.5:22': entry(OLD), 'gw1/10.0.0.5:22': entry(OLD), 'gw2/10.0.0.5:22': entry(OLD) })
    answers.push(1)
    expect(await verifyHostKey('10.0.0.5', 22, NEW, { id: 'gw1', name: 'Gateway A' }, 'Web at A')).toBe(true)
    const store = readStore()
    expect(store['gw1/10.0.0.5:22'].fp).toBe(hostFingerprint(NEW))
    expect(store['10.0.0.5:22'].fp).toBe(hostFingerprint(OLD))
    expect(store['gw2/10.0.0.5:22'].fp).toBe(hostFingerprint(OLD))
    expect(records[0]).toMatchObject({ storeKey: 'gw1/10.0.0.5:22', gatewayName: 'Gateway A' })
  })

  it('is not replaced when nothing can record it', async () => {
    setHostKeyAuditSink(async () => false)
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(1, 0)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(readStore()['web.example:22'].fp).toBe(hostFingerprint(OLD))
    // The second dialog says why.
    expect(shown[1].message).toBe('The trusted key was not changed: the audit log could not be written.')
  })

  it('asks once while a question is open: concurrent attempts with the same key wait for that answer', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    release = null
    answers.push(1)
    const attempts = [verifyHostKey('web.example', 22, NEW), verifyHostKey('web.example', 22, NEW), verifyHostKey('web.example', 22, NEW)]
    await new Promise((r) => setTimeout(r, 10))
    expect(shown).toHaveLength(1)
    release!()
    expect(await Promise.all(attempts)).toEqual([true, true, true])
    expect(shown).toHaveLength(1)
    expect(records).toHaveLength(1)
  })

  it('a refusal is shared by the attempts that waited for it', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    release = null
    answers.push(0)
    const attempts = [verifyHostKey('web.example', 22, NEW), verifyHostKey('web.example', 22, NEW)]
    await new Promise((r) => setTimeout(r, 10))
    release!()
    expect(await Promise.all(attempts)).toEqual([false, false])
    expect(shown).toHaveLength(1)
  })
})

describe('a refusal remembered until the app closes', () => {
  const KEY3 = keyOf(3)

  it('Keep refusing: later checks with the same key are refused without a dialog, and nothing is written', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(0)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(shown).toHaveLength(1)
    expect(fs.readdirSync(userData)).toEqual(['ssh-trust.json'])
    expect(readStore()['web.example:22'].fp).toBe(hostFingerprint(OLD))
  })

  it('a different presented key is a new question; another scope of the same address is not refused', async () => {
    writeStore({ 'web.example:22': entry(OLD), 'gw1/web.example:22': entry(OLD) })
    answers.push(0, 0, 0)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(await verifyHostKey('web.example', 22, KEY3)).toBe(false)
    expect(shown).toHaveLength(2)
    expect(await verifyHostKey('web.example', 22, NEW, { id: 'gw1', name: 'GW' })).toBe(false)
    expect(shown).toHaveLength(3)
  })

  it('an action the operator starts asks again, and can replace', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(0, 1)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    askAgainAboutHostKey('WEB.example', 22)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(true)
    expect(shown).toHaveLength(2)
    expect(readStore()['web.example:22'].fp).toBe(hostFingerprint(NEW))
  })

  it('an audit failure or a cancelled first use is not remembered as a refusal', async () => {
    setHostKeyAuditSink(async () => false)
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(1, 0, 0)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    // Replace + its error, then the question again.
    expect(shown.map((s) => s.type)).toEqual(['warning', 'error', 'warning'])
    answers.push(0, 0)
    expect(await verifyHostKey('new.example', 22, NEW)).toBe(false)
    expect(await verifyHostKey('new.example', 22, NEW)).toBe(false)
    expect(shown.slice(3).map((s) => s.title)).toEqual(['Verify SSH server', 'Verify SSH server'])
  })

  it('forgetting the key clears the refusal: the next connection asks as a first one', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    answers.push(0)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(false)
    expect(await forgetTrustedKey('web.example:22', [])).toEqual({ ok: true })
    answers.push(1)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(true)
    expect(shown[1].title).toBe('Verify SSH server')
  })
})

describe('the trust list and forgetting', () => {
  const hosts = [{ id: 'h1', name: 'Web', host: 'web.example', port: 22 }]

  it('lists fingerprints and server names, never a key blob', () => {
    writeStore({ 'web.example:22': entry(OLD) })
    const r = listTrustedKeys(hosts)
    expect(r).toEqual({
      ok: true,
      items: [{ storeKey: 'web.example:22', host: 'web.example', port: 22, servers: [{ id: 'h1', name: 'Web' }], type: 'ssh-ed25519', fingerprint: hostFingerprint(OLD) }]
    })
    expect(JSON.stringify(r)).not.toContain(OLD.toString('base64'))
  })

  it('forgets one endpoint, records it, rewrites known_hosts, and the next connection asks as a first one', async () => {
    writeStore({ 'web.example:22': entry(OLD), 'other.example:22': entry(OLD) })
    await trustedKnownHostsPath()
    expect(await forgetTrustedKey('web.example:22', hosts)).toEqual({ ok: true })
    expect(Object.keys(readStore())).toEqual(['other.example:22'])
    expect(records).toEqual([{ action: 'forgotten', storeKey: 'web.example:22', serverName: 'Web', oldFingerprint: hostFingerprint(OLD), oldType: 'ssh-ed25519' }])
    expect(fs.readFileSync(path.join(userData, 'ssh-known-hosts'), 'utf8')).not.toContain('web.example ')
    answers.push(1)
    expect(await verifyHostKey('web.example', 22, NEW)).toBe(true)
    expect(shown[0].title).toBe('Verify SSH server')
  })

  it('refuses a key that is not trusted, and does not forget what it cannot record', async () => {
    writeStore({ 'web.example:22': entry(OLD) })
    expect((await forgetTrustedKey('nope:22', hosts)).ok).toBe(false)
    setHostKeyAuditSink(async () => false)
    expect((await forgetTrustedKey('web.example:22', hosts)).ok).toBe(false)
    expect(Object.keys(readStore())).toEqual(['web.example:22'])
  })
})

describe('host-key lines in the audit log', () => {
  it('are never listed as a run and keep the chain whole', async () => {
    const dir = path.join(userData, 'ops-audit')
    const ledger = createLedger(dir)
    const at = new Date(Date.UTC(2026, 11, 7, 9, 0))
    const START: OpsAuditEvent = {
      kind: 'run.start',
      runId: 'run-1',
      appSessionId: 's1',
      runbook: { name: 'r', path: '/r', policySha256: 'a'.repeat(64), runbookMdSha256: 'b'.repeat(64) },
      hosts: [{ id: 'h1', name: 'web', host: '10.0.0.1' }],
      model: 'm'
    }
    await ledger.append(START, at)
    await ledger.append(hostKeyAuditEvent({ action: 'replaced', storeKey: 'a:22', oldFingerprint: 'SHA256:o', newFingerprint: 'SHA256:n' }, 'op'), new Date(at.getTime() + 1000))
    await ledger.append(hostKeyAuditEvent({ action: 'replace-failed', storeKey: 'a:22', oldFingerprint: 'SHA256:o', newFingerprint: 'SHA256:n', error: 'EACCES' }, 'op'), new Date(at.getTime() + 1500))
    await ledger.append(hostKeyAuditEvent({ action: 'forget-failed', storeKey: 'b:22', oldFingerprint: 'SHA256:o', error: 'EPERM' }, 'op'), new Date(at.getTime() + 1600))
    await ledger.append({ kind: 'run.end', runId: 'run-1', ok: true, costUsd: 0 }, new Date(at.getTime() + 2000))
    const runs = await ledger.listRuns()
    expect(runs.ok && runs.runs.map((r) => r.runId)).toEqual(['run-1'])
    expect(await ledger.verify('2026-12-07')).toEqual({ ok: true, lines: 5 })
    const own = await ledger.readRun(SSH_TRUST_AUDIT_RUN_ID, at)
    expect(own.ok && own.lines.map((l) => l.event.kind)).toEqual(['hostkey.replaced', 'hostkey.replace-failed', 'hostkey.forget-failed'])
    expect((await ledger.report(SSH_TRUST_AUDIT_RUN_ID, 'internal')).ok).toBe(false)
  })
})
