import { describe, it, expect } from 'vitest'
import { generateKeyPairSync } from 'crypto'
import {
  canonicalTrustKey,
  fingerprintOf,
  keyTypeOf,
  knownHostsFile,
  knownHostsLine,
  parseTrustEntry,
  splitEndpoint,
  splitTrustKey,
  sshOptionPath,
  trustAlias,
  trustedKnownHostsOptions,
  trustKey,
  verifiedTrustEntry
} from './ssh-trust-pure'

function sshString(s: string | Buffer): Buffer {
  const body = typeof s === 'string' ? Buffer.from(s, 'latin1') : s
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length, 0)
  return Buffer.concat([len, body])
}

const ed25519 = Buffer.concat([sshString('ssh-ed25519'), sshString(Buffer.alloc(32, 7))])

/** An SSH mpint from unsigned big-endian bytes: a leading zero when the top bit is set. */
function mpint(b: Buffer): Buffer {
  return sshString(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b)
}

const b64u = (s: string | undefined): Buffer => Buffer.from(s ?? '', 'base64url')

/** Wire blobs of freshly generated keys, one per type a server can hand ssh2; ssh-dss, which
 *  Node cannot generate, is a well-formed fake (only its type string is checked). */
function generatedBlobs(): Record<string, Buffer> {
  const ed = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' })
  const blobs: Record<string, Buffer> = { 'ssh-ed25519': Buffer.concat([sshString('ssh-ed25519'), sshString(b64u(ed.x))]) }
  for (const [curve, name] of [['P-256', 'nistp256'], ['P-384', 'nistp384'], ['P-521', 'nistp521']] as const) {
    const jwk = generateKeyPairSync('ec', { namedCurve: curve }).publicKey.export({ format: 'jwk' })
    const point = Buffer.concat([Buffer.from([4]), b64u(jwk.x), b64u(jwk.y)])
    blobs[`ecdsa-sha2-${name}`] = Buffer.concat([sshString(`ecdsa-sha2-${name}`), sshString(name), sshString(point)])
  }
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' })
  blobs['ssh-rsa'] = Buffer.concat([sshString('ssh-rsa'), mpint(b64u(rsa.e)), mpint(b64u(rsa.n))])
  blobs['ssh-dss'] = Buffer.concat([sshString('ssh-dss'), ...[1, 2, 3, 4].map((n) => mpint(Buffer.alloc(20, n)))])
  return blobs
}

/** The entry verifyHostKey stores for a blob. */
const entryOf = (blob: Buffer): { fp: string; type: string; key: string } => ({ fp: fingerprintOf(blob), type: keyTypeOf(blob)!, key: blob.toString('base64') })

describe('keyTypeOf', () => {
  it('reads the key type of an ed25519 wire blob', () => {
    expect(keyTypeOf(ed25519)).toBe('ssh-ed25519')
  })

  it('refuses a malformed blob', () => {
    expect(keyTypeOf(Buffer.alloc(0))).toBeNull()
    expect(keyTypeOf(Buffer.from([0, 0, 0]))).toBeNull()
    expect(keyTypeOf(Buffer.from([0, 0, 0, 0]))).toBeNull()
    expect(keyTypeOf(Buffer.from([0, 0, 0, 20, 0x61, 0x62]))).toBeNull()
    expect(keyTypeOf(sshString('ssh ed25519'))).toBeNull()
  })
})

describe('knownHostsLine', () => {
  it('uses the bare host on port 22', () => {
    expect(knownHostsLine('srv.example', 22, 'ssh-ed25519', 'AAAA')).toBe('srv.example ssh-ed25519 AAAA')
  })

  it('uses [host]:port on any other port', () => {
    expect(knownHostsLine('10.0.0.5', 2222, 'ssh-rsa', 'AAAB')).toBe('[10.0.0.5]:2222 ssh-rsa AAAB')
  })
})

describe('parseTrustEntry', () => {
  it('reads the legacy fingerprint string', () => {
    expect(parseTrustEntry('SHA256:abc')).toEqual({ fp: 'SHA256:abc' })
  })

  it('reads the object form', () => {
    expect(parseTrustEntry({ fp: 'SHA256:abc', type: 'ssh-ed25519', key: 'AAAA' })).toEqual({ fp: 'SHA256:abc', type: 'ssh-ed25519', key: 'AAAA' })
    expect(parseTrustEntry({ fp: 'SHA256:abc', type: 3 })).toEqual({ fp: 'SHA256:abc' })
  })

  it('refuses anything else', () => {
    expect(parseTrustEntry('')).toBeNull()
    expect(parseTrustEntry(null)).toBeNull()
    expect(parseTrustEntry(42)).toBeNull()
    expect(parseTrustEntry(['SHA256:abc'])).toBeNull()
    expect(parseTrustEntry({ type: 'ssh-ed25519', key: 'AAAA' })).toBeNull()
  })
})

describe('splitEndpoint', () => {
  it('splits on the last colon', () => {
    expect(splitEndpoint('srv:22')).toEqual({ host: 'srv', port: 22 })
    expect(splitEndpoint('::1:2222')).toEqual({ host: '::1', port: 2222 })
    expect(splitEndpoint('srv')).toBeNull()
    expect(splitEndpoint('srv:x')).toBeNull()
  })
})

describe('knownHostsFile', () => {
  it('writes one line per entry that carries its full key', () => {
    const key = ed25519.toString('base64')
    const text = knownHostsFile({
      'a.example:22': { fp: 'SHA256:a', type: 'ssh-ed25519', key },
      'b.example:2222': { fp: 'SHA256:b', type: 'ssh-ed25519', key },
      'legacy.example:22': { fp: 'SHA256:c' },
      'bad host:22': { fp: 'SHA256:d', type: 'ssh-ed25519', key }
    })
    expect(text).toBe(`a.example ssh-ed25519 ${key}\n[b.example]:2222 ssh-ed25519 ${key}\n`)
  })

  it('is empty when no entry has a key', () => {
    expect(knownHostsFile({ 'a:22': { fp: 'SHA256:a' } })).toBe('')
  })
})

describe('sshOptionPath', () => {
  it('leaves a plain path, non-ASCII included, as it is', () => {
    const p = String.raw`C:\Users\JoãoLeite\AppData\Roaming\Argos\ssh-known-hosts`
    expect(sshOptionPath(p)).toBe(p)
  })

  it('quotes a path with spaces and doubles a literal %', () => {
    expect(sshOptionPath(String.raw`C:\Users\Jo Leite\100%\kh`)).toBe(String.raw`"C:\Users\Jo Leite\100%%\kh"`)
  })
})

describe('trustedKnownHostsOptions', () => {
  it('makes the generated file the user and the global known_hosts, with strict checking', () => {
    expect(trustedKnownHostsOptions(String.raw`C:\Users\Jo Leite\argos\ssh-known-hosts`)).toEqual([
      '-o',
      String.raw`UserKnownHostsFile="C:\Users\Jo Leite\argos\ssh-known-hosts"`,
      '-o',
      String.raw`GlobalKnownHostsFile="C:\Users\Jo Leite\argos\ssh-known-hosts"`,
      '-o',
      'StrictHostKeyChecking=yes'
    ])
  })
})

describe('canonicalTrustKey', () => {
  it('accepts exactly what trustKey writes for a literal host', () => {
    for (const k of ['srv.example:22', 'web-01.int_zone.example:2222', '10.0.0.5:22', 'fe80::1:2222', '::1:22', 'fe80::1%eth0:22', 'ssh_aaa/10.0.0.5:22', 'constructor:22']) {
      expect(canonicalTrustKey(k), k).toBe(k)
    }
  })

  it('refuses known_hosts patterns, markers, lists, hashed names and brackets', () => {
    for (const k of ['*:22', '*.example:22', 'srv?.example:22', '!srv.example:22', '@cert-authority:22', '@revoked:22', 'a.example,b.example:22', '|1|abc=|def=:22', '[srv.example]:2222', '[::1]:22', 'srv example:22', 'srv\texample:22', 'srv#x:22', 'ssh_aaa/*:22', 'bad id/srv:22']) {
      expect(canonicalTrustKey(k), k).toBeNull()
    }
  })

  it('refuses a port out of range or not spelt as trustKey spells it', () => {
    for (const k of ['srv:0', 'srv:65536', 'srv:-1', 'srv:x', 'srv', 'srv:022', 'srv:0x16', 'srv:2e1', 'srv:22.0', 'srv: 22']) {
      expect(canonicalTrustKey(k), k).toBeNull()
    }
  })

  it('refuses a host not lowercased, so one endpoint has one spelling', () => {
    expect(canonicalTrustKey('Host.example:22')).toBeNull()
    expect(canonicalTrustKey('host.example:22')).toBe('host.example:22')
  })
})

describe('verifiedTrustEntry', () => {
  const blobs = generatedBlobs()

  it('accepts a generated key of each type ssh2 can store', () => {
    for (const [type, blob] of Object.entries(blobs)) {
      const entry = entryOf(blob)
      expect(entry.type, type).toBe(type)
      expect(verifiedTrustEntry(entry), type).toEqual(entry)
    }
  })

  it('accepts a legacy fingerprint-only entry of the right shape', () => {
    const fp = fingerprintOf(blobs['ssh-ed25519'])
    expect(verifiedTrustEntry(fp)).toEqual({ fp })
    expect(verifiedTrustEntry({ fp })).toEqual({ fp })
    expect(verifiedTrustEntry('x')).toBeNull()
    expect(verifiedTrustEntry('MD5:aa:bb')).toBeNull()
  })

  it('refuses a fingerprint that is not the key', () => {
    const entry = entryOf(blobs['ssh-ed25519'])
    expect(verifiedTrustEntry({ ...entry, fp: fingerprintOf(blobs['ssh-rsa']) })).toBeNull()
  })

  it('refuses a declared type the blob does not carry', () => {
    const entry = entryOf(blobs['ssh-ed25519'])
    expect(verifiedTrustEntry({ ...entry, type: 'ssh-rsa' })).toBeNull()
  })

  it('refuses a type no server key has', () => {
    const cert = Buffer.concat([sshString('ssh-ed25519-cert-v01@openssh.com'), sshString(Buffer.alloc(32, 1))])
    expect(verifiedTrustEntry(entryOf(cert))).toBeNull()
  })

  it('refuses a key that is not strict base64, or half an entry', () => {
    const entry = entryOf(blobs['ssh-ed25519'])
    expect(verifiedTrustEntry({ ...entry, key: `${entry.key.slice(0, 10)}!*${entry.key.slice(10)}` })).toBeNull()
    expect(verifiedTrustEntry({ ...entry, key: `${entry.key}\n` })).toBeNull()
    expect(verifiedTrustEntry({ ...entry, key: 'not base64 at all' })).toBeNull()
    expect(verifiedTrustEntry({ fp: entry.fp, type: entry.type })).toBeNull()
    expect(verifiedTrustEntry({ fp: entry.fp, key: entry.key })).toBeNull()
  })
})

describe('knownHostsFile never writes a pattern', () => {
  it('drops wildcard, negated, marked, listed, hashed and mixed-case hosts whatever put them in the store', () => {
    const entry = entryOf(ed25519)
    const text = knownHostsFile({
      '*:22': entry,
      '*.example:2222': entry,
      'srv?:22': entry,
      '!srv:22': entry,
      '@cert-authority:22': entry,
      '@revoked:22': entry,
      'a.example,b.example:22': entry,
      '|1|abc=|def=:22': entry,
      'Host.example:22': entry,
      'host.example:022': entry,
      'ok.example:22': entry
    })
    expect(text).toBe(`ok.example ssh-ed25519 ${entry.key}\n`)
  })

  it('still writes IPv4, IPv6, dashes, underscores and non-default ports', () => {
    const entry = entryOf(ed25519)
    const text = knownHostsFile({
      '10.0.0.5:22': entry,
      'fe80::1:2222': entry,
      '::1:22': entry,
      'web-01.int_zone.example:2200': entry
    })
    expect(text).toBe(
      [`10.0.0.5 ssh-ed25519 ${entry.key}`, `[fe80::1]:2222 ssh-ed25519 ${entry.key}`, `::1 ssh-ed25519 ${entry.key}`, `[web-01.int_zone.example]:2200 ssh-ed25519 ${entry.key}`].join('\n') + '\n'
    )
  })
})

describe('trust scoped by gateway', () => {
  it('keeps a direct host on its plain host:port key', () => {
    expect(trustKey('Server.Example', 22)).toBe('server.example:22')
    expect(trustKey('fe80::1', 2222)).toBe('fe80::1:2222')
  })

  it('puts a host behind a gateway under that gateway id', () => {
    expect(trustKey('10.0.0.5', 22, 'ssh_aaa')).toBe('ssh_aaa/10.0.0.5:22')
    // The same private address at two clients: two different keys.
    expect(trustKey('10.0.0.5', 22, 'ssh_bbb')).not.toBe(trustKey('10.0.0.5', 22, 'ssh_aaa'))
  })

  it('refuses a gateway id that could not be a scope', () => {
    for (const bad of ['', 'a/b', 'a b', 'x\ny', '../x', 'a:b']) expect(trustKey('h', 22, bad), bad).toBeNull()
  })

  it('splits a store key back into scope and endpoint', () => {
    expect(splitTrustKey('ssh_aaa/10.0.0.5:22')).toEqual({ gatewayId: 'ssh_aaa', endpoint: '10.0.0.5:22' })
    expect(splitTrustKey('fe80::1:2222')).toEqual({ endpoint: 'fe80::1:2222' })
  })

  it('gives each scoped key a stable, plain alias', () => {
    const a = trustAlias('ssh_aaa/10.0.0.5:22')
    expect(a).toMatch(/^argos-jump-[0-9a-f]{32}$/)
    expect(trustAlias('ssh_aaa/10.0.0.5:22')).toBe(a)
    expect(trustAlias('ssh_bbb/10.0.0.5:22')).not.toBe(a)
  })

  it('lists a scoped host under its alias only, and a direct one as before', () => {
    const key = ed25519.toString('base64')
    const text = knownHostsFile({
      '10.0.0.5:22': { fp: 'x', type: 'ssh-ed25519', key },
      'ssh_aaa/10.0.0.5:22': { fp: 'y', type: 'ssh-ed25519', key }
    })
    expect(text).toBe(`10.0.0.5 ssh-ed25519 ${key}\n${trustAlias('ssh_aaa/10.0.0.5:22')} ssh-ed25519 ${key}\n`)
  })
})
