import { describe, it, expect } from 'vitest'
import { applyUiPatch, cleanStoredUi, cleanUiPatch, migrateUiPrefs, resolveUiPrefs, UiPrefs, type UiPrefsPatch } from './ui-prefs-pure'

// What is actually at stake here is other people's config files. Two rules matter more
// than everything else in this suite: a config written before this system must come out
// of migration meaning exactly what it meant going in, and `theme`/`palette` must always
// be the resolved truth on the way out, because thirty CSS blocks and four windows read
// nothing else.

/** Exactly the shape an older build wrote — no mode, no light, no dark, and the
    old key for chat-vs-terminal. Cast because that key is no longer in the model. */
const LEGACY = {
  theme: 'dark',
  palette: 'gruvbox',
  density: 'compact',
  fontSize: 'lg',
  onboarded: true,
  defaultChatView: 'terminal'
} as unknown as UiPrefs

describe('migration', () => {
  it('reads an old dark config as mode dark with its palette on both sides', () => {
    const migrated = migrateUiPrefs(LEGACY)
    expect(migrated.mode).toBe('dark')
    expect(migrated.dark).toEqual({ palette: 'gruvbox' })
    // The light side gets the same palette rather than the default: the first thing a
    // user does in the new settings screen may well be to try light mode, and finding
    // Warm Rust there instead of their own Gruvbox reads as having lost the setting.
    expect(migrated.light).toEqual({ palette: 'gruvbox' })
  })

  it('reads an old light config as mode light', () => {
    expect(migrateUiPrefs({ ...LEGACY, theme: 'light' }).mode).toBe('light')
  })

  it('changes nothing a legacy config already said', () => {
    const migrated = migrateUiPrefs(LEGACY)
    expect(migrated.theme).toBe(LEGACY.theme)
    expect(migrated.palette).toBe(LEGACY.palette)
    expect(migrated.density).toBe('compact')
    expect(migrated.fontSize).toBe('lg')
    expect(migrated.onboarded).toBe(true)
    expect(migrated.uiFontSize).toBeUndefined()
    expect(migrated.codeFontSize).toBeUndefined()
    expect(migrated.fonts).toBeUndefined()
  })

  it('drops the chat-vs-terminal keys, which no longer mean anything', () => {
    // Before 2.0.0 the app worked in chat or terminal mode (`defaultChatView`, then
    // `workMode`). Every chat is a terminal now, so neither key survives migration.
    expect(migrateUiPrefs(LEGACY)).not.toHaveProperty('defaultChatView')
    expect(migrateUiPrefs({ ...LEGACY, workMode: 'chat' } as unknown as UiPrefs)).not.toHaveProperty('workMode')
  })

  it('backfills showWeekPlanner as off when it is absent', () => {
    expect(migrateUiPrefs(LEGACY).showWeekPlanner).toBe(false)
  })

  it('keeps an explicit showWeekPlanner', () => {
    expect(migrateUiPrefs({ ...LEGACY, showWeekPlanner: true }).showWeekPlanner).toBe(true)
  })

  it('leaves an already-migrated config alone', () => {
    // Fully migrated means the old chat-vs-terminal key is gone too.
    const { defaultChatView: _gone, ...rest } = LEGACY as UiPrefs & { defaultChatView?: string }
    const current: UiPrefs = {
      ...rest,
      showWeekPlanner: true,
      mode: 'system',
      light: { palette: 'notion', accent: '#112233' },
      dark: { palette: 'vercel' }
    }
    expect(migrateUiPrefs(current)).toEqual(current)
  })

  it('repairs a mode that is not one of the three', () => {
    // A hand-edited config, or one written by a future version and opened by an older
    // one. An unrecognised mode must not leave resolution guessing.
    const broken = { ...LEGACY, mode: 'auto' } as unknown as UiPrefs
    expect(migrateUiPrefs(broken).mode).toBe('dark')
  })
})

describe('resolution', () => {
  const migrated = (): UiPrefs =>
    migrateUiPrefs({ ...LEGACY, light: { palette: 'notion' }, dark: { palette: 'vercel' } })

  it('takes theme and palette from the side the mode names', () => {
    const dark = resolveUiPrefs({ ...migrated(), mode: 'dark' }, false)
    expect(dark.theme).toBe('dark')
    expect(dark.palette).toBe('vercel')

    const light = resolveUiPrefs({ ...migrated(), mode: 'light' }, true)
    expect(light.theme).toBe('light')
    expect(light.palette).toBe('notion')
  })

  it('asks the OS only for mode system', () => {
    const ui = { ...migrated(), mode: 'system' as const }
    expect(resolveUiPrefs(ui, true).theme).toBe('dark')
    expect(resolveUiPrefs(ui, true).palette).toBe('vercel')
    expect(resolveUiPrefs(ui, false).theme).toBe('light')
    expect(resolveUiPrefs(ui, false).palette).toBe('notion')
    // An explicit mode ignores the OS entirely — that is the point of choosing one.
    expect(resolveUiPrefs({ ...ui, mode: 'light' }, true).theme).toBe('light')
  })

  it('keeps the existing palette when the chosen side has none', () => {
    const ui: UiPrefs = { ...LEGACY, mode: 'light', light: undefined, dark: undefined }
    expect(resolveUiPrefs(ui, false).palette).toBe('gruvbox')
  })

  it('is idempotent', () => {
    const once = resolveUiPrefs(migrated(), false)
    expect(resolveUiPrefs(once, false)).toEqual(once)
  })
})

describe('patching', () => {
  it('deep-merges a side instead of replacing it', () => {
    // The bug this is here for: `{ dark: { accent: '#ffffff' } }` arriving as a plain
    // spread wipes dark.palette, and the app silently falls back to the default palette.
    const start = applyUiPatch(LEGACY, {}, false)
    const next = applyUiPatch(start, { dark: { accent: '#ffffff' } }, false)
    expect(next.dark).toEqual({ palette: 'gruvbox', accent: '#ffffff' })
    expect(next.palette).toBe('gruvbox')
  })

  it('touches only the side the patch names', () => {
    const start = applyUiPatch(LEGACY, {}, false)
    const next = applyUiPatch(start, { light: { background: '#ffffff' } }, false)
    expect(next.light).toEqual({ palette: 'gruvbox', background: '#ffffff' })
    expect(next.dark).toEqual({ palette: 'gruvbox' })
  })

  it('rejects a malformed colour rather than storing it', () => {
    // These end up in a CSS custom property and are parsed back out to derive a ramp.
    // Storing one means a broken theme that survives every restart.
    const start = applyUiPatch(LEGACY, { dark: { accent: '#abcdef' } }, false)
    for (const bad of ['red', 'rgb(0,0,0)', '#ff', '#12345g', 'var(--accent)']) {
      const next = applyUiPatch(start, { dark: { accent: bad } }, false)
      expect(next.dark?.accent, `accent '${bad}' should have been rejected`).toBe('#abcdef')
    }
  })

  it('accepts and normalises a well-formed colour', () => {
    const next = applyUiPatch(LEGACY, { dark: { accent: '#ABCDEF' } }, false)
    expect(next.dark?.accent).toBe('#abcdef')
    expect(applyUiPatch(LEGACY, { dark: { accent: '#abc' } }, false).dark?.accent).toBe('#abc')
  })

  it('clears an override when the patch sets it to undefined or empty', () => {
    const start = applyUiPatch(LEGACY, { dark: { accent: '#abcdef' } }, false)
    expect(applyUiPatch(start, { dark: { accent: '' } }, false).dark?.accent).toBeUndefined()
    expect(
      applyUiPatch(start, { dark: { accent: undefined } }, false).dark
    ).toEqual({ palette: 'gruvbox' })
  })

  it('clears an override when the patch sets it to null', () => {
    // The form "clear" actually takes on the wire. A settings screen sends its reset
    // buttons across IPC, where a key whose value is `undefined` relies on the
    // serializer keeping the key at all — so null is the signal that carries the
    // intent instead of leaving it to be inferred from `'contrast' in patch`.
    const start = applyUiPatch(
      LEGACY,
      { dark: { accent: '#abcdef', background: '#101010', contrast: 80, translucentSidebar: true } },
      false
    )
    expect(start.dark).toEqual({
      palette: 'gruvbox',
      accent: '#abcdef',
      background: '#101010',
      contrast: 80,
      translucentSidebar: true
    })
    const cleared = applyUiPatch(
      start,
      { dark: { accent: null, background: null, contrast: null, translucentSidebar: null } },
      false
    )
    expect(cleared.dark).toEqual({ palette: 'gruvbox' })
  })

  it('clamps the numeric fields', () => {
    expect(applyUiPatch(LEGACY, { uiFontSize: 99 }, false).uiFontSize).toBe(20)
    expect(applyUiPatch(LEGACY, { uiFontSize: 2 }, false).uiFontSize).toBe(11)
    expect(applyUiPatch(LEGACY, { uiFontSize: 15.6 }, false).uiFontSize).toBe(16)
    expect(applyUiPatch(LEGACY, { codeFontSize: 0 }, false).codeFontSize).toBe(10)
    expect(applyUiPatch(LEGACY, { codeFontSize: 40 }, false).codeFontSize).toBe(18)
    expect(applyUiPatch(LEGACY, { dark: { contrast: 1000 } }, false).dark?.contrast).toBe(100)
    expect(applyUiPatch(LEGACY, { dark: { contrast: -5 } }, false).dark?.contrast).toBe(0)
    // NaN and friends arrive from a number input mid-edit; they clear rather than store.
    expect(applyUiPatch(LEGACY, { uiFontSize: NaN }, false).uiFontSize).toBeUndefined()
  })

  it('always recomputes theme and palette', () => {
    // The contract on those two fields. A patch that changes the showing side's palette
    // has to move `palette` with it, or every window keeps painting the old one.
    const start = applyUiPatch({ ...LEGACY, theme: 'light' }, {}, false)
    expect(start.theme).toBe('light')
    const next = applyUiPatch(start, { light: { palette: 'notion' } }, false)
    expect(next.palette).toBe('notion')
    expect(next.dark?.palette).toBe('gruvbox')
  })

  it('follows the OS when the patch turns on system mode', () => {
    const light = applyUiPatch(LEGACY, { mode: 'system' }, false)
    expect(light.theme).toBe('light')
    const dark = applyUiPatch(LEGACY, { mode: 'system' }, true)
    expect(dark.theme).toBe('dark')
  })

  it('reads a legacy theme patch as a mode patch', () => {
    // The settings screen that shipped before this system patches `theme` and `palette`
    // directly. Since resolution runs last and would put both straight back, those
    // patches have to be translated or the old UI silently stops working.
    const next = applyUiPatch(LEGACY, { theme: 'light' }, false)
    expect(next.mode).toBe('light')
    expect(next.theme).toBe('light')
  })

  it('reads a legacy palette patch as the showing side palette', () => {
    const next = applyUiPatch(LEGACY, { palette: 'notion' }, false)
    expect(next.palette).toBe('notion')
    expect(next.dark?.palette).toBe('notion')
    // The other side is not dragged along — they are separate choices now.
    expect(next.light?.palette).toBe('gruvbox')
  })

  it('lands a combined legacy patch on the side it switched to', () => {
    const next = applyUiPatch(LEGACY, { theme: 'light', palette: 'notion' }, false)
    expect(next.theme).toBe('light')
    expect(next.palette).toBe('notion')
    expect(next.light?.palette).toBe('notion')
    expect(next.dark?.palette).toBe('gruvbox')
  })

  it('leaves an untouched preset with no override fields at all', () => {
    // "All fields optional so an untouched preset stays a preset": if a no-op patch
    // seeded contrast: 50 or accent: <the palette's own>, every config would carry a
    // full set of overrides and the palettes would stop being able to change anything.
    const next = applyUiPatch(LEGACY, { density: 'comfortable' }, false)
    expect(next.dark).toEqual({ palette: 'gruvbox' })
    expect(next.light).toEqual({ palette: 'gruvbox' })
    expect(next.fonts).toBeUndefined()
    expect(next.uiFontSize).toBeUndefined()
    expect(next.codeFontSize).toBeUndefined()
  })

  it('merges and trims the font ids', () => {
    const start = applyUiPatch(LEGACY, { fonts: { ui: 'inter' } }, false)
    const next = applyUiPatch(start, { fonts: { code: '  consolas  ' } }, false)
    expect(next.fonts).toEqual({ ui: 'inter', code: 'consolas' })
    // An empty string is a cleared picker, not a family named ''.
    expect(applyUiPatch(next, { fonts: { ui: '' } }, false).fonts).toEqual({ code: 'consolas' })
  })
})

describe('language', () => {
  it('leaves language absent on migration, which means English', () => {
    expect('language' in migrateUiPrefs(LEGACY)).toBe(false)
  })

  it('keeps a stored language through migration', () => {
    expect(migrateUiPrefs({ ...LEGACY, language: 'pt-PT' }).language).toBe('pt-PT')
  })

  it('drops a stored language no build ever wrote', () => {
    const odd = { ...LEGACY, language: 'klingon' } as unknown as UiPrefs
    expect('language' in migrateUiPrefs(odd)).toBe(false)
  })

  it('accepts a language patch and leaves the rest alone', () => {
    const start = applyUiPatch(LEGACY, {}, false)
    const next = applyUiPatch(start, { language: 'pt-PT' }, false)
    expect(next.language).toBe('pt-PT')
    expect({ ...next, language: undefined }).toEqual({ ...start, language: undefined })
  })

  it('ignores an unknown language rather than storing it', () => {
    const start = applyUiPatch(LEGACY, { language: 'pt-PT' }, false)
    const patch = { language: 'xx' } as unknown as Parameters<typeof applyUiPatch>[1]
    expect(applyUiPatch(start, patch, false).language).toBe('pt-PT')
    expect('language' in applyUiPatch(LEGACY, patch, false)).toBe(false)
  })

  it('goes back to English when the patch clears it', () => {
    const start = applyUiPatch(LEGACY, { language: 'pt-PT' }, false)
    expect('language' in applyUiPatch(start, { language: undefined }, false)).toBe(false)
  })

  it('does not touch the language when the patch does not name it', () => {
    const start = applyUiPatch(LEGACY, { language: 'pt-PT' }, false)
    expect(applyUiPatch(start, { density: 'comfortable' }, false).language).toBe('pt-PT')
  })
})

describe('hidden nav rail entries', () => {
  it('stores known ids once, in rail order', () => {
    const next = applyUiPatch(LEGACY, { hiddenNavItems: ['usage', 'home', 'usage'] }, false)
    expect(next.hiddenNavItems).toEqual(['home', 'usage'])
  })

  it('drops ids no rail entry has, Settings included', () => {
    const patch = { hiddenNavItems: ['planner', 'settings', 'nope'] } as unknown as Parameters<typeof applyUiPatch>[1]
    expect(applyUiPatch(LEGACY, patch, false).hiddenNavItems).toEqual(['planner'])
  })

  it('replaces the list rather than merging it, and goes absent when empty', () => {
    const start = applyUiPatch(LEGACY, { hiddenNavItems: ['home', 'usage'] }, false)
    expect(applyUiPatch(start, { hiddenNavItems: ['usage'] }, false).hiddenNavItems).toEqual(['usage'])
    expect('hiddenNavItems' in applyUiPatch(start, { hiddenNavItems: [] }, false)).toBe(false)
  })

  it('keeps the list when the patch does not name it', () => {
    const start = applyUiPatch(LEGACY, { hiddenNavItems: ['companion'] }, false)
    expect(applyUiPatch(start, { density: 'compact' }, false).hiddenNavItems).toEqual(['companion'])
  })

  it('stores a changed order in full and drops the default one', () => {
    const next = applyUiPatch(LEGACY, { navOrder: ['usage', 'chat'] }, false)
    expect(next.navOrder).toEqual(['usage', 'chat', 'home', 'projects', 'planner', 'companion', 'servers'])
    const back = applyUiPatch(next, { navOrder: ['home', 'chat', 'projects', 'planner', 'companion', 'usage', 'servers'] }, false)
    expect('navOrder' in back).toBe(false)
  })

  it('keeps a start view other than Home and drops the rest', () => {
    expect(applyUiPatch(LEGACY, { startView: 'last' }, false).startView).toBe('last')
    const start = applyUiPatch(LEGACY, { startView: 'chat' }, false)
    expect('startView' in applyUiPatch(start, { startView: 'home' }, false)).toBe(false)
    const bad = { startView: 'settings' } as unknown as Parameters<typeof applyUiPatch>[1]
    expect('startView' in applyUiPatch(LEGACY, bad, false)).toBe(false)
  })

  it('keeps a screen-reader choice other than Automatic and drops the rest', () => {
    expect(applyUiPatch(LEGACY, { screenReader: 'on' }, false).screenReader).toBe('on')
    const off = applyUiPatch(LEGACY, { screenReader: 'off' }, false)
    expect(off.screenReader).toBe('off')
    expect('screenReader' in applyUiPatch(off, { screenReader: 'auto' }, false)).toBe(false)
    const bad = { screenReader: 'loud' } as unknown as Parameters<typeof applyUiPatch>[1]
    expect('screenReader' in applyUiPatch(LEGACY, bad, false)).toBe(false)
    expect('screenReader' in migrateUiPrefs({ ...LEGACY, screenReader: 'loud' } as unknown as UiPrefs)).toBe(false)
  })

  it('cleans a malformed stored value on migration', () => {
    const bad = { ...LEGACY, hiddenNavItems: 'home' } as unknown as UiPrefs
    expect('hiddenNavItems' in migrateUiPrefs(bad)).toBe(false)
  })
})

describe('cleanUiPatch', () => {
  it('keeps known keys with a value of the right type', () => {
    const patch = { density: 'compact', onboarded: true, mode: 'system', uiFontSize: 15, language: 'pt-PT', startView: 'chat' }
    expect(cleanUiPatch(patch)).toEqual(patch)
  })

  it('drops unknown keys and values of the wrong type, key by key', () => {
    expect(cleanUiPatch({ density: 42, fontSize: 'huge', bogus: true, onboarded: 'yes', showWeekPlanner: true })).toEqual({ showWeekPlanner: true })
    expect(cleanUiPatch({ theme: 'sepia', mode: 1, palette: '', uiFontSize: 'big', screenReader: 'loud', hiddenNavItems: 'home' })).toEqual({})
  })

  it('keeps the values that clear an optional setting', () => {
    expect(cleanUiPatch({ language: null, uiFontSize: undefined, startView: null })).toEqual({ language: null, uiFontSize: undefined, startView: null })
  })

  it('cleans each side and the fonts a level deeper', () => {
    expect(
      cleanUiPatch({
        dark: { palette: 'gruvbox', accent: 'red', background: '#101010', contrast: 'high', translucentSidebar: 'yes', extra: 1 },
        light: 'nope',
        fonts: { ui: 'inter', code: 5, other: 'x' }
      })
    ).toEqual({ dark: { palette: 'gruvbox', background: '#101010' }, fonts: { ui: 'inter' } })
  })

  it('takes nothing from a patch that is not an object', () => {
    for (const raw of [null, undefined, 'dark', 3, ['density']]) expect(cleanUiPatch(raw)).toEqual({})
  })
})

describe('applyUiPatch with values of the wrong type', () => {
  const start = applyUiPatch(LEGACY, { uiFontSize: 16, dark: { contrast: 70, translucentSidebar: true } }, false)

  it('keeps the saved value instead of storing the wrong one', () => {
    const bad = { density: 42, fontSize: 'huge', uiFontSize: 'big', dark: { contrast: 'x', translucentSidebar: 'yes' } } as unknown as UiPrefsPatch
    const next = applyUiPatch(start, bad, false)
    expect(next.density).toBe('compact')
    expect(next.fontSize).toBe('lg')
    expect(next.uiFontSize).toBe(16)
    expect(next.dark?.contrast).toBe(70)
    expect(next.dark?.translucentSidebar).toBe(true)
  })

  it('stores no key it does not know', () => {
    const next = applyUiPatch(start, { bogus: true, density: 'comfortable' } as unknown as UiPrefsPatch, false)
    expect('bogus' in next).toBe(false)
    expect(next.density).toBe('comfortable')
  })

  it('ignores a patch that is not an object', () => {
    expect(applyUiPatch(start, null as unknown as UiPrefsPatch, false)).toEqual(applyUiPatch(start, {}, false))
  })
})

describe('cleanStoredUi', () => {
  it('leaves out what is of the wrong type, so the default stands in', () => {
    expect(cleanStoredUi({ density: 42, fontSize: 'lg', onboarded: 'yes', theme: 'dark', palette: 7, bogus: 1 })).toEqual({ fontSize: 'lg', theme: 'dark' })
  })

  it('clamps sizes, lowercases colours and gives a side without a palette the top-level one', () => {
    expect(
      cleanStoredUi({ palette: 'nord', uiFontSize: 99, dark: { accent: '#ABCDEF', contrast: 300 }, light: { palette: 5 }, fonts: { ui: '  ', code: 'mono' } })
    ).toEqual({ palette: 'nord', uiFontSize: 20, dark: { palette: 'nord', accent: '#abcdef', contrast: 100 }, light: { palette: 'nord' }, fonts: { code: 'mono' } })
  })

  it('drops a side it cannot give a palette', () => {
    expect(cleanStoredUi({ dark: { accent: '#000000' } })).toEqual({})
  })

  it('reads nothing from a section that is not an object', () => {
    expect(cleanStoredUi('dark')).toEqual({})
    expect(cleanStoredUi(null)).toEqual({})
  })
})

describe('currency', () => {
  it('keeps euros, and leaves dollars, the default, absent', () => {
    const eur = applyUiPatch(LEGACY, { currency: 'eur' }, false)
    expect(eur.currency).toBe('eur')
    expect('currency' in applyUiPatch(eur, { currency: 'usd' }, false)).toBe(false)
    expect('currency' in migrateUiPrefs({ ...LEGACY, currency: 'gbp' } as unknown as UiPrefs)).toBe(false)
  })

  it('ignores a currency it does not know', () => {
    const eur = applyUiPatch(LEGACY, { currency: 'eur' }, false)
    expect(applyUiPatch(eur, { currency: 'gbp' } as unknown as UiPrefsPatch, false).currency).toBe('eur')
  })
})
