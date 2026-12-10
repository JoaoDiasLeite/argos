import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { seedValue } from '../lib/seed-merge-pure'
import type { CCAccountStatus, PlanUsageReport, ProviderAccountStatus, ProviderId, Session } from '../types'
import { useEnabledProviders } from '../lib/cli-providers'
import { accountSwitched, isUnstarted, type AccountDefaults } from '../lib/account-scope'

/**
 * Every CLI login the app knows, the default account per provider, and their plan usage.
 * The lists offered are only those of the CLIs switched on. A change of default account
 * closes every pane (`resetPanes`); a switch also rebinds the focused unstarted draft
 * (`setSessions`, `activeIdRef`, both App's).
 */
export function useAccounts({
  resetPanes,
  setSessions,
  activeIdRef
}: {
  resetPanes: () => void
  setSessions: Dispatch<SetStateAction<Session[]>>
  activeIdRef: MutableRefObject<string>
}) {
  // Every login, whichever agent CLIs are switched on. What the app offers is the three
  // lists below these: a CLI that is off (Settings → General) offers no accounts, so no
  // picker, sidebar group or start box shows it, while a chat already on it still opens.
  const [allAccounts, setAccounts] = useState<CCAccountStatus[]>([])
  const [defaultAccountId, setDefaultAccountId] = useState('default')
  const [allCodexAccounts, setCodexAccounts] = useState<ProviderAccountStatus[]>([])
  const [codexDefaultAccountId, setCodexDefaultAccountId] = useState('default')
  const [allGeminiAccounts, setGeminiAccounts] = useState<ProviderAccountStatus[]>([])
  const enabledProviders = useEnabledProviders()
  const accounts = useMemo(() => (enabledProviders.claude ? allAccounts : []), [enabledProviders.claude, allAccounts])
  const codexAccounts = useMemo(() => (enabledProviders.codex ? allCodexAccounts : []), [enabledProviders.codex, allCodexAccounts])
  const geminiAccounts = useMemo(() => (enabledProviders.gemini ? allGeminiAccounts : []), [enabledProviders.gemini, allGeminiAccounts])
  const [geminiDefaultAccountId, setGeminiDefaultAccountId] = useState('default')
  // Live plan usage pushed by the main-process watcher — feeds the sidebar badge.
  const [planReport, setPlanReport] = useState<PlanUsageReport | null>(null)
  // Codex plan-usage badge data, keyed by Codex account id — the Codex analog of
  // accountUsage below, but there's no watcher pushing this one (no persistent
  // main-process process to piggyback on), so it's fetched directly.
  const [codexAccountUsage, setCodexAccountUsage] = useState<
    Record<string, { utilization: number; resetsAt?: string; windowMinutes?: number }>
  >({})
  // The same for Antigravity's one account, from `agy usage`.
  const [geminiAccountUsage, setGeminiAccountUsage] = useState<
    Record<string, { utilization: number; resetsAt?: string; windowMinutes?: number }>
  >({})

  // Which providers' default account has actually been read. The ids start out as the
  // placeholder 'default' and are only filled in once the lists arrive, so until then a
  // change is the app finding out where it already was — see the account-switch effect.
  // State, not a ref: a read that returns 'default' itself changes no id, and the effect
  // still has to learn that 'default' is now a real account a later pick moves away from.
  const [defaultsKnown, setDefaultsKnown] = useState({ claude: false, codex: false, gemini: false })
  const markDefaultKnown = useCallback((p: ProviderId) => {
    setDefaultsKnown((prev) => (prev[p] ? prev : { ...prev, [p]: true }))
  }, [])

  const refreshAccounts = useCallback(async () => {
    const list = await window.electronAPI.accountsList()
    markDefaultKnown('claude')
    setAccounts(list.accounts)
    setDefaultAccountId(list.defaultAccountId)
    return list
  }, [markDefaultKnown])

  const refreshProviderAccounts = useCallback(async () => {
    const [codex, gemini] = await Promise.all([
      window.electronAPI.providerAccountsList('codex'),
      window.electronAPI.providerAccountsList('gemini')
    ])
    markDefaultKnown('codex')
    setCodexAccounts(codex.accounts)
    setCodexDefaultAccountId(codex.defaultAccountId)
    markDefaultKnown('gemini')
    setGeminiAccounts(gemini.accounts)
    setGeminiDefaultAccountId(gemini.defaultAccountId)
  }, [markDefaultKnown])

  // Switching account closes every pane and drops the split, landing on the welcome pane.
  // The open chats belong to the account just left: keeping them on screen would leave the
  // sidebar scoped to that account (it follows the active chat) and the next chat opening
  // into a layout arranged for another account's work. Anything else — leaving the chat
  // view and coming back — keeps the panes exactly as they were (see goToView).
  //
  // Watching the default ids rather than hooking each way of switching covers all of them
  // at once: the sidebar picker, the command palette and the accounts dialog all end in
  // these three states. A layout effect, so the frame with the new account and the old
  // panes is never painted. The terminals are not killed; their chats stay in the sidebar
  // of the account they belong to.
  const prevDefaultsRef = useRef<AccountDefaults>({})
  useLayoutEffect(() => {
    const known = defaultsKnown
    const next: AccountDefaults = {
      defaultAccountId: known.claude ? defaultAccountId : undefined,
      codexDefaultAccountId: known.codex ? codexDefaultAccountId : undefined,
      geminiDefaultAccountId: known.gemini ? geminiDefaultAccountId : undefined
    }
    const prev = prevDefaultsRef.current
    prevDefaultsRef.current = next
    if (accountSwitched(prev, next)) resetPanes()
  }, [defaultsKnown, defaultAccountId, codexDefaultAccountId, geminiDefaultAccountId, resetPanes])

  useEffect(() => {
    // Subscribe first, then prime; a report the watcher pushed meanwhile is newer than the
    // read that was already in flight, so it is kept.
    let pushed = false
    const offPlan = window.electronAPI.onPlanUsage((report) => {
      pushed = true
      setPlanReport(report)
    })
    // Prime the badge without waiting for the watcher's first (~30s) tick.
    window.electronAPI.ccPlanUsage(false).then((report) => setPlanReport((cur) => seedValue(cur, report, pushed))).catch(() => {})
    return () => {
      offPlan()
    }
  }, [])

  // Codex has no watcher, so this is the only read: once at launch and again when Codex is
  // switched on. Skipped while it is off, so no `codex app-server` runs for a hidden CLI.
  // Its accounts are read again too when it comes back on: while it was off main listed
  // them without asking each for its login.
  const codexWasOnRef = useRef(enabledProviders.codex)
  useEffect(() => {
    const wasOn = codexWasOnRef.current
    codexWasOnRef.current = enabledProviders.codex
    if (!enabledProviders.codex) return
    window.electronAPI.codexUsage(false).then(setCodexAccountUsage).catch(() => {})
    if (!wasOn) void refreshProviderAccounts().catch(() => {})
  }, [enabledProviders.codex, refreshProviderAccounts])
  // Antigravity likewise: while it was off main listed its account as not signed in
  // without starting `agy` to ask.
  const geminiWasOnRef = useRef(enabledProviders.gemini)
  useEffect(() => {
    const wasOn = geminiWasOnRef.current
    geminiWasOnRef.current = enabledProviders.gemini
    if (!enabledProviders.gemini) return
    window.electronAPI.agyUsage(false).then(setGeminiAccountUsage).catch(() => {})
    if (!wasOn) void refreshProviderAccounts().catch(() => {})
  }, [enabledProviders.gemini, refreshProviderAccounts])

  // Per-account 5h-window usage, keyed by managed account id — the account picker
  // shows each account's own number inside its dropdown row (instead of a single
  // ambient badge on the always-visible account chip).
  const accountUsage = useMemo(() => {
    const map: Record<string, { utilization: number; resetsAt?: string }> = {}
    if (!planReport) return map
    for (const acc of planReport.accounts) {
      const w = acc.windows.find((win) => win.key === 'five_hour')
      if (!w) continue
      const entry = { utilization: w.utilization, resetsAt: w.resetsAt }
      for (const id of acc.accountIds ?? []) map[id] = entry
      if (acc.isDefault) map['default'] = entry
    }
    return map
  }, [planReport])

  // Account selection is app-level: it sets the DEFAULT account used for new chats.
  // Existing sessions keep their own accountId forever (a chat is permanently bound to
  // the account that created it — its Claude Code resume id only exists there). The one
  // exception: an unstarted draft (see isUnstarted) follows the switch. The switch closes
  // its pane (see the account-switch effect), but New chat on the welcome pane reuses that
  // draft (see blankDraft), so it has to start on the account you just picked.
  const switchDefaultAccount = async (accountId: string) => {
    const { accounts: next, defaultAccountId: nextDefault } =
      await window.electronAPI.accountsSetDefault(accountId)
    setAccounts(next)
    setDefaultAccountId(nextDefault)
    const name = next.find((a) => a.id === accountId)?.name
    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeIdRef.current && isUnstarted(s)
          ? { ...s, accountId, accountName: name }
          : s
      )
    )
    // Force a fresh plan-usage read so the sidebar badge reflects the newly
    // selected default account immediately, instead of showing the previous
    // account's number until the watcher's next (~5min) tick.
    window.electronAPI.ccPlanUsage(true).then(setPlanReport).catch(() => {})
  }

  // A Codex or Antigravity account made the default: the non-Claude half of App's
  // switchDefaultProviderAccount, which then moves the default model when the pick
  // crosses a provider.
  const switchProviderDefaultAccount = async (provider: Exclude<ProviderId, 'claude'>, accountId: string) => {
    const { accounts: next, defaultAccountId: nextDefault } =
      await window.electronAPI.providerAccountsSetDefault(provider, accountId)
    if (provider === 'codex') {
      setCodexAccounts(next)
      setCodexDefaultAccountId(nextDefault)
      // Force-refresh past the cache — mirrors ccPlanUsage(true) in switchDefaultAccount
      // above, so the badge reflects the newly-picked account immediately.
      window.electronAPI.codexUsage(true).then(setCodexAccountUsage).catch(() => {})
    } else {
      setGeminiAccounts(next)
      setGeminiDefaultAccountId(nextDefault)
      window.electronAPI.agyUsage(true).then(setGeminiAccountUsage).catch(() => {})
    }
    const name = next.find((a) => a.id === accountId)?.name
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== activeIdRef.current || !isUnstarted(s)) return s
        return provider === 'codex'
          ? { ...s, codexAccountId: accountId, codexAccountName: name }
          : { ...s, geminiAccountId: accountId, geminiAccountName: name }
      })
    )
  }

  return {
    accounts,
    codexAccounts,
    geminiAccounts,
    defaultAccountId,
    codexDefaultAccountId,
    geminiDefaultAccountId,
    accountUsage,
    codexAccountUsage,
    geminiAccountUsage,
    refreshAccounts,
    refreshProviderAccounts,
    switchDefaultAccount,
    switchProviderDefaultAccount
  }
}
