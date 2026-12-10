import { describe, expect, it } from 'vitest'
import { interventionPaletteRows, serverPaletteRows } from './palette-rows-pure'

describe('serverPaletteRows', () => {
  it('lists every saved server, favourites first, then by name', () => {
    const rows = serverPaletteRows([
      { id: 'b', name: 'beta', host: '10.0.0.2' },
      { id: 'a', name: 'alpha', host: '10.0.0.1' },
      { id: 'z', name: 'zulu', host: 'z.example', favorite: true }
    ])
    expect(rows.map((r) => r.title)).toEqual(['zulu', 'alpha', 'beta'])
    expect(rows[1]).toMatchObject({ id: 'server:a', subtitle: '10.0.0.1' })
    expect(rows[1].item.id).toBe('a')
  })
})

describe('interventionPaletteRows', () => {
  it('lists the running interventions and says which one waits', () => {
    const rows = interventionPaletteRows(
      [
        { id: 't1', title: 'web01 · diagnosis', waiting: true },
        { id: 't2', title: 'db01 · intervention', waiting: false },
        { id: 't3', title: 'stopped one', waiting: false, ended: true }
      ],
      'Waiting for you'
    )
    expect(rows.map((r) => r.title)).toEqual(['web01 · diagnosis', 'db01 · intervention'])
    expect(rows[0].subtitle).toBe('Waiting for you')
    expect(rows[1].subtitle).toBeUndefined()
  })
})
