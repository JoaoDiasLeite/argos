import { useSyncExternalStore } from 'react'
import type { AppConfig, AssistantPrefs } from '../types'

// The experiments behind developer mode, as every component reads them. One store per
// window rather than a provider: the main window, the pop-outs and any other window that
// renders a gated component each hear the broadcasts on their own, and a component needs no
// wrapper to ask. Read once from the config, then followed, so a change in Settings shows or
// hides the gated UI everywhere without a restart.
//
// Three flags, one small store factory: developer mode (config.json `devMode`, the Alpha
// menu's lock), and the two switches inside that menu, the remote experiments (`labs`) and
// the assistant orb (`assistant`). A switch is in effect only while developer mode is on;
// locking it again keeps the switches as they were.

type Api = typeof window.electronAPI

interface FlagStore {
  subscribe: (listener: () => void) => () => void
  /** null until the config has been read (or a broadcast heard). */
  snapshot: () => boolean | null
}

function flagStore(read: (config: AppConfig) => boolean, follow: (api: Api, set: (on: boolean) => void) => void): FlagStore {
  let current: boolean | null = null
  let started = false
  const listeners = new Set<() => void>()
  const set = (next: boolean): void => {
    if (next === current) return
    current = next
    for (const l of listeners) l()
  }
  const start = (): void => {
    if (started) return
    started = true
    const api = window.electronAPI
    if (!api) return
    follow(api, set)
    api
      .getConfig()
      .then((config) => set(read(config)))
      .catch(() => undefined)
  }
  return {
    subscribe: (listener) => {
      start()
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot: () => current
  }
}

const devModeStore = flagStore(
  (config) => config.devMode === true,
  (api, set) => api.onDevMode(set)
)

const labsStore = flagStore(
  (config) => config.labs === true,
  (api, set) => api.onLabs(set)
)

const assistantStore = flagStore(
  (config) => config.assistant === true,
  (api, set) => api.onAssistant(set)
)

/** Developer mode: the version in Settings carries the wrench and opens the Alpha menu. */
export function useDevMode(): boolean {
  return useSyncExternalStore(devModeStore.subscribe, devModeStore.snapshot) === true
}

/** The remote experiments' own switch, whatever developer mode says: what the menu shows. */
export function useLabsSwitch(): boolean {
  return useSyncExternalStore(labsStore.subscribe, labsStore.snapshot) === true
}

/** Whether the remote experiments are on: their switch and developer mode. False until the
 *  config has been read. */
export function useLabs(): boolean {
  const devMode = useSyncExternalStore(devModeStore.subscribe, devModeStore.snapshot)
  const labs = useSyncExternalStore(labsStore.subscribe, labsStore.snapshot)
  return devMode === true && labs === true
}

/** The assistant orb's own switch, whatever developer mode says: what the menu shows. */
export function useAssistantSwitch(): boolean {
  return useSyncExternalStore(assistantStore.subscribe, assistantStore.snapshot) === true
}

/**
 * Whether the assistant orb shows: its own switch on AND developer mode on. null while
 * either is still unread, so a caller that sends the user away when it is off (a deep link
 * landing before the config is read) can wait rather than bounce.
 */
export function useAssistant(): boolean | null {
  const devMode = useSyncExternalStore(devModeStore.subscribe, devModeStore.snapshot)
  const on = useSyncExternalStore(assistantStore.subscribe, assistantStore.snapshot)
  if (devMode === false || on === false) return false
  if (devMode === null || on === null) return null
  return true
}

// Argos's settings (config.json `assistantPrefs`), kept the same way: read once, then
// followed through `config:assistant-prefs`. The object is replaced only on a read or a
// broadcast, so the snapshot stays the same object between them.
let assistantPrefs: AssistantPrefs | null = null
let assistantPrefsStarted = false
const assistantPrefsListeners = new Set<() => void>()

function setAssistantPrefsSnapshot(next: AssistantPrefs | null | undefined): void {
  if (!next || typeof next !== 'object') return
  assistantPrefs = next
  for (const l of assistantPrefsListeners) l()
}

function subscribeAssistantPrefs(listener: () => void): () => void {
  if (!assistantPrefsStarted) {
    assistantPrefsStarted = true
    const api = window.electronAPI
    if (api) {
      api.onAssistantPrefs(setAssistantPrefsSnapshot)
      api
        .getConfig()
        // A broadcast heard before the read came back is newer: keep it.
        .then((config) => {
          if (!assistantPrefs) setAssistantPrefsSnapshot(config.assistantPrefs)
        })
        .catch(() => undefined)
    }
  }
  assistantPrefsListeners.add(listener)
  return () => assistantPrefsListeners.delete(listener)
}

/** Argos's settings, as main last saved them. null until the config has been read. */
export function useAssistantPrefs(): AssistantPrefs | null {
  return useSyncExternalStore(subscribeAssistantPrefs, () => assistantPrefs)
}
