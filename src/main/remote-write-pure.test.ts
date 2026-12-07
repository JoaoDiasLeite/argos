import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { SFTPWrapper } from 'ssh2'
import { atomicWrite, describeWriteFailure, recoverWrite, sftpTransferTimeoutMs, type AtomicWriteOpts } from './remote-write-pure'
import { boundSftp, writeFsOver } from './sftp-bounded'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The atomic write against an in-memory SFTP server (sftp-server-fake.ts), through the same
 * bounded adapter the app uses: whatever fails, the file is either the old one or the new
 * one, and nothing of ours is left behind.
 */

let srv: FakeSftpServer
let n = 0
const opts = (extra: Partial<AtomicWriteOpts> = {}): AtomicWriteOpts => ({ random: () => `r${++n}`, ...extra })
const fsOn = (signal?: AbortSignal) => writeFsOver(boundSftp(srv.channel() as unknown as SFTPWrapper, signal))
const data = (s: string): Buffer => Buffer.from(s)
const ops = (): string[] => srv.log.map((l) => l.split(' ')[0])

beforeEach(() => {
  srv = new FakeSftpServer()
  n = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('atomicWrite', () => {
  it('replaces the file in one rename, keeping its mode and group, and leaves nothing else', async () => {
    srv.groups = [1000, 48]
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640, uid: 1000, gid: 48 })
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toEqual({ ok: true, target: '/etc/app/app.conf', created: false })
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    expect(srv.nodes.get('/etc/app/app.conf')).toMatchObject({ mode: 0o640, uid: 1000, gid: 48 })
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.log).toEqual([
      'lstat /etc/app/app.conf',
      'open /etc/app/.app.conf.argos-r1.tmp',
      'write /etc/app/.app.conf.argos-r1.tmp',
      'fsync /etc/app/.app.conf.argos-r1.tmp',
      'close /etc/app/.app.conf.argos-r1.tmp',
      'lstat /etc/app/.app.conf.argos-r1.tmp',
      'chown /etc/app/.app.conf.argos-r1.tmp',
      'chmod /etc/app/.app.conf.argos-r1.tmp',
      'posix-rename /etc/app/.app.conf.argos-r1.tmp -> /etc/app/app.conf'
    ])
  })

  it('does not chown when the owner and group are already right, and still sets the mode', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o600 })
    expect((await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())).ok).toBe(true)
    expect(ops()).not.toContain('chown')
    expect(srv.nodes.get('/etc/app/app.conf')?.mode).toBe(0o600)
  })

  it('a new file is created with the default mode, through a temp file too', async () => {
    srv.mkdirs('/etc/app')
    const r = await atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())
    expect(r).toMatchObject({ ok: true, created: true })
    expect(srv.nodes.get('/etc/app/new.conf')?.mode).toBe(0o644)
    expect(ops()).not.toContain('chmod')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/new.conf'])
  })

  it('a link that drops mid-write leaves the original, and the temp file goes on a fresh channel', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.drop = (op) => op === 'write'
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new content'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'write-failed', state: 'unchanged' })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    // The dropped channel could not remove it: the caller retries on a fresh one.
    if (r.ok || !r.leftover) throw new Error('expected a leftover')
    expect(r.leftover.temp).toBe('/etc/app/.app.conf.argos-r1.tmp')
    srv.drop = null
    expect(await recoverWrite(fsOn(), r.leftover, r.state)).toEqual({ left: null, state: 'unchanged' })
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('a write that stalls times out, leaves the original, and never sends the rename', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const running = atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    await vi.advanceTimersByTimeAsync(sftpTransferTimeoutMs(3) + 1000)
    const r = await running
    expect(r).toMatchObject({ ok: false, stalled: 'timeout', state: 'unchanged', leftover: { temp: '/etc/app/.app.conf.argos-r1.tmp' } })
    expect(ops()).not.toContain('posix-rename')
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('Stop during a stalled write ends it before the rename', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const ctl = new AbortController()
    const running = atomicWrite(fsOn(ctl.signal), '/etc/app/app.conf', data('new'), opts())
    await new Promise((r) => setTimeout(r, 10))
    ctl.abort()
    expect(await running).toMatchObject({ ok: false, stalled: 'aborted', state: 'unchanged' })
    expect(ops()).not.toContain('posix-rename')
    expect(srv.channels[0].ended).toBe(1)
  })

  it('a refused rename leaves the original and removes the temp file', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.refuse = (op) => (op === 'posix-rename' ? Object.assign(new Error('Failure'), { code: 4 }) : null)
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'rename-failed', state: 'unchanged', leftover: null })
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('a rename whose answer never comes leaves the file old or new, never partial', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'posix-rename'
    const running = atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await running).toMatchObject({ ok: false, reason: 'rename-failed', state: 'old-or-new', stalled: 'timeout' })
  })

  describe('without posix-rename', () => {
    beforeEach(() => {
      srv.posixRename = false
    })

    it('moves the original aside, the new file in, and removes the aside copy', async () => {
      srv.file('/etc/app/app.conf', 'old', { mode: 0o640 })
      const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
      expect(r).toEqual({ ok: true, target: '/etc/app/app.conf', created: false })
      expect(srv.log.filter((l) => /^(rename|unlink)/.test(l))).toEqual([
        'rename /etc/app/app.conf -> /etc/app/.app.conf.argos-r2.old',
        'rename /etc/app/.app.conf.argos-r1.tmp -> /etc/app/app.conf',
        'unlink /etc/app/.app.conf.argos-r2.old'
      ])
      expect(srv.text('/etc/app/app.conf')).toBe('new')
      expect(srv.nodes.get('/etc/app/app.conf')?.mode).toBe(0o640)
      expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    })

    it('a new file needs only the plain rename', async () => {
      srv.mkdirs('/etc/app')
      expect(await atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())).toMatchObject({ ok: true, created: true })
      expect(srv.log.filter((l) => l.startsWith('rename'))).toEqual(['rename /etc/app/.new.conf.argos-r1.tmp -> /etc/app/new.conf'])
    })

    it('when the new file cannot go in, the original is moved back', async () => {
      srv.file('/etc/app/app.conf', 'old')
      srv.refuse = (op, p) => (op === 'rename' && p.startsWith('/etc/app/.app.conf.argos-r1.tmp') ? new Error('Failure') : null)
      const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
      expect(r).toMatchObject({ ok: false, reason: 'rename-failed', state: 'unchanged', leftover: null })
      expect(srv.text('/etc/app/app.conf')).toBe('old')
      expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    })

    it('an aside copy that cannot be removed is named, and the write still counts', async () => {
      srv.file('/etc/app/app.conf', 'old')
      srv.refuse = (op, p) => (op === 'unlink' && p.endsWith('.old') ? new Error('Permission denied') : null)
      const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
      expect(r).toEqual({ ok: true, target: '/etc/app/app.conf', created: false, asideLeft: '/etc/app/.app.conf.argos-r2.old' })
      expect(srv.text('/etc/app/app.conf')).toBe('new')
    })
  })

  it('writes through a symlink: the link stays a link, the file it points to is replaced in its own folder', async () => {
    srv.file('/opt/conf/site.conf', 'old', { mode: 0o640 })
    srv.link('/etc/nginx/site.conf', '/opt/conf/site.conf')
    const r = await atomicWrite(fsOn(), '/etc/nginx/site.conf', data('new'), opts())
    expect(r).toEqual({ ok: true, target: '/opt/conf/site.conf', created: false })
    expect(srv.nodes.get('/etc/nginx/site.conf')).toMatchObject({ kind: 'link', target: '/opt/conf/site.conf' })
    expect(srv.text('/opt/conf/site.conf')).toBe('new')
    expect(srv.log).toContain('open /opt/conf/.site.conf.argos-r1.tmp')
    expect(srv.ls('/opt/conf')).toEqual(['/opt/conf/site.conf'])
  })

  it('refuses a dangling symlink and a directory, creating nothing', async () => {
    srv.link('/etc/app/gone.conf', '/nowhere/x.conf')
    expect(await atomicWrite(fsOn(), '/etc/app/gone.conf', data('x'), opts())).toMatchObject({ ok: false, reason: 'dangling-link', state: 'unchanged' })
    srv.mkdirs('/etc/app/conf.d')
    expect(await atomicWrite(fsOn(), '/etc/app/conf.d', data('x'), opts())).toMatchObject({ ok: false, reason: 'not-a-file' })
    expect(ops()).not.toContain('open')
  })

  it('a folder the login cannot create files in is refused, not written in place', async () => {
    srv.file('/etc/app.conf', 'old', { mode: 0o666 })
    srv.readOnlyDirs.add('/etc')
    const r = await atomicWrite(fsOn(), '/etc/app.conf', data('new'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'dir-not-writable', state: 'unchanged', leftover: null })
    if (!r.ok) expect(r.detail).toMatch(/cannot create a temporary file in \/etc .*cannot be replaced safely/)
    expect(srv.text('/etc/app.conf')).toBe('old')
    expect(ops()).toEqual(['lstat', 'open'])
  })

  it('an owner the login cannot keep refuses the write and removes the temp file', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o666, uid: 0, gid: 0 })
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'ownership', state: 'unchanged', leftover: null })
    if (!r.ok) expect(r.detail).toMatch(/belongs to uid 0/)
    expect(srv.text('/etc/app/app.conf')).toBe('old')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
  })

  it('a group the login is not in refuses the write too', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o660, uid: 1000, gid: 48 })
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'ownership' })
    if (!r.ok) expect(r.detail).toMatch(/group gid 48/)
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('logged in as root, another owner is kept', async () => {
    srv.uid = 0
    srv.gid = 0
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640, uid: 993, gid: 990 })
    expect((await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())).ok).toBe(true)
    expect(srv.nodes.get('/etc/app/app.conf')).toMatchObject({ uid: 993, gid: 990, mode: 0o640 })
  })

  it('beforeReplace runs before anything is created, and its refusal stops the write', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640 })
    const seen: unknown[] = []
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts({
      beforeReplace: async (existing) => {
        seen.push(existing?.path, existing?.stat.mode, [...srv.log])
        return 'no backup'
      }
    }))
    expect(seen).toEqual(['/etc/app/app.conf', 0o100640, ['lstat /etc/app/app.conf']])
    expect(r).toMatchObject({ ok: false, reason: 'prepare-failed', detail: 'no backup', state: 'unchanged' })
    expect(ops()).toEqual(['lstat'])
  })
})

describe('recoverWrite', () => {
  it('puts back an original moved aside when the path is empty, and keeps it when something is there', async () => {
    srv.file('/etc/app/.app.conf.argos-r2.old', 'old')
    srv.file('/etc/app/.app.conf.argos-r1.tmp', 'new')
    const left = { target: '/etc/app/app.conf', temp: '/etc/app/.app.conf.argos-r1.tmp', aside: '/etc/app/.app.conf.argos-r2.old' }
    expect(await recoverWrite(fsOn(), left, 'aside')).toEqual({ left: null, state: 'unchanged' })
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.text('/etc/app/app.conf')).toBe('old')

    srv.file('/etc/app/.app.conf.argos-r2.old', 'older')
    const r = await recoverWrite(fsOn(), { target: '/etc/app/app.conf', aside: '/etc/app/.app.conf.argos-r2.old' }, 'aside')
    expect(r).toEqual({ left: { target: '/etc/app/app.conf', aside: '/etc/app/.app.conf.argos-r2.old' }, state: 'old-or-new' })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })
})

describe('describeWriteFailure', () => {
  it('says what state the file is in and what is left', () => {
    expect(describeWriteFailure('/etc/a.conf', { detail: 'Failure', state: 'unchanged', left: null })).toBe('Failure. /etc/a.conf was not changed.')
    expect(
      describeWriteFailure('/etc/a.conf', { detail: 'the server did not answer within 30s', state: 'old-or-new', left: { target: '/etc/a.conf', temp: '/etc/.a.conf.argos-1.tmp' } })
    ).toBe(
      'the server did not answer within 30s. The rename into place was sent but never confirmed: /etc/a.conf holds either its previous or its new content, complete either way. Read it to see which. A temporary file may remain at /etc/.a.conf.argos-1.tmp.'
    )
    expect(describeWriteFailure('/etc/a.conf', { detail: 'x', state: 'aside', left: { target: '/etc/a.conf', aside: '/etc/.a.conf.argos-2.old' } })).toMatch(
      /may be missing: its previous version was moved to \/etc\/\.a\.conf\.argos-2\.old/
    )
  })
})

describe('sftpTransferTimeoutMs', () => {
  it('is the step time plus the bytes at 64 KiB/s, at most 10 minutes', () => {
    expect(sftpTransferTimeoutMs(0)).toBe(30_000)
    expect(sftpTransferTimeoutMs(2 * 1024 * 1024)).toBe(62_000)
    expect(sftpTransferTimeoutMs(64 * 1024 * 1024)).toBe(600_000)
  })
})
