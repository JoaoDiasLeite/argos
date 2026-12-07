import { describe, expect, it } from 'vitest'
import * as path from 'path'
import { tightenSecretFiles, writePrivateFileAtomic, type PrivateFs } from './secret-files'

function fakeFs(failRename = false) {
  const calls: { op: string; args: unknown[] }[] = []
  const fsx: PrivateFs = {
    writeFileSync: (f, d, o) => void calls.push({ op: 'write', args: [f, d, o] }),
    renameSync: (a, b) => {
      calls.push({ op: 'rename', args: [a, b] })
      if (failRename) throw new Error('boom')
    },
    unlinkSync: (f) => void calls.push({ op: 'unlink', args: [f] })
  }
  return { fsx, calls }
}

describe('writePrivateFileAtomic', () => {
  it('creates the temp file 0600 and exclusively, before renaming it over the target', () => {
    const { fsx, calls } = fakeFs()
    writePrivateFileAtomic('/ud/api-key.bin', Buffer.from('x'), fsx)
    expect(calls.map((c) => c.op)).toEqual(['write', 'rename'])
    const [tmp, , opts] = calls[0].args as [string, Buffer, { flag: string; mode: number }]
    expect(opts).toEqual({ flag: 'wx', mode: 0o600 })
    expect(tmp).toMatch(/^\/ud\/api-key\.bin\..+\.tmp$/)
    expect(calls[1].args).toEqual([tmp, '/ud/api-key.bin'])
  })

  it('removes the temp file and rethrows when the rename fails', () => {
    const { fsx, calls } = fakeFs(true)
    expect(() => writePrivateFileAtomic('/ud/f', 'x', fsx)).toThrow('boom')
    expect(calls.map((c) => c.op)).toEqual(['write', 'rename', 'unlink'])
  })
})

describe('tightenSecretFiles', () => {
  const ud = path.join('/home/u/.config', 'Argos')
  const make = (existing: Set<string>, failOn?: string) => {
    const chmods: [string, number][] = []
    return {
      chmods,
      fsx: {
        existsSync: (p: string) => existing.has(p),
        chmodSync: (p: string, m: number) => {
          if (p === failOn) throw new Error('EPERM')
          chmods.push([p, m])
        }
      }
    }
  }

  it('chmods only the known paths that exist', () => {
    const { fsx, chmods } = make(new Set([ud, path.join(ud, 'ssh-hosts.bin'), path.join(ud, 'ops-audit')]))
    tightenSecretFiles(ud, fsx, 'linux', () => {})
    expect(chmods).toEqual([
      [ud, 0o700],
      [path.join(ud, 'ops-audit'), 0o700],
      [path.join(ud, 'ssh-hosts.bin'), 0o600]
    ])
  })

  it('logs a failure and carries on', () => {
    const logs: string[] = []
    const { fsx, chmods } = make(new Set([ud, path.join(ud, 'api-key.bin')]), ud)
    tightenSecretFiles(ud, fsx, 'darwin', (m) => logs.push(m))
    expect(logs).toHaveLength(1)
    expect(chmods).toEqual([[path.join(ud, 'api-key.bin'), 0o600]])
  })

  it('does nothing on Windows', () => {
    const { fsx, chmods } = make(new Set([ud]))
    tightenSecretFiles(ud, fsx, 'win32', () => {})
    expect(chmods).toEqual([])
  })
})
