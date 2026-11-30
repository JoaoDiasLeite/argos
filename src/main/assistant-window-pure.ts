// The pure parts of Argos's windows outside the main one (assistant-window.ts): where the
// summon window goes on screen, and what a sync has to do with the global shortcut. No
// electron here, so both are tested without a window.

import { normalizeAccelerator } from './assistant-presence-pure'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The summon window's size, in DIPs: a caption of a few lines and the line to ask. */
export const SUMMON_WIDTH = 560
export const SUMMON_HEIGHT = 300

/** How far down the work area the window's top sits, as a fraction of its height: the
 *  same upper third as the quick launcher, so the eye finds it where it found that. */
const SUMMON_TOP = 0.18

/**
 * Where the summon window goes on the display the cursor is on: centred across, in the
 * upper part of the work area (never under the taskbar), and kept wholly inside it when
 * the work area is smaller than the window. Whole pixels, as setBounds wants them.
 */
export function summonBounds(workArea: Rect, width = SUMMON_WIDTH, height = SUMMON_HEIGHT): Rect {
  const w = Math.max(1, Math.min(width, workArea.width))
  const h = Math.max(1, Math.min(height, workArea.height))
  const x = workArea.x + (workArea.width - w) / 2
  const top = workArea.y + workArea.height * SUMMON_TOP
  const y = Math.min(top, workArea.y + workArea.height - h)
  return { x: Math.round(x), y: Math.round(Math.max(workArea.y, y)), width: Math.round(w), height: Math.round(h) }
}

/** What a sync does with the summon shortcut, given the one it holds and the one wanted. */
export type ShortcutStep =
  /** Already holds the key wanted (spelled the same or not): nothing to do. */
  | { kind: 'keep' }
  /** Lets go of what it holds ('' for nothing) and registers `register` ('' for none). */
  | { kind: 'change'; unregister: string; register: string }

/**
 * The step from the accelerator registered now ('' for none) to the one wanted ('' for
 * none). The same key in another spelling ("Control+Alt+K" for "Ctrl+Alt+K") is kept, so a
 * sync that runs on every prefs save never drops and retakes a key it already holds (which
 * another app could grab in between). A wanted key not held, including one that failed to
 * register last time, is tried again.
 */
export function shortcutStep(registered: string, wanted: string, platform: NodeJS.Platform = process.platform): ShortcutStep {
  const have = normalizeAccelerator(registered, platform)
  const want = normalizeAccelerator(wanted, platform)
  if (have && have === want) return { kind: 'keep' }
  if (!have && !want) return { kind: 'keep' }
  return { kind: 'change', unregister: registered, register: wanted.trim() }
}
