// The Settings screen's sections, by id. Shared so main can name one too. The renderer's
// settings-sections.ts re-exports it.

export const SETTINGS_SECTIONS = ['appearance', 'general', 'system', 'companion', 'ops'] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]
