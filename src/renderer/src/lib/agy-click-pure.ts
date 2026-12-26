/**
 * Placing Antigravity's text cursor with a click.
 *
 * `agy` never asks the terminal for mouse events, so a click in its prompt reaches nobody.
 * It does keep the terminal's real cursor where its own is, and it moves by rows on screen
 * with up/down, so a click can be turned into the arrow keys that get there. Pure: the
 * caller passes the screen and the two positions.
 */

/** One row of the screen, a string per cell; the second cell of a wide glyph is ''. */
export type ScreenRow = string[]

export interface CellPos {
  x: number
  y: number
}

/** The prompt's text starts after "> ", and the rows under it are indented to match. */
const TEXT_LEFT = 2

/** The full-width rules (`────…`) drawn above and below the prompt. */
const isRule = (row: ScreenRow): boolean => /^─{20,}\s*$/.test(row.join(''))

/** Where the text of a row ends: the cell after its last glyph. */
function textEnd(row: ScreenRow): number {
  let end = row.length
  while (end > TEXT_LEFT && row[end - 1] === ' ') end--
  return end
}

/** Arrow presses between two cells of a row: one per glyph, however wide it is. */
const glyphs = (row: ScreenRow, from: number, to: number): number =>
  row.slice(from, to).filter((c) => c !== '').length

/**
 * The keys that take the cursor to the clicked cell, or '' when the click is not in the
 * prompt the cursor is in (the transcript, a menu, a question with no box around it).
 *
 * Goes to the start of the row first, then up or down, then right: up and down keep the
 * column where the row allows it, so leaving from the start is what makes the landing
 * column known whatever the rows in between hold.
 */
export function agyClickKeys(rows: ScreenRow[], cursor: CellPos, click: CellPos, applicationKeys = false): string {
  let top = cursor.y
  while (top >= 0 && !(rows[top] && isRule(rows[top]))) top--
  let bottom = cursor.y
  while (bottom < rows.length && !isRule(rows[bottom])) bottom++
  if (top < 0 || bottom >= rows.length) return ''
  if (cursor.x < TEXT_LEFT || click.y <= top || click.y >= bottom) return ''

  const target = rows[click.y]
  const x = Math.min(Math.max(click.x, TEXT_LEFT), textEnd(target))
  const key = (k: string, n: number) => `\x1b${applicationKeys ? 'O' : '['}${k}`.repeat(Math.max(n, 0))

  if (click.y === cursor.y) {
    return x < cursor.x ? key('D', glyphs(target, x, cursor.x)) : key('C', glyphs(target, cursor.x, x))
  }
  const dy = click.y - cursor.y
  return (
    key('D', glyphs(rows[cursor.y], TEXT_LEFT, cursor.x)) +
    (dy < 0 ? key('A', -dy) : key('B', dy)) +
    key('C', glyphs(target, TEXT_LEFT, x))
  )
}
