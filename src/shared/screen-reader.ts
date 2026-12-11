// Whether the terminals run in xterm's screen-reader mode.
//
// The mode adds an off-screen live region that a screen reader reads, at a real cost in
// speed on busy output, so it is on only when someone needs it: when the user said so, or
// when the system reports an assistive technology running (Electron's own signal). Shared
// because main stores and sanitises the preference and the renderer decides with it.

export const SCREEN_READER_MODES = ['auto', 'on', 'off'] as const
export type ScreenReaderMode = (typeof SCREEN_READER_MODES)[number]

export function isScreenReaderMode(value: unknown): value is ScreenReaderMode {
  return typeof value === 'string' && (SCREEN_READER_MODES as readonly string[]).includes(value)
}

/**
 * The preference as the app reads it. Absent, or a value no build wrote, is Automatic. The
 * signal is `app.accessibilitySupportEnabled`; null means it has not been read yet, which
 * counts as off (the cost is only paid once the system has said it is wanted).
 */
export function screenReaderEnabled(pref: unknown, systemSignal: boolean | null): boolean {
  if (pref === 'on') return true
  if (pref === 'off') return false
  return systemSignal === true
}
