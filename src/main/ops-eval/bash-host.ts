import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { shellJoin } from '../ops-gate-pure'
import { OPS_REVEAL_ARG } from '../ops-exec-pure'

// A stand-in server for the runbook scripts themselves: the real script file, run by a
// real bash, with the command line the ssh backend would send, in an SSH account's
// environment the test chooses, and a made-up psql that serves fictitious rows. Tests
// only: no server, no network, no real database.

/**
 * A bash that runs the scripts as a server would: Git Bash on Windows (a bare `bash` there
 * may be the WSL launcher), /bin/bash elsewhere. Null when there is none, or when it does
 * not take the made-up psql from the environment: the scripts would then find a real psql,
 * if there is one, and these tests touch no real database.
 */
export function findBash(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env.ProgramW6432, 'C:\\Program Files']
          .filter((d): d is string => !!d)
          .map((d) => path.join(d, 'Git', 'bin', 'bash.exe'))
      : ['/bin/bash', '/usr/bin/bash']
  const bash = candidates.find((p) => fs.existsSync(p))
  if (!bash) return null
  const probe = spawnSync(bash, ['-c', 'type -t psql'], { env: { ...process.env, 'BASH_FUNC_psql%%': FAKE_PSQL }, encoding: 'utf8', timeout: 30_000 })
  return probe.status === 0 && probe.stdout.trim() === 'function' ? bash : null
}

/**
 * The made-up psql, as a bash function the scripts inherit (exported functions reach a
 * child bash, and `command -v psql` finds them whatever PATH the script sets). It answers
 * the connection probe, and for a query prints FAKE_PSQL_ROWS fictitious rows the way
 * psql does: unaligned with NUL between records under -A -0, aligned otherwise, each
 * with its "(N rows)" footer. With FAKE_PSQL_ECHO set it prints the SQL it was sent, and
 * with FAKE_PSQL_PLAN set it prints that text, as an EXPLAIN would print a plan.
 */
const FAKE_PSQL = `() {
  local a unaligned=0 i n=\${FAKE_PSQL_ROWS:-0}
  for a in "$@"; do
    [ "$a" = -c ] && { echo 1; return 0; }
    [ "$a" = -A ] && unaligned=1
  done
  if [ -n "\${FAKE_PSQL_ECHO:-}" ]; then cat; return 0; fi
  if [ -n "\${FAKE_PSQL_PLAN:-}" ]; then cat >/dev/null; printf '%s\\n' "$FAKE_PSQL_PLAN"; return 0; fi
  cat >/dev/null
  if [ "$unaligned" = 1 ]; then
    printf 'id|email'
    for ((i = 1; i <= n; i++)); do printf '\\0%s|client%s@example.invalid' "$i" "$i"; done
    if [ "$n" = 1 ]; then printf '\\0(1 row)\\n'; else printf '\\0(%s rows)\\n' "$n"; fi
  else
    printf ' id | email\\n----+-------\\n'
    for ((i = 1; i <= n; i++)); do printf ' %s | client%s@example.invalid\\n' "$i" "$i"; done
    if [ "$n" = 1 ]; then printf '(1 row)\\n'; else printf '(%s rows)\\n' "$n"; fi
  fi
}`

/** What a client row of the made-up psql looks like, to tell a revealed output from a masked one. */
export const FAKE_CLIENT_VALUE = /client\d+@example\.invalid/

export interface BashHostOptions {
  /** The SSH account's own environment, as its startup files would leave it. */
  accountEnv?: Record<string, string>
  /** The made-up table's row count for each script run in turn; the last one repeats. */
  rows?: number[]
  /** Print the SQL psql receives instead of rows (pg-health.sh). */
  echoSql?: boolean
  /** Print this text instead of rows, as psql prints the plan of an EXPLAIN. */
  plan?: string
}

export interface ScriptRun {
  stdout: string
  stderr: string
  exitCode: number | null
}

export interface BashHost {
  /** Runs the exec argv (scriptExecArgv) with the script at `remotePath` written locally. */
  run(content: Buffer | string, remotePath: string, argv: string[]): ScriptRun
  /** Every reveal token the host was sent, to check none of them was written down. */
  tokens: string[]
  dispose(): void
}

export function createBashHost(bash: string, opts: BashHostOptions = {}): BashHost {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-bash-host-'))
  const tokens: string[] = []
  let runs = 0
  return {
    tokens,
    run(content, remotePath, argv) {
      const local = path.join(dir, `${runs}-${path.posix.basename(remotePath)}`)
      fs.writeFileSync(local, content, { mode: 0o700 })
      const rows = opts.rows?.length ? opts.rows[Math.min(runs, opts.rows.length - 1)] : 0
      runs++
      for (const w of argv) if (w.startsWith(OPS_REVEAL_ARG)) tokens.push(w.slice(OPS_REVEAL_ARG.length))
      const line = shellJoin(argv.map((w) => (w === remotePath ? local.replace(/\\/g, '/') : w)))
      const env: NodeJS.ProcessEnv = { ...process.env }
      delete env.ARGOS_REVEAL
      Object.assign(env, opts.accountEnv, { 'BASH_FUNC_psql%%': FAKE_PSQL, FAKE_PSQL_ROWS: String(rows) })
      if (opts.echoSql) env.FAKE_PSQL_ECHO = '1'
      if (opts.plan !== undefined) env.FAKE_PSQL_PLAN = opts.plan
      // The ssh exec hands this one line to the account's shell, as `bash -c` does here.
      const r = spawnSync(bash, ['-c', line], { env, encoding: 'utf8', timeout: 30_000 })
      return { stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? r.error.message : ''), exitCode: r.status }
    },
    dispose() {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}
