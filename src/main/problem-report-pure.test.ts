import { describe, it, expect } from 'vitest'
import { cleanReport, issueUrlLimit, lastError, reportDetails, reportIssue, type PrivateWords } from './problem-report-pure'
import { formatLogLine } from './updater-log-pure'

const known: PrivateWords = {
  home: 'C:\\Users\\Ana Reis',
  folders: ['D:\\work\\loja nova', '/srv/apps/faturas'],
  names: ['Ana Reis', 'ANA-PC', 'cliente-x', 'db.cliente-x.pt']
}
const clean = (s: string): string => cleanReport(s, known)

describe('cleanReport', () => {
  it.each([
    ['sk-ant-api03-AbCdEf0123456789_xyz', 'key sk-ant-api03-AbCdEf0123456789_xyz here'],
    ['ghp_0123456789abcdefghijABCDEFGHIJ012345', 'ghp_0123456789abcdefghijABCDEFGHIJ012345'],
    ['hunter2', 'git clone https://ana:hunter2@github.com/x.git'],
    ['gitlab', 'GET https://gitlab.empresa.pt/api failed'],
    ['X-Amz', 'https://objects.githubusercontent.com/a.exe?X-Amz-Signature=abc'],
    ['root', 'ssh root@10.0.0.1 refused'],
    ['192.168', 'connect ECONNREFUSED 192.168.1.20:22'],
    ['fe80', 'connect to fe80::1ff:fe23:4567:890a failed'],
    ['2001', 'connect to 2001:db8:0:1:1:1:1:1 failed'],
    ['shhh', 'password=shhh'],
    ['s3cr3t', '{"access_token": "s3cr3t"}'],
    ['eyJhbGciOi', 'Authorization: Bearer eyJhbGciOi.abc'],
    ['MIIEow', '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----'],
    ['0f3a9b', 'id 0f3a9b7c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a'],
    ['Reis', "ENOENT: no such file, open 'C:\\Users\\Ana Reis\\notas.txt'"],
    ['Reis', 'reading C:/Users/Ana Reis/notas.txt'],
    ['Reis', '{"cwd":"c:\\\\users\\\\ana reis\\\\x"}'],
    ['loja', 'spawn in D:\\work\\loja nova\\src failed'],
    ['nova', 'cwd D:\\work\\loja nova'],
    ['faturas', 'cwd /srv/apps/faturas'],
    ['segredo', "open 'E:\\Os meus\\projeto segredo\\a b.txt'"],
    ['segredo', 'open E:\\Os meus\\segredo.txt failed'],
    ['segredo', 'at /home/ana/segredo/x.ts:4:2'],
    ['segredo', 'open \\\\wsl.localhost\\Ubuntu\\home\\ana\\segredo'],
    ['ANA-PC', 'host ana-pc is down'],
    ['cliente', 'db.cliente-x.pt timed out, cliente-x is down']
  ])('takes out %s', (secret, text) => {
    expect(clean(text).toLowerCase()).not.toContain(secret.toLowerCase())
  })

  it('keeps what tells of the error', () => {
    const text = [
      '2026-12-30T10:00:00.000Z [error] [main] uncaught exception: TypeError: x is undefined',
      '        at Foo.updateEverythingThatIsOnTheScreen2 (node:internal/modules/cjs/loader:268:19)',
      '        at async Promise.all (index 0)',
      'exit code: 1, and/or signal SIGTERM; https://github.com/JoaoDiasLeite/argos/releases/latest'
    ].join('\n')
    expect(clean(text)).toBe(text)
  })

  it('keeps the part of a path that is Argos itself, and the line of any other', () => {
    expect(clean('at a (C:\\Users\\Ana Reis\\AppData\\Local\\Programs\\argos\\resources\\app.asar\\out\\main\\index.js:12:3)')).toBe(
      'at a (app.asar/out/main/index.js:12:3)'
    )
    expect(clean('at file:///D:/x/out/renderer/assets/index-a1.js:9:1')).toBe('at out/renderer/assets/index-a1.js:9:1')
    expect(clean('at b (/opt/coisas/x.js:12:3)')).toBe('at b ([path]:12:3)')
  })

  it('leaves everything be when nothing is known', () => {
    expect(cleanReport('all fine', { home: '', folders: [''], names: ['', 'a'] })).toBe('all fine')
  })
})

describe('lastError', () => {
  const at = new Date('2026-12-30T10:00:00Z')
  const now = at.getTime() + 60_000

  it('is the last error with its stack, not the lines after it', () => {
    const log =
      formatLogLine('error', ['old'], at) + formatLogLine('error', ['new\n  at a\n  at b'], at) + formatLogLine('info', ['Checking'], at)
    expect(lastError(log, now)).toBe('2026-12-30T10:00:00.000Z [error] new\n      at a\n      at b')
  })

  it('is nothing for a log without errors, a cut first line or an old error', () => {
    expect(lastError('', now)).toBeNull()
    expect(lastError('[error] half a line\n' + formatLogLine('warn', ['x'], at), now)).toBeNull()
    expect(lastError(formatLogLine('error', ['x'], at), now + 15 * 24 * 3600 * 1000)).toBeNull()
  })
})

describe('reportDetails', () => {
  const facts = { version: '3.22.1', dev: false, os: 'Windows 11 Home (10.0.26300)', arch: 'x64', electron: '45.8.2', clis: [], errors: [] }
  it('lists what is there', () => {
    expect(reportDetails(facts)).toBe('Argos 3.22.1\nWindows 11 Home (10.0.26300), x64, Electron 45.8.2')
    expect(reportDetails({ ...facts, dev: true, clis: [{ name: 'Claude Code', version: '2.1.358' }, { name: 'Codex' }], errors: ['boom'] })).toBe(
      'Argos 3.22.1 (dev build)\nWindows 11 Home (10.0.26300), x64, Electron 45.8.2\nClaude Code 2.1.358, Codex -\n\nboom'
    )
  })
})

describe('reportIssue', () => {
  const body = (url: string): string => new URL(url).searchParams.get('body') ?? ''

  it('holds both when they fit', () => {
    const r = reportIssue('It closes & stops\nwhen I click', 'Argos 1\n```', 2000)
    expect(new URL(r.url).searchParams.get('title')).toBe('It closes & stops')
    expect(body(r.url)).toBe("It closes & stops\nwhen I click\n\n```\nArgos 1\n'''\n```")
    expect(r.copy).toBeNull()
  })

  it('hands over the details when they do not, and everything when the text is long too', () => {
    const long = reportIssue('Não abre', 'linha\n'.repeat(500), 2000)
    expect(long.url.length).toBeLessThanOrEqual(2000)
    expect(body(long.url)).toContain('Não abre')
    expect(body(long.url)).toContain('paste them here')
    expect(long.copy).toMatch(/^```\nlinha/)

    const both = reportIssue('😀é'.repeat(4000), 'x'.repeat(9000), 2000)
    expect(both.url.length).toBeLessThanOrEqual(2000)
    expect(both.copy).toContain('😀é😀é')
    expect(both.copy).toContain('xxx')
  })

  it('does without details, and survives half a character', () => {
    expect(body(reportIssue('a\ud83d', '', 2000).url)).toBe('a')
  })

  it('keeps within what Windows opens', () => {
    expect(issueUrlLimit('win32')).toBeLessThan(2081)
    expect(issueUrlLimit('linux')).toBeGreaterThan(issueUrlLimit('win32'))
  })
})
