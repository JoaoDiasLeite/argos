import { describe, expect, it } from 'vitest'
import { createExeResolver, pathDirs, pathExts, resolveExe, spawnablePathExt, type ExeLookupDeps } from './local-exe-pure'

const BS = String.fromCharCode(92)
/** `C:/a/b` written with the backslashes Windows uses. */
const w = (p: string): string => p.split('/').join(BS)

function win(files: string[], over: Partial<ExeLookupDeps> = {}): ExeLookupDeps {
  const set = new Set(files.map((f) => f.toLowerCase()))
  return {
    path: [w('C:/tools'), w('C:/Git/cmd')].join(';'),
    pathExt: '.COM;.EXE;.BAT;.CMD',
    platform: 'win32',
    exists: (f) => set.has(f.toLowerCase()),
    ...over
  }
}

describe('pathDirs', () => {
  it('drops empty, dot and relative entries on Windows', () => {
    const value = ['', '.', 'bin', w('..'), w('C:/ok'), '  ', w('"C:/Program Files/x"')].join(';')
    expect(pathDirs(value, 'win32')).toEqual([w('C:/ok'), w('C:/Program Files/x')])
  })

  it('drops empty and relative entries on unix', () => {
    expect(pathDirs(':.:bin:/usr/bin::/opt/x', 'linux')).toEqual(['/usr/bin', '/opt/x'])
  })

  it('copes with an unset PATH', () => {
    expect(pathDirs(undefined, 'win32')).toEqual([])
  })
})

describe('pathExts', () => {
  it('keeps PATHEXT order, lower-cased', () => {
    expect(pathExts('.COM;.EXE;.BAT')).toEqual(['.com', '.exe', '.bat'])
  })

  it('falls back to the Windows default when unset or blank', () => {
    expect(pathExts(undefined)).toEqual(['.com', '.exe', '.bat', '.cmd'])
    expect(pathExts('  ')).toEqual(['.com', '.exe', '.bat', '.cmd'])
  })

  it('spawnablePathExt leaves out the shims that need a shell', () => {
    expect(spawnablePathExt('.COM;.EXE;.BAT;.CMD;.VBS')).toBe('.com;.exe')
  })
})

describe('resolveExe on Windows', () => {
  it('finds a program in a PATH folder, adding the extension', () => {
    const res = resolveExe('git', win([w('C:/Git/cmd/git.exe')]))
    expect(res).toEqual({ ok: true, path: w('C:/Git/cmd/git.exe') })
  })

  it('tries the extensions in PATHEXT order within a folder', () => {
    const files = [w('C:/tools/tool.cmd'), w('C:/tools/tool.exe'), w('C:/tools/tool.com')]
    expect(resolveExe('tool', win(files))).toEqual({ ok: true, path: w('C:/tools/tool.com') })
    expect(resolveExe('tool', win(files, { pathExt: '.CMD;.EXE' }))).toEqual({ ok: true, path: w('C:/tools/tool.cmd') })
  })

  it('takes the first PATH folder that has it', () => {
    const files = [w('C:/Git/cmd/git.exe'), w('C:/tools/git.exe')]
    expect(resolveExe('git', win(files))).toEqual({ ok: true, path: w('C:/tools/git.exe') })
  })

  it('does not append an extension to a name that already has one', () => {
    expect(resolveExe('pwsh.exe', win([w('C:/tools/pwsh.exe')]))).toEqual({ ok: true, path: w('C:/tools/pwsh.exe') })
    expect(resolveExe('pwsh.exe', win([w('C:/tools/pwsh.exe.exe')])).ok).toBe(false)
  })

  it('never picks a file that exists only in the current or child working directory', () => {
    // A planted git.exe in the project folder (the cwd) and in a relative PATH entry.
    const files = [w('C:/proj/git.exe'), 'git.exe', w('./git.exe'), w('bin/git.exe')]
    const deps = win(files, { path: ['', '.', 'bin', w('C:/tools')].join(';') })
    expect(resolveExe('git', deps)).toEqual({ ok: false, error: 'git was not found on PATH' })
  })

  it('prefers the real one over a planted one when both exist', () => {
    const files = ['git.exe', w('./git.exe'), w('C:/Git/cmd/git.exe')]
    const deps = win(files, { path: ['.', w('C:/Git/cmd')].join(';') })
    expect(resolveExe('git', deps)).toEqual({ ok: true, path: w('C:/Git/cmd/git.exe') })
  })

  it('reports a failure, not the bare name, when nothing matches', () => {
    expect(resolveExe('nope', win([]))).toEqual({ ok: false, error: 'nope was not found on PATH' })
  })

  it('refuses a name that carries a folder', () => {
    expect(resolveExe(w('sub/git'), win([])).ok).toBe(false)
    expect(resolveExe('sub/git', win([])).ok).toBe(false)
    expect(resolveExe('', win([])).ok).toBe(false)
  })
})

describe('resolveExe off Windows', () => {
  const unix = (files: string[], pathValue: string): ExeLookupDeps => ({
    path: pathValue,
    pathExt: '.EXE', // ignored
    platform: 'linux',
    exists: (f) => files.includes(f)
  })

  it('uses the name as is: there is no PATHEXT', () => {
    expect(resolveExe('git', unix(['/usr/bin/git.exe'], '/usr/bin')).ok).toBe(false)
    expect(resolveExe('git', unix(['/usr/bin/git'], '/usr/bin'))).toEqual({ ok: true, path: '/usr/bin/git' })
  })

  it('skips a `.` or empty entry even when the file is there', () => {
    expect(resolveExe('git', unix(['./git', 'git'], ':.:/usr/bin')).ok).toBe(false)
  })
})

describe('createExeResolver', () => {
  it('remembers a hit, and asks again after a miss', () => {
    let present = false
    let calls = 0
    const resolve = createExeResolver(() =>
      win([], {
        exists: (f) => {
          calls++
          return present && f === w('C:/tools/x.exe')
        }
      })
    )
    expect(resolve('x').ok).toBe(false)
    present = true
    expect(resolve('x')).toEqual({ ok: true, path: w('C:/tools/x.exe') })
    const after = calls
    present = false
    expect(resolve('x')).toEqual({ ok: true, path: w('C:/tools/x.exe') })
    expect(calls).toBe(after)
  })
})
