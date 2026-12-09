import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { AuthStatus, ModelInfo, ProviderId, Session, UiPrefs, UiPrefsPatch } from '../types'
import { startViewFor, type View } from '../components/NavRail'
import { setEnabledProviders } from '../lib/cli-providers'
import { applyTheme, zoomFor } from '../lib/theme'
import { isUnstarted, provOf, sessionProvider } from '../lib/account-scope'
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
 * mount-time load: saved sessions, auth, accounts, models and config, then the start view
 * and the pane layout, which is why it takes App's session, pane and view setters and the
 * account refreshers.
 */
export function useAppConfig({
  restore,
  setSessions,
  setActiveId,
  setView,
  refreshAccounts,
  refreshProviderAccounts
}: {
  restore: ReturnType<typeof usePanes>['restore']
  setSessions: Dispatch<SetStateAction<Session[]>>
  setActiveId: (sessionId: string) => void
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

  // Mount: load sessions, auth, models, config
  useEffect(() => {
    const init = async () => {
      const [saved, models, config] = await Promise.all([
        window.electronAPI.listSessions(),
        window.electronAPI.getModels(),
        window.electronAPI.getConfig()
      ])
      await refreshAuth()
      await refreshAccounts()
      await refreshProviderAccounts()
      setModels(models)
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
      // No auto-created blank draft: with no saved chats the main area shows the
      // welcome pane until the user explicitly starts one.
      // Restore whatever pane layout was persisted, filtered to sessions that still
      // exist. Unconditionally, even with nothing saved: restoring is also what arms
      // persistence, so skipping it on a first run would leave the layout unsaved for
      // the whole session.
      const restored = restore(saved.map((s) => s.id))
      if (saved.length > 0) {
        setSessions(saved)
        // No panes came back (first run, or a wiped/invalid entry) — fall back to the
        // pre-panes behaviour of just focusing the first saved session.
        if (restored.panes.length === 0) {
          setActiveId(saved[0].id)
        }
      }
    }
    init()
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
