import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { PALETTES, DEFAULT_PALETTE } from './palettes'
import { contrastRatio, parseHex } from './color'

// The guard for the registry. `palettes.ts` is necessarily a second copy of what
// global.css defines (see the doc comment there); this test is what makes that copy
// safe. It reads the real stylesheet off disk — vitest runs in node — so it fails on
// the actual CSS, not on a fixture that could itself drift.

// Comments are stripped first: global.css documents the scheme in prose that contains
// a literal `[data-palette='x']`, and scanning that as a definition invents a palette
// named "x" out of a comment.
const CSS = fs
  .readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../styles/global.css'),
    'utf-8'
  )
  .replace(/\/\*[\s\S]*?\*\//g, '')

/**
 * The body of a CSS rule, given its exact selector text. Returns null when no such
 * rule exists — "the block is missing" and "the block is empty" are different
 * failures and the tests below want to tell them apart.
 */
function blockFor(selector: string): string | null {
  const at = CSS.indexOf(selector + ' {')
  if (at === -1) return null
  const open = CSS.indexOf('{', at)
  const close = CSS.indexOf('}', open)
  return close === -1 ? null : CSS.slice(open + 1, close)
}

/** The value of one custom property inside a rule body, e.g. `--bg-0` → `#141312`. */
function token(body: string, name: string): string | null {
  const m = body.match(new RegExp(`${name}\\s*:\\s*([^;\\n}]+)`))
  return m ? m[1].trim().toLowerCase() : null
}

// The default palette is the one whose tokens live in bare :root rather than under a
// [data-palette] block, so its selectors are a special case everywhere below.
function darkSelector(id: string): string {
  return id === DEFAULT_PALETTE ? ':root' : `:root[data-palette='${id}']`
}
function lightSelector(id: string): string {
  return id === DEFAULT_PALETTE
    ? ":root[data-theme='light']"
    : `:root[data-palette='${id}'][data-theme='light']`
}

describe('the palette registry matches global.css', () => {
  it('gives every registered palette a dark block', () => {
    // Catches a palette offered in the picker that the CSS never defines: the swatch
    // would paint, and selecting it would leave the app on the default's colours.
    for (const p of PALETTES) {
      const sel = darkSelector(p.id)
      expect(blockFor(sel), `palette '${p.id}': no dark block '${sel}' in global.css`).not.toBeNull()
    }
  })

  it('gives every registered palette a light block', () => {
    // Catches the half-added palette — dark block written, light forgotten. The app
    // would not break, it would just quietly show the default's light theme.
    for (const p of PALETTES) {
      const sel = lightSelector(p.id)
      expect(
        blockFor(sel),
        `palette '${p.id}': no light block '${sel}' in global.css`
      ).not.toBeNull()
    }
  })

  it('registers every palette the CSS defines', () => {
    // The reverse direction, and the one an eyeball check never does: a palette added
    // to global.css and never added to the picker is invisible to the user forever.
    const inCss = new Set<string>()
    for (const m of CSS.matchAll(/\[data-palette='([^']+)'\]/g)) inCss.add(m[1])
    const registered = new Set(PALETTES.map((p) => p.id))
    for (const id of inCss) {
      expect(
        registered.has(id),
        `palette '${id}' is defined in global.css but missing from PALETTES, so the picker never offers it`
      ).toBe(true)
    }
  })

  it('paints each swatch from that palette dark block --bg-0, --bg-2 and --accent', () => {
    // The drift this whole lot exists to prevent: a colour retuned in the CSS while the
    // picker keeps showing the old one, so the chip lies about the palette it names.
    const NAMES = ['--bg-0', '--bg-2', '--accent'] as const
    for (const p of PALETTES) {
      const body = blockFor(darkSelector(p.id))
      expect(body, `palette '${p.id}': no dark block to read swatch colours from`).not.toBeNull()
      NAMES.forEach((name, i) => {
        const css = token(body as string, name)
        expect(css, `palette '${p.id}': ${name} not found in its dark block`).not.toBeNull()
        expect(
          p.swatch[i].toLowerCase(),
          `palette '${p.id}': swatch[${i}] is ${p.swatch[i]} but ${name} in global.css is ${css}`
        ).toBe(css)
      })
    }
  })

  it('paints each lightSwatch from that palette light block --bg-0, --bg-2 and --accent', () => {
    // The light-chip counterpart of the dark-swatch check above: a settings screen that
    // offers a light theme and a dark theme separately needs a light chip that is
    // honest about the light block's colours, not a guess or a copy of the dark one.
    const NAMES = ['--bg-0', '--bg-2', '--accent'] as const
    for (const p of PALETTES) {
      const body = blockFor(lightSelector(p.id))
      expect(body, `palette '${p.id}': no light block to read lightSwatch colours from`).not.toBeNull()
      NAMES.forEach((name, i) => {
        const css = token(body as string, name)
        expect(
          css,
          `palette '${p.id}': ${name} is not declared in its light block, so it inherits from a ` +
            `parent selector — lightSwatch[${i}] (${p.lightSwatch[i]}) cannot be checked against a ` +
            'value that lives elsewhere; declare the token explicitly in the light block'
        ).not.toBeNull()
        expect(
          p.lightSwatch[i].toLowerCase(),
          `palette '${p.id}': lightSwatch[${i}] is ${p.lightSwatch[i]} but ${name} in its light block is ${css}`
        ).toBe(css)
      })
    }
  })

  it('points DEFAULT_PALETTE at a registered palette', () => {
    // A default that is not in the list makes the picker show nothing as selected,
    // and applyPalette write an id no CSS block answers to.
    expect(
      PALETTES.some((p) => p.id === DEFAULT_PALETTE),
      `DEFAULT_PALETTE is '${DEFAULT_PALETTE}', which is not an id in PALETTES`
    ).toBe(true)
  })

  it('has no duplicate ids', () => {
    // Two rows with one id render two chips that both look selected and one of which
    // can never be reached — the classic result of copy-pasting a row to add a palette.
    const seen = new Set<string>()
    for (const p of PALETTES) {
      expect(seen.has(p.id), `palette id '${p.id}' appears more than once in PALETTES`).toBe(false)
      seen.add(p.id)
    }
  })
})

// WCAG AA, measured on the tokens each palette really resolves to. The cascade is
// mirrored here: bare :root, then the light block of the default, then the palette's own
// dark block (which also applies in light mode, because the light selector only overrides
// what it declares), then its light block.
function resolved(id: string, theme: 'dark' | 'light'): Record<string, string> {
  const out: Record<string, string> = {}
  const layers = [':root']
  if (theme === 'light') layers.push(":root[data-theme='light']")
  if (id !== DEFAULT_PALETTE) {
    layers.push(darkSelector(id))
    if (theme === 'light') layers.push(lightSelector(id))
  }
  for (const sel of layers) {
    const body = blockFor(sel) ?? ''
    for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;\n}]+)/g)) out[m[1]] = m[2].trim().toLowerCase()
  }
  for (const k of Object.keys(out)) {
    const ref = /^var\((--[\w-]+)\)$/.exec(out[k])
    if (ref) out[k] = out[ref[1]]
  }
  return out
}

function ratio(t: Record<string, string>, fg: string, bg: string): number {
  const a = parseHex(t[fg])
  const b = parseHex(t[bg])
  if (!a || !b) throw new Error(`cannot parse ${fg} (${t[fg]}) or ${bg} (${t[bg]})`)
  return contrastRatio(a, b)
}

describe('every palette meets WCAG AA in both themes', () => {
  const SURFACES = ['--bg-0', '--bg-1', '--bg-2']
  // 4.5:1 is the bar for normal-size text; the state colours are used as text (chips,
  // counts, inline errors), so they carry it too.
  const TEXT = ['--text-0', '--text-1', '--text-2', '--success', '--warn', '--error']

  for (const theme of ['dark', 'light'] as const) {
    for (const p of PALETTES) {
      it(`${p.id} (${theme})`, () => {
        const t = resolved(p.id, theme)
        const fails: string[] = []
        const need = (fg: string, bg: string, min: number): void => {
          const r = ratio(t, fg, bg)
          if (r < min) fails.push(`${fg} on ${bg} is ${r.toFixed(2)}, needs ${min}`)
        }
        for (const fg of TEXT) for (const bg of SURFACES) need(fg, bg, 4.5)
        // Non-text: the off-state toggle thumb sits on --bg-3, the focus ring and accent
        // fills sit on any surface. 3:1 is the bar for interface components.
        need('--text-2', '--bg-3', 3)
        for (const bg of SURFACES) need('--accent', bg, 3)
        // Primary buttons: 13 px text on the accent fill, resting and hovered.
        need('--on-accent', '--accent', 4.5)
        need('--on-accent', '--accent-hover', 4.5)
        expect(fails, `palette '${p.id}' (${theme}) fails AA`).toEqual([])
      })
    }
  }
})
