import { describe, it, expect } from 'vitest'
import {
  chatRowAction,
  deleteNeedsConfirm,
  focusAfterRemoval,
  navTarget,
  tabStopId,
  visibleRowIds
} from './chat-list-nav-pure'

const ids = ['a', 'b', 'c']

describe('chatRowAction', () => {
  it('maps the list keys', () => {
    expect(chatRowAction('ArrowDown')).toEqual({ type: 'move', key: 'ArrowDown' })
    expect(chatRowAction('Home')).toEqual({ type: 'move', key: 'Home' })
    expect(chatRowAction('Enter')).toEqual({ type: 'open' })
    expect(chatRowAction(' ')).toEqual({ type: 'open' })
    expect(chatRowAction('F2')).toEqual({ type: 'rename' })
    expect(chatRowAction('Delete')).toEqual({ type: 'delete' })
    expect(chatRowAction('x')).toBeNull()
  })
  it('leaves modified keys to whoever owns them', () => {
    expect(chatRowAction('Delete', { shift: true })).toBeNull()
    expect(chatRowAction('ArrowDown', { ctrl: true })).toBeNull()
    expect(chatRowAction('F2', { alt: true })).toBeNull()
  })
})

describe('navTarget', () => {
  it('moves one row and stops at the ends', () => {
    expect(navTarget(ids, 'a', 'ArrowDown')).toBe('b')
    expect(navTarget(ids, 'c', 'ArrowDown')).toBe('c')
    expect(navTarget(ids, 'b', 'ArrowUp')).toBe('a')
    expect(navTarget(ids, 'a', 'ArrowUp')).toBe('a')
  })
  it('jumps with Home and End', () => {
    expect(navTarget(ids, 'b', 'Home')).toBe('a')
    expect(navTarget(ids, 'b', 'End')).toBe('c')
  })
  it('enters the list from the right end when nothing valid is focused', () => {
    expect(navTarget(ids, null, 'ArrowDown')).toBe('a')
    expect(navTarget(ids, 'gone', 'ArrowUp')).toBe('c')
  })
  it('answers nothing for an empty list', () => {
    expect(navTarget([], null, 'ArrowDown')).toBeNull()
  })
})

describe('visibleRowIds', () => {
  const groups = [
    { key: 'g1', ids: ['a1', 'a2', 'a3'] },
    { key: 'g2', ids: ['b1', 'b2'] },
    { key: 'g3', ids: ['c1'] }
  ]
  const base = {
    searching: false,
    flat: ['b2', 'a1'],
    groups,
    collapsed: new Set<string>(),
    expanded: new Set<string>(),
    activeGroupKey: null as string | null,
    cap: 2
  }
  it('walks groups in order, each capped until expanded', () => {
    expect(visibleRowIds(base)).toEqual(['a1', 'a2', 'b1', 'b2', 'c1'])
    expect(visibleRowIds({ ...base, expanded: new Set(['g1']) })).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'c1'])
  })
  it('skips collapsed groups except the one holding the open chat', () => {
    expect(visibleRowIds({ ...base, collapsed: new Set(['g2', 'g3']) })).toEqual(['a1', 'a2'])
    expect(visibleRowIds({ ...base, collapsed: new Set(['g2', 'g3']), activeGroupKey: 'g2' })).toEqual(['a1', 'a2', 'b1', 'b2'])
  })
  it('uses the flat match list while searching, ignoring groups and collapse', () => {
    expect(visibleRowIds({ ...base, searching: true, collapsed: new Set(['g1']) })).toEqual(['b2', 'a1'])
  })
})

describe('tabStopId', () => {
  it('prefers the focused row, then the open chat, then the first row', () => {
    expect(tabStopId(ids, 'b', 'c')).toBe('b')
    expect(tabStopId(ids, null, 'c')).toBe('c')
    expect(tabStopId(ids, 'gone', 'also-gone')).toBe('a')
    expect(tabStopId([], 'a', 'a')).toBeNull()
  })
})

describe('focusAfterRemoval', () => {
  it('lands on the next row, else the previous, else nothing', () => {
    expect(focusAfterRemoval(ids, 'a')).toBe('b')
    expect(focusAfterRemoval(ids, 'b')).toBe('c')
    expect(focusAfterRemoval(ids, 'c')).toBe('b')
    expect(focusAfterRemoval(['a'], 'a')).toBeNull()
    expect(focusAfterRemoval(ids, 'zzz')).toBeNull()
  })
  it('crosses group boundaries because the order is flat', () => {
    expect(focusAfterRemoval(['a1', 'b1'], 'a1')).toBe('b1')
  })
})

describe('deleteNeedsConfirm', () => {
  it('asks for a chat that is working or waiting, not an idle one', () => {
    expect(deleteNeedsConfirm(true, false)).toBe(true)
    expect(deleteNeedsConfirm(false, true)).toBe(true)
    expect(deleteNeedsConfirm(false, false)).toBe(false)
  })
})
