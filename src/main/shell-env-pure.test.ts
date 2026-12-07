import { describe, expect, it } from 'vitest'
import {
  ENV_MARKER,
  appendPathDirs,
  cliShellArgs,
  darwinFallbackDirs,
  parseEnvDump,
  prependPathDirs,
  shellEnvCommand,
  shellEnvInvocation,
  shellEnvUpdates,
  shellFamily,
  unixShell
} from './shell-env-pure'

describe('cliShellArgs', () => {
  const cmd = `"$CLAUDE_BIN" --resume abc || "$CLAUDE_BIN"`

  // Linux gets the rc files' PATH through the env (extendLinuxEnv), not through -i or -l:
  // no user aliases on the launch line, no /etc/profile resetting the merged PATH.
  it('linux bash and zsh: plain -c, neither interactive nor login', () => {
    expect(cliShellArgs('linux', '/bin/bash', cmd)).toEqual(['-c', cmd])
    expect(cliShellArgs('linux', 'bash', cmd)).toEqual(['-c', cmd])
    expect(cliShellArgs('linux', '/usr/bin/zsh', cmd)).toEqual(['-c', cmd])
  })

  it('linux fish: plain -c', () => {
    expect(cliShellArgs('linux', '/usr/bin/fish', cmd)).toEqual(['-c', cmd])
  })

  it('linux, a shell it does not know: the plain -c it always had', () => {
    for (const shell of ['/bin/sh', '/bin/dash', '/usr/bin/ksh', '/usr/bin/nu', '']) {
      expect(cliShellArgs('linux', shell, cmd)).toEqual(['-c', cmd])
    }
  })

  it('macOS: the login shell it always had, whatever the shell', () => {
    for (const shell of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish', '/bin/sh']) {
      expect(cliShellArgs('darwin', shell, cmd)).toEqual(['-l', '-c', cmd])
    }
  })

  it('Windows and anything else: unchanged plain -c', () => {
    expect(cliShellArgs('win32', 'bash', cmd)).toEqual(['-c', cmd])
    expect(cliShellArgs('freebsd', '/usr/local/bin/bash', cmd)).toEqual(['-c', cmd])
  })

  it('keeps the command as the single argument after -c, untouched', () => {
    const nasty = `'it''s' "$(id)"; echo ;`
    const args = cliShellArgs('linux', '/bin/bash', nasty)
    expect(args[args.length - 1]).toBe(nasty)
    expect(args.indexOf('-c')).toBe(args.length - 2)
  })
})

describe('unixShell (empty SHELL)', () => {
  it('falls back to bash on Linux and zsh on macOS', () => {
    expect(unixShell('linux', '')).toBe('bash')
    expect(unixShell('linux', undefined)).toBe('bash')
    expect(unixShell('darwin', '')).toBe('/bin/zsh')
    expect(unixShell('linux', '/usr/bin/fish')).toBe('/usr/bin/fish')
  })

  it('an empty SHELL on Linux: bash, plain -c, and no env read', () => {
    const shell = unixShell('linux', '')
    expect(cliShellArgs('linux', shell, 'x')).toEqual(['-c', 'x'])
    expect(shellEnvInvocation('linux', '')).toBeNull()
  })
})

describe('shellFamily', () => {
  it('reads the basename', () => {
    expect(shellFamily('/bin/bash')).toBe('bash')
    expect(shellFamily('zsh')).toBe('zsh')
    expect(shellFamily('/usr/local/bin/fish')).toBe('fish')
    expect(shellFamily('/bin/sh')).toBe('other')
    expect(shellFamily(undefined)).toBe('other')
  })
})

describe('shellEnvInvocation', () => {
  it('macOS: $SHELL or zsh, with -ilc, as before', () => {
    expect(shellEnvInvocation('darwin', '/bin/bash')).toEqual({ shell: '/bin/bash', args: ['-ilc', shellEnvCommand()] })
    expect(shellEnvInvocation('darwin', '')).toEqual({ shell: '/bin/zsh', args: ['-ilc', shellEnvCommand()] })
    expect(shellEnvInvocation('darwin', 'zsh')).toEqual({ shell: '/bin/zsh', args: ['-ilc', shellEnvCommand()] })
  })

  it('linux bash, zsh and fish: login and interactive, flags apart', () => {
    for (const shell of ['/bin/bash', '/usr/bin/zsh', '/usr/bin/fish']) {
      expect(shellEnvInvocation('linux', shell)).toEqual({ shell, args: ['-l', '-i', '-c', shellEnvCommand()] })
    }
  })

  it('linux: no read for an unknown, relative or empty SHELL', () => {
    expect(shellEnvInvocation('linux', '/bin/sh')).toBeNull()
    expect(shellEnvInvocation('linux', 'bash')).toBeNull()
    expect(shellEnvInvocation('linux', '')).toBeNull()
    expect(shellEnvInvocation('linux', undefined)).toBeNull()
  })

  it('Windows: never', () => {
    expect(shellEnvInvocation('win32', '/bin/bash')).toBeNull()
  })
})

describe('shellEnvCommand', () => {
  it('prints the marker around env -0 with absolute paths only', () => {
    const cmd = shellEnvCommand()
    expect(cmd).toContain('/usr/bin/env -0')
    expect(cmd.split(ENV_MARKER).length).toBe(3)
  })
})

describe('parseEnvDump', () => {
  const dump = (entries: string[]): string => `${ENV_MARKER}${entries.join('\0')}\0${ENV_MARKER}`

  it('skips rc-file junk before and after the markers', () => {
    const out = `Welcome!\nlast login...\n${dump(['PATH=/opt/homebrew/bin:/usr/bin', 'HOME=/Users/x'])}trailing`
    expect(parseEnvDump(out)).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', HOME: '/Users/x' })
  })

  it('keeps newlines and = inside values', () => {
    expect(parseEnvDump(dump(['A=1\n2', 'B=x=y']))).toEqual({ A: '1\n2', B: 'x=y' })
  })

  it('drops entries that are not NAME=value', () => {
    expect(parseEnvDump(dump(['noequals', '=x', 'BAD NAME=1', 'OK=1']))).toEqual({ OK: '1' })
  })

  it('returns null without both markers or without entries', () => {
    expect(parseEnvDump('')).toBeNull()
    expect(parseEnvDump(`${ENV_MARKER}PATH=/x`)).toBeNull()
    expect(parseEnvDump(`${ENV_MARKER}${ENV_MARKER}`)).toBeNull()
    // `env -0` unsupported: env printed its usage to stderr, nothing between the markers.
    expect(parseEnvDump(`${ENV_MARKER}\n${ENV_MARKER}`)).toBeNull()
  })
})

describe('PATH merging', () => {
  it('prepends the shell dirs the current PATH lacks, in shell order', () => {
    expect(prependPathDirs('/usr/bin:/bin', '/opt/homebrew/bin:/usr/bin:/Users/x/.local/bin:/bin')).toBe(
      '/opt/homebrew/bin:/Users/x/.local/bin:/usr/bin:/bin'
    )
  })

  it('is idempotent', () => {
    const once = prependPathDirs('/usr/bin', '/a:/b')
    expect(prependPathDirs(once, '/a:/b')).toBe(once)
  })

  it('appends fallbacks without duplicates', () => {
    expect(appendPathDirs('/usr/bin:/opt/homebrew/bin', ['/opt/homebrew/bin', '/usr/local/bin'])).toBe(
      '/usr/bin:/opt/homebrew/bin:/usr/local/bin'
    )
    expect(appendPathDirs(undefined, ['/a'])).toBe('/a')
  })

  it('lists Homebrew, /usr/local, ~/.local/bin and ~/.npm-global/bin', () => {
    expect(darwinFallbackDirs('/Users/x')).toEqual([
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Users/x/.local/bin',
      '/Users/x/.npm-global/bin'
    ])
  })
})

describe('shellEnvUpdates', () => {
  it('merges PATH and takes SSH_AUTH_SOCK only when unset', () => {
    expect(
      shellEnvUpdates({ PATH: '/usr/bin' }, { PATH: '/opt/homebrew/bin:/usr/bin', SSH_AUTH_SOCK: '/tmp/agent', FOO: '1' })
    ).toEqual({ PATH: '/opt/homebrew/bin:/usr/bin', SSH_AUTH_SOCK: '/tmp/agent' })
    expect(shellEnvUpdates({ PATH: '/usr/bin', SSH_AUTH_SOCK: '/launchd' }, { SSH_AUTH_SOCK: '/tmp/agent' })).toEqual({})
  })

  it('changes nothing when the PATH already has every dir', () => {
    expect(shellEnvUpdates({ PATH: '/a:/b' }, { PATH: '/b:/a' })).toEqual({})
  })
})
