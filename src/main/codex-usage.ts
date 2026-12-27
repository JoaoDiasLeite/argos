import { spawn } from 'child_process'
import { forSpawn, resolveCodex } from './providers/cli-resolve'
import { getDefaultProviderAccountId, getProviderAccounts, type ProviderAccount } from './provider-accounts'
import { isProviderEnabled } from './config'
import { codexBadge, codexReadingFrom, codexTokensFrom, keepLastGood, sumCodexTokens, type CodexTokens } from './codex-usage-pure'
import { getCodexSessionsUsage } from './codex-cost'
import { InFlight } from './usage-pure'
import type { CodexAccountUsage, ToolLimits, ToolUsageReport } from '../shared/ipc-contract'

// Codex plan limits, for the Usage view and the badge — the Codex analog of plan-usage.ts's Claude fetch, but
// sourced from `codex app-server` (JSON-RPC 2.0 over stdio) instead of an HTTP
// endpoint, since Codex has no equivalent unauthenticated-token REST call.
//
// Protocol (ground-truthed against the installed CLI): send `initialize`, then
// the `initialized` notification, then `account/rateLimits/read`; the server
// replies to id 2 with `{ result: { rateLimits: { primary, secondary, planType } } }`.
// Like plan-usage.ts, no failure throws into the caller: it becomes a state the view can
// explain, and an account the badge leaves out. Reading the answer is in codex-usage-pure.ts.

const CACHE_TTL_MS = 5 * 60_000
// Any other state is asked again soon: the user may be installing codex or signing in.
const NEGATIVE_TTL_MS = 10_000
// The app-server should reply in well under this, but it's a fresh process spawn
// per account (not the persistent one interactive chat keeps alive), so give it
// room before giving up and killing it.
const RPC_TIMEOUT_MS = 10_000

const cache = new Map<string, { at: number; limits: ToolLimits }>()
// The view and the badge ask at the same time; one process answers both.
const inflight = new Map<string, Promise<ToolLimits>>()

/**
 * Spawn one `codex app-server`, drive it through initialize → initialized → `method`,
 * and resolve with what `readAnswer` makes of the reply.
 * Never throws — every failure path (spawn error, malformed output, timeout)
 * resolves a state instead, and the child is always killed before returning.
 */
async function askCodex<T>(
  configDir: string | null,
  method: 'account/rateLimits/read' | 'account/usage/read',
  readAnswer: (msg: { result?: unknown; error?: unknown }) => T
): Promise<T | { state: 'not-installed' | 'failed' }> {
  type Answer = T | { state: 'not-installed' | 'failed' }
  try {
    const { command, prefixArgs } = forSpawn(resolveCodex())
    const child = spawn(command, [...prefixArgs, 'app-server'], {
      env: { ...process.env, ...(configDir ? { CODEX_HOME: configDir } : {}) },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true
    })
    return await new Promise<Answer>((resolve) => {
      let settled = false
      let buf = ''

      const finish = (result: Answer): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        // The app-server is long-lived by design — it must never be left running
        // once we have (or give up on) an answer.
        try {
          child.kill()
        } catch {
          /* already gone */
        }
        resolve(result)
      }

      const timer = setTimeout(() => finish({ state: 'failed' }), RPC_TIMEOUT_MS)

      child.on('error', (err: NodeJS.ErrnoException) =>
        finish({ state: err.code === 'ENOENT' ? 'not-installed' : 'failed' })
      )

      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString()
        let nl: number
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          let msg: Record<string, unknown>
          try {
            msg = JSON.parse(line)
          } catch {
            continue // not JSON (or a partial line split oddly) — ignore and keep reading
          }
          if (msg.id !== 2) continue
          finish(readAnswer(msg))
          return
        }
      })

      child.on('exit', () => finish({ state: 'failed' }))

      // A codex that exits before reading (a broken install, one being reinstalled) fails
      // these writes later, as an 'error' on the stream that try/catch never sees. Left
      // unheard it is an uncaught exception, and Electron stops the app on a dialog.
      child.stdin?.on('error', () => {})

      try {
        child.stdin?.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { clientInfo: { name: 'argos', title: 'Argos', version: '0.6.0' } }
          }) + '\n'
        )
        child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
        child.stdin?.write(
          JSON.stringify({ jsonrpc: '2.0', id: 2, method, params: {} }) + '\n'
        )
      } catch {
        finish({ state: 'failed' })
      }
    })
  } catch {
    return { state: 'failed' }
  }
}

async function accountLimits(account: ProviderAccount, force: boolean): Promise<ToolLimits> {
  const held = cache.get(account.id)
  if (!force && held) {
    const ttl = held.limits.state === 'ok' ? CACHE_TTL_MS : NEGATIVE_TTL_MS
    if (Date.now() - held.at < ttl) return held.limits
  }
  const running = inflight.get(account.id)
  if (running) return running
  const run = askCodex(account.configDir, 'account/rateLimits/read', codexReadingFrom)
    .then((reading) => {
      const at = Date.now()
      const ok = reading.state === 'ok'
      const limits = keepLastGood(cache.get(account.id)?.limits, {
        provider: 'codex',
        accountId: account.id,
        accountName: account.name,
        isDefault: false,
        ...(ok && reading.plan ? { plan: reading.plan } : {}),
        state: reading.state,
        readAt: ok ? at : null,
        windows: ok ? reading.windows : []
      })
      cache.set(account.id, { at, limits })
      return limits
    })
    .finally(() => inflight.delete(account.id))
  inflight.set(account.id, run)
  return run
}

/**
 * The limits of every Codex account. Fetches run SEQUENTIALLY — each spawns its own
 * `codex app-server`, so parallel fetches would mean N simultaneous processes for N
 * accounts. Cached per account for CACHE_TTL_MS; pass `force` to bypass the cache.
 */
export async function getCodexLimits(force = false): Promise<ToolLimits[]> {
  // Switched off in Settings: no `codex app-server` in the background. Not cached, so
  // turning Codex back on reads fresh instead of an empty answer.
  if (!isProviderEnabled('codex')) return []
  const out: ToolLimits[] = []
  for (const account of [...getProviderAccounts('codex')]) {
    const limits = await accountLimits(account, force)
    // The name and the default can change while a reading is cached.
    out.push({ ...limits, accountName: account.name, isDefault: account.id === getDefaultProviderAccountId('codex') })
  }
  return out
}

/** The badge, keyed by account id; an account whose reading failed has none. */
export async function getCodexAccountsUsage(force = false): Promise<Record<string, CodexAccountUsage>> {
  const data: Record<string, CodexAccountUsage> = {}
  for (const limits of await getCodexLimits(force)) {
    const usage = codexBadge(limits)
    if (usage) data[limits.accountId] = usage
  }
  return data
}

type CodexTotals = ReturnType<typeof sumCodexTokens>
let totals: { at: number; value: CodexTotals } | null = null
const totalsRead = new InFlight<CodexTotals>()

/** Tokens per day of every account, asked one at a time like the limits, and cached for as long. */
async function getCodexTotals(force: boolean): Promise<CodexTotals> {
  if (!force && totals) {
    const whole = totals.value.state === 'ok' && totals.value.unread === 0
    if (Date.now() - totals.at < (whole ? CACHE_TTL_MS : NEGATIVE_TTL_MS)) return totals.value
  }
  return totalsRead.run(async () => {
    const accounts: CodexTokens[] = []
    for (const a of [...getProviderAccounts('codex')]) accounts.push(await askCodex(a.configDir, 'account/usage/read', codexTokensFrom))
    const value = sumCodexTokens(accounts)
    totals = { at: Date.now(), value }
    return value
  })
}

/** The accounts' totals beside what the sessions on this machine say, one unable to hide the other. */
export async function getCodexHistory(force = false): Promise<ToolUsageReport> {
  const off: CodexTotals = { state: 'failed', days: [], lifetimeTokens: null, unread: 0 }
  const [account, sessions] = await Promise.all([isProviderEnabled('codex') ? getCodexTotals(force) : off, getCodexSessionsUsage()])
  return { provider: 'codex', ...account, entries: sessions.entries, unreadSessions: sessions.unread, readAt: Date.now() }
}
