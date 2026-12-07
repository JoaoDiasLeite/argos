import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The ssh backend's read, list and write over an in-memory SFTP server: a write backs up
 * first, then writes an existing file in place or creates a new one atomically, and says
 * truthfully what state a failed one left; a stalled or stopped SFTP call ends instead of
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
  it('backs up first, then writes the file in place; the recorded backup is on the server', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640, uid: 0, gid: 48 })
    const node = srv.nodes.get('/etc/app/app.conf')
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', true)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.created).toBeUndefined()
    expect(r.backupPath).toMatch(/^\/etc\/app\/app\.conf\.argos-.*\.bak$/)
    const backupPath = r.backupPath as string
    expect(srv.text(backupPath)).toBe('old')
    expect(srv.nodes.get(backupPath)?.mode).toBe(0o640)
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.nodes.get('/etc/app/app.conf')).toBe(node)
    expect(node).toMatchObject({ mode: 0o640, uid: 0, gid: 48 })
    // The backup is written and checked before the file is opened for writing.
    const at = (entry: string): number => srv.log.indexOf(entry)
    expect(at(`close ${backupPath}`)).toBeGreaterThan(-1)
    expect(at(`stat ${backupPath}`)).toBeGreaterThan(at(`close ${backupPath}`))
    expect(at('open /etc/app/app.conf')).toBeGreaterThan(at(`stat ${backupPath}`))
    expect(srv.log.some((l) => /^(posix-rename|rename|chown|chmod) /.test(l))).toBe(false)
    expect(srv.ls('/etc/app')).toEqual([backupPath, '/etc/app/app.conf'].sort())
  })

  it('a new file is created through a temp file and says so', async () => {
    srv.mkdirs('/etc/app')
    const r = await createSshBackend().write('h1', '/etc/app/new.conf', 'x', true)
    expect(r).toMatchObject({ ok: true, created: true })
    if (r.ok) expect(r.backupPath).toBeUndefined()
    expect(srv.text('/etc/app/new.conf')).toBe('x')
    expect(srv.log.some((l) => /^posix-rename \/etc\/app\/\.new\.conf\.argos-[0-9a-f]{16}\.tmp -> \/etc\/app\/new\.conf$/.test(l))).toBe(true)
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/new.conf'])
  })

  it('a link that drops mid-write in place says the file may be incomplete and names the backup to restore', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.drop = (op, p) => op === 'write' && p === '/etc/app/app.conf'
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new content', true)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const backup = srv.ls('/etc/app').find((p) => p.endsWith('.bak')) as string
    expect(srv.text(backup)).toBe('old')
    expect(r.error).toBe(
      `No response from server. /etc/app/app.conf was being written in place and may now be empty or incomplete. Restore it from the backup at ${backup} before anything else.`
    )
  })

  it('a link that drops while creating a new file leaves no file; the temp file is removed on a fresh channel', async () => {
    srv.mkdirs('/etc/app')
    srv.drop = (op, p) => op === 'write' && p.includes('.argos-')
    const r = await createSshBackend().write('h1', '/etc/app/new.conf', 'new', false)
    expect(r).toEqual({ ok: false, error: 'No response from server. /etc/app/new.conf was not created.' })
    expect(srv.ls('/etc/app')).toEqual([])
    expect(srv.channels.length).toBe(2)
  })

  it('a stalled write times out as partial', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const running = createSshBackend().write('h1', '/etc/app/app.conf', 'new', false)
    await vi.advanceTimersByTimeAsync(35_000)
    const r = await running
    expect(r).toMatchObject({ ok: false })
    if (!r.ok) expect(r.error).toMatch(/^the server did not answer within 30s\. \/etc\/app\/app\.conf was being written in place and may now be empty or incomplete, and no backup was taken\./)
    expect(srv.channels[0].ended).toBeGreaterThan(0)
  })

  it('Stop during a write in place ends it and says the file may be incomplete', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op, p) => op === 'write' && p === '/etc/app/app.conf'
    const ctl = new AbortController()
    const running = createSshBackend().write('h1', '/etc/app/app.conf', 'new', true, ctl.signal)
    // Past the backup, with the write in place under way.
    await vi.waitFor(() => expect(srv.log).toContain('write /etc/app/app.conf'))
    ctl.abort()
    const r = await running
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/^stopped before the server answered\. .* may now be empty or incomplete\. Restore it from the backup at \/etc\/app\/app\.conf\.argos-.*\.bak before anything else\.$/)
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

  it('without posix-rename, a new file is created with a plain rename', async () => {
    srv.posixRename = false
    srv.mkdirs('/etc/app')
    expect(await createSshBackend().write('h1', '/etc/app/new.conf', 'new', false)).toMatchObject({ ok: true, created: true })
    expect(srv.text('/etc/app/new.conf')).toBe('new')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/new.conf'])
  })

  it('a backup that cannot be written refuses the write, and nothing is written', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.refuse = (op, p) => (op === 'open' && p.endsWith('.bak') ? Object.assign(new Error('Failure'), { code: 4 }) : null)
    const r = await createSshBackend().write('h1', '/etc/app/app.conf', 'new', true)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/^could not back up \/etc\/app\/app\.conf to .*\.bak \(Failure\).*was not changed\.$/)
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    expect(srv.log).not.toContain('open /etc/app/app.conf')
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
