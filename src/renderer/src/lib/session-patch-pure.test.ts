import { describe, expect, it } from 'vitest'
import { patchById } from './session-patch-pure'

describe('patchById', () => {
  const list: { id: string; name: string; extra?: boolean }[] = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' }
  ]

  it('returns the patched item without waiting for a state update', () => {
    const { list: next, patched } = patchById(list, 'b', (s) => ({ ...s, name: 'renamed' }))
    expect(patched).toEqual({ id: 'b', name: 'renamed' })
    expect(next).toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'renamed' }])
    expect(list[1].name).toBe('B')
  })

  it('lets a second patch in the same tick build on the first', () => {
    const first = patchById(list, 'a', (s) => ({ ...s, name: 'one' }))
    const second = patchById(first.list, 'a', (s) => ({ ...s, extra: true }))
    expect(second.patched).toEqual({ id: 'a', name: 'one', extra: true })
  })

  it('leaves the list alone for an unknown id', () => {
    const out = patchById(list, 'zzz', (s) => ({ ...s, name: 'x' }))
    expect(out.patched).toBeUndefined()
    expect(out.list).toBe(list)
  })
})
