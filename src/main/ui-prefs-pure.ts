// The appearance model, and the pure rules that keep it coherent.
//
// This lives apart from config.ts for one reason: config.ts imports `electron`, so a
// test cannot load it in node. Migration and resolution are exactly the parts that
// must not be trusted to review-by-eye — a config written by an older build has to
// keep rendering identically, and `theme`/`palette` have to stay truthful for the
// four windows and the thirty CSS blocks that read them. So they live here, pure,
// with `ui-prefs-pure.test.ts` next to them, and config.ts is left holding only the
// file I/O.

import { isCurrency, type Currency } from '../shared/currency'
import { isLanguage, type Language } from '../shared/i18n'
import { isScreenReaderMode, type ScreenReaderMode } from '../shared/screen-reader'
import {
  isDefaultNavOrder,
  isStartView,
  orderNavItems,
  sanitizeHiddenNavItems,
  type NavItemId,
  type StartView
} from '../shared/nav-items'

/** Normalise the three navigation prefs in place: known values stay, the rest go absent. */
function cleanNavPrefs(ui: UiPrefs): void {
  if ('hiddenNavItems' in ui) {
    const hidden = sanitizeHiddenNavItems(ui.hiddenNavItems)
    if (hidden.length) ui.hiddenNavItems = hidden
    else delete ui.hiddenNavItems
  }
  if ('navOrder' in ui) {
    const order = orderNavItems(ui.navOrder)
    if (isDefaultNavOrder(order)) delete ui.navOrder
    else ui.navOrder = order
  }
  if ('startView' in ui && (!isStartView(ui.startView) || ui.startView === 'home')) delete ui.startView
}

/** Dollars are the default and stay absent; a value no build wrote is dropped. */
function cleanCurrencyPref(ui: UiPrefs): void {
  if ('currency' in ui && ui.currency !== 'eur') delete ui.currency
}

/** Automatic is the default and stays absent; a value no build wrote is dropped. */
function cleanScreenReaderPref(ui: UiPrefs): void {
  if ('screenReader' in ui && (!isScreenReaderMode(ui.screenReader) || ui.screenReader === 'auto')) delete ui.screenReader
}

/** One side of the appearance model: everything that can differ between light and dark. */
export interface ThemeSettings {
  /** Palette id (see global.css [data-palette]). */
  palette: string
  /** `#rrggbb` override of the palette's own --accent. Absent = use the palette's. */
  accent?: string
  /** `#rrggbb` override of --bg-0; the rest of the surface ramp is derived from it. */
  background?: string
  /** `#rrggbb` override of --text-0; --text-1/--text-2 are derived from it. */
  foreground?: string
  /**
   * 0–100, where 50 means "the palette's own separation between surfaces". Below 50
   * flattens the ramp, above 50 spreads it. Absent is not the same as 50 only in
   * that absent writes nothing at all — see theme.ts.
   */
  contrast?: number
  /** Semi-transparent, blurred sidebar. In-app translucency, not Windows acrylic. */
  translucentSidebar?: boolean
}

export interface UiPrefs {
  /**
   * RESOLVED light/dark. Do not "clean this up" as redundant with `mode`: `mode` can
   * be 'system', and this is the answer after asking the OS. Every consumer in the app
   * reads this — the four renderer windows, and `[data-theme='light']` in global.css —
   * so `setUiPrefs` recomputes and persists it on every write. It is a cache with one
   * writer, which is why it is safe to depend on and unsafe to hand-edit.
   */
  theme: 'dark' | 'light'
  /**
   * RESOLVED palette id: whichever of `light.palette` / `dark.palette` the resolved
   * `theme` selects. Same contract as `theme` above — computed, persisted, read
   * everywhere, never the source of truth.
   */
  palette: string
  density: 'comfortable' | 'compact'
  /**
   * Legacy three-step UI scale. Superseded by `uiFontSize`, and still honoured when
   * that is absent, because that is what every config written before this system says.
   */
  fontSize: 'sm' | 'md' | 'lg'
  onboarded: boolean
  /** Planner · Week is offered (the Week | Sprint toggle). Off by default: Planner opens
   *  on the sprint board, and the weekly planner is an opt-in from Settings → General. */
  showWeekPlanner: boolean

  /** The source of truth for light vs dark. Absent in configs older than this system. */
  mode?: 'system' | 'light' | 'dark'
  light?: ThemeSettings
  dark?: ThemeSettings
  /**
   * Family ids from lib/fonts.ts, or undefined/'system' for the platform default.
   * `content` additionally accepts 'inherit', meaning "same as the UI font".
   */
  fonts?: { ui?: string; content?: string; code?: string }
  /** UI scale in px, 11–20. Absent falls back to `fontSize`. */
  uiFontSize?: number
  /** Code/monospace size in px, 10–18. */
  codeFontSize?: number
  /** UI language. Absent means English, which is what every older config says. */
  language?: Language
  /** What costs are shown in. Absent means dollars, which is what they are kept in. */
  currency?: Currency
  /** Nav rail entries the user switched off (Settings → General). Absent or empty means
   *  every entry shows. The views stay reachable from the command palette and deep links. */
  hiddenNavItems?: NavItemId[]
  /** The rail's order, every entry named. Absent means the default order. */
  navOrder?: NavItemId[]
  /** Where the app opens. Absent means Home. */
  startView?: StartView
  /** Terminal screen-reader mode: 'on', 'off', or absent for Automatic (follow the system). */
  screenReader?: ScreenReaderMode
}

/**
 * What a caller may send to `setUiPrefs`.
 *
 * Not `Partial<UiPrefs>`: `light`/`dark` are patched a level deeper than that, and
 * `ThemeSettings.palette` is required, so `{ dark: { accent: '#fff' } }` — the single
 * most ordinary thing a settings screen does — would not typecheck against it.
 */
export type UiPrefsPatch = Partial<Omit<UiPrefs, 'light' | 'dark'>> & {
  light?: ThemeSettingsPatch
  dark?: ThemeSettingsPatch
}

/**
 * One side of a patch, where `null` means "clear this override, go back to the
 * palette's own value".
 *
 * `null` rather than `undefined`, and this is not pedantry: a patch crosses an IPC
 * boundary, and "clear" must not be expressed as a key whose value is absent — the
 * receiving end can only tell it apart from "leave alone" by `'contrast' in patch`,
 * which is a property of the serializer rather than of the protocol. `null` survives
 * as a value, so the intent is carried rather than inferred. Empty string still works
 * for the colour fields, which is what an unset <input type="color"> yields.
 */
export type ThemeSettingsPatch = {
  palette?: string
  accent?: string | null
  background?: string | null
  foreground?: string | null
  contrast?: number | null
  translucentSidebar?: boolean | null
}

export const UI_FONT_SIZE_MIN = 11
export const UI_FONT_SIZE_MAX = 20
/** The px size that means zoom 1.0 — the size this UI was drawn at. */
export const UI_FONT_SIZE_DEFAULT = 14

export const CODE_FONT_SIZE_MIN = 10
export const CODE_FONT_SIZE_MAX = 18
/**
 * `#rgb` / `#rrggbb`, and nothing else.
 *
 * The narrowness is the point: these strings are written straight into CSS custom
 * properties, and lib/color.ts has to be able to parse every one of them back out to
 * derive a ramp from it. `red`, `rgb(1 2 3)` and `#abcd` would all pass a laxer check
 * and then fail to derive, leaving half a theme applied.
 */
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value)
}

function clampInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.round(Math.max(min, Math.min(max, value)))
}

// ─── What a patch, or the file, may hold ─────────────────────────────────────

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** null and undefined clear an optional setting, as the settings screen sends them. */
const isClear = (v: unknown): v is null | undefined => v === undefined || v === null
const oneOf =
  (...values: string[]) =>
  (v: unknown): boolean =>
    typeof v === 'string' && values.includes(v)
const isPaletteId = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.length <= 64
const isFiniteNumber = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v)
const clearOr =
  (check: (v: unknown) => boolean) =>
  (v: unknown): boolean =>
    isClear(v) || check(v)

/**
 * Each top-level key of a patch and the values it may carry. Kept as a record of every key
 * of UiPrefs, so a new setting does not typecheck until it says what it accepts here. The
 * lists only check the type: clamping and cleaning the contents stay in applyUiPatch.
 */
const PATCH_FIELDS: Record<keyof UiPrefs, (v: unknown) => boolean> = {
  theme: oneOf('dark', 'light'),
  palette: isPaletteId,
  density: oneOf('comfortable', 'compact'),
  fontSize: oneOf('sm', 'md', 'lg'),
  onboarded: (v) => typeof v === 'boolean',
  showWeekPlanner: (v) => typeof v === 'boolean',
  mode: oneOf('system', 'light', 'dark'),
  // Merged a level deeper, by cleanSidePatch.
  light: isPlainObject,
  dark: isPlainObject,
  fonts: clearOr(isPlainObject),
  uiFontSize: clearOr(isFiniteNumber),
  codeFontSize: clearOr(isFiniteNumber),
  language: clearOr(isLanguage),
  currency: clearOr(isCurrency),
  hiddenNavItems: clearOr(Array.isArray),
  navOrder: clearOr(Array.isArray),
  startView: clearOr(isStartView),
  screenReader: clearOr(isScreenReaderMode)
}

/** One side of a patch, keeping only the keys it knows with a value of the right type. */
function cleanSidePatch(side: Record<string, unknown>): ThemeSettingsPatch {
  const out: Record<string, unknown> = {}
  if (isPaletteId(side.palette)) out.palette = side.palette
  for (const key of ['accent', 'background', 'foreground'] as const) {
    if (key in side && (isClear(side[key]) || side[key] === '' || isHexColor(side[key]))) out[key] = side[key]
  }
  if ('contrast' in side && clearOr(isFiniteNumber)(side.contrast)) out.contrast = side.contrast
  if ('translucentSidebar' in side && clearOr((v) => typeof v === 'boolean')(side.translucentSidebar)) {
    out.translucentSidebar = side.translucentSidebar
  }
  return out as ThemeSettingsPatch
}

/**
 * What a window sent to `config:set-ui`, cut to the keys this build knows, each with a value
 * of the type it takes. Anything else is dropped key by key: an unknown key, a wrong type,
 * a patch that is not an object at all. A dropped key leaves the saved value as it was.
 */
export function cleanUiPatch(raw: unknown): UiPrefsPatch {
  if (!isPlainObject(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, valid] of Object.entries(PATCH_FIELDS)) {
    if (!(key in raw) || !valid(raw[key])) continue
    const value = raw[key]
    if (key === 'light' || key === 'dark') out[key] = cleanSidePatch(value as Record<string, unknown>)
    else if (key === 'fonts' && isPlainObject(value)) {
      const fonts: Record<string, unknown> = {}
      for (const slot of ['ui', 'content', 'code'] as const) {
        if (slot in value && (isClear(value[slot]) || typeof value[slot] === 'string')) fonts[slot] = value[slot]
      }
      out.fonts = fonts
    } else out[key] = value
  }
  return out as UiPrefsPatch
}

/**
 * The `ui` section of config.json, as it is read at startup: only the keys this build knows,
 * each of the right type (a wrong one is left out, so the default stands in), numbers
 * clamped, a side without a palette of its own given the top-level one. A file written by an
 * older or a broken build loads; what was left out is carried (config-carry-pure.ts).
 */
export function cleanStoredUi(raw: unknown): Partial<UiPrefs> {
  const clean = cleanUiPatch(raw) as Record<string, unknown>
  for (const [key, value] of Object.entries(clean)) if (isClear(value)) delete clean[key]
  for (const side of ['light', 'dark'] as const) {
    const s = clean[side] as Record<string, unknown> | undefined
    if (!s) continue
    for (const [key, value] of Object.entries(s)) if (isClear(value) || value === '') delete s[key]
    if (typeof s.contrast === 'number') s.contrast = clampInt(s.contrast, 0, 100)
    if (typeof s.accent === 'string') s.accent = s.accent.toLowerCase()
    if (typeof s.background === 'string') s.background = s.background.toLowerCase()
    if (typeof s.foreground === 'string') s.foreground = s.foreground.toLowerCase()
    if (s.palette === undefined) {
      if (typeof clean.palette === 'string') s.palette = clean.palette
      else delete clean[side]
    }
  }
  if (isPlainObject(clean.fonts)) {
    const fonts = clean.fonts
    for (const key of Object.keys(fonts)) {
      const value = fonts[key]
      if (typeof value !== 'string' || !value.trim()) delete fonts[key]
      else fonts[key] = value.trim().slice(0, 64)
    }
    if (!Object.keys(fonts).length) delete clean.fonts
  }
  if (typeof clean.uiFontSize === 'number') clean.uiFontSize = clampInt(clean.uiFontSize, UI_FONT_SIZE_MIN, UI_FONT_SIZE_MAX)
  if (typeof clean.codeFontSize === 'number') clean.codeFontSize = clampInt(clean.codeFontSize, CODE_FONT_SIZE_MIN, CODE_FONT_SIZE_MAX)
  return clean as Partial<UiPrefs>
}

/**
 * Bring a config written before this system up to the current model, without changing
 * what the user sees.
 *
 * The old model was a single `theme` plus a single `palette`. Read as the new model
 * that is "mode = whatever theme was, and both sides use the palette they already
 * had" — so the first thing the user does in the new settings screen (flip to light,
 * say) finds their palette already there instead of the default.
 */
export function migrateUiPrefs(ui: UiPrefs): UiPrefs {
  const next: UiPrefs = { ...ui }
  // Chat or terminal (`workMode`, and before it `defaultChatView`) stopped being a choice
  // in 2.0.0: every chat is a terminal. A stored value means nothing now, so it goes.
  const stale = next as UiPrefs & { workMode?: unknown; defaultChatView?: unknown }
  delete stale.workMode
  delete stale.defaultChatView
  if (next.mode !== 'system' && next.mode !== 'light' && next.mode !== 'dark') {
    next.mode = next.theme === 'light' ? 'light' : 'dark'
  }
  // Absent before 2.0.0, when the weekly planner became opt-in.
  if (typeof next.showWeekPlanner !== 'boolean') next.showWeekPlanner = false
  // Absent stays absent (= English); only a value no build ever wrote is dropped.
  if ('language' in next && !isLanguage(next.language)) delete next.language
  cleanNavPrefs(next)
  cleanScreenReaderPref(next)
  cleanCurrencyPref(next)
  if (!next.light) next.light = { palette: ui.palette }
  if (!next.dark) next.dark = { palette: ui.palette }
  return next
}

/**
 * Merge one side of the model. Absent keys in the patch are left alone; a key set to
 * `undefined` or `''` clears the override, which is how the settings screen offers a
 * "back to the palette's own colour" button. An unparseable colour is dropped on the
 * floor rather than stored — see isHexColor.
 */
function mergeSide(current: ThemeSettings | undefined, patch: ThemeSettingsPatch | undefined, fallbackPalette: string): ThemeSettings {
  const base: ThemeSettings = { ...(current ?? { palette: fallbackPalette }) }
  if (!patch) return base
  if (typeof patch.palette === 'string' && patch.palette) base.palette = patch.palette

  for (const key of ['accent', 'background', 'foreground'] as const) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === undefined || value === null || value === '') delete base[key]
    else if (isHexColor(value)) base[key] = value.toLowerCase()
    // else: malformed, keep what was there
  }

  if ('contrast' in patch) {
    const c = clampInt(patch.contrast, 0, 100)
    if (c === undefined) delete base.contrast
    else base.contrast = c
  }
  if ('translucentSidebar' in patch) {
    if (patch.translucentSidebar === undefined || patch.translucentSidebar === null) delete base.translucentSidebar
    else base.translucentSidebar = !!patch.translucentSidebar
  }
  return base
}

/**
 * Resolve the computed fields. `systemPrefersDark` is passed in rather than read here
 * so this stays pure — main/index.ts owns the nativeTheme subscription that supplies it.
 */
export function resolveUiPrefs(ui: UiPrefs, systemPrefersDark: boolean): UiPrefs {
  const mode = ui.mode ?? (ui.theme === 'light' ? 'light' : 'dark')
  const theme: 'dark' | 'light' =
    mode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : mode
  const side = theme === 'light' ? ui.light : ui.dark
  return { ...ui, mode, theme, palette: side?.palette || ui.palette }
}

/**
 * The whole write path in one place: migrate what is on disk, merge the patch, sanitize
 * the numbers, then resolve. Callers get back exactly what should be persisted.
 *
 * A patch that names `theme` or `palette` is read as the old API it is: `theme` means
 * "set mode to this", `palette` means "set the palette of whichever side is showing".
 * Without that, the pre-existing settings screen — which still patches those two
 * directly — would appear to do nothing, because resolution runs last and would put
 * both fields straight back.
 */
export function applyUiPatch(current: UiPrefs, rawPatch: UiPrefsPatch, systemPrefersDark: boolean): UiPrefs {
  // The patch comes from a window: what it holds is checked here, not trusted from its type.
  const patch = cleanUiPatch(rawPatch)
  const base = migrateUiPrefs(current)
  // light/dark are pulled out of the spread: they are merged a level deeper, below.
  const { light: _light, dark: _dark, ...scalars } = patch
  const next: UiPrefs = { ...base, ...scalars }

  if (patch.mode === undefined && (patch.theme === 'dark' || patch.theme === 'light')) {
    next.mode = patch.theme
  }

  next.light = mergeSide(base.light, patch.light, base.palette)
  next.dark = mergeSide(base.dark, patch.dark, base.palette)

  if (typeof patch.palette === 'string' && patch.palette && !patch.light && !patch.dark) {
    // Which side "showing" means has to be decided with the patch's mode already in
    // place, so `{ theme: 'light', palette: 'x' }` in one call lands on the light side.
    const showing = resolveUiPrefs(next, systemPrefersDark).theme
    if (showing === 'light') next.light = { ...next.light, palette: patch.palette }
    else next.dark = { ...next.dark, palette: patch.palette }
  }

  if ('fonts' in patch) {
    const merged = { ...(base.fonts ?? {}), ...(patch.fonts ?? {}) }
    for (const key of ['ui', 'content', 'code'] as const) {
      const value = merged[key]
      if (typeof value !== 'string' || !value.trim()) delete merged[key]
      else merged[key] = value.trim().slice(0, 64)
    }
    next.fonts = Object.keys(merged).length ? merged : undefined
  }

  if ('uiFontSize' in patch) {
    next.uiFontSize = patch.uiFontSize === undefined ? undefined : clampInt(patch.uiFontSize, UI_FONT_SIZE_MIN, UI_FONT_SIZE_MAX)
  }
  if ('codeFontSize' in patch) {
    next.codeFontSize = patch.codeFontSize === undefined ? undefined : clampInt(patch.codeFontSize, CODE_FONT_SIZE_MIN, CODE_FONT_SIZE_MAX)
  }
  if ('language' in patch) {
    // The scalar spread above already copied whatever was sent. A known language stays,
    // undefined/null goes back to absent (English), and anything else is ignored: what
    // was there before is put back rather than an unknown id being stored.
    const value: unknown = patch.language
    if (isLanguage(value)) next.language = value
    else if (value === undefined || value === null || base.language === undefined) delete next.language
    else next.language = base.language
  }
  // The scalar spread already copied these; each list is sent whole, so a patch replaces
  // rather than merges. Cleaning here is what keeps unknown ids out of the stored config.
  cleanNavPrefs(next)
  cleanCurrencyPref(next)
  cleanScreenReaderPref(next)

  return resolveUiPrefs(next, systemPrefersDark)
}
