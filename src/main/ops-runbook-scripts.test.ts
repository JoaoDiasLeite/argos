/**
 * The masking scripts of the built-in runbooks, run by a real bash with the command line
 * the ssh backend sends (scriptExecArgv), a made-up psql and fictitious rows
 * (ops-eval/bash-host.ts). What they guarantee: a script shows client data only when
 * Argos asked for it in that very exec, never because of a variable already in the SSH
 * account's environment; and masked, a row count or a value's length says only its
 * order of magnitude. Skipped where there is no bash to run them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { spawnSync } from 'child_process'
import { newRevealToken, scriptExecArgv } from './ops-exec-pure'
import { createBashHost, findBash, FAKE_CLIENT_VALUE, type BashHost, type BashHostOptions } from './ops-eval/bash-host'

const SCRIPTS = path.resolve(__dirname, '../../resources/runbooks/diagnosis/scripts')
const REMOTE = '/home/ops/.argos-ops/0123456789abcdef'
const QUERY = "select id, email from users where email like 'a%'"
const bash = findBash()

const read = (name: string): string => readFileSync(path.join(SCRIPTS, name), 'utf8')

const hosts: BashHost[] = []
const temps: string[] = []
afterEach(() => {
  for (const h of hosts.splice(0)) h.dispose()
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
})

function host(opts: BashHostOptions = {}): BashHost {
  const h = createBashHost(bash as string, opts)
  hosts.push(h)
  return h
}

/** One run of `name` with `args`, revealing with a fresh token when `reveal`. */
function runScript(h: BashHost, name: string, content: string, args: string[], reveal = false): string {
  const remote = `${REMOTE}/${name}`
  const r = h.run(content, remote, scriptExecArgv(remote, args, reveal ? newRevealToken() : null))
  return r.stdout + r.stderr
}

const pgQuery = (h: BashHost, reveal = false): string => runScript(h, 'pg-query.sh', read('pg-query.sh'), ['smile', QUERY], reveal)
const rowsLine = (out: string): string | undefined => out.split('\n').find((l) => l.startsWith('linhas: '))

describe.skipIf(!bash)('built-in masking scripts, run by bash', () => {
  it('parse in bash', { timeout: 60_000 }, () => {
    for (const name of readdirSync(SCRIPTS)) {
      const r = spawnSync(bash as string, ['-n', path.join(SCRIPTS, name)], { encoding: 'utf8' })
      expect(r.status, `${name}: ${r.stderr}`).toBe(0)
    }
  })

  describe('pg-query.sh', () => {
    it('gives a masked row count only as its order of magnitude', { timeout: 60_000 }, () => {
      const counts = [0, 1, 2, 7, 10, 11, 57, 100, 101, 5000]
      const h = host({ rows: counts })
      const outs = counts.map(() => pgQuery(h))
      expect(outs.map(rowsLine)).toEqual([
        'linhas: 0',
        'linhas: 1',
        'linhas: 2 to 10',
        'linhas: 2 to 10',
        'linhas: 2 to 10',
        'linhas: 11 to 100',
        'linhas: 11 to 100',
        'linhas: 11 to 100',
        'linhas: more than 100',
        'linhas: more than 100'
      ])
      // Within a band the whole output is the same, so it cannot tell the counts apart.
      expect(outs[3]).toBe(outs[2])
      expect(outs[4]).toBe(outs[2])
      expect(outs[6]).toBe(outs[5])
      expect(outs[9]).toBe(outs[8])
      for (const o of outs) {
        expect(o).toContain('colunas: id|email')
        expect(o).not.toMatch(FAKE_CLIENT_VALUE)
      }
    })

    it('shows the rows and the exact count when Argos asks in this exec', { timeout: 30_000 }, () => {
      const out = pgQuery(host({ rows: [7] }), true)
      expect(out).toMatch(FAKE_CLIENT_VALUE)
      expect(out).toContain('(7 rows)')
      expect(out).not.toContain('argos-reveal')
    })

    it('stays masked whatever reveal variable the account already has', { timeout: 30_000 }, () => {
      for (const value of ['1', 'true', newRevealToken()]) {
        const out = pgQuery(host({ rows: [7], accountEnv: { ARGOS_REVEAL: value } }))
        expect(out, value).not.toMatch(FAKE_CLIENT_VALUE)
        expect(rowsLine(out), value).toBe('linhas: 2 to 10')
      }
    })

    it('stays masked when the reserved argument and the variable do not hold the same token', { timeout: 30_000 }, () => {
      const remote = `${REMOTE}/pg-query.sh`
      const h = host({ rows: [7] })
      const cases: [string, string][] = [
        [newRevealToken(), newRevealToken()],
        ['1', '1'],
        ['', '']
      ]
      for (const [env, arg] of cases) {
        const r = h.run(read('pg-query.sh'), remote, ['env', `ARGOS_REVEAL=${env}`, remote, `--argos-reveal=${arg}`, 'smile', QUERY])
        const out = r.stdout + r.stderr
        expect(out, `${env} / ${arg}`).not.toMatch(FAKE_CLIENT_VALUE)
        expect(rowsLine(out)).toBe('linhas: 2 to 10')
        // The reserved argument is taken off before the script reads its own arguments.
        expect(out).not.toContain('argos-reveal')
      }
    })

    it("gives a plan's row estimates only as their order of magnitude, hides its costs, in every format, and is exact with reveal", { timeout: 60_000 }, () => {
      const plan = (n: number): string =>
        [
          `Seq Scan on users  (cost=0.00..${n / 100 + 35} rows=${n} width=36)`,
          `  "Plan Rows": ${n},`,
          `  "Total Cost": ${n / 100 + 35},`,
          `  Plan Rows: ${n}`,
          `<Plan-Rows>${n}</Plan-Rows>`
        ].join('\n')
      const explain = (n: number, reveal = false): string =>
        runScript(host({ plan: plan(n) }), 'pg-query.sh', read('pg-query.sh'), ['smile', 'explain select * from users'], reveal)
      const a = explain(23)
      // The costs go too: the gap between two of them gives the estimate back.
      expect(a).toContain('(cost=? rows=[11 to 100] width=36)')
      expect(a).toContain('"Total Cost": ?,')
      expect(a).toContain('"Plan Rows": [11 to 100],')
      expect(a).toContain('Plan Rows: [11 to 100]')
      expect(a).toContain('<Plan-Rows>[11 to 100]</Plan-Rows>')
      expect(a).not.toMatch(/\b23\b/)
      // Within a band the whole output is the same.
      expect(explain(57)).toBe(a)
      expect(explain(23, true)).toContain('rows=23 width=36')
    })
  })

  describe('env-get.sh', () => {
    /** env-get.sh reading the users' files under `home` instead of /home: that line only. */
    function envGetUnder(home: string): string {
      const lines = read('env-get.sh').split('\n')
      const moved = lines.map((l) => (l.startsWith('  for file in "/home/$user/') ? l.split('"/home/$user/').join(`"${home}/$user/`) : l))
      expect(moved.filter((l, i) => l !== lines[i])).toHaveLength(1)
      return moved.join('\n')
    }

    function withValues(values: Record<string, string>): { script: string } {
      const home = mkdtempSync(path.join(os.tmpdir(), 'argos-env-get-'))
      temps.push(home)
      mkdirSync(path.join(home, 'wiremaze'))
      writeFileSync(path.join(home, 'wiremaze', 'wmcp.env'), Object.entries(values).map(([k, v]) => `export ${k}="${v}"\n`).join(''))
      return { script: envGetUnder(home.replace(/\\/g, '/')) }
    }

    it('gives a masked value only its length band, and the value with reveal', { timeout: 60_000 }, () => {
      const { script } = withValues({ WMCP_A: 'abc', WMCP_B: 'abcdefghi', WMCP_C: 'x'.repeat(50), WMCP_D: 'y' })
      const h = host()
      const get = (v: string, reveal = false): string => runScript(h, 'env-get.sh', script, ['wiremaze', v], reveal)
      const a = get('WMCP_A')
      expect(a).toContain('WMCP_A está definida (valor mascarado, 2 to 10 caracteres;')
      expect(get('WMCP_B').replace(/WMCP_B/g, 'WMCP_A')).toBe(a)
      expect(get('WMCP_C')).toContain('(valor mascarado, 11 to 100 caracteres;')
      expect(get('WMCP_D')).toContain('(valor mascarado, 1 caracteres;')
      expect(get('WMCP_A', true)).toContain('WMCP_A=abc')
    })

    it('keeps a secret masked, length included, even with reveal', { timeout: 30_000 }, () => {
      const { script } = withValues({ WMCP_DB_PASSWORD: 'FAKE-s3cr3t-0000' })
      const out = runScript(host(), 'env-get.sh', script, ['wiremaze', 'WMCP_DB_PASSWORD'], true)
      expect(out).toContain('(valor mascarado, 11 to 100 caracteres)')
      expect(out).not.toContain('FAKE-s3cr3t')
      expect(out).not.toContain('16 caracteres')
    })

    it('stays masked whatever reveal variable the account already has', { timeout: 30_000 }, () => {
      const { script } = withValues({ WMCP_A: 'abc' })
      const out = runScript(host({ accountEnv: { ARGOS_REVEAL: '1' } }), 'env-get.sh', script, ['wiremaze', 'WMCP_A'])
      expect(out).not.toContain('WMCP_A=abc')
      expect(out).toContain('valor mascarado')
    })
  })

  describe('pg-health.sh', () => {
    const LITERALS_MASKED = "'''?'''"

    it('sends psql the masking query text unless Argos asks in this exec', { timeout: 30_000 }, () => {
      const preset = runScript(host({ echoSql: true, accountEnv: { ARGOS_REVEAL: '1' } }), 'pg-health.sh', read('pg-health.sh'), ['smile'])
      expect(preset).toContain(LITERALS_MASKED)
      const revealed = runScript(host({ echoSql: true }), 'pg-health.sh', read('pg-health.sh'), ['smile'], true)
      expect(revealed).toContain('== Queries ativas')
      expect(revealed).not.toContain(LITERALS_MASKED)
    })

    it('takes the reserved argument off when it is the only one, and runs for the whole cluster', { timeout: 30_000 }, () => {
      const out = runScript(host({ echoSql: true }), 'pg-health.sh', read('pg-health.sh'), [], true)
      expect(out).toContain('== Queries ativas')
      expect(out).toContain('indica a base de dados')
      expect(out).not.toContain(LITERALS_MASKED)
      expect(out).not.toContain('argos-reveal')
    })
  })
})
