import { describe, expect, it } from 'vitest'
import { agyClickKeys } from './agy-click-pure'

const COLS = 40
/** A row as the terminal holds it: padded, with '' after each wide glyph. */
const row = (s: string): string[] => {
  const cells = [...s].flatMap((c) => (/\p{Script=Han}/u.test(c) ? [c, ''] : [c]))
  return [...cells, ...Array(COLS - cells.length).fill(' ')]
}
const RULE = '─'.repeat(COLS)
const screen = ['transcript', RULE, '> first line', '', '  漢字 wide', '  last', RULE, '? for shortcuts'].map(row)
const L = '\x1b[D'
const R = '\x1b[C'
const U = '\x1b[A'
const D = '\x1b[B'

describe('agyClickKeys', () => {
  it('moves along the row the cursor is in', () => {
    expect(agyClickKeys(screen, { x: 12, y: 2 }, { x: 8, y: 2 })).toBe(L.repeat(4))
    expect(agyClickKeys(screen, { x: 2, y: 2 }, { x: 5, y: 2 })).toBe(R.repeat(3))
    expect(agyClickKeys(screen, { x: 5, y: 2 }, { x: 5, y: 2 })).toBe('')
  })

  it('goes to the start of the row before changing rows', () => {
    expect(agyClickKeys(screen, { x: 6, y: 5 }, { x: 4, y: 2 })).toBe(L.repeat(4) + U.repeat(3) + R.repeat(2))
    expect(agyClickKeys(screen, { x: 3, y: 2 }, { x: 5, y: 5 })).toBe(L + D.repeat(3) + R.repeat(3))
  })

  it('stops at the end of the text, and at its start', () => {
    expect(agyClickKeys(screen, { x: 2, y: 5 }, { x: 30, y: 5 })).toBe(R.repeat(4))
    expect(agyClickKeys(screen, { x: 4, y: 5 }, { x: 0, y: 5 })).toBe(L.repeat(2))
    expect(agyClickKeys(screen, { x: 2, y: 5 }, { x: 20, y: 3 })).toBe(U.repeat(2))
  })

  it('presses once per wide glyph', () => {
    expect(agyClickKeys(screen, { x: 2, y: 4 }, { x: 7, y: 4 })).toBe(R.repeat(3))
  })

  it('ignores a click outside the prompt', () => {
    for (const y of [0, 1, 6, 7]) expect(agyClickKeys(screen, { x: 4, y: 2 }, { x: 4, y })).toBe('')
  })

  it('ignores every click when the cursor is not in a prompt', () => {
    // A menu, or the shell once the CLI has quit: arrows there would pick or recall something.
    expect(agyClickKeys(screen, { x: 4, y: 7 }, { x: 4, y: 2 })).toBe('')
    expect(agyClickKeys(['> Yes', '  No'].map(row), { x: 2, y: 0 }, { x: 2, y: 1 })).toBe('')
  })

  it('uses the application form of the arrows when the terminal is in that mode', () => {
    expect(agyClickKeys(screen, { x: 3, y: 2 }, { x: 2, y: 2 }, true)).toBe('\x1bOD')
  })
})
