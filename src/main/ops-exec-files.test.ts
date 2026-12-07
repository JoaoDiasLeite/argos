import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The ssh backend's read, list and write over an in-memory SFTP server: writes replace the
 * file atomically with the backup first, and a stalled or stopped SFTP call ends instead of
 * holding the host's queue (ARCH-10, ARCH-11).
 */

const state = vi.hoisted(() => ({ srv: null as unknown as { channel(): unknown }, execs: [] as string[] }))

vi.mock('./sftp', () => ({
  holdConnection: () => undefined,
  releaseConnectionOwner: () => undefined,
  getRemoteClient: async () => ({
    ok: true,
    conn: {
      sftp: (cb: (e: Error | null, s: unknown) => void) => cb(null, state.srv.channel()),
      exec: (cmd: string, _o: unknown, cb: (e: Error | null, ch: unknown) => void) => {
        state.execs.push(cmd)
        const handlers: Record<string, ((...a: unknown[]) => void)[]> = {}
        const ch = {
          on: (ev: string, f: (...a: unknown[]) => void) => ((handlers[ev] ??= []).push(f), ch),
          stderr: { on: () => undefined },
          end: () => {
            setTimeout(() => {
              for (const f of handlers.exit ?? []) f(0)
              for (const f of handlers.close ?? []) f()
            }, 0)
          },
          signal: () => undefined,
          close: () => undefined
        }
        cb(null, ch)
      },
      on: () => undefined,
      removeListener: () => undefined
    }
  })
}))
vi.mock('./ssh', () => ({ testConnection: async () => ({ ok: true, message: '' }) }))
vi.mock('./i18n', () => ({ t: (k: string) => k }))

const { createSshBackend, createExecutor } = await import('./ops-exec')

let srv: FakeSftpServer

beforeEach(() => {
  srv = new FakeSftpServer()
  state.srv = srv
  state.execs = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('write', () => {
  it('backs up first, then replaces the file in one rename; the recorded backup is on the server', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640 })
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', true)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.backupPath).toMatch(/^\/etc\/app\/app\.conf\.argos-.*\.bak$/)
    const backupPath = r.backupPath as string
    expect(srv.text(backupPath)).toBe('old')
    expect(srv.nodes.get(backupPath)?.mode).toBe(0o640)
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.nodes.get('/etc/app/app.conf')?.mode).toBe(0o640)
    // The backup is written and checked before the temp file exists, let alone the rename.
    const at = (entry: string): number => srv.log.indexOf(entry)
    expect(at(`close ${backupPath}`)).toBeGreaterThan(-1)
    expect(at(`stat ${backupPath}`)).toBeGreaterThan(at(`close ${backupPath}`))
    expect(srv.log.findIndex((l) => l.startsWith('open /etc/app/.app.conf.argos-'))).toBeGreaterThan(at(`stat ${backupPath}`))
    expect(srv.log.findIndex((l) => l.startsWith('posix-rename'))).toBeGreaterThan(at(`stat ${backupPath}`))
    expect(srv.ls('/etc/app')).toEqual([backupPath, '/etc/app/app.conf'].sort())
  })

  it('a link that drops mid-write leaves the original; the temp file is removed on a fresh channel', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.drop = (op, p) => op === 'write' && p.includes('.argos-')
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', false)
    expect(r).toEqual({ ok: false, error: 'No response from server. /etc/app/app.conf was not changed.' })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.channels.length).toBe(2)
  })

  it('a stalled write times out, the original stays, and the temp file is removed', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const running = createSshBackend().write('h1', '/etc/app/app.conf', 'new', false)
    await vi.advanceTimersByTimeAsync(35_000)
    const r = await running
    expect(r).toMatchObject({ ok: false })
    if (!r.ok) expect(r.error).toMatch(/^the server did not answer within 30s\. \/etc\/app\/app\.conf was not changed\.$/)
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.channels[0].ended).toBeGreaterThan(0)
  })

  it('Stop during a stalled write never sends the rename', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const ctl = new AbortController()
    const running = createSshBackend().write('h1', '/etc/app/app.conf', 'new', false, ctl.signal)
    await new Promise((r) => setTimeout(r, 10))
    ctl.abort()
    expect(await running).toMatchObject({ ok: false, error: 'stopped before the server answered. /etc/app/app.conf was not changed.' })
    expect(srv.log.some((l) => l.startsWith('posix-rename'))).toBe(false)
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
  })

  it('a write refused after its backup names the backup it left', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o666, uid: 0, gid: 0 })
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', true)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const backup = srv.ls('/etc/app').find((p) => p.endsWith('.bak')) as string
    expect(srv.text(backup)).toBe('old')
    expect(r.error).toMatch(/belongs to uid 0/)
    expect(r.error.endsWith(`/etc/app/app.conf was not changed. The backup of the previous file is at ${backup}.`)).toBe(true)
  })

  it('a stalled write times out and frees the host queue for the next call', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const ex = createExecutor(createSshBackend())
    const signal = new AbortController().signal
    const writing = ex.run('h1', () => ex.backend.write('h1', '/etc/app/app.conf', 'new', false, signal))
    const next = ex.run('h1', () => ex.backend.exec('h1', ['true'], { timeoutMs: 5000, maxOutputBytes: 100, signal }))
    await vi.advanceTimersByTimeAsync(35_000)
    expect((await writing).ok).toBe(false)
    expect((await next).ok).toBe(true)
  })

  it('without posix-rename, the fallback still lands the new file', async () => {
    srv.posixRename = false
    srv.file('/etc/app/app.conf', 'old')
    expect((await createSshBackend().write('h1', '/etc/app/app.conf', 'new', false)).ok).toBe(true)
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
  })

  it('a backup that cannot be written refuses the write', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.refuse = (op, p) => (op === 'open' && p.endsWith('.bak') ? Object.assign(new Error('Failure'), { code: 4 }) : null)
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', true)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/^could not back up \/etc\/app\/app\.conf to .*\.bak \(Failure\).*was not changed\.$/)
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })
})

describe('read and list', () => {
  it('read keeps its answers: content, too large, binary, missing', async () => {
    srv.file('/etc/a.conf', 'hello')
    srv.file('/bin/blob', 'a\0b')
    const b = createSshBackend()
    expect(await b.read('h1', '/etc/a.conf', 100)).toEqual({ ok: true, content: 'hello' })
    expect(await b.read('h1', '/etc/a.conf', 2)).toEqual({ ok: true, tooLarge: true })
    expect(await b.read('h1', '/bin/blob', 100)).toEqual({ ok: true, binary: true })
    expect(await b.read('h1', '/nope', 100)).toEqual({ ok: false, error: 'Could not stat file' })
    // Every call on its own channel, ended after.
    expect(srv.channels.every((c) => c.ended > 0)).toBe(true)
  })

  it('list puts folders first, then names', async () => {
    srv.file('/etc/b.conf', 'x')
    srv.file('/etc/a.conf', 'xy')
    srv.mkdirs('/etc/z.d')
    const r = await createSshBackend().list('h1', '/etc')
    expect(r).toEqual({
      ok: true,
      entries: [
        { name: 'z.d', type: 'directory', size: 0, mtime: 0 },
        { name: 'a.conf', type: 'file', size: 2, mtime: 0 },
        { name: 'b.conf', type: 'file', size: 1, mtime: 0 }
      ]
    })
  })

  it('a stalled read times out and frees the host queue for the next call', async () => {
    vi.useFakeTimers()
    srv.file('/mnt/nfs/a.log', 'x')
    srv.stall = (op) => op === 'readFile'
    const ex = createExecutor(createSshBackend())
    const signal = new AbortController().signal
    const read = ex.run('h1', () => ex.backend.read('h1', '/mnt/nfs/a.log', 1000, signal))
    const next = ex.run('h1', () => ex.backend.exec('h1', ['true'], { timeoutMs: 5000, maxOutputBytes: 100, signal }))
    await vi.advanceTimersByTimeAsync(sftpLimit(1) + 1000)
    expect(await read).toEqual({ ok: false, error: 'the server did not answer within 30s' })
    expect((await next).ok).toBe(true)
    expect(state.execs).toHaveLength(1)
  })

  it('a stalled list times out and frees the host queue', async () => {
    vi.useFakeTimers()
    srv.mkdirs('/mnt/nfs')
    srv.file('/etc/a.conf', 'x')
    srv.stall = (op) => op === 'readdir'
    const ex = createExecutor(createSshBackend())
    const listing = ex.run('h1', () => ex.backend.list('h1', '/mnt/nfs'))
    const next = ex.run('h1', () => ex.backend.read('h1', '/etc/a.conf', 10))
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await listing).toEqual({ ok: false, error: 'the server did not answer within 30s' })
    expect(await next).toEqual({ ok: true, content: 'x' })
  })

  it('Stop during a stalled read ends it at once', async () => {
    srv.file('/mnt/nfs/a.log', 'x')
    srv.stall = (op) => op === 'readFile'
    const ctl = new AbortController()
    const running = createSshBackend().read('h1', '/mnt/nfs/a.log', 1000, ctl.signal)
    await new Promise((r) => setTimeout(r, 10))
    ctl.abort()
    expect(await running).toEqual({ ok: false, error: 'stopped before the server answered' })
    expect(srv.channels[0].ended).toBe(1)
  })

  it("the app-wide abort reaches a stalled list through the executor", async () => {
    srv.mkdirs('/mnt/nfs')
    srv.stall = (op) => op === 'readdir'
    const ex = createExecutor(createSshBackend())
    const running = ex.run('h1', () => ex.backend.list('h1', '/mnt/nfs'))
    await new Promise((r) => setTimeout(r, 10))
    ex.abortAll()
    expect(await running).toEqual({ ok: false, error: 'stopped before the server answered' })
  })
})

/** The read deadline for a file of `bytes` (30 s + bytes at 64 KiB/s). */
function sftpLimit(bytes: number): number {
  return 30_000 + Math.ceil((bytes / (64 * 1024)) * 1000)
}
