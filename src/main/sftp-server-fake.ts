/**
 * An in-memory SFTP server for tests: each `channel()` is a stand-in for one ssh2 SFTPWrapper,
 * all sharing one file system, as channels on one host do. It answers like OpenSSH's
 * sftp-server where the write path cares: plain rename refuses an existing target,
 * posix-rename and fsync are extensions (ssh2 throws when they are missing), chown needs root
 * unless it only sets a group of the user's own. Tests make a request stall (never answered)
 * or the link drop (the channel and every request on it fail). No ssh2, no network.
 */

const S_IFREG = 0o100000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000

export interface FakeNode {
  kind: 'file' | 'dir' | 'link'
  data: Buffer
  mode: number
  uid: number
  gid: number
  /** A link's target, absolute. */
  target?: string
}

type Cb = (e: Error | undefined, ...rest: unknown[]) => void
const sftpError = (code: number, message: string): Error => Object.assign(new Error(message), { code })
const noSuch = (): Error => sftpError(2, 'No such file')
const denied = (): Error => sftpError(3, 'Permission denied')
const failure = (): Error => sftpError(4, 'Failure')
const dirOf = (p: string): string => (p.lastIndexOf('/') <= 0 ? '/' : p.slice(0, p.lastIndexOf('/')))

export class FakeSftpServer {
  readonly nodes = new Map<string, FakeNode>()
  /** Every request in order, `<op> <path>`, across channels. */
  readonly log: string[] = []
  readonly channels: { ended: number; dropped: boolean }[] = []
  /** The login: uid, primary gid, and the groups it is in. */
  uid = 1000
  gid = 1000
  groups = [1000]
  /** What `realpath('.')` answers: the login's home. */
  home = '/home/ops'
  posixRename = true
  fsync = true
  /** Directories the login may not create files in. */
  readonly readOnlyDirs = new Set<string>()
  /** The request that never gets an answer. */
  stall: ((op: string, path: string) => boolean) | null = null
  /** The request whose arrival drops the link: it and everything after it on that channel fail. */
  drop: ((op: string, path: string) => boolean) | null = null
  /** A request the server refuses (an error of its own). */
  refuse: ((op: string, path: string) => Error | null) | null = null

  file(p: string, content: string, attrs: Partial<Omit<FakeNode, 'kind' | 'data'>> = {}): this {
    this.mkdirs(dirOf(p))
    this.nodes.set(p, { kind: 'file', data: Buffer.from(content), mode: 0o644, uid: this.uid, gid: this.gid, ...attrs })
    return this
  }

  link(p: string, target: string): this {
    this.mkdirs(dirOf(p))
    this.nodes.set(p, { kind: 'link', data: Buffer.alloc(0), mode: 0o777, uid: this.uid, gid: this.gid, target })
    return this
  }

  mkdirs(d: string): void {
    for (let cur = d; cur !== '/' && !this.nodes.has(cur); cur = dirOf(cur)) {
      this.nodes.set(cur, { kind: 'dir', data: Buffer.alloc(0), mode: 0o755, uid: 0, gid: 0 })
    }
  }

  text(p: string): string | undefined {
    const n = this.nodes.get(p)
    return n?.kind === 'file' ? n.data.toString() : undefined
  }

  /** Paths in a directory (direct children), sorted. */
  ls(d: string): string[] {
    return [...this.nodes.keys()].filter((k) => k !== d && dirOf(k) === d).sort()
  }

  private resolve(p: string, depth = 0): string | null {
    const n = this.nodes.get(p)
    if (!n) return null
    if (n.kind !== 'link') return p
    if (depth > 8 || !n.target) return null
    return this.resolve(n.target, depth + 1)
  }

  private stats(n: FakeNode): Record<string, unknown> {
    const type = n.kind === 'file' ? S_IFREG : n.kind === 'dir' ? S_IFDIR : S_IFLNK
    return {
      mode: type | n.mode,
      uid: n.uid,
      gid: n.gid,
      size: n.data.length,
      mtime: 0,
      atime: 0,
      isFile: () => n.kind === 'file',
      isDirectory: () => n.kind === 'dir',
      isSymbolicLink: () => n.kind === 'link'
    }
  }

  /** One SFTP channel (the methods ssh2's SFTPWrapper has, the ones the code here uses). */
  channel(): Record<string, unknown> {
    const ch = { ended: 0, dropped: false }
    this.channels.push(ch)
    const handles = new Map<string, string>()
    let nextHandle = 0
    // Runs one request: logged, then dropped, stalled, refused, or answered by `fn`.
    const req = (op: string, path: string, cb: Cb, fn: () => unknown[] | Error): void => {
      this.log.push(`${op} ${path}`)
      if (!ch.dropped && this.drop?.(op, path)) ch.dropped = true
      if (ch.dropped) return void setTimeout(() => cb(new Error('No response from server')), 0)
      if (this.stall?.(op, path)) return
      const refused = this.refuse?.(op, path)
      if (refused) return void setTimeout(() => cb(refused), 0)
      const r = fn()
      setTimeout(() => (r instanceof Error ? cb(r) : cb(undefined, ...r)), 0)
    }
    const node = (p: string): FakeNode | undefined => this.nodes.get(p)
    const followed = (p: string): FakeNode | Error => {
      const r = this.resolve(p)
      return r ? (this.nodes.get(r) as FakeNode) : noSuch()
    }
    return {
      stat: (p: string, cb: Cb) => req('stat', p, cb, () => {
        const n = followed(p)
        return n instanceof Error ? n : [this.stats(n)]
      }),
      lstat: (p: string, cb: Cb) => req('lstat', p, cb, () => {
        const n = node(p)
        return n ? [this.stats(n)] : noSuch()
      }),
      realpath: (p: string, cb: Cb) => req('realpath', p, cb, () => {
        const r = p === '.' ? this.home : this.resolve(p)
        return r ? [r] : noSuch()
      }),
      open: (p: string, flags: string, attrs: { mode?: number }, cb: Cb) => req('open', p, cb, () => {
        if (flags !== 'wx') return failure()
        if (this.readOnlyDirs.has(dirOf(p))) return denied()
        if (!this.nodes.has(dirOf(p)) && dirOf(p) !== '/') return noSuch()
        if (this.nodes.has(p)) return failure()
        // The server's umask (022) trims the mode, as on a real one.
        this.nodes.set(p, { kind: 'file', data: Buffer.alloc(0), mode: (attrs.mode ?? 0o666) & ~0o022, uid: this.uid, gid: this.gid })
        const h = String(nextHandle++)
        handles.set(h, p)
        return [Buffer.from(h)]
      }),
      write: (h: Buffer, buf: Buffer, off: number, len: number, pos: number, cb: Cb) => {
        const p = handles.get(h.toString()) ?? '?'
        // Half the data lands before a drop or a stall, as when the link goes mid-transfer.
        const n = this.nodes.get(p)
        const half = (): void => {
          if (n) n.data = Buffer.concat([n.data.subarray(0, pos), buf.subarray(off, off + Math.floor(len / 2))])
        }
        if (this.drop?.('write', p) || this.stall?.('write', p)) half()
        req('write', p, cb, () => {
          if (!n) return failure()
          n.data = Buffer.concat([n.data.subarray(0, pos), buf.subarray(off, off + len)])
          return []
        })
      },
      ext_openssh_fsync: (h: Buffer, cb: Cb) => {
        if (!this.fsync) throw new Error('Server does not support this extended request')
        req('fsync', handles.get(h.toString()) ?? '?', cb, () => [])
      },
      close: (h: Buffer, cb: Cb) => req('close', handles.get(h.toString()) ?? '?', cb, () => (handles.delete(h.toString()) ? [] : failure())),
      chown: (p: string, uid: number, gid: number, cb: Cb) => req('chown', p, cb, () => {
        const n = node(p)
        if (!n) return noSuch()
        const root = this.uid === 0
        if (!root && (uid !== this.uid || n.uid !== this.uid || !this.groups.includes(gid))) return denied()
        n.uid = uid
        n.gid = gid
        return []
      }),
      chmod: (p: string, mode: number, cb: Cb) => req('chmod', p, cb, () => {
        const n = followed(p)
        if (n instanceof Error) return n
        n.mode = mode
        return []
      }),
      ext_openssh_rename: (from: string, to: string, cb: Cb) => {
        if (!this.posixRename) throw new Error('Server does not support this extended request')
        req('posix-rename', `${from} -> ${to}`, cb, () => {
          const n = node(from)
          if (!n) return noSuch()
          this.nodes.delete(from)
          this.nodes.set(to, n)
          return []
        })
      },
      rename: (from: string, to: string, cb: Cb) => req('rename', `${from} -> ${to}`, cb, () => {
        const n = node(from)
        if (!n) return noSuch()
        if (this.nodes.has(to)) return failure()
        this.nodes.delete(from)
        this.nodes.set(to, n)
        return []
      }),
      unlink: (p: string, cb: Cb) => req('unlink', p, cb, () => (this.nodes.delete(p) ? [] : noSuch())),
      readFile: (p: string, cb: Cb) => req('readFile', p, cb, () => {
        const n = followed(p)
        return n instanceof Error ? n : [Buffer.from(n.data)]
      }),
      readdir: (d: string, cb: Cb) => req('readdir', d, cb, () => {
        if (node(d)?.kind !== 'dir') return noSuch()
        return [this.ls(d).map((k) => ({ filename: k.slice(d.length + 1), longname: '', attrs: this.stats(this.nodes.get(k) as FakeNode) }))]
      }),
      end: () => {
        ch.ended++
      }
    }
  }
}
