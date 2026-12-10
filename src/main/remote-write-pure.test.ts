import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { SFTPWrapper } from 'ssh2'
import { atomicWrite, describeWriteFailure, recoverWrite, sftpTransferTimeoutMs, type AtomicWriteOpts } from './remote-write-pure'
import { boundSftp, writeFsOver } from './sftp-bounded'
import { FakeSftpServer } from './sftp-server-fake'

/**
 * The remote write against an in-memory SFTP server (sftp-server-fake.ts), through the same
 * bounded adapter the app uses: an existing file is written in place and keeps its owner,
 * group and mode; a new one is created through a temp file and a rename, and nothing of ours
 * is left behind; every failure reports the state the file is really in.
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

describe('atomicWrite: a file that exists', () => {
  it('is written in place: same node, owner, group and mode, no temp file, no rename', async () => {
    srv.file('/etc/app/app.conf', 'old', { mode: 0o640, uid: 0, gid: 48 })
    const node = srv.nodes.get('/etc/app/app.conf')
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toEqual({ ok: true, target: '/etc/app/app.conf', created: false })
    expect(srv.text('/etc/app/app.conf')).toBe('new')
    // The same node (inode), with its owner, group and mode untouched.
    expect(srv.nodes.get('/etc/app/app.conf')).toBe(node)
    expect(node).toMatchObject({ mode: 0o640, uid: 0, gid: 48 })
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/app.conf'])
    expect(srv.log).toEqual([
      'lstat /etc/app/app.conf',
      'open /etc/app/app.conf',
      'write /etc/app/app.conf',
      'fsync /etc/app/app.conf',
      'close /etc/app/app.conf'
    ])
  })

  it('through a symlink: the link stays a link, and the file it points to is written in place', async () => {
    srv.file('/opt/conf/site.conf', 'old', { mode: 0o640 })
    srv.link('/etc/nginx/site.conf', '/opt/conf/site.conf')
    const node = srv.nodes.get('/opt/conf/site.conf')
    const r = await atomicWrite(fsOn(), '/etc/nginx/site.conf', data('new'), opts())
    expect(r).toEqual({ ok: true, target: '/opt/conf/site.conf', created: false })
    expect(srv.nodes.get('/etc/nginx/site.conf')).toMatchObject({ kind: 'link', target: '/opt/conf/site.conf' })
    expect(srv.nodes.get('/opt/conf/site.conf')).toBe(node)
    expect(srv.text('/opt/conf/site.conf')).toBe('new')
    expect(ops()).not.toContain('posix-rename')
    expect(srv.ls('/opt/conf')).toEqual(['/opt/conf/site.conf'])
  })

  it('an open the server refuses leaves the file unchanged', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.refuse = (op) => (op === 'open' ? Object.assign(new Error('Permission denied'), { code: 3 }) : null)
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'write-failed', state: 'unchanged', creating: false, leftover: null })
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('a link that drops mid-write reports the file as possibly incomplete', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.drop = (op, p) => op === 'write' && p === '/etc/app/app.conf'
    const r = await atomicWrite(fsOn(), '/etc/app/app.conf', data('new content'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'write-failed', state: 'partial', leftover: null })
    expect(srv.text('/etc/app/app.conf')).toBe('new c')
  })

  it('a write that stalls times out as partial', async () => {
    vi.useFakeTimers()
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const running = atomicWrite(fsOn(), '/etc/app/app.conf', data('new'), opts())
    await vi.advanceTimersByTimeAsync(sftpTransferTimeoutMs(3) + 1000)
    expect(await running).toMatchObject({ ok: false, reason: 'write-failed', stalled: 'timeout', state: 'partial', leftover: null })
  })

  it('Stop during a write in place ends it, as partial', async () => {
    srv.file('/etc/app/app.conf', 'old')
    srv.stall = (op) => op === 'write'
    const ctl = new AbortController()
    const running = atomicWrite(fsOn(ctl.signal), '/etc/app/app.conf', data('new'), opts())
    await vi.waitFor(() => expect(srv.log).toContain('write /etc/app/app.conf'))
    ctl.abort()
    expect(await running).toMatchObject({ ok: false, stalled: 'aborted', state: 'partial' })
    expect(srv.channels[0].ended).toBe(1)
  })

  it('Stop before the open is sent leaves the file unchanged', async () => {
    srv.file('/etc/app/app.conf', 'old')
    const ctl = new AbortController()
    const r = await atomicWrite(fsOn(ctl.signal), '/etc/app/app.conf', data('new'), opts({
      beforeReplace: async () => {
        ctl.abort()
        return null
      }
    }))
    expect(r).toMatchObject({ ok: false, stalled: 'aborted', state: 'unchanged' })
    expect(ops()).toEqual(['lstat'])
    expect(srv.text('/etc/app/app.conf')).toBe('old')
  })

  it('beforeReplace runs before anything is written, and its refusal stops the write', async () => {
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

describe('atomicWrite: a new file', () => {
  it('is created through a temp file and posix-rename, with the default mode, leaving nothing else', async () => {
    srv.mkdirs('/etc/app')
    const r = await atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())
    expect(r).toEqual({ ok: true, target: '/etc/app/new.conf', created: true })
    expect(srv.text('/etc/app/new.conf')).toBe('x')
    expect(srv.nodes.get('/etc/app/new.conf')?.mode).toBe(0o644)
    expect(srv.log).toEqual([
      'lstat /etc/app/new.conf',
      'open /etc/app/.new.conf.argos-r1.tmp',
      'write /etc/app/.new.conf.argos-r1.tmp',
      'fsync /etc/app/.new.conf.argos-r1.tmp',
      'close /etc/app/.new.conf.argos-r1.tmp',
      'posix-rename /etc/app/.new.conf.argos-r1.tmp -> /etc/app/new.conf'
    ])
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/new.conf'])
  })

  it('without posix-rename, a plain rename creates it', async () => {
    srv.posixRename = false
    srv.mkdirs('/etc/app')
    expect(await atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())).toEqual({ ok: true, target: '/etc/app/new.conf', created: true })
    expect(srv.log.filter((l) => l.startsWith('rename'))).toEqual(['rename /etc/app/.new.conf.argos-r1.tmp -> /etc/app/new.conf'])
    expect(srv.text('/etc/app/new.conf')).toBe('x')
    expect(srv.ls('/etc/app')).toEqual(['/etc/app/new.conf'])
  })

  it('a folder the login cannot create files in: not created, and nothing to remove', async () => {
    srv.mkdirs('/etc')
    srv.readOnlyDirs.add('/etc')
    const r = await atomicWrite(fsOn(), '/etc/new.conf', data('x'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'write-failed', state: 'unchanged', creating: true, leftover: null })
    expect(ops()).toEqual(['lstat', 'open'])
    expect(srv.nodes.has('/etc/new.conf')).toBe(false)
  })

  it('a link that drops mid-write leaves no file, and the temp file goes on a fresh channel', async () => {
    srv.mkdirs('/etc/app')
    srv.drop = (op) => op === 'write'
    const r = await atomicWrite(fsOn(), '/etc/app/new.conf', data('new content'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'write-failed', state: 'unchanged', creating: true })
    expect(srv.nodes.has('/etc/app/new.conf')).toBe(false)
    // The dropped channel could not remove it: the caller retries on a fresh one.
    if (r.ok || !r.leftover) throw new Error('expected a leftover')
    expect(r.leftover).toEqual({ temp: '/etc/app/.new.conf.argos-r1.tmp' })
    srv.drop = null
    expect(await recoverWrite(fsOn(), r.leftover)).toBeNull()
    expect(srv.ls('/etc/app')).toEqual([])
  })

  it('a refused rename removes the temp file', async () => {
    srv.mkdirs('/etc/app')
    srv.refuse = (op) => (op === 'posix-rename' ? Object.assign(new Error('Failure'), { code: 4 }) : null)
    const r = await atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())
    expect(r).toMatchObject({ ok: false, reason: 'rename-failed', state: 'unchanged', leftover: null })
    expect(srv.ls('/etc/app')).toEqual([])
  })

  it('a rename whose answer never comes leaves the file missing or complete, never partial', async () => {
    vi.useFakeTimers()
    srv.mkdirs('/etc/app')
    srv.stall = (op) => op === 'posix-rename'
    const running = atomicWrite(fsOn(), '/etc/app/new.conf', data('x'), opts())
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await running).toMatchObject({ ok: false, reason: 'rename-failed', state: 'old-or-new', stalled: 'timeout' })
  })
})

describe('atomicWrite: refusals', () => {
  it('refuses a dangling symlink and a directory, touching nothing', async () => {
    srv.link('/etc/app/gone.conf', '/nowhere/x.conf')
    expect(await atomicWrite(fsOn(), '/etc/app/gone.conf', data('x'), opts())).toMatchObject({ ok: false, reason: 'dangling-link', state: 'unchanged' })
    srv.mkdirs('/etc/app/conf.d')
    expect(await atomicWrite(fsOn(), '/etc/app/conf.d', data('x'), opts())).toMatchObject({ ok: false, reason: 'not-a-file' })
    expect(ops()).not.toContain('open')
  })
})

describe('recoverWrite', () => {
  it('removes the temp file, and counts one already gone as removed', async () => {
    srv.file('/etc/app/.new.conf.argos-r1.tmp', 'x')
    expect(await recoverWrite(fsOn(), { temp: '/etc/app/.new.conf.argos-r1.tmp' })).toBeNull()
    expect(srv.ls('/etc/app')).toEqual([])
    expect(await recoverWrite(fsOn(), { temp: '/etc/app/.new.conf.argos-r1.tmp' })).toBeNull()
  })
})

describe('describeWriteFailure', () => {
  it('says what state the file is in, where its backup is, and what is left', () => {
    expect(describeWriteFailure('/etc/a.conf', { detail: 'Failure', state: 'unchanged', creating: false, left: null })).toBe('Failure. /etc/a.conf was not changed.')
    expect(describeWriteFailure('/etc/a.conf', { detail: 'Failure', state: 'unchanged', creating: true, left: null })).toBe('Failure. /etc/a.conf was not created.')
    expect(
      describeWriteFailure('/etc/a.conf', { detail: 'the server did not answer within 30s', state: 'old-or-new', creating: true, left: { temp: '/etc/.a.conf.argos-1.tmp' } })
    ).toBe(
      'the server did not answer within 30s. The rename into place was sent but never confirmed: /etc/a.conf either does not exist or holds the new content, complete. Read it to see which. A temporary file may remain at /etc/.a.conf.argos-1.tmp.'
    )
    expect(describeWriteFailure('/etc/a.conf', { detail: 'No response from server', state: 'partial', creating: false, left: null, backup: '/etc/a.conf.bak' })).toBe(
      'No response from server. /etc/a.conf was being written in place and may now be empty or incomplete. Restore it from the backup at /etc/a.conf.bak before anything else.'
    )
    expect(describeWriteFailure('/etc/a.conf', { detail: 'x', state: 'partial', creating: false, left: null })).toMatch(/may now be empty or incomplete, and no backup was taken/)
    expect(describeWriteFailure('/etc/a.conf', { detail: 'x', state: 'unchanged', creating: false, left: null, backup: '/etc/a.conf.bak' })).toBe(
      'x. /etc/a.conf was not changed. The backup of the previous file is at /etc/a.conf.bak.'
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
