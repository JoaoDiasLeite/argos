/**
 * Key generation for the SSH keys sheet, in a temp home folder: the real ~/.ssh is never
 * touched. ssh-keygen is the system one (the case without a passphrase); every process this
 * module starts is recorded, to show what reached a command line.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const { home, spawned } = vi.hoisted(() => {
  const fs = require('fs') as typeof import('fs')
  const path = require('path') as typeof import('path')
  const os = require('os') as typeof import('os')
  return {
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'argos-ssh-keys-home-')),
    /** The argv of every process the module spawned. */
    spawned: [] as string[][]
  }
})

vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>()
  const homedir = (): string => home
  return { ...actual, homedir, default: { ...actual, homedir } }
})
// The strings are read in English; no config is loaded, and userData is the temp home too.
vi.mock('electron', () => ({ app: { getPath: () => home } }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  const spawn = ((cmd: string, args: string[], opts: object) => {
    spawned.push([cmd, ...args])
    return actual.spawn(cmd, args, opts)
  }) as typeof actual.spawn
  return { ...actual, spawn, default: { ...actual, spawn } }
})

import * as os from 'os'
import { utils as ssh2Utils } from 'ssh2'
import { t } from './i18n'
import { MAX_KEY_PASSPHRASE, generateKey } from './ssh-keys'

const sshDir = path.join(home, '.ssh')
const PASSPHRASE = ' correct horse battery staple '

beforeAll(() => {
  // Never write to a real home: refuse to run if the redirect did not take.
  expect(os.homedir()).toBe(home)
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

/** ssh2's parse of a private key file: the key's type, or the error it gave. */
function parse(file: string, passphrase?: string): { type?: string; error?: string } {
  const r = ssh2Utils.parseKey(fs.readFileSync(file), passphrase)
  if (r instanceof Error) return { error: r.message }
  const key = Array.isArray(r) ? r[0] : r
  return { type: key.type }
}

function filesIn(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

describe('generateKey with a passphrase', () => {
  it('writes an ed25519 pair that opens only with that passphrase', async () => {
    spawned.length = 0
    const r = await generateKey('id_locked', 'me@laptop', PASSPHRASE)
    if (!r.ok) throw new Error(r.error)
    const priv = path.join(sshDir, 'id_locked')
    expect(r.key).toMatchObject({ name: 'id_locked', privatePath: priv, publicPath: `${priv}.pub`, type: 'ssh-ed25519', comment: 'me@laptop' })

    expect(parse(priv).error).toMatch(/no passphrase given/i)
    expect(parse(priv, 'wrong').error).toBeDefined()
    expect(parse(priv, PASSPHRASE.trim()).error).toBeDefined()
    expect(parse(priv, PASSPHRASE)).toEqual({ type: 'ssh-ed25519' })

    // The .pub is the public half of that very key.
    const opened = ssh2Utils.parseKey(fs.readFileSync(priv), PASSPHRASE)
    const key = Array.isArray(opened) ? opened[0] : opened
    if (key instanceof Error) throw key
    expect(fs.readFileSync(`${priv}.pub`, 'utf-8')).toBe(`${r.key.publicKey}\n`)
    expect(r.key.publicKey!.split(' ')[1]).toBe(key.getPublicSSH().toString('base64'))
  })

  it('never puts the passphrase on a command line, and hands back no private key', async () => {
    spawned.length = 0
    const r = await generateKey('id_quiet', undefined, PASSPHRASE)
    expect(r.ok).toBe(true)
    expect(spawned).toEqual([])
    const text = JSON.stringify(r)
    expect(text).not.toContain(PASSPHRASE.trim())
    expect(text).not.toContain('PRIVATE KEY')
  })

  it('keeps a comment on one line of the .pub', async () => {
    const r = await generateKey('id_comment', 'two\nlines', PASSPHRASE)
    if (!r.ok) throw new Error(r.error)
    expect(fs.readFileSync(path.join(sshDir, 'id_comment.pub'), 'utf-8').split('\n')).toHaveLength(2)
    expect(r.key.comment).toBe('two lines')
  })

  it('never replaces a key already there', async () => {
    const priv = path.join(sshDir, 'id_locked')
    const before = fs.readFileSync(priv, 'utf-8')
    expect(await generateKey('id_locked', undefined, 'another')).toEqual({ ok: false, error: t('main.ssh.keys.exists', { name: 'id_locked' }) })
    expect(fs.readFileSync(priv, 'utf-8')).toBe(before)
    expect(parse(priv, PASSPHRASE)).toEqual({ type: 'ssh-ed25519' })
  })

  it('refuses a passphrase that is not text or is too long, and writes nothing', async () => {
    const before = filesIn(sshDir)
    const error = t('main.ssh.keys.passphraseInvalid', { max: String(MAX_KEY_PASSPHRASE) })
    for (const bad of [42, null, { p: 'x' }, ['x'], 'x'.repeat(MAX_KEY_PASSPHRASE + 1)]) {
      expect(await generateKey('id_bad', undefined, bad as never)).toEqual({ ok: false, error })
    }
    expect(filesIn(sshDir)).toEqual(before)
  })

  it('refuses a file name that is not a plain name', async () => {
    const before = filesIn(sshDir)
    for (const name of ['', '../x', 'a/b', 'a.b', 42]) {
      expect(await generateKey(name as never, undefined, PASSPHRASE)).toEqual({ ok: false, error: t('main.ssh.keys.invalidName') })
    }
    expect(filesIn(sshDir)).toEqual(before)
    expect(fs.existsSync(path.join(home, 'x'))).toBe(false)
  })
})

describe('generateKey without a passphrase', () => {
  // ssh-keygen as today; an empty passphrase is no passphrase.
  for (const [label, passphrase] of [['none given', undefined], ['an empty one', '']] as const) {
    it(`writes an unencrypted pair with ssh-keygen (${label})`, async (ctx) => {
      spawned.length = 0
      const name = passphrase === undefined ? 'id_open' : 'id_open_empty'
      const r = await generateKey(name, 'me@laptop', passphrase)
      if (!r.ok && r.error === t('main.ssh.keys.keygenMissing')) return ctx.skip()
      if (!r.ok) throw new Error(r.error)
      const priv = path.join(sshDir, name)
      expect(spawned).toHaveLength(1)
      expect(spawned[0].slice(1)).toEqual(['-t', 'ed25519', '-f', priv, '-N', '', '-C', 'me@laptop'])
      expect(parse(priv)).toEqual({ type: 'ssh-ed25519' })
      expect(r.key).toMatchObject({ name, privatePath: priv, type: 'ssh-ed25519' })
    }, 20_000)
  }
})

describe('a pair that cannot be read back', () => {
  type Pair = { private: string; public: string }
  const make = ssh2Utils.generateKeyPairSync.bind(ssh2Utils) as (type: 'ed25519', opts: object) => Pair

  /** A pair that does open: the library's own output is not always one. */
  function soundPair(): Pair {
    for (;;) {
      const pair = make('ed25519', { passphrase: PASSPHRASE, cipher: 'aes256-ctr', comment: 'me@laptop' })
      if (!(ssh2Utils.parseKey(pair.private, PASSPHRASE) instanceof Error)) return pair
    }
  }

  /** The private key cut short, so no reader accepts it. */
  function cutShort(pair: Pair): Pair {
    const lines = pair.private.trim().split('\n')
    return { private: [lines[0], ...lines.slice(1, -1).slice(0, 2), lines[lines.length - 1]].join('\n') + '\n', public: pair.public }
  }

  it('is never written: another pair is made in its place', async () => {
    const good = soundPair()
    const spy = vi
      .spyOn(ssh2Utils, 'generateKeyPairSync')
      // One that does not open at all, then one whose public line belongs to another key.
      .mockImplementationOnce((() => cutShort(soundPair())) as never)
      .mockImplementationOnce((() => ({ private: soundPair().private, public: soundPair().public })) as never)
      .mockImplementationOnce((() => good) as never)
    try {
      const r = await generateKey('id_retry', 'me@laptop', PASSPHRASE)
      if (!r.ok) throw new Error(r.error)
      expect(spy).toHaveBeenCalledTimes(3)
      const priv = path.join(sshDir, 'id_retry')
      expect(fs.readFileSync(priv, 'utf-8')).toBe(good.private)
      expect(fs.readFileSync(`${priv}.pub`, 'utf-8')).toBe(`${good.public}\n`)
      expect(parse(priv, PASSPHRASE)).toEqual({ type: 'ssh-ed25519' })
    } finally {
      spy.mockRestore()
    }
  }, 30_000)

  it('ends in an error, with nothing written, when no pair opens', async () => {
    const bad = cutShort(soundPair())
    const spy = vi.spyOn(ssh2Utils, 'generateKeyPairSync').mockImplementation((() => bad) as never)
    try {
      const before = filesIn(sshDir)
      const r = await generateKey('id_never', undefined, PASSPHRASE)
      expect(r).toEqual({ ok: false, error: t('main.ssh.keys.generateFailed', { error: t('main.ssh.keys.notReadBack') }) })
      expect(spy.mock.calls.length).toBeGreaterThan(1)
      expect(filesIn(sshDir)).toEqual(before)
    } finally {
      spy.mockRestore()
    }
  }, 30_000)
})
