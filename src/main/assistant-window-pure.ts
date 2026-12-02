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

// ─── The mini orb (4.6) ──────────────────────────────────────────────────────

export interface Point {
  x: number
  y: number
}

/** The mini orb's window, in DIPs: a square, the orb drawn inside with room for its badge. */
export const ORB_SIZE = 96
/** How far from the work area's edges the orb sits by default (bottom right). */
const ORB_MARGIN = 24
/** A pointer that travels further than this between down and up was a drag, not a click. */
export const ORB_CLICK_SLOP = 4

/** Where the orb goes on a display it has no saved place on: the bottom-right corner. */
export function defaultOrbPosition(workArea: Rect, size = ORB_SIZE): Point {
  return clampOrb(
    { x: workArea.x + workArea.width - size - ORB_MARGIN, y: workArea.y + workArea.height - size - ORB_MARGIN },
    workArea,
    size
  )
}

/** The orb at `pos` moved the least it takes to sit wholly inside the work area (its top-left
 *  corner kept when the area is smaller than the orb). Whole pixels. */
export function clampOrb(pos: Point, workArea: Rect, size = ORB_SIZE): Point {
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, Math.max(lo, hi)))
  return {
    x: Math.round(clamp(pos.x, workArea.x, workArea.x + workArea.width - size)),
    y: Math.round(clamp(pos.y, workArea.y, workArea.y + workArea.height - size))
  }
}

/** Where the orb goes on a display: its saved place there, kept inside the work area (a
 *  taskbar moved, a resolution changed), else the default corner. */
export function orbPosition(saved: Point | undefined, workArea: Rect, size = ORB_SIZE): Point {
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return clampOrb(saved, workArea, size)
  return defaultOrbPosition(workArea, size)
}

/** True when a press and its release were a click: the cursor moved at most the slop. */
export function orbIsClick(down: Point, up: Point, slop = ORB_CLICK_SLOP): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= slop
}

/** userData/assistant/window.json: the orb's place per display (by display id), and the
 *  display it was last left on, so it comes back there. */
export interface OrbPlaces {
  /** The display id the orb was last dropped on; undefined before any drop. */
  display?: number
  positions: Record<string, Point>
}

const MAX_DISPLAYS_KEPT = 16

/** The file as read, field by field: anything not a finite point is dropped, as is anything
 *  that is not the file's shape at all (an empty set of places then). */
export function parseOrbPlaces(raw: unknown): OrbPlaces {
  const out: OrbPlaces = { positions: {} }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  const r = raw as Record<string, unknown>
  const orb = typeof r.orb === 'object' && r.orb !== null && !Array.isArray(r.orb) ? (r.orb as Record<string, unknown>) : null
  if (!orb) return out
  if (typeof orb.display === 'number' && Number.isFinite(orb.display)) out.display = orb.display
  const positions = orb.positions
  if (typeof positions === 'object' && positions !== null && !Array.isArray(positions)) {
    for (const [k, v] of Object.entries(positions as Record<string, unknown>).slice(0, MAX_DISPLAYS_KEPT)) {
      if (!/^-?\d+$/.test(k) || typeof v !== 'object' || v === null) continue
      const p = v as Record<string, unknown>
      if (typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y)) {
        out.positions[k] = { x: Math.round(p.x), y: Math.round(p.y) }
      }
    }
  }
  return out
}

/** The places with the orb dropped at `pos` on `display`: that display remembered as the last. */
export function withOrbPlace(places: OrbPlaces, display: number, pos: Point): OrbPlaces {
  const key = String(display)
  const positions = { ...places.positions, [key]: { x: Math.round(pos.x), y: Math.round(pos.y) } }
  // Past the cap, other displays' places go (numeric keys keep no insertion order to go by).
  for (const k of Object.keys(positions)) {
    if (Object.keys(positions).length <= MAX_DISPLAYS_KEPT) break
    if (k !== key) delete positions[k]
  }
  return { display, positions }
}

/** The display the orb shows on: the one it was last left on, if it is still there, else
 *  the primary one. */
export function orbDisplay<D extends { id: number }>(places: OrbPlaces, displays: readonly D[], primary: D): D {
  return displays.find((d) => d.id === places.display) ?? primary
}
