/**
 * Guard: every stylesheet closes the blocks it opens.
 *
 * A browser closes what is still open at the end of a file, so a missing `}` shows
 * nothing until a rule is added after it, or the file is bundled before another one: from
 * there on every rule belongs to the unclosed block. The build does not complain either.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function stylesheets(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return stylesheets(full)
    return entry.name.endsWith('.css') ? [full] : []
  })
}

/** The blocks left open at the end, or -1 at a `}` that closes nothing. */
function openBlocks(css: string): number {
  // Braces in a comment or a string are text.
  const code = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')
  let depth = 0
  for (const c of code) {
    if (c === '{') depth++
    else if (c === '}' && --depth < 0) return -1
  }
  return depth
}

describe('stylesheets', () => {
  it('close every block they open', () => {
    const files = stylesheets(SRC)
    expect(files.length).toBeGreaterThan(0)
    const broken = files.filter((f) => openBlocks(fs.readFileSync(f, 'utf-8')) !== 0)
    expect(broken.map((f) => path.relative(SRC, f))).toEqual([])
  })

  it('are told apart by the check', () => {
    expect(openBlocks('@media print { a { b: c } }')).toBe(0)
    expect(openBlocks('@media print { a { b: c }')).toBe(1)
    expect(openBlocks('a { b: c } }')).toBe(-1)
    expect(openBlocks('/* { */ a::after { content: "{" }')).toBe(0)
  })
})
