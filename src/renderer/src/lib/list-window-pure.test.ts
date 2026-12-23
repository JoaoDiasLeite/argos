import { describe, it, expect } from 'vitest'
import { FALLBACK_VISIBLE_ROWS, WINDOW_MIN_ROWS, listSpan, listWindow, shouldWindow } from './list-window-pure'

const geo = { pitch: 34, rowHeight: 32, overscan: 2 }

describe('shouldWindow', () => {
  it('leaves an ordinary folder as a plain list', () => {
    expect(shouldWindow(0)).toBe(false)
    expect(shouldWindow(40)).toBe(false)
    expect(shouldWindow(WINDOW_MIN_ROWS)).toBe(false)
  })

  it('windows a list past the threshold', () => {
    expect(shouldWindow(WINDOW_MIN_ROWS + 1)).toBe(true)
    expect(shouldWindow(20_000)).toBe(true)
  })

  it('takes another threshold', () => {
    expect(shouldWindow(11, 10)).toBe(true)
    expect(shouldWindow(10, 10)).toBe(false)
  })
})

describe('listSpan', () => {
  it('turns a scroll position into the first row and how many fit', () => {
    expect(listSpan(0, 340, 34)).toEqual({ first: 0, rows: 11 })
    expect(listSpan(34 * 100 + 10, 340, 34)).toEqual({ first: 100, rows: 11 })
  })

  it('does not change while scrolling inside one row', () => {
    expect(listSpan(34 * 5 + 1, 340, 34)).toEqual(listSpan(34 * 5 + 33, 340, 34))
  })

  it('assumes a bounded screenful before the viewport is measured', () => {
    expect(listSpan(0, 0, 34)).toEqual({ first: 0, rows: FALLBACK_VISIBLE_ROWS })
  })

  it('ignores a negative scroll (overscroll bounce)', () => {
    expect(listSpan(-20, 340, 34).first).toBe(0)
  })
})

describe('listWindow', () => {
  it('mounts the visible rows plus the overscan, never the whole list', () => {
    const w = listWindow({ count: 20_000, span: { first: 100, rows: 11 }, ...geo })
    expect(w.indices[0]).toBe(98)
    expect(w.indices[w.indices.length - 1]).toBe(112)
    expect(w.indices).toHaveLength(15)
  })

  it('mounts a bounded number of rows before the viewport is measured', () => {
    const w = listWindow({ count: 20_000, span: listSpan(0, 0, 34), ...geo })
    expect(w.indices).toHaveLength(FALLBACK_VISIBLE_ROWS + 2)
    expect(w.indices[0]).toBe(0)
  })

  it('mounts every row of a short list', () => {
    const w = listWindow({ count: 4, span: { first: 0, rows: 11 }, ...geo })
    expect(w.indices).toEqual([0, 1, 2, 3])
  })

  it('pulls a span past the end back to the last screenful when the list shrank', () => {
    const w = listWindow({ count: 50, span: { first: 9_000, rows: 11 }, ...geo })
    expect(w.indices[w.indices.length - 1]).toBe(49)
    expect(w.indices[0]).toBe(50 - 11 - 2)
  })

  it('keeps a pinned row mounted far from the viewport, in list order', () => {
    const w = listWindow({ count: 20_000, span: { first: 10_000, rows: 11 }, ...geo, pinned: [3] })
    expect(w.indices[0]).toBe(3)
    expect(w.indices[1]).toBe(9_998)
    expect(w.indices).toHaveLength(16)
  })

  it('ignores a pinned index already in view or out of range', () => {
    const w = listWindow({ count: 100, span: { first: 0, rows: 11 }, ...geo, pinned: [5, -1, 100, 2.5] })
    expect(w.indices).toEqual(Array.from({ length: 13 }, (_, i) => i))
  })

  it('is as tall as every row with the gaps between them', () => {
    expect(listWindow({ count: 3, span: { first: 0, rows: 11 }, ...geo }).totalHeight).toBe(3 * 32 + 2 * 2)
    expect(listWindow({ count: 20_000, span: { first: 0, rows: 11 }, ...geo }).totalHeight).toBe(20_000 * 34 - 2)
  })

  it('is empty for an empty list', () => {
    expect(listWindow({ count: 0, span: { first: 0, rows: 11 }, ...geo })).toEqual({ indices: [], totalHeight: 0 })
  })
})
