import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ safeStorage: {}, app: { getPath: () => '/ud' } }))
vi.mock('./i18n', () => ({ t: (k: string, p?: Record<string, string>) => `${k} ${JSON.stringify(p ?? {})}` }))

import { createEncryptedListStore, type StoreDeps } from './encrypted-list-store'
import type { EncryptionLevel } from './secret-files-pure'

const MESSAGES = { unreadable: 'main.ssh.hostsUnreadable', saveFailed: 'main.ssh.hostsSaveFailed' } as const
const FILE = '/ud/ssh-hosts.bin'

interface Host { id: string; password?: string }

function setup(level: EncryptionLevel, stored?: Buffer) {
  const written: { file: string; data: Buffer; opts: { flag: string; mode: number } }[] = []
  const renamed: [string, string][] = []
  let current = stored
  const deps: StoreDeps = {
    level: () => level,
    encrypt: (s) => Buffer.from('ENC:' + s),
    decrypt: (b) => {
      const s = b.toString()
      if (!s.startsWith('ENC:')) throw new Error('cannot decrypt')
      return s.slice(4)
    },
    readFile: () => {
      if (!current) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return current
    },
    fs: {
      writeFileSync: (file, data, opts) => void written.push({ file, data: Buffer.from(data), opts }),
      renameSync: (from, to) => {
        renamed.push([from, to])
        const w = written.find((x) => x.file === from)
        if (w) current = w.data
      },
      unlinkSync: () => {}
    }
  }
  return { store: createEncryptedListStore<Host>(FILE, 'test', MESSAGES, deps), written, renamed, stored: () => current }
}

const hosts: Host[] = [{ id: 'h1', password: 'pw' }]
const json = JSON.stringify(hosts)

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('encrypted list store', () => {
  it('a missing file is an empty list and nothing is written', () => {
    const s = setup('keyring')
    expect(s.store.read()).toEqual({ ok: true, hosts: [] })
    expect(s.written).toHaveLength(0)
  })

  it('writes 0600 through a temp file, encrypted under a keyring', () => {
    const s = setup('keyring')
    expect(s.store.update(() => hosts)).toEqual({ ok: true })
    expect(s.written).toHaveLength(1)
    expect(s.written[0].opts).toEqual({ flag: 'wx', mode: 0o600 })
    expect(s.written[0].data.toString()).toBe('ENC:' + json)
    expect(s.renamed[0][1]).toBe(FILE)
  })

  it('writes plain, still 0600, when nothing can be encrypted', () => {
    const s = setup('unavailable')
    s.store.update(() => hosts)
    expect(s.written[0].data.toString()).toBe(json)
    expect(s.written[0].opts.mode).toBe(0o600)
  })

  it('basic_text still goes through encryptString', () => {
    const s = setup('basic_text')
    s.store.update(() => hosts)
    expect(s.written[0].data.toString()).toBe('ENC:' + json)
  })

  it('a plain file under a real keyring is read once and re-encrypted at once', () => {
    const s = setup('keyring', Buffer.from(json))
    expect(s.store.read()).toEqual({ ok: true, hosts })
    expect(s.written).toHaveLength(1)
    expect(s.written[0].data.toString()).toBe('ENC:' + json)
    expect(s.written[0].opts.mode).toBe(0o600)
    // The second read finds the encrypted file: no more writes.
    expect(s.store.read()).toEqual({ ok: true, hosts })
    expect(s.written).toHaveLength(1)
  })

  it('a plain file with no real keyring is read and left alone', () => {
    for (const level of ['basic_text', 'unavailable'] as const) {
      const s = setup(level, Buffer.from(json))
      expect(s.store.read()).toEqual({ ok: true, hosts })
      expect(s.written).toHaveLength(0)
    }
  })

  it('an unreadable file is an error and update never writes over it', () => {
    const s = setup('keyring', Buffer.from([1, 2, 255]))
    expect(s.store.read().ok).toBe(false)
    const res = s.store.update(() => [])
    expect(res.ok).toBe(false)
    expect(s.written).toHaveLength(0)
  })

  it('a failed re-encryption still returns the hosts', () => {
    const store = createEncryptedListStore<Host>(FILE, 'test', MESSAGES, {
      level: () => 'keyring',
      encrypt: () => {
        throw new Error('keyring locked')
      },
      decrypt: () => '',
      readFile: () => Buffer.from(json),
      fs: { writeFileSync: () => {}, renameSync: () => {}, unlinkSync: () => {} }
    })
    expect(store.read()).toEqual({ ok: true, hosts })
  })
})
