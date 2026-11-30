import { describe, expect, it } from 'vitest'
import {
  cliBusy,
  cliFailureNotice,
  failureSignature,
  clisFor,
  lastLine,
  parseVersion,
  updateCli,
  updateEnv,
  type CliUpdateResult,
  type RunOutput,
  type Runner,
  type UpdatableCli
} from './cli-updates-pure'

/** A runner answering from a table of command line → output, recording what it was asked. */
function fake(table: Record<string, RunOutput | RunOutput[]>): { run: Runner; asked: string[] } {
  const asked: string[] = []
  const run: Runner = async (line) => {
    asked.push(line)
    const hit = table[line]
    if (!hit) return { ok: false, output: `${line}: command not found` }
    return Array.isArray(hit) ? (hit.length > 1 ? hit.shift()! : hit[0]) : hit
  }
  return { run, asked }
}

const ok = (output = ''): RunOutput => ({ ok: true, output })
const fail = (output = ''): RunOutput => ({ ok: false, output })

describe('parseVersion', () => {
  it('reads the version out of what each CLI prints', () => {
    expect(parseVersion('2.1.4 (Claude Code)')).toBe('2.1.4')
    expect(parseVersion('codex-cli 0.51.0-beta.2\n')).toBe('0.51.0-beta.2')
    expect(parseVersion('not found')).toBeUndefined()
  })

  it('reads past what a shell prints while starting', () => {
    expect(parseVersion('Now using node v20.11.1 (npm v10.2.4)\n2.1.4 (Claude Code)\n')).toBe('2.1.4')
  })
})

describe('lastLine', () => {
  it('gives the last line that says something', () => {
    expect(lastLine('npm error code EACCES\nnpm error permission denied\n\n')).toBe('npm error permission denied')
    expect(lastLine('  \n')).toBeUndefined()
  })
})

describe('updateCli', () => {
  it('reports a CLI that is not installed and runs nothing else', async () => {
    const { run, asked } = fake({})
    expect(await updateCli(run, 'local', 'claude')).toEqual({ env: 'local', cli: 'claude', status: 'missing' })
    expect(asked).toEqual(['claude --version'])
  })

  it('lets Claude Code update itself', async () => {
    const { run, asked } = fake({ 'claude --version': [ok('2.1.0 (Claude Code)'), ok('2.1.4 (Claude Code)')], 'claude update': ok() })
    expect(await updateCli(run, 'Ubuntu', 'claude')).toEqual({
      env: 'Ubuntu',
      cli: 'claude',
      status: 'updated',
      from: '2.1.0',
      to: '2.1.4'
    })
    expect(asked).toEqual(['claude --version', 'claude update', 'claude --version'])
  })

  it('says current when the version did not move', async () => {
    const { run } = fake({ 'claude --version': ok('2.1.4'), 'claude update': ok() })
    expect((await updateCli(run, 'local', 'claude')).status).toBe('current')
  })

  it('lets Codex update itself, whichever way it was installed', async () => {
    const { run, asked } = fake({
      'codex --version': [ok('codex-cli 0.163.0'), ok('codex-cli 0.172.0')],
      'codex update': ok()
    })
    expect(await updateCli(run, 'local', 'codex')).toEqual({
      env: 'local',
      cli: 'codex',
      status: 'updated',
      from: '0.163.0',
      to: '0.172.0'
    })
    expect(asked).toEqual(['codex --version', 'codex update', 'codex --version'])
  })

  it('reports Codex failing to update itself when npm did not install it either', async () => {
    const { run, asked } = fake({
      'codex --version': ok('codex-cli 0.163.0'),
      'codex update': fail('Error: could not replace codex.exe'),
      'npm ls -g --depth=0 @openai/codex': fail()
    })
    expect(await updateCli(run, 'local', 'codex')).toEqual({
      env: 'local',
      cli: 'codex',
      status: 'failed',
      from: '0.163.0',
      detail: 'Error: could not replace codex.exe'
    })
    expect(asked).not.toContain('npm install -g @openai/codex@latest')
  })

  // An older Codex has no `codex update`: the fake runner answers it with "command not found".
  it('reinstalls an older Codex with npm when npm installed it', async () => {
    const { run, asked } = fake({
      'codex --version': [ok('codex-cli 0.50.0'), ok('codex-cli 0.51.0')],
      'npm ls -g --depth=0 @openai/codex': ok(),
      'npm view @openai/codex version': ok('0.51.0'),
      'npm install -g @openai/codex@latest': ok()
    })
    expect(await updateCli(run, 'local', 'codex')).toMatchObject({ status: 'updated', from: '0.50.0', to: '0.51.0' })
    expect(asked).toContain('npm install -g @openai/codex@latest')
  })

  it('does not reinstall an older Codex that is already the newest on npm', async () => {
    const { run, asked } = fake({
      'codex --version': ok('codex-cli 0.51.0'),
      'npm ls -g --depth=0 @openai/codex': ok(),
      'npm view @openai/codex version': ok('0.51.0')
    })
    expect(await updateCli(run, 'local', 'codex')).toEqual({ env: 'local', cli: 'codex', status: 'current', from: '0.51.0', to: '0.51.0' })
    expect(asked).not.toContain('npm install -g @openai/codex@latest')
  })

  it('leaves a CLI alone that npm did not install', async () => {
    const { run, asked } = fake({ 'gemini --version': ok('0.51.0'), 'npm ls -g --depth=0 @google/gemini-cli': fail() })
    expect(await updateCli(run, 'local', 'gemini')).toEqual({ env: 'local', cli: 'gemini', status: 'skipped', from: '0.51.0' })
    expect(asked).not.toContain('npm install -g @google/gemini-cli@latest')
  })

  it('reports a failed update with the last line it printed', async () => {
    const { run } = fake({
      'codex --version': ok('0.50.0'),
      'npm ls -g --depth=0 @openai/codex': ok(),
      'npm install -g @openai/codex@latest': fail('npm error code EACCES\nnpm error permission denied')
    })
    expect(await updateCli(run, 'Ubuntu', 'codex')).toEqual({
      env: 'Ubuntu',
      cli: 'codex',
      status: 'failed',
      from: '0.50.0',
      detail: 'npm error permission denied'
    })
  })
})

describe('agy', () => {
  it('is updated with its own command, next to the Gemini CLI', async () => {
    expect(clisFor(['claude', 'gemini'])).toEqual(['claude', 'agy', 'gemini'])
    const { run } = fake({ 'agy --version': [ok('1.4.4'), ok('1.4.11')], 'agy update': ok() })
    expect(await updateCli(run, 'local', 'agy')).toMatchObject({ status: 'updated', from: '1.4.4', to: '1.4.11' })
  })

  it('is not a failure while its own updater is already running', async () => {
    const { run } = fake({ 'agy --version': ok('1.1.11'), 'agy update': fail('Error: update already in progress') })
    expect(await updateCli(run, 'local', 'agy')).toEqual({ env: 'local', cli: 'agy', status: 'current', from: '1.1.11', to: '1.1.11' })
  })
})

describe('updateEnv', () => {
  it('goes through the CLIs in order and survives a runner that throws', async () => {
    const run: Runner = async (line) => {
      if (line.startsWith('codex')) throw new Error('spawn failed')
      return line === 'claude --version' ? ok('2.1.4') : ok()
    }
    expect(await updateEnv(run, 'local', ['claude', 'codex'])).toEqual([
      { env: 'local', cli: 'claude', status: 'current', from: '2.1.4', to: '2.1.4' },
      { env: 'local', cli: 'codex', status: 'failed', detail: 'spawn failed' }
    ])
  })

  it('leaves a busy CLI untouched and still updates the rest', async () => {
    const { run, asked } = fake({ 'claude --version': ok('2.1.4'), 'claude update': ok() })
    expect(await updateEnv(run, 'local', ['claude', 'codex'], (cli) => cli === 'codex')).toEqual([
      { env: 'local', cli: 'claude', status: 'current', from: '2.1.4', to: '2.1.4' },
      { env: 'local', cli: 'codex', status: 'busy' }
    ])
    expect(asked.some((l) => l.startsWith('codex') || l.includes('@openai/codex'))).toBe(false)
  })

  it('asks whether a CLI is busy right before it, not once up front', async () => {
    const asks: string[] = []
    let codexOpened = false
    const run: Runner = async (line) => {
      // A terminal starts Codex while Claude Code is being updated.
      if (line === 'claude update') codexOpened = true
      return line === 'claude --version' ? ok('2.1.4') : ok()
    }
    const results = await updateEnv(run, 'local', ['claude', 'codex'], (cli) => {
      asks.push(cli)
      return cli === 'codex' && codexOpened
    })
    expect(asks).toEqual(['claude', 'codex'])
    expect(results.map((r) => r.status)).toEqual(['current', 'busy'])
  })
})

describe('cliBusy', () => {
  it('holds back a provider only in the environment its terminal runs in', () => {
    const live = [{ env: 'Ubuntu', provider: 'codex' as const }]
    expect(cliBusy(live, 'Ubuntu', 'codex')).toBe(true)
    expect(cliBusy(live, 'ubuntu', 'codex')).toBe(true)
    expect(cliBusy(live, 'local', 'codex')).toBe(false)
    expect(cliBusy(live, 'Debian', 'codex')).toBe(false)
    expect(cliBusy(live, 'Ubuntu', 'gemini')).toBe(false)
    expect(cliBusy([], 'local', 'codex')).toBe(false)
  })

  it('never holds back Claude Code, which updates while it runs', () => {
    expect(cliBusy([{ env: 'local', provider: 'claude' }], 'local', 'claude')).toBe(false)
  })

  it('holds back Codex even though it updates itself: its binary is replaced', () => {
    expect(cliBusy([{ env: 'local', provider: 'codex' }], 'local', 'codex')).toBe(true)
  })

  it('counts an Antigravity terminal for the Gemini CLI, which npm reinstalls', () => {
    const live = [{ env: 'local', provider: 'gemini' as const }]
    expect(cliBusy(live, 'local', 'agy')).toBe(false)
    expect(cliBusy(live, 'local', 'gemini')).toBe(true)
    expect(cliBusy(live, 'local', 'claude')).toBe(false)
  })
})

describe('failureSignature', () => {
  it('is the same for the same failures and empty when there are none', () => {
    const a: CliUpdateResult[] = [
      { env: 'Ubuntu', cli: 'codex', status: 'failed' },
      { env: 'local', cli: 'claude', status: 'current' },
      { env: 'local', cli: 'gemini', status: 'failed' }
    ]
    expect(failureSignature(a)).toBe('Ubuntu:codex,local:gemini')
    expect(failureSignature([...a].reverse())).toBe(failureSignature(a))
    expect(failureSignature([a[1]])).toBe('')
  })
})

describe('cliFailureNotice', () => {
  const r = (env: string, cli: UpdatableCli, status: CliUpdateResult['status']): CliUpdateResult => ({ env, cli, status })

  it('says nothing when nothing failed', () => {
    expect(cliFailureNotice([])).toBeNull()
    expect(
      cliFailureNotice([r('local', 'claude', 'updated'), r('local', 'codex', 'current'), r('Ubuntu', 'agy', 'missing'), r('local', 'gemini', 'skipped')])
    ).toBeNull()
  })

  it('names the tool and the distro for one failure', () => {
    expect(cliFailureNotice([r('local', 'claude', 'current'), r('Ubuntu', 'codex', 'failed')])).toEqual({
      key: 'cliUpdates.failed.single',
      params: { cli: 'Codex', env: 'Ubuntu' }
    })
  })

  it('reads the local machine as its own phrase', () => {
    expect(cliFailureNotice([r('local', 'agy', 'failed')])).toEqual({ key: 'cliUpdates.failed.singleLocal', params: { cli: 'Antigravity' } })
    expect(cliFailureNotice([r('local', 'gemini', 'failed')])?.params).toEqual({ cli: 'Gemini CLI' })
  })

  it('counts several failures, whichever environments they are in', () => {
    expect(cliFailureNotice([r('local', 'claude', 'failed'), r('Ubuntu', 'claude', 'failed'), r('local', 'codex', 'updated')])).toEqual({
      key: 'cliUpdates.failed.many',
      params: { count: 2 }
    })
  })
})
