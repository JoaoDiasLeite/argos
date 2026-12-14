import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The Remote Session editor's save (sftpWrite) over an in-memory SFTP server, on a private
 * channel: an existing file is written in place, a new one created atomically, and a failed
 * save says truthfully what state it left, without touching the tab's own session channel
 * (ARCH-10).
 */

const state = vi.hoisted(() => ({ srv: null as unknown as { channel(): unknown } }))

vi.mock('electron', () => ({ dialog: {} }))
vi.mock('ssh2', async () => {
  const { EventEmitter } = await import('events')
  class Client extends EventEmitter {
    sftp(cb: (e: Error | null, s: unknown) => void): void {
      // The first channel is the session's own; every later one is a private channel.
      cb(null, Object.assign(new EventEmitter(), state.srv.channel()))
    }
    end(): void {
      this.emit('close')
    }
  }
  return { Client, utils: { parseKey: () => null } }
})
vi.mock('./ssh', () => ({
  getHost: (id: string) => ({ id, name: 'web-01', host: '10.0.0.1', port: 22, username: 'ops', authType: 'key' }),
  connectClient: (conn: EventEmitter) => setTimeout(() => conn.emit('ready'), 0),
  reachGateway: async () => ({ ok: true }),
  forwardThroughGateway: async () => ({ ok: false, error: 'no gateway' }),
  saveHostPassword: () => ({ ok: true }),
  setJumpPool: () => undefined
}))
vi.mock('./labs', () => ({ isLabsOn: () => false }))
vi.mock('./vpn-exec', () => ({ ensureVpn: async () => ({ ok: true }), setVpnSecretSource: () => undefined }))
vi.mock('./i18n', () => ({ t: (k: string, p?: Record<string, unknown>) => (p ? `${k} ${JSON.stringify(p)}` : k) }))

const { sftpWrite, sftpRead, sftpList, sftpConnect, sftpDisconnectAll } = await import('./sftp')

let srv: FakeSftpServer

beforeEach(async () => {
  srv = new FakeSftpServer()
  state.srv = srv
  srv.mkdirs('/home/ops')
  srv.file('/etc/app/app.conf', 'old', { mode: 0o640 })
  expect((await sftpConnect('h1')).ok).toBe(true)
})

afterEach(() => {
  sftpDisconnectAll()
  vi.useRealTimers()
})

describe('sftpWrite (the editor save)', () => {
  it('writes an existing file in place, keeping its node and mode', async () => {
    const node = srv.nodes.get('/etc/app/app.conf')
    expect(await sftpWrite('h1', '/etc/app/app.conf', 'new')).toEqual({ ok: true })
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.nodes.get('/etc/app/app.conf')).toBe(node)
    expect(node?.mode).toBe(0o640)
    expect(srv.log.some((l) => /^(posix-rename|rename) /.test(l))).toBe(false)
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
  })

  it('creates a new file through a temp file and posix-rename', async () => {
    expect(await sftpWrite('h1', '/etc/app/new.conf', '')).toEqual({ ok: true })
    expect(srv.text('/etc/app/new.conf')).toBe('')
    expect(srv.log.some((l) => /^posix-rename \/etc\/app\/\.new\.conf\.argos-[0-9a-f]{16}\.tmp -> \/etc\/app\/new\.conf$/.test(l))).toBe(true)
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf', '/etc/app/new.conf'])
  })

  it('a stalled save times out on its own channel and says the file may be incomplete; the tab session is untouched', async () => {
    vi.useFakeTimers()
    srv.stall = (op) => op === 'write'
    const running = sftpWrite('h1', '/etc/app/app.conf', 'new')
    await vi.advanceTimersByTimeAsync(35_000)
    expect(await running).toEqual({ ok: false, error: 'main.sftp.write.partial {"error":"main.sftp.write.noAnswer"}' })
    // The session's own channel (the first) was never ended.
    expect(srv.channels[0].ended).toBe(0)
    expect(srv.channels[1].ended).toBe(1)
  })

  it('a file the server will not open for writing is reported unchanged', async () => {
    srv.refuse = (op) => (op === 'open' ? Object.assign(new Error('Permission denied'), { code: 3 }) : null)
    expect(await sftpWrite('h1', '/etc/app/app.conf', 'new')).toEqual({ ok: false, error: 'main.sftp.write.unchanged {"error":"Permission denied"}' })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })
})

describe('what the file browser is told when a read is refused', () => {
  it('says so in the operator\'s language for a bad path and a file it cannot read', async () => {
    expect(await sftpRead('h1', 'etc/app.conf')).toEqual({ ok: false, error: 'main.sftp.invalidRemotePath' })
    expect(await sftpList('h1', 'etc')).toEqual({ ok: false, error: 'main.sftp.invalidRemotePath' })
    expect(await sftpRead('h1', '/etc/app/missing.conf')).toEqual({ ok: false, error: 'main.sftp.statFailed' })
  })
})
