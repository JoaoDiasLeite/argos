// Tests for the changed-key block of ssh-trust-pure.ts (replace, forget, the trust list, the
// one-question-per-endpoint gate, the dialog text and the audit line). Kept apart from
// ssh-trust-pure.test.ts so the two batches that touch that module merge cleanly.
import { describe, it, expect } from 'vitest'
import {
  changedKeyDialogText,
  createTrustGate,
  forgetTrustEntry,
  hostKeyAuditEvent,
  knownHostsFile,
  parseTrustEntry,
  replaceChangedKey,
  replaceTrustEntry,
  SSH_TRUST_AUDIT_RUN_ID,
  trustListView,
  type HostKeyChangeRecord,
  type TrustEntry
} from './ssh-trust-pure'
import { makeT } from '../shared/i18n'

const OLD: TrustEntry = { fp: 'SHA256:old', type: 'ssh-ed25519', key: 'AAAAold' }
const NEW: TrustEntry = { fp: 'SHA256:new', type: 'ssh-rsa', key: 'AAAAnew' }

describe('replaceTrustEntry', () => {
  it('replaces only the exact endpoint and gateway scope', () => {
    const store = { '10.0.0.5:22': OLD, 'gw1/10.0.0.5:22': OLD, 'gw2/10.0.0.5:22': OLD }
    const next = replaceTrustEntry(store, 'gw1/10.0.0.5:22', 'SHA256:old', NEW)
    expect(next).toEqual({ '10.0.0.5:22': OLD, 'gw1/10.0.0.5:22': NEW, 'gw2/10.0.0.5:22': OLD })
    // The input is left as it was.
    expect(store['gw1/10.0.0.5:22']).toBe(OLD)
  })

  it('refuses when the stored key is no longer the one that was compared', () => {
    expect(replaceTrustEntry({ 'a:22': { fp: 'SHA256:other' } }, 'a:22', 'SHA256:old', NEW)).toBeNull()
    expect(replaceTrustEntry({}, 'a:22', 'SHA256:old', NEW)).toBeNull()
  })

  it('accepts a legacy fingerprint-only entry', () => {
    expect(replaceTrustEntry({ 'a:22': 'SHA256:old' }, 'a:22', 'SHA256:old', NEW)).toEqual({ 'a:22': NEW })
  })
})

describe('forgetTrustEntry', () => {
  it('removes one key and returns what it held', () => {
    const r = forgetTrustEntry({ 'a:22': OLD, 'b:22': NEW }, 'a:22')
    expect(r).toEqual({ store: { 'b:22': NEW }, removed: OLD })
  })

  it('refuses a key that is not in the store, or a prototype name', () => {
    expect(forgetTrustEntry({ 'a:22': OLD }, 'b:22')).toBeNull()
    expect(forgetTrustEntry({ 'a:22': OLD }, 'toString')).toBeNull()
    expect(forgetTrustEntry({ 'a:22': OLD }, '__proto__')).toBeNull()
  })

  it('leaves the known_hosts text without the forgotten key', () => {
    const store = { 'a.example:22': OLD, 'b.example:22': NEW }
    const r = forgetTrustEntry(store, 'a.example:22')!
    const entries = Object.fromEntries(Object.entries(r.store).map(([k, v]) => [k, parseTrustEntry(v)!]))
    expect(knownHostsFile(entries)).toBe('b.example ssh-rsa AAAAnew\n')
  })
})

describe('trustListView', () => {
  const hosts = [
    { id: 'gw1', name: 'Gateway A', host: 'gw-a.example', port: 22 },
    { id: 'h1', name: 'Web at A', host: '10.0.0.5', port: 22, jumpViaId: 'gw1' },
    { id: 'h2', name: 'Web at B', host: '10.0.0.5', port: 22, jumpViaId: 'gw2' },
    { id: 'h3', name: 'Direct', host: 'Direct.Example', port: 2222 }
  ]

  it('names each entry by the servers at the same address, port and gateway, and never carries the key', () => {
    const items = trustListView({ 'gw1/10.0.0.5:22': OLD, 'direct.example:2222': NEW, 'gw-a.example:22': 'SHA256:legacy' }, hosts)
    expect(items).toEqual([
      { storeKey: 'direct.example:2222', host: 'direct.example', port: 2222, servers: [{ id: 'h3', name: 'Direct' }], type: 'ssh-rsa', fingerprint: 'SHA256:new' },
      { storeKey: 'gw-a.example:22', host: 'gw-a.example', port: 22, servers: [{ id: 'gw1', name: 'Gateway A' }], fingerprint: 'SHA256:legacy' },
      {
        storeKey: 'gw1/10.0.0.5:22',
        host: '10.0.0.5',
        port: 22,
        gatewayId: 'gw1',
        gatewayName: 'Gateway A',
        servers: [{ id: 'h1', name: 'Web at A' }],
        type: 'ssh-ed25519',
        fingerprint: 'SHA256:old'
      }
    ])
    expect(JSON.stringify(items)).not.toContain('AAAA')
  })

  it('lists an entry no saved server matches, last, with no name', () => {
    const items = trustListView({ 'gone.example:22': OLD, 'gw9/10.0.0.5:22': OLD, 'direct.example:2222': NEW }, hosts)
    expect(items.map((i) => [i.storeKey, i.servers.length, i.gatewayName])).toEqual([
      ['direct.example:2222', 1, undefined],
      ['gone.example:22', 0, undefined],
      ['gw9/10.0.0.5:22', 0, undefined]
    ])
  })

  it('skips what cannot be an entry', () => {
    expect(trustListView({ 'a:22': 42, 'nonsense': OLD }, hosts)).toEqual([])
  })
})

describe('changedKeyDialogText', () => {
  const c = { shown: '10.0.0.5:22 through the gateway Gateway A', serverName: 'Web at A', known: OLD, presented: NEW }

  it('shows both fingerprints and key types, the warning and two buttons, in English', () => {
    const text = changedKeyDialogText(makeT('en'), c)
    expect(text.title).toBe('SSH host key changed')
    expect(text.message).toBe('Web at A (10.0.0.5:22 through the gateway Gateway A) presented a different host key. The connection is refused for now.')
    expect(text.detail).toContain('Trusted key (ssh-ed25519):\nSHA256:old')
    expect(text.detail).toContain('Key presented now (ssh-rsa):\nSHA256:new')
    expect(text.detail).toContain('reinstalled')
    expect(text.detail).toContain('intercepting')
    expect(text.detail).toContain('another channel')
    expect(text.buttons).toEqual(['Keep refusing', 'Replace the key'])
  })

  it('in European Portuguese, addressing the operator as tu', () => {
    const text = changedKeyDialogText(makeT('pt-PT'), c)
    expect(text.title).toBe('A chave do anfitrião SSH foi alterada')
    expect(text.message).toContain('Web at A (10.0.0.5:22 through the gateway Gateway A) apresentou uma chave do servidor diferente.')
    expect(text.detail).toContain('Chave confiável (ssh-ed25519):\nSHA256:old')
    expect(text.detail).toContain('Chave apresentada agora (ssh-rsa):\nSHA256:new')
    expect(text.detail).toContain('Confirma a nova impressão digital com o cliente por outro canal')
    expect(text.buttons).toEqual(['Continuar a recusar', 'Substituir a chave'])
  })

  it('without a server name, and with a stored key whose type was never recorded', () => {
    const text = changedKeyDialogText(makeT('en'), { shown: 'a.example:22', known: { fp: 'SHA256:old' }, presented: { fp: 'SHA256:new' } })
    expect(text.message).toBe('a.example:22 presented a different host key. The connection is refused for now.')
    expect(text.detail).toContain('Trusted key (type not recorded):\nSHA256:old')
    expect(text.detail).toContain('Key presented now (type not recorded):\nSHA256:new')
    expect(changedKeyDialogText(makeT('pt-PT'), { shown: 'a', known: { fp: 'x' }, presented: { fp: 'y' } }).detail).toContain('(tipo não registado)')
  })
})

describe('replaceChangedKey', () => {
  function harness(opts: { answer: boolean; recordOk?: boolean; storeAfterAsk?: Record<string, unknown> }) {
    let store: Record<string, unknown> = { 'a:22': OLD, 'b:22': OLD }
    const order: string[] = []
    const records: HostKeyChangeRecord[] = []
    const deps = {
      ask: async () => {
        order.push('ask')
        if (opts.storeAfterAsk) store = opts.storeAfterAsk
        return opts.answer
      },
      read: () => {
        order.push('read')
        return store
      },
      write: (s: Record<string, unknown>) => {
        order.push('write')
        store = s
      },
      record: async (r: HostKeyChangeRecord) => {
        order.push('record')
        records.push(r)
        return opts.recordOk ?? true
      },
      refreshKnownHosts: async () => {
        order.push('refresh')
      }
    }
    return { deps, order, records, store: () => store }
  }
  const change = { storeKey: 'a:22', serverName: 'Web', gatewayName: undefined, known: OLD, presented: NEW }

  it('on Replace: records first, then writes this endpoint only, then refreshes known_hosts', async () => {
    const h = harness({ answer: true })
    expect(await replaceChangedKey(h.deps, change)).toBe(true)
    expect(h.order).toEqual(['ask', 'read', 'record', 'read', 'write', 'refresh'])
    expect(h.store()).toEqual({ 'a:22': NEW, 'b:22': OLD })
    expect(h.records).toEqual([
      { action: 'replaced', storeKey: 'a:22', serverName: 'Web', oldFingerprint: 'SHA256:old', oldType: 'ssh-ed25519', newFingerprint: 'SHA256:new', newType: 'ssh-rsa' }
    ])
  })

  it('on Keep refusing: nothing is read, recorded or written', async () => {
    const h = harness({ answer: false })
    expect(await replaceChangedKey(h.deps, change)).toBe(false)
    expect(h.order).toEqual(['ask'])
    expect(h.store()).toEqual({ 'a:22': OLD, 'b:22': OLD })
  })

  it('does not replace when the audit line cannot be written', async () => {
    const h = harness({ answer: true, recordOk: false })
    expect(await replaceChangedKey(h.deps, change)).toBe(false)
    expect(h.order).not.toContain('write')
    expect(h.store()).toEqual({ 'a:22': OLD, 'b:22': OLD })
  })

  it('keeps what was trusted elsewhere while the audit line was being written', async () => {
    const h = harness({ answer: true })
    const record = h.deps.record
    h.deps.record = async (r) => {
      h.deps.write({ ...h.store(), 'c:22': NEW })
      return record(r)
    }
    expect(await replaceChangedKey(h.deps, change)).toBe(true)
    expect(h.store()).toEqual({ 'a:22': NEW, 'b:22': OLD, 'c:22': NEW })
  })

  it('does not overwrite a store that changed while the dialog was open', async () => {
    const h = harness({ answer: true, storeAfterAsk: { 'a:22': { fp: 'SHA256:third' } } })
    expect(await replaceChangedKey(h.deps, change)).toBe(false)
    expect(h.order).toEqual(['ask', 'read'])
    expect(h.store()).toEqual({ 'a:22': { fp: 'SHA256:third' } })
  })
})

describe('createTrustGate', () => {
  /** A question that stays open until answered. */
  function deferred() {
    let answer!: (v: boolean) => void
    const promise = new Promise<boolean>((r) => (answer = r))
    return { promise, answer }
  }

  it('asks once per endpoint: a second attempt with the same key shares a refusal', async () => {
    const gate = createTrustGate()
    const q = deferred()
    let asked = 0
    let retried = 0
    const ask = () => {
      asked++
      return q.promise
    }
    const again = async () => {
      retried++
      return true
    }
    const first = gate.run('a:22', 'SHA256:new', ask, again)
    const second = gate.run('a:22', 'SHA256:new', ask, again)
    q.answer(false)
    expect(await first).toBe(false)
    expect(await second).toBe(false)
    expect(asked).toBe(1)
    expect(retried).toBe(0)
  })

  it('after a yes, a waiting attempt starts over (reads the store) instead of taking the yes', async () => {
    const gate = createTrustGate()
    const q = deferred()
    let retried = 0
    const first = gate.run('a:22', 'SHA256:new', () => q.promise, async () => false)
    const second = gate.run('a:22', 'SHA256:new', () => q.promise, async () => {
      retried++
      return true
    })
    q.answer(true)
    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(retried).toBe(1)
  })

  it('a different key waits for the open question, then gets its own', async () => {
    const gate = createTrustGate()
    const q = deferred()
    let retried = 0
    const first = gate.run('a:22', 'SHA256:one', () => q.promise, async () => false)
    const other = gate.run('a:22', 'SHA256:two', () => q.promise, async () => {
      retried++
      return false
    })
    q.answer(false)
    await first
    expect(await other).toBe(false)
    expect(retried).toBe(1)
  })

  it('keeps endpoints apart, and a failed question counts as a refusal', async () => {
    const gate = createTrustGate()
    const q = deferred()
    const a = gate.run('a:22', 'x', () => q.promise, async () => true)
    const b = gate.run('b:22', 'x', async () => true, async () => false)
    expect(await b).toBe(true)
    const failing = gate.run('c:22', 'x', () => Promise.reject(new Error('dialog failed')), async () => true)
    const waiter = gate.run('c:22', 'x', async () => true, async () => true)
    await expect(failing).rejects.toThrow('dialog failed')
    expect(await waiter).toBe(false)
    q.answer(false)
    expect(await a).toBe(false)
  })
})

describe('hostKeyAuditEvent', () => {
  it('is a line outside any run, with who, the endpoint and both fingerprints', () => {
    expect(
      hostKeyAuditEvent(
        { action: 'replaced', storeKey: 'gw1/10.0.0.5:22', serverName: 'Web', gatewayName: 'GW', oldFingerprint: 'SHA256:old', oldType: 'ssh-ed25519', newFingerprint: 'SHA256:new', newType: 'ssh-rsa' },
        'operator'
      )
    ).toEqual({
      kind: 'hostkey.replaced',
      runId: SSH_TRUST_AUDIT_RUN_ID,
      endpoint: 'gw1/10.0.0.5:22',
      serverName: 'Web',
      gatewayName: 'GW',
      oldFingerprint: 'SHA256:old',
      oldType: 'ssh-ed25519',
      newFingerprint: 'SHA256:new',
      newType: 'ssh-rsa',
      by: 'operator'
    })
    expect(hostKeyAuditEvent({ action: 'forgotten', storeKey: 'a:22', oldFingerprint: 'SHA256:old' }, 'op')).toEqual({
      kind: 'hostkey.forgotten',
      runId: 'argos-ssh-trust',
      endpoint: 'a:22',
      oldFingerprint: 'SHA256:old',
      by: 'op'
    })
  })
})
