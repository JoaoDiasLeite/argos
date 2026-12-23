import { useSyncExternalStore } from 'react'
import { screenReaderEnabled } from '../../../shared/screen-reader'

// Whether this window's terminals run in screen-reader mode: the preference in Settings
// (config `ui.screenReader`) and the system's own signal that an assistive technology is
// running, decided by screenReaderEnabled. One store per window rather than a provider, as
// in useLabs: the main window and the pop-outs each follow the broadcasts themselves, and a
// terminal needs no wrapper to ask.

let pref: unknown
let signal: boolean | null = null
let current = false
let started = false
const listeners = new Set<() => void>()

function recompute(): void {
  const next = screenReaderEnabled(pref, signal)
  if (next === current) return
  current = next
  for (const l of listeners) l()
}

function start(): void {
  if (started) return
  started = true
  const api = window.electronAPI
  if (!api) return
  api.onUiPrefs((ui) => {
    pref = ui?.screenReader
    recompute()
  })
  api.onAccessibilitySupport((on) => {
    signal = on
    recompute()
  })
  api
    .getConfig()
    .then((config) => {
      pref = config.ui?.screenReader
      recompute()
    })
    .catch(() => undefined)
  api
    .accessibilitySupport()
    .then((on) => {
      // A change heard before the read came back is newer: keep it.
      if (signal === null) signal = on === true
      recompute()
    })
    .catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  start()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** True while terminals should run xterm's screen-reader mode. False until it has been read. */
export function useScreenReaderMode(): boolean {
  return useSyncExternalStore(subscribe, () => current)
}
