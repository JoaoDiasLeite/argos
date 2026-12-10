import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { AuthStatus, ModelInfo, ProviderId, Session, UiPrefs, UiPrefsPatch } from '../types'
import { startViewFor, type View } from '../components/NavRail'
import { setEnabledProviders } from '../lib/cli-providers'
import { applyTheme, zoomFor } from '../lib/theme'
import { isUnstarted, provOf, sessionProvider } from '../lib/account-scope'
import { mergeSavedSessions, runStartup } from '../lib/startup-pure'
import type { usePanes } from './usePanes'

/** The view the app was on, for "open where I left off" (ui.startView === 'last'). */
export const LAST_VIEW_KEY = 'argos.lastView'

/**
 * The main window's appearance. lib/theme.ts owns everything that is CSS; the two
 * things left here are the two that are main-window-only:
 *
 *  - density, because [data-density] rules target chat and sidebar rows that exist in
 *    no other window, and setting it in the overlay would silently restyle it;
 *  - zoom, because 'app:set-zoom' zooms the main window specifically — calling it from
 *    the overlay or the pill would resize the wrong window.
 */
function applyUi(ui: UiPrefs) {
  const root = document.documentElement
  applyTheme(root, ui)
  root.dataset.density = ui.density
  window.electronAPI.setZoom(zoomFor(ui))
}

/**
 * The app's configuration as the main window holds it: login status, the model list and
 * default model, and the UI prefs (applied to this window as they change). Also the
 * mount-time load: saved sessions, models and config and the start view, then auth and
 * accounts, then the pane layout, which is why it takes App's session, pane and view
 * setters and the account refreshers.
 */
export function useAppConfig({
  restore,
  setSessions,
  isPoppedOut,
  setView,
  refreshAccounts,
  refreshProviderAccounts
}: {
  restore: ReturnType<typeof usePanes>['restore']
  setSessions: Dispatch<SetStateAction<Session[]>>
  isPoppedOut: (sessionId: string) => boolean
  setView: Dispatch<SetStateAction<View>>
  refreshAccounts: () => Promise<unknown>
  refreshProviderAccounts: () => Promise<void>
}) {
  const [auth, setAuth] = useState<AuthStatus | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [defaultModel, setDefaultModel] = useState('claude-sonnet-5-5')
  const [ui, setUi] = useState<UiPrefs | null>(null)

  const refreshAuth = useCallback(async () => {
    const status = await window.electronAPI.authStatus()
    setAuth(status)
    return status
  }, [])

  // Mount: the saved chats, models and config first, then the login and account reads,
  // then the pane layout. The chat list and the theme show as soon as the first three are
  // in (see runStartup): the reads spawn the agent CLIs and can take seconds, and a failed or
  // slow one must not hold them back or leave them half applied. The panes wait for the
  // account reads, as they always did, because a restored pane starts its CLI on the
  // account its chat is bound to, or on that provider's default.
  useEffect(() => {
    void runStartup({
      loadSessions: () => window.electronAPI.listSessions(),
      loadModels: () => window.electronAPI.getModels(),
      loadConfig: () => window.electronAPI.getConfig(),
      applyModels: setModels,
      applyConfig: (config) => {
        setDefaultModel(config.defaultModel)
        setEnabledProviders(config.providers)
        setUi(config.ui)
        applyUi(config.ui)
        // Where the app opens (Settings → General): Home, Chat or where it was last, and
        // never a Home the rail no longer shows. Functional, so a deep link that already
        // moved the view is left alone.
        let last: string | null = null
        try {
          last = localStorage.getItem(LAST_VIEW_KEY)
        } catch {
          // Storage unavailable: open as if nothing was remembered.
        }
        const start = startViewFor(config.ui.startView, config.ui.hiddenNavItems, config.ui.navOrder, last)
        if (start !== 'home') setView((v) => (v === 'home' ? start : v))
      },
      // Merged, not replaced: a chat opened while this was loading stays.
      applySessions: (saved) => setSessions((prev) => mergeSavedSessions(prev, saved)),
      applyLayout: (saved) => {
        // No auto-created blank draft: with no saved chats the main area shows the
        // welcome pane until the user explicitly starts one.
        // Restore whatever pane layout was persisted, filtered to sessions that still
        // exist. Unconditionally, even with nothing saved: restoring is also what arms
        // persistence, so skipping it on a first run would leave the layout unsaved for
        // the whole session. No panes coming back (first run, or a wiped/invalid entry)
        // falls back to the first saved chat, unless it is out in a window of its own.
        const first = saved[0]?.id
        restore(
          saved.map((s) => s.id),
          first && !isPoppedOut(first) ? first : undefined
        )
      },
      accountProbes: [refreshAccounts, refreshProviderAccounts],
      probes: [refreshAuth],
      accountWaitMs: 30_000,
      onError: (step, error) => console.warn(`[startup] ${step} failed:`, error)
    })
  }, [refreshAuth, refreshAccounts, restore])

  // The main process pushes resolved prefs whenever they change — which includes the
  // one change no renderer can see for itself: the OS flipping light/dark while
  // ui.mode is 'system'. Re-applying here is also what keeps this window in step with
  // a save made from a settings screen in any other window.
  useEffect(() => {
    return window.electronAPI.onUiPrefs((next) => {
      setUi(next)
      applyUi(next)
    })
  }, [])

  const handleSetDefaultModel = async (modelId: string) => {
    setDefaultModel(modelId)
    await window.electronAPI.setDefaultModel(modelId)
  }

  // Switching an agent CLI on or off (Settings → General). Main answers with the default
  // model too, which it moves when the CLI going off was the default's own; the model list
  // is read again because it only holds the CLIs that are on.
  const handleSetProviderEnabled = async (id: ProviderId, on: boolean) => {
    const res = await window.electronAPI.setProviderEnabled(id, on)
    setEnabledProviders(res.providers)
    setDefaultModel(res.defaultModel)
    const nextModels = await window.electronAPI.getModels()
    setModels(nextModels)
    // An untouched draft is what New chat reuses (see blankDraft), so one left on the CLI
    // just switched off would start the next chat on it. It moves to the new default.
    const nextProvider = provOf(nextModels, res.defaultModel)
    if (!on && nextProvider !== id) {
      setSessions((prev) =>
        prev.map((s) =>
          isUnstarted(s) && sessionProvider(s) === id ? { ...s, provider: nextProvider, model: res.defaultModel } : s
        )
      )
    }
  }

  const updateUi = async (patch: UiPrefsPatch) => {
    const next = await window.electronAPI.setUiPrefs(patch)
    setUi(next)
    applyUi(next)
  }

  return { auth, refreshAuth, models, defaultModel, ui, handleSetDefaultModel, handleSetProviderEnabled, updateUi }
}
