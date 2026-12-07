import { describe, expect, it } from 'vitest'
import { classifySshError, explainSshError, sshErrorKey, type SshErrorKind } from './ssh-error-pure'

const CASES: [string, SshErrorKind][] = [
  ['connect ECONNREFUSED 10.0.0.5:22', 'refused'],
  ['getaddrinfo ENOTFOUND srv.example.pt', 'hostNotFound'],
  ['getaddrinfo EAI_AGAIN srv.example.pt', 'hostNotFound'],
  ['Timed out while waiting for handshake', 'timeout'],
  ['connect ETIMEDOUT 10.0.0.5:22', 'timeout'],
  ['connect EHOSTUNREACH 10.0.0.5:22', 'unreachable'],
  ['connect ENETUNREACH 10.0.0.5:22', 'unreachable'],
  ['read ECONNRESET', 'reset'],
  ['Connection lost before handshake', 'reset'],
  ['All configured authentication methods failed', 'authFailed'],
  ['Cannot parse privateKey: Unsupported key format', 'badKey'],
  ['Cannot parse privateKey: Bad passphrase?', 'badKey'],
  ['Handshake failed: no matching key exchange algorithm', 'noAlgorithm']
]

// A stand-in translator that shows which key it was asked for.
const tr = (key: string, params?: Record<string, string>): string =>
  params ? `${key}|${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')}` : key

describe('classifySshError', () => {
  it.each(CASES)('%s is %s', (raw, kind) => {
    expect(classifySshError(raw)).toBe(kind)
  })

  it('leaves what it does not know', () => {
    expect(classifySshError('The server closed the connection before the check finished')).toBeNull()
    expect(classifySshError('No answer from the server within 20 s')).toBeNull()
    expect(classifySshError('')).toBeNull()
  })
})

describe('explainSshError', () => {
  it.each(CASES)('explains %s and keeps the original text', (raw, kind) => {
    const out = explainSshError(raw, tr)
    expect(out).toBe(`main.ssh.err.withDetails|explanation=${sshErrorKey(kind)},raw=${raw}`)
  })

  it('returns an unrecognised error as it came', () => {
    expect(explainSshError('something odd happened', tr)).toBe('something odd happened')
  })
})
