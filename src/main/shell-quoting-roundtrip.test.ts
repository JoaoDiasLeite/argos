/**
 * The quoting of launch lines, checked against the real shells: a value quoted for a shell
 * comes out of it exactly as it went in. Bash is Git Bash on Windows (findBash), and the
 * lines reach it on stdin, never as a Windows command-line argument it would split again.
 * PowerShell only evaluates the quoted literals, or hands them to node, which prints the
 * argv it got. Each part is skipped where its shell is missing.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { findBash } from './ops-eval/bash-host'
import { nativeArgProblem, quotePwsh, quoteUnix, withOpsEnvPrefix } from './terminal-ops-pure'
import { shQuote as oneShotQuote } from './wsl-oneshot-pure'
import { shQuote as macQuote, shownCommand } from './mac-terminal-pure'
import { wslHookCommand } from './notify-hook-pure'

const HARD = [
  'plain',
  'a b',
  'ends in a backslash\\',
  'C:\\',
  'C:\\ab\\',
  "it's",
  'say "hi"',
  'a\\"b',
  '\u2018typographic\u2019 \u201Aquotes\u201B',
  '$(id) `id` $HOME ${x}',
  '!x *?[a] ~ #c',
  'Jo\u00e3o Leit\u00e9 \u00e7\u00e3o \u20ac \u{1F415}',
  'tab\there',
  'line\nbreak',
  '%PATH% & | < > ^ ; ( )',
  '-n',
  ''
]

const bash = findBash()

/** Runs `script` in bash from stdin; NUL-separated values back. */
function bashValues(script: string): string[] {
  const r = spawnSync(bash as string, ['-s'], { input: script, encoding: 'utf8', timeout: 30_000 })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout.split('\0').slice(0, -1)
}

describe.skipIf(!bash)('bash gets every value back whole', () => {
  it('through each POSIX quoter', { timeout: 60_000 }, () => {
    for (const q of [quoteUnix, oneShotQuote, macQuote]) {
      expect(bashValues(HARD.map((v) => `printf '%s\\0' ${q(v)}`).join('\n'))).toEqual(HARD)
    }
  })

  it('as an env assignment in front of a command', { timeout: 60_000 }, () => {
    const viaOps = HARD.map((v) => withOpsEnvPrefix(`eval 'printf "%s\\0" "$ARGOS_V"'`, { ARGOS_V: v })).join('\n')
    expect(bashValues(viaOps)).toEqual(HARD)
    const viaLogin = HARD.map((v) => shownCommand(`eval 'printf "%s\\0" "$CLAUDE_CONFIG_DIR"'`, { CLAUDE_CONFIG_DIR: v })).join('\n')
    expect(bashValues(viaLogin)).toEqual(HARD)
  })

  it("in the WSL hook command, the Windows path handed to the distro's wslpath", { timeout: 60_000 }, () => {
    const paths = ['C:\\Program Files\\Argos\\Argos.exe', "D:\\Jo\u00e3o's $(apps)\\`x`\\Argos.exe", 'E:\\a "b"\\Argos.exe']
    const script = paths
      .map((p) => `( wslpath() { printf '%s' "$2"; }; set -- ${wslHookCommand(p)}; printf '%s\\0' "$@" )`)
      .join('\n')
    expect(bashValues(script)).toEqual(paths.flatMap((p) => [p, '--notify-hook']))
  })
})

const powershell =
  process.platform === 'win32' &&
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { timeout: 30_000 }).status === 0

/** Runs `script` in Windows PowerShell, passed encoded so nothing re-reads it on the way. */
function pwsh(script: string): string {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    timeout: 60_000
  })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout
}

const codeUnits = (s: string): string => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).join(' ')

describe.skipIf(!powershell)('PowerShell gets every value back whole', () => {
  const temps: string[] = []
  afterAll(() => {
    for (const d of temps) rmSync(d, { recursive: true, force: true })
  })

  it('as a quoted literal', { timeout: 90_000 }, () => {
    // Code units, not text: the console's codepage cannot change digits.
    const out = pwsh(`@(${HARD.map(quotePwsh).join(', ')}) | ForEach-Object { ($_.ToCharArray() | ForEach-Object { [int]$_ }) -join ' ' }`)
    expect(out.replace(/\r/g, '').split('\n').slice(0, HARD.length)).toEqual(HARD.map(codeUnits))
  })

  it('as an argument to a native program, for every value it lets through', { timeout: 90_000 }, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'argos-pwsh-argv-'))
    temps.push(dir)
    const dump = path.join(dir, 'dump.js')
    writeFileSync(dump, 'process.stdout.write(JSON.stringify(process.argv.slice(2)).replace(/[^\\x20-\\x7e]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\\n")')
    const passed = HARD.filter((v) => !nativeArgProblem('powershell', v, false))
    expect(passed.length).toBeGreaterThan(10)
    const script = passed.map((v) => `& ${quotePwsh(process.execPath)} ${quotePwsh(dump)} ${quotePwsh(v)} 'END'`).join('\n')
    const lines = pwsh(script).replace(/\r/g, '').split('\n').filter(Boolean)
    expect(lines.map((l) => JSON.parse(l))).toEqual(passed.map((v) => [v, 'END']))
  })
})
