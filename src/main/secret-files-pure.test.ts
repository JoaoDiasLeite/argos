import { describe, expect, it } from 'vitest'
import {
  SECRET_DIR_MODE,
  SECRET_FILE_MODE,
  decodeApiKey,
  decodeSecretList,
  encodeApiKey,
  encryptionLevel,
  isReallyEncrypted,
  readOrder,
  shouldMigratePlain,
  tightenPlan,
  writeEncoding,
  type EncryptionLevel
} from './secret-files-pure'

const MARK = 'ENC:'
const encrypt = (s: string): Buffer => Buffer.from(MARK + s, 'utf-8')
const decrypt = (b: Buffer): string => {
  const s = b.toString('utf-8')
  if (!s.startsWith(MARK)) throw new Error('cannot decrypt')
  return s.slice(MARK.length)
}
const list = [{ id: 'h1', password: 'secret' }]
const json = JSON.stringify(list)

describe('modes', () => {
  it('are owner-only', () => {
    expect(SECRET_FILE_MODE).toBe(0o600)
    expect(SECRET_DIR_MODE).toBe(0o700)
  })
})

describe('encryptionLevel', () => {
  it('is unavailable when Electron says so', () => {
    expect(encryptionLevel(false, undefined, 'linux')).toBe('unavailable')
    expect(encryptionLevel(false, 'basic_text', 'linux')).toBe('unavailable')
  })
  it('treats basic_text on Linux as no real protection', () => {
    expect(encryptionLevel(true, 'basic_text', 'linux')).toBe('basic_text')
    expect(isReallyEncrypted('basic_text')).toBe(false)
  })
  it('treats a real Linux backend and other platforms as a keyring', () => {
    expect(encryptionLevel(true, 'gnome_libsecret', 'linux')).toBe('keyring')
    expect(encryptionLevel(true, 'kwallet6', 'linux')).toBe('keyring')
    expect(encryptionLevel(true, undefined, 'win32')).toBe('keyring')
    expect(encryptionLevel(true, 'basic_text', 'darwin')).toBe('keyring')
    expect(isReallyEncrypted('keyring')).toBe(true)
    expect(isReallyEncrypted('unavailable')).toBe(false)
  })
})

describe('decision table: level x stored form', () => {
  const levels: EncryptionLevel[] = ['keyring', 'basic_text', 'unavailable']

  it('writes plain only when nothing can be encrypted', () => {
    expect(levels.map(writeEncoding)).toEqual(['encrypt', 'encrypt', 'plain'])
  })

  it('reads the encrypted form first only under a real keyring', () => {
    expect(readOrder('keyring')).toEqual(['encrypted', 'plain'])
    expect(readOrder('basic_text')).toEqual(['plain', 'encrypted'])
    expect(readOrder('unavailable')).toEqual(['plain', 'encrypted'])
  })

  it('keyring + encrypted: read, nothing to migrate', () => {
    expect(decodeSecretList(encrypt(json), 'keyring', decrypt)).toEqual({ ok: true, items: list, form: 'encrypted', migrate: false })
  })
  it('keyring + plain: read once and flagged for re-encryption', () => {
    expect(decodeSecretList(Buffer.from(json), 'keyring', decrypt)).toEqual({ ok: true, items: list, form: 'plain', migrate: true })
    expect(shouldMigratePlain('keyring', 'plain')).toBe(true)
  })
  it('basic_text + plain and unavailable + plain: read, no migration (there is nothing better)', () => {
    for (const level of ['basic_text', 'unavailable'] as const) {
      expect(decodeSecretList(Buffer.from(json), level, decrypt)).toEqual({ ok: true, items: list, form: 'plain', migrate: false })
    }
  })
  it('basic_text + encrypted: read', () => {
    expect(decodeSecretList(encrypt(json), 'basic_text', decrypt)).toMatchObject({ ok: true, items: list, form: 'encrypted' })
  })
  it('unavailable + encrypted: an error while decrypting is impossible, never an empty list', () => {
    const noKeyring = (): string => {
      throw new Error('Encryption is not available.')
    }
    const res = decodeSecretList(encrypt(json), 'unavailable', noKeyring)
    expect(res.ok).toBe(false)
  })
  it('garbage and non-lists are errors under every level', () => {
    for (const level of levels) {
      expect(decodeSecretList(Buffer.from([1, 2, 255]), level, decrypt).ok).toBe(false)
      expect(decodeSecretList(encrypt('{"a":1}'), level, decrypt).ok).toBe(false)
    }
  })
})

describe('api key', () => {
  it('is stored encrypted when it can be, plain with a prefix when it cannot', () => {
    expect(encodeApiKey('sk', 'keyring', encrypt).toString()).toBe('ENC:sk')
    expect(encodeApiKey('sk', 'basic_text', encrypt).toString()).toBe('ENC:sk')
    expect(encodeApiKey('sk', 'unavailable', encrypt).toString()).toBe('plain:sk')
  })
  it('reads an encrypted key unless nothing can decrypt', () => {
    expect(decodeApiKey(encrypt('sk'), 'keyring', decrypt)).toEqual({ key: 'sk', migrate: false })
    expect(decodeApiKey(encrypt('sk'), 'basic_text', decrypt)).toEqual({ key: 'sk', migrate: false })
    expect(decodeApiKey(encrypt('sk'), 'unavailable', decrypt)).toBeNull()
  })
  it('reads a plain key once under a real keyring and flags it for re-encryption', () => {
    const buf = Buffer.from('plain:sk')
    expect(decodeApiKey(buf, 'keyring', decrypt)).toEqual({ key: 'sk', migrate: true })
    expect(decodeApiKey(buf, 'basic_text', decrypt)).toEqual({ key: 'sk', migrate: false })
    expect(decodeApiKey(buf, 'unavailable', decrypt)).toEqual({ key: 'sk', migrate: false })
  })
})

describe('tightenPlan', () => {
  it('is empty on Windows', () => {
    expect(tightenPlan('win32')).toEqual([])
  })
  it('names userData, the private folders and the known secret files only', () => {
    const plan = tightenPlan('linux')
    expect(plan[0]).toEqual({ rel: '', mode: 0o700 })
    expect(plan.filter((s) => s.mode === 0o700).map((s) => s.rel)).toEqual(['', 'ops-audit', 'ops-mcp'])
    expect(plan.filter((s) => s.mode === 0o600).map((s) => s.rel)).toEqual([
      'ssh-hosts.bin',
      'ssh-credentials.bin',
      'api-key.bin',
      'ssh-trust.json',
      'ssh-known-hosts'
    ])
  })
})
