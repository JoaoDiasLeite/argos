import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The Remote Session editor's save (sftpWrite) over an in-memory SFTP server: the file is
 * replaced atomically on a private channel, so a dropped or stalled save leaves the previous
 * version and the tab's own session channel untouched (ARCH-10).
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

const { sftpWrite, sftpConnect, sftpDisconnectAll } = await import('./sftp')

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
  it('replaces the file through a temp file and posix-rename, keeping its mode', async () => {
    expect(await sftpWrite('h1', '/etc/app/app.conf', 'new')).toEqual({ ok: true })
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.nodes.get('/etc/app/app.conf')?.mode).toBe(0o640)
    expect(srv.log.some((l) => /^posix-rename \/etc\/app\/\.app\.conf\.argos-[0-9a-f]{16}\.tmp -> \/etc\/app\/app\.conf$/.test(l))).toBe(true)
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
  })

  it('a stalled save times out on its own channel: the file and the tab session are untouched', async () => {
    vi.useFakeTimers()
    srv.stall = (op) => op === 'write'
    const running = sftpWrite('h1', '/etc/app/app.conf', 'new')
    await vi.advanceTimersByTimeAsync(35_000)
    expect(await running).toEqual({ ok: false, error: 'main.sftp.write.unchanged {"error":"main.sftp.write.noAnswer"}' })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    // The session's own channel (the first) was never ended.
    expect(srv.channels[0].ended).toBe(0)
    expect(srv.channels[1].ended).toBe(1)
  })

  it('a folder the login cannot create files in is refused with its own message', async () => {
    srv.readOnlyDirs.add('/etc/app')
    expect(await sftpWrite('h1', '/etc/app/app.conf', 'new')).toEqual({
      ok: false,
      error: 'main.sftp.write.dirNotWritable {"dir":"/etc/app","file":"/etc/app/app.conf"}'
    })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })
})
