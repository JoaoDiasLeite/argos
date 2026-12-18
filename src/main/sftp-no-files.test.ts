import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * A server whose file channel does not open, on a connection that is otherwise fine: the
 * session is kept for the terminal and the readings, the file calls say why they have
 * nothing, and files come back on the same connection once the server answers properly.
 */

const state = vi.hoisted(() => ({
  srv: null as unknown as { channel(): unknown },
  /** What opening a file channel fails with, or null when it opens. */
  fail: null as string | null,
  /** The connection drops as the channel is asked for. */
  dropOnOpen: false,
  clients: 0,
  ended: 0
}))

vi.mock('electron', () => ({ dialog: {} }))
vi.mock('ssh2', async () => {
  const { EventEmitter } = await import('events')
  class Client extends EventEmitter {
    constructor() {
      super()
      state.clients++
    }
    sftp(cb: (e: Error | null, s?: unknown) => void): void {
      if (state.dropOnOpen) {
        this.emit('close')
        cb(new Error('No response from server'))
        return
      }
      if (state.fail) cb(new Error(state.fail))
      else cb(null, Object.assign(new EventEmitter(), state.srv.channel()))
    }
    end(): void {
      state.ended++
      this.emit('close')
    }
  }
  return { Client, utils: { parseKey: () => null } }
})
vi.mock('./ssh', () => ({
  getHost: (id: string) => ({ id, name: 'web01', host: '10.0.12.21', port: 22, username: 'ops', authType: 'key' }),
  connectClient: (conn: EventEmitter) => setTimeout(() => conn.emit('ready'), 0),
  reachGateway: async () => ({ ok: true }),
  forwardThroughGateway: async () => ({ ok: false, error: 'no gateway' }),
  saveHostPassword: () => ({ ok: true }),
  setJumpPool: () => undefined
}))
vi.mock('./labs', () => ({ isLabsOn: () => false }))
vi.mock('./vpn-exec', () => ({ ensureVpn: async () => ({ ok: true }), setVpnSecretSource: () => undefined }))
vi.mock('./i18n', () => ({ t: (k: string, p?: Record<string, unknown>) => (p ? `${k} ${JSON.stringify(p)}` : k) }))

const { sftpConnect, sftpList, sftpRead, sftpWrite, sftpMkdir, sftpHistory, getRemoteClient, sftpDisconnectAll } = await import('./sftp')

const GARBLED = 'Packet length 458964786 exceeds max length of 262144'
const NOISY = `main.sftp.noFiles.noisyShell ${JSON.stringify({ raw: GARBLED })}`

beforeEach(() => {
  const srv = new FakeSftpServer()
  srv.mkdirs('/home/ops')
  srv.file('/home/ops/notes.txt', 'hello')
  state.srv = srv
  state.fail = null
  state.dropOnOpen = false
  state.clients = 0
  state.ended = 0
})

afterEach(() => {
  sftpDisconnectAll()
})

describe('a server with no file channel', () => {
  it('still connects, and keeps the connection for the terminal and the readings', async () => {
    state.fail = GARBLED
    expect(await sftpConnect('h1')).toEqual({ ok: true })
    expect((await getRemoteClient('h1')).ok).toBe(true)
    expect(state.clients).toBe(1)
    expect(state.ended).toBe(0)
  })

  it('says why in each file call, with what to do when the shell wrote into the channel', async () => {
    state.fail = GARBLED
    await sftpConnect('h1')
    expect(await sftpList('h1', '/home/ops')).toEqual({ ok: false, error: NOISY })
    expect(await sftpRead('h1', '/home/ops/notes.txt')).toEqual({ ok: false, error: NOISY })
    expect(await sftpMkdir('h1', '/home/ops/new')).toEqual({ ok: false, error: NOISY })
    expect(await sftpHistory('h1')).toEqual({ ok: false, error: NOISY })
    expect(await sftpWrite('h1', '/home/ops/notes.txt', 'x')).toEqual({
      ok: false,
      error: `main.sftp.write.unchanged ${JSON.stringify({ error: NOISY })}`
    })
    // Asking again never cost the connection.
    expect(state.ended).toBe(0)
  })

  it('passes any other reason through as it came', async () => {
    state.fail = 'Unable to start subsystem: sftp'
    await sftpConnect('h1')
    expect(await sftpList('h1', '/home/ops')).toEqual({
      ok: false,
      error: `main.sftp.noFiles.other ${JSON.stringify({ error: 'Unable to start subsystem: sftp' })}`
    })
  })

  it('gets its files back on the same connection once the server answers properly', async () => {
    state.fail = GARBLED
    await sftpConnect('h1')
    expect((await sftpList('h1', '/home/ops')).ok).toBe(false)
    state.fail = null
    const listed = await sftpList('h1', '/home/ops')
    expect(listed.ok).toBe(true)
    expect(listed.entries?.map((e) => e.name)).toEqual(['notes.txt'])
    expect(await sftpConnect('h1')).toEqual({ ok: true, home: '/home/ops', cwd: '/home/ops' })
    expect(state.clients).toBe(1)
  })

  it('is a failed connection when the connection itself went', async () => {
    state.dropOnOpen = true
    expect((await sftpConnect('h1')).ok).toBe(false)
    expect((await getRemoteClient('h1')).ok).toBe(false)
  })
})
