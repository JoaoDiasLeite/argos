import { spawn } from 'child_process'
import { exeForSpawn } from './local-exe'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { utils as ssh2Utils } from 'ssh2'
import { t } from './i18n'

/**
 * SSH key discovery & generation for the Remote view.
 *
 * SECURITY: This module NEVER reads or returns private-key contents. Only paths,
 * metadata, and PUBLIC keys (.pub) ever cross to the renderer. All filesystem
 * access is constrained to ~/.ssh, filenames are validated, and ssh-keygen is
 * spawned with an argv array (no shell interpolation). A new key's passphrase never
 * reaches a command line (see generateKey).
 */

export interface SshKeyInfo {
  /** Base filename of the private key (e.g. "id_ed25519"). */
  name: string
  /** Absolute path to the private key. */
  privatePath: string
  /** Absolute path to the public key, when a .pub sibling exists. */
  publicPath?: string
  /** Key type parsed from the .pub first field (e.g. "ssh-ed25519"). */
  type?: string
  /** Comment parsed from the .pub trailing field (e.g. "you@host"). */
  comment?: string
  /** Full first line of the .pub file — safe to expose (public material). */
  publicKey?: string
}

export type GenerateKeyResult = { ok: true; key: SshKeyInfo } | { ok: false; error: string }

/** Files in ~/.ssh that are never private keys. */
const NON_KEY_NAMES = new Set([
  'known_hosts',
  'known_hosts.old',
  'authorized_keys',
  'authorized_keys2',
  'config',
  'environment',
  'rc'
])

/** Common default private-key basenames, matched even without a .pub sibling. */
const COMMON_PRIVATE_NAMES = new Set(['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_dsa'])

function sshDir(): string {
  return path.join(os.homedir(), '.ssh')
}

/** Parse `<type> <base64> [comment...]` from a .pub first line. Public data only. */
function parsePublic(line: string): { type?: string; comment?: string; publicKey?: string } {
  const publicKey = line.trim()
  if (!publicKey) return {}
  const parts = publicKey.split(/\s+/)
  const type = parts[0]
  const comment = parts.length > 2 ? parts.slice(2).join(' ') : undefined
  return { type, comment, publicKey }
}

/**
 * List key pairs in ~/.ssh. A file is treated as a private key if it either has
 * a matching `.pub` sibling or is a well-known default key name. Never reads
 * private-key contents.
 */
export function listSshKeys(): SshKeyInfo[] {
  const dir = sshDir()
  let entries: string[]
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return []
  }

  const names = new Set(entries)
  const keys: SshKeyInfo[] = []

  for (const name of entries) {
    if (name.endsWith('.pub')) continue
    if (NON_KEY_NAMES.has(name)) continue

    const privatePath = path.join(dir, name)
    try {
      if (!fs.statSync(privatePath).isFile()) continue
    } catch {
      continue
    }

    const pubName = `${name}.pub`
    const hasPub = names.has(pubName)
    if (!hasPub && !COMMON_PRIVATE_NAMES.has(name)) continue

    const info: SshKeyInfo = { name, privatePath }
    if (hasPub) {
      const publicPath = path.join(dir, pubName)
      info.publicPath = publicPath
      try {
        const firstLine = fs.readFileSync(publicPath, 'utf-8').split('\n')[0]
        Object.assign(info, parsePublic(firstLine))
      } catch {
        // .pub unreadable — keep the pair with just the path.
      }
    }
    keys.push(info)
  }

  keys.sort((a, b) => a.name.localeCompare(b.name))
  return keys
}

/** The longest passphrase taken for a new key: far past any typed one, short of abuse. */
export const MAX_KEY_PASSPHRASE = 1024

/**
 * Generate a new ed25519 key pair in ~/.ssh. The filename is validated to [A-Za-z0-9_-]+,
 * the target dir is always ~/.ssh, and an existing file is never overwritten.
 *
 * Without a passphrase, ssh-keygen writes the pair (spawned with an argv array). With one,
 * the pair is made here by ssh2 (OpenSSH's own format, aes256-ctr under bcrypt, as
 * ssh-keygen would write it) and written by this process: ssh-keygen only takes a new
 * passphrase on its command line (-N), which any process on the machine can read, or from
 * a terminal it does not have here. The passphrase is never logged nor put in an error.
 */
export function generateKey(name: string, comment?: string, passphrase?: string): Promise<GenerateKeyResult> {
  return new Promise((resolve) => {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name)) {
      return resolve({ ok: false, error: t('main.ssh.keys.invalidName') })
    }
    // Taken exactly as typed: a passphrase may start or end with a space on purpose.
    if (passphrase !== undefined && (typeof passphrase !== 'string' || passphrase.length > MAX_KEY_PASSPHRASE)) {
      return resolve({ ok: false, error: t('main.ssh.keys.passphraseInvalid', { max: String(MAX_KEY_PASSPHRASE) }) })
    }

    const dir = sshDir()
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch {
      // If it already exists this throws nothing; other failures surface below.
    }

    const target = path.join(dir, name)
    if (fs.existsSync(target) || fs.existsSync(`${target}.pub`)) {
      return resolve({ ok: false, error: t('main.ssh.keys.exists', { name }) })
    }

    const cleanComment = (typeof comment === 'string' && comment.trim()) || `argos@${os.hostname()}`
    if (passphrase) return resolve(writeEncryptedKey(name, target, cleanComment, passphrase))

    const args = ['-t', 'ed25519', '-f', target, '-N', '', '-C', cleanComment]

    let child
    try {
      child = spawn(exeForSpawn('ssh-keygen'), args, { windowsHide: true })
    } catch (e) {
      return resolve({ ok: false, error: e instanceof Error ? e.message : String(e) })
    }

    let stderr = ''
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()))
    child.on('error', (e: NodeJS.ErrnoException) => {
      resolve({
        ok: false,
        error:
          e.code === 'ENOENT'
            ? t('main.ssh.keys.keygenMissing')
            : e.message
      })
    })
    child.on('close', (code) => {
      if (code !== 0) {
        return resolve({ ok: false, error: stderr.trim() || t('main.ssh.keys.keygenExit', { code: String(code) }) })
      }
      resolve({ ok: true, key: keyInfoFor(name, target) })
    })
  })
}

/** The pair just written at `target`, as listSshKeys shows it. */
function keyInfoFor(name: string, target: string): SshKeyInfo {
  const info: SshKeyInfo = { name, privatePath: target }
  const pubPath = `${target}.pub`
  if (fs.existsSync(pubPath)) {
    info.publicPath = pubPath
    try {
      const firstLine = fs.readFileSync(pubPath, 'utf-8').split('\n')[0]
      Object.assign(info, parsePublic(firstLine))
    } catch {
      /* ignore */
    }
  }
  return info
}

/** Pairs made before giving up. One in about 256 is unusable, so six in a row never happens. */
const ENCRYPTED_KEY_TRIES = 6

/**
 * Whether a pair ssh2 made is one a client can use: the private key opens with its
 * passphrase and the public line is its public half. About one pair in 256 is not: when the
 * public key starts with a zero byte, ssh2 1.17 drops that byte, and the file it writes is
 * refused by every reader, itself included.
 */
function pairOpens(pair: { private: string; public: string }, passphrase: string): boolean {
  try {
    const parsed = ssh2Utils.parseKey(pair.private, passphrase)
    const key = Array.isArray(parsed) ? parsed[0] : parsed
    if (!key || key instanceof Error) return false
    return pair.public.split(' ')[1] === key.getPublicSSH().toString('base64')
  } catch {
    return false
  }
}

/**
 * Makes an ed25519 pair encrypted under `passphrase` and writes it as `target` and
 * `target.pub`. Both are created, never replaced (`wx`); the private key readable by its
 * owner only where the file system has modes. A pair half written is taken back.
 */
function writeEncryptedKey(name: string, target: string, comment: string, passphrase: string): GenerateKeyResult {
  let pair: { private: string; public: string } | null = null
  try {
    // ssh2 now and then makes a pair that cannot be read back (see pairOpens), so each one is
    // checked before anything is written, and another is made in its place.
    for (let i = 0; i < ENCRYPTED_KEY_TRIES && !pair; i++) {
      // One line in the .pub: a comment never carries a line break into it.
      const made = ssh2Utils.generateKeyPairSync('ed25519', { passphrase, cipher: 'aes256-ctr', comment: comment.replace(/\s+/g, ' ') })
      if (pairOpens(made, passphrase)) pair = made
    }
  } catch (e) {
    return { ok: false, error: t('main.ssh.keys.generateFailed', { error: e instanceof Error ? e.message : String(e) }) }
  }
  if (!pair) return { ok: false, error: t('main.ssh.keys.generateFailed', { error: t('main.ssh.keys.notReadBack') }) }
  try {
    fs.writeFileSync(target, pair.private, { flag: 'wx', mode: 0o600 })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { ok: false, error: code === 'EEXIST' ? t('main.ssh.keys.exists', { name }) : e instanceof Error ? e.message : String(e) }
  }
  try {
    fs.writeFileSync(`${target}.pub`, `${pair.public}\n`, { flag: 'wx', mode: 0o644 })
  } catch (e) {
    fs.rmSync(target, { force: true })
    const code = (e as NodeJS.ErrnoException).code
    return { ok: false, error: code === 'EEXIST' ? t('main.ssh.keys.exists', { name }) : e instanceof Error ? e.message : String(e) }
  }
  return { ok: true, key: keyInfoFor(name, target) }
}
