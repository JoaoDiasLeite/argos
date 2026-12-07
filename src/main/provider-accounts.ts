import { app } from 'electron'
import { spawn } from 'child_process'
import { systemExe } from './local-exe'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { loadJsonFileGuarded, writeJsonFileAtomic } from './json-file'
import { isPlainObject } from './json-load-pure'
import { isStrictlyInside } from './path-contain-pure'
import { checkCodexStatus } from './agent-clis'
import { getAgyStatus } from './agy-usage'
import { isProviderEnabled } from './config'
import { openLinuxTerminal } from './linux-desktop'
import { openMacTerminal } from './mac-terminal'
import { shownCommand } from './mac-terminal-pure'
import { agyEnsured, agyLoginBat } from './terminal-ops-pure'
import { agyLineModeForLaunch } from './agy-install'

/**
 * Multi-account support for Codex and Gemini logins — the Codex/Gemini analog of
 * `accounts.ts`'s Claude Code account model, but adapted to each CLI's own
 * isolation mechanism:
 *
 *   - Codex has a first-class `CODEX_HOME` env var (already used for the per-call
 *     MCP-server isolation in providers/codex.ts), so an account is just its own
 *     CODEX_HOME dir holding its own auth.json.
 *   - Gemini has no equivalent config-dir override — every path it touches is
 *     derived from `os.homedir()` + `.gemini`. The only lever is overriding the
 *     *process* home directory itself: on POSIX Node's os.homedir() reads `HOME`
 *     first, on Windows it reads `USERPROFILE` first. Pointing a spawned gemini
 *     process at a fake home makes it create/read its own `.gemini/` there,
 *     including the OAuth login — no credential copying required, the login flow
 *     just writes into the isolated home directly.
 *
 * The "default" account (id 'default') always means "use the machine's real
 * home/login" — configDir null, no env override — matching accounts.ts.
 */

export type AgentProvider = 'codex' | 'gemini'

export interface ProviderAccount {
  id: string
  name: string
  provider: AgentProvider
  /** Isolated CODEX_HOME (codex) / fake HOME (gemini), or null for the machine default. */
  configDir: string | null
  isDefault: boolean
}

export interface ProviderAccountStatus extends ProviderAccount {
  loggedIn: boolean
  /** false: the CLI itself was not found. Only Antigravity reports it. */
  installed?: boolean
  email?: string
  plan?: string
}

interface AccountGroup {
  accounts: ProviderAccount[]
  defaultAccountId: string
}

interface ProviderAccountsState {
  codex: AccountGroup
  gemini: AccountGroup
}

const DEFAULT_ID = 'default'

function accountsFile(): string {
  return path.join(app.getPath('userData'), 'provider-accounts.json')
}

function accountsRoot(provider: AgentProvider): string {
  return path.join(app.getPath('userData'), 'provider-accounts', provider)
}

function freshGroup(provider: AgentProvider): AccountGroup {
  return {
    accounts: [{ id: DEFAULT_ID, name: 'Default', provider, configDir: null, isDefault: true }],
    defaultAccountId: DEFAULT_ID
  }
}

function freshState(): ProviderAccountsState {
  return { codex: freshGroup('codex'), gemini: freshGroup('gemini') }
}

let state: ProviderAccountsState = freshState()

function loadGroup(provider: AgentProvider, loaded: unknown): AccountGroup {
  const raw = (loaded as Partial<AccountGroup>) ?? {}
  let accounts = Array.isArray(raw.accounts) ? raw.accounts : []
  if (!accounts.some((a) => a.id === DEFAULT_ID)) {
    accounts.unshift({ id: DEFAULT_ID, name: 'Default', provider, configDir: null, isDefault: true })
  }
  if (provider === 'gemini') {
    // Antigravity's single machine-wide keyring login can't be isolated per account, so
    // any non-default gemini account on disk is a leftover from a previous build that
    // still let addProviderAccount() create inert entries — drop them on load instead of
    // carrying them forward forever.
    accounts = accounts.filter((a) => a.id === DEFAULT_ID)
  }
  return {
    accounts: accounts.map((a) => ({ ...a, provider, isDefault: a.id === DEFAULT_ID })),
    defaultAccountId:
      raw.defaultAccountId && accounts.some((a) => a.id === raw.defaultAccountId) ? raw.defaultAccountId : DEFAULT_ID
  }
}

/** Set when provider-accounts.json exists but could not be read (transient lock):
 *  persisting would replace it with a fresh state, so persist stays off for the session. */
let providerAccountsUnreadable = false

export function loadProviderAccounts(): void {
  const result = loadJsonFileGuarded<Partial<ProviderAccountsState>>(accountsFile(), isPlainObject)
  providerAccountsUnreadable = result.kind === 'unreadable'
  state = freshState()
  if (result.kind !== 'ok') return
  try {
    state = {
      codex: loadGroup('codex', result.value.codex),
      gemini: loadGroup('gemini', result.value.gemini)
    }
  } catch {
    state = freshState()
  }
}

function persist(): void {
  if (providerAccountsUnreadable) {
    console.warn('[argos] provider-accounts.json was unreadable at startup; not overwriting it')
    return
  }
  try {
    writeJsonFileAtomic(accountsFile(), state)
  } catch {
    // best-effort
  }
}

function group(provider: AgentProvider): AccountGroup {
  return state[provider]
}

// ─── Public API ────────────────────────────────────────────────────────────

export function getProviderAccounts(provider: AgentProvider): ProviderAccount[] {
  return group(provider).accounts
}

/** Config dir to inject (CODEX_HOME for codex; fake HOME for gemini), or null for the
 *  machine default. */
export function providerAccountConfigDir(provider: AgentProvider, accountId?: string): string | null {
  if (!accountId) return null
  return group(provider).accounts.find((a) => a.id === accountId)?.configDir ?? null
}

/** Env vars to merge into a spawned CLI's environment for the given account. Empty
 *  object for the default account (no override). */
export function providerAccountEnv(provider: AgentProvider, accountId?: string): Record<string, string> {
  // Antigravity (Gemini) uses the real home + OS keyring for its single machine-wide
  // login — a stale per-account fake-HOME must never relocate its config.
  if (provider === 'gemini') return {}
  const dir = providerAccountConfigDir(provider, accountId)
  if (!dir) return {}
  return { CODEX_HOME: dir }
}

function genId(): string {
  return 'pacc_' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36)
}

/** Only meaningful for Codex. Gemini's single Antigravity login can't be isolated per
 *  account, so `listProviderAccountStatus` never surfaces extra Gemini accounts and any
 *  created here would be inert — refuse outright rather than silently doing nothing. */
export function addProviderAccount(provider: AgentProvider, name: string): ProviderAccount {
  if (provider === 'gemini') {
    throw new Error('Gemini accounts cannot be created — Antigravity uses a single machine-wide login')
  }
  const id = genId()
  const configDir = path.join(accountsRoot(provider), id)
  fs.mkdirSync(configDir, { recursive: true })
  const account: ProviderAccount = { id, name: name.trim() || 'Account', provider, configDir, isDefault: false }
  group(provider).accounts.push(account)
  persist()
  return account
}

export function renameProviderAccount(provider: AgentProvider, id: string, name: string): void {
  // Gemini has no per-account identity to rename — its one account is always
  // 'default'/'Antigravity'; renaming would only relabel an entry nothing reads.
  if (provider === 'gemini') return
  const account = group(provider).accounts.find((a) => a.id === id)
  if (account) {
    account.name = name.trim() || account.name
    persist()
  }
}

export function removeProviderAccount(provider: AgentProvider, id: string): void {
  // Gemini only ever has the default account (see loadGroup); there is nothing
  // isolated to remove and no other account can exist to pass in as `id`.
  if (provider === 'gemini') return
  if (id === DEFAULT_ID) return
  const g = group(provider)
  const account = g.accounts.find((a) => a.id === id)
  // Only ever delete inside the dir this app creates accounts in (see accounts.ts).
  if (account?.configDir && isStrictlyInside(accountsRoot(provider), account.configDir)) {
    try {
      fs.rmSync(account.configDir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  }
  g.accounts = g.accounts.filter((a) => a.id !== id)
  if (g.defaultAccountId === id) g.defaultAccountId = DEFAULT_ID
  persist()
}

export function setDefaultProviderAccount(provider: AgentProvider, id: string): void {
  // Gemini has exactly one account and it is always the default — nothing to switch.
  if (provider === 'gemini') return
  const g = group(provider)
  if (g.accounts.some((a) => a.id === id)) {
    g.defaultAccountId = id
    persist()
  }
}

/**
 * Launch an interactive login for one account, in its own terminal window, with
 * the account's env override set — mirrors accounts.ts's `loginAccount()`. The
 * user completes the CLI's own login flow (browser OAuth for both); afterwards
 * the account's isolated dir holds its own credentials.
 */
export async function loginProviderAccount(
  provider: AgentProvider,
  id: string
): Promise<{ launched: boolean; command: string }> {
  const account = group(provider).accounts.find((a) => a.id === id)
  const dir = account?.configDir
  // Gemini logs in through Antigravity (Google's latest agentic CLI), launched via its
  // `agy` command, rather than the older `gemini` CLI.
  const bareCommand = provider === 'codex' ? 'codex login' : 'agy'
  // Gemini/Antigravity has exactly one machine-wide login (OS keyring, not a config
  // dir), so it always uses the bare command — never a per-account env override, which
  // would only relocate config while the credentials stayed in the keyring anyway.
  if (provider === 'gemini') {
    // Antigravity may not be on this machine at all: the window installs it first when
    // `agy` is missing (agyEnsured), where a bare `agy` only answered "not recognized".
    // The installer runs only if the user agrees to it (agy-install.ts).
    const mode = await agyLineModeForLaunch()
    return launchLoginTerminal('gemini-default', bareCommand, {}, { bat: agyLoginBat(mode), sh: agyEnsured('unix', bareCommand, mode) })
  }
  if (!account || !dir) {
    return launchLoginTerminal(`${provider}-default`, bareCommand, {})
  }
  fs.mkdirSync(dir, { recursive: true })
  return launchLoginTerminal(`${provider}-${id}`, bareCommand, { CODEX_HOME: dir })
}

/**
 * Open a terminal window running `command` with extra env vars set. Windows batch
 * files are written pure-ASCII and read paths back out of the environment block
 * (which Windows passes as Unicode) rather than interpolating them into the script
 * body — cmd reads .bat files in the legacy OEM codepage, which corrupts
 * non-ASCII paths (e.g. an accented user directory). Same trick as
 * accounts.ts's loginAccount().
 */
async function launchLoginTerminal(
  idForTempFile: string,
  command: string,
  envOverride: Record<string, string>,
  /** What the window runs when it is more than `command`, which stays what the UI shows:
      the whole batch file on Windows, the shell line elsewhere. */
  script?: { bat: string; sh: string }
): Promise<{ launched: boolean; command: string }> {
  if (process.platform === 'darwin') {
    // A `.command` file opened with `open -a Terminal`: scripting Terminal through
    // osascript needs the Automation permission, and its failure went unreported.
    const launched = await openMacTerminal(`${idForTempFile}-login`, script?.sh ?? command, envOverride)
    return { launched, command: shownCommand(command, envOverride) }
  }
  try {
    let child: ReturnType<typeof spawn> | null = null
    if (process.platform === 'win32') {
      // The env override is injected via `env:` below, so cmd.exe (and the batch
      // file it runs) inherits it automatically — no need to `set` it in the
      // script body, which also sidesteps the OEM-codepage path-corruption issue
      // accounts.ts's loginAccount() documents for non-ASCII paths.
      const bat = path.join(os.tmpdir(), `${idForTempFile}-login-${Date.now()}.bat`)
      fs.writeFileSync(bat, script?.bat ?? `@echo off\r\ncall ${command}\r\n`)
      child = spawn(systemExe('cmd.exe'), ['/c', 'start', '', systemExe('cmd.exe'), '/k', bat], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ...envOverride }
      })
    } else {
      const prefix = Object.entries(envOverride)
        .map(([k, v]) => `${k}='${v}' `)
        .join('')
      if (!openLinuxTerminal(`${prefix}${script?.sh ?? command}`)) {
        return { launched: false, command: `${prefix}${command}` }
      }
    }
    child?.on('error', () => {
      /* swallow — caller falls back to showing the command */
    })
    child?.unref()
    const shown = Object.entries(envOverride)
      .map(([k, v]) => `${k}='${v}' `)
      .join('')
    return { launched: true, command: `${shown}${command}` }
  } catch {
    const shown = Object.entries(envOverride)
      .map(([k, v]) => `${k}='${v}' `)
      .join('')
    return { launched: false, command: `${shown}${command}` }
  }
}

/**
 * Status (loggedIn/email/plan) for every account of a provider — one status
 * lookup per account, run in sequence. Best-effort: a lookup failure just
 * leaves that account showing as not logged in, same as the single-account
 * checks in agent-clis.ts.
 */
export async function listProviderAccountStatus(
  provider: AgentProvider
): Promise<{ accounts: ProviderAccountStatus[]; defaultAccountId: string }> {
  if (provider === 'gemini') {
    // Antigravity is a single machine-wide keyring login — present it as one fixed
    // "Antigravity" account regardless of any legacy stored gemini accounts. Whether it
    // is installed and signed in comes from `agy usage` (agy-usage.ts), which starts
    // nothing when Antigravity is switched off in Settings.
    const status = await getAgyStatus()
    return {
      accounts: [
        {
          id: 'default',
          name: 'Antigravity',
          provider: 'gemini',
          configDir: null,
          isDefault: true,
          loggedIn: status.loggedIn,
          installed: status.installed
        }
      ],
      defaultAccountId: 'default'
    }
  }
  const g = group(provider)
  // Switched off in Settings: the accounts are still listed, by name, but none is asked
  // for its login. That lookup starts the CLI once per account, in the background, for a
  // tool the user turned off. The renderer reads the list again when it is turned on.
  if (!isProviderEnabled(provider)) {
    return { accounts: g.accounts.map((account) => ({ ...account, loggedIn: false })), defaultAccountId: g.defaultAccountId }
  }
  // Each account's login status is a live CLI spawn (`codex login status`), ~1s
  // apiece — run them concurrently so N accounts don't load in N seconds.
  const accounts = await Promise.all(
    g.accounts.map(async (account) => {
      const status = await checkCodexStatus(account.configDir ?? undefined)
      return { ...account, loggedIn: status.loggedIn, email: status.email, plan: status.plan }
    })
  )
  return { accounts, defaultAccountId: g.defaultAccountId }
}
