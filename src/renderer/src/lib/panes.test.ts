import { describe, it, expect } from 'vitest'
import {
  capacity,
  emptyState,
  openInFocused,
  openInNewPane,
  insertPane,
  movePane,
  swapPanes,
  closePane,
  setFocus,
  setLayout,
  setSizes,
  normalize,
  restoreOver,
  type PaneState
} from './panes'

describe('capacity', () => {
  it('matches each layout its number of slots', () => {
    expect(capacity('single')).toBe(1)
    expect(capacity('cols-2')).toBe(2)
    expect(capacity('cols-3')).toBe(3)
    expect(capacity('rows-2')).toBe(2)
    expect(capacity('grid-2x2')).toBe(4)
    expect(capacity('main-side')).toBe(3)
  })
})

describe('openInFocused', () => {
  it('an empty sessionId clears every pane but keeps the layout', () => {
    const state: PaneState = { v: 1, layout: 'cols-3', panes: [{ sessionId: 'a' }], focused: 'a' }
    const frozen = structuredClone(state)
    const result = openInFocused(state, '')
    expect(result).toEqual({ v: 1, layout: 'cols-3', panes: [], focused: '' })
    expect(state).toEqual(frozen)
  })

  it('moves focus instead of duplicating a session already open elsewhere', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a'
    }
    const result = openInFocused(state, 'b')
    expect(result.panes).toEqual([{ sessionId: 'a' }, { sessionId: 'b' }])
    expect(result.focused).toBe('b')
  })

  it('creates the first pane when there are none', () => {
    const result = openInFocused(emptyState(), 'a')
    expect(result.panes).toEqual([{ sessionId: 'a' }])
    expect(result.focused).toBe('a')
  })

  it('replaces the focused pane session in place otherwise', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'b'
    }
    const frozen = structuredClone(state)
    const result = openInFocused(state, 'c')
    expect(result.panes).toEqual([{ sessionId: 'a' }, { sessionId: 'c' }])
    expect(result.focused).toBe('c')
    expect(state).toEqual(frozen)
  })
})

describe('openInNewPane', () => {
  it('does not duplicate a session already open, just refocuses it', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a'
    }
    const result = openInNewPane(state, 'b')
    expect(result.panes.length).toBe(2)
    expect(result.focused).toBe('b')
  })

  it('appends a pane when there is room', () => {
    const state: PaneState = { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' }
    const result = openInNewPane(state, 'b')
    expect(result.panes).toEqual([{ sessionId: 'a' }, { sessionId: 'b' }])
    expect(result.layout).toBe('cols-2')
    expect(result.focused).toBe('b')
  })

  it('grows the layout one step when full', () => {
    const state: PaneState = {
      v: 1,
      layout: 'single',
      panes: [{ sessionId: 'a' }],
      focused: 'a'
    }
    const result = openInNewPane(state, 'b')
    expect(result.layout).toBe('cols-2')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'b'])
  })

  it('replaces the focused pane when already at the top layout', () => {
    const state: PaneState = {
      v: 1,
      layout: 'grid-2x2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
      focused: 'c'
    }
    const result = openInNewPane(state, 'e')
    expect(result.layout).toBe('grid-2x2')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'b', 'e', 'd'])
    expect(result.focused).toBe('e')
  })
})

describe('insertPane', () => {
  const two: PaneState = {
    v: 1,
    layout: 'cols-2',
    panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
    focused: 'a'
  }

  it('inserts at the given index and takes the layout it is told to', () => {
    const frozen = structuredClone(two)
    const result = insertPane(two, 'c', 1, 'main-side')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'c', 'b'])
    expect(result.layout).toBe('main-side')
    expect(result.focused).toBe('c')
    expect(two).toEqual(frozen)
  })

  it('inserts at the very start and at the very end', () => {
    expect(insertPane(two, 'c', 0, 'cols-3').panes.map((p) => p.sessionId)).toEqual([
      'c',
      'a',
      'b'
    ])
    expect(insertPane(two, 'c', 2, 'cols-3').panes.map((p) => p.sessionId)).toEqual([
      'a',
      'b',
      'c'
    ])
  })

  it('creates the first pane from an empty state', () => {
    const result = insertPane(emptyState(), 'a', 0, 'single')
    expect(result.panes).toEqual([{ sessionId: 'a' }])
    expect(result.layout).toBe('single')
    expect(result.focused).toBe('a')
  })

  it('reaches grid-2x2, which the auto-grow ladder alone never chooses deliberately', () => {
    const three: PaneState = {
      v: 1,
      layout: 'cols-3',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
      focused: 'a'
    }
    const result = insertPane(three, 'd', 3, 'grid-2x2')
    expect(result.layout).toBe('grid-2x2')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('moves focus instead of duplicating a session already open', () => {
    const result = insertPane(two, 'b', 0, 'cols-3')
    expect(result.panes).toEqual(two.panes)
    expect(result.layout).toBe('cols-2')
    expect(result.focused).toBe('b')
  })

  it('replaces in place when the target layout has no room left', () => {
    const three: PaneState = {
      v: 1,
      layout: 'main-side',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
      focused: 'a'
    }
    const result = insertPane(three, 'd', 1, 'main-side')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'd', 'c'])
    expect(result.layout).toBe('main-side')
    expect(result.focused).toBe('d')
  })

  it('clamps an out-of-range index instead of leaving a hole', () => {
    expect(insertPane(two, 'c', 99, 'cols-3').panes.map((p) => p.sessionId)).toEqual([
      'a',
      'b',
      'c'
    ])
    expect(insertPane(two, 'c', -5, 'cols-3').panes.map((p) => p.sessionId)).toEqual([
      'c',
      'a',
      'b'
    ])
  })

  it('drops the sizes of both axes when it adds a pane', () => {
    const withSizes = setSizes(two, { cols: [0.3, 0.7], rows: [0.4, 0.6] })
    const result = insertPane(withSizes, 'c', 1, 'main-side')
    expect(result.sizes).toBeUndefined()
  })

  it('keeps sizes when it only replaces in place', () => {
    const withSizes = setSizes(
      {
        v: 1,
        layout: 'main-side',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
        focused: 'a'
      },
      { cols: [0.6, 0.4, 0.4] }
    )
    const result = insertPane(withSizes, 'd', 1, 'main-side')
    expect(result.sizes?.cols).toEqual([0.6 / 1.4, 0.4 / 1.4, 0.4 / 1.4])
  })
})

describe('closePane', () => {
  it('focuses the previous pane when the focused one closes', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-3',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
      focused: 'b'
    }
    const frozen = structuredClone(state)
    const result = closePane(state, 'b')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'c'])
    expect(result.focused).toBe('a')
    expect(state).toEqual(frozen)
  })

  it('focuses the new first pane when index 0 was focused and closes', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a'
    }
    const result = closePane(state, 'a')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['b'])
    expect(result.focused).toBe('b')
  })

  it('leaves focus untouched when the closed pane was not focused', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a'
    }
    const result = closePane(state, 'b')
    expect(result.focused).toBe('a')
  })

  it('returns to single with no panes and no focus once it empties out', () => {
    const state: PaneState = { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' }
    const result = closePane(state, 'a')
    expect(result).toEqual({ v: 1, layout: 'single', panes: [], focused: '' })
  })

  it('is a no-op for a session that is not open', () => {
    const state: PaneState = { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' }
    expect(closePane(state, 'z')).toEqual(state)
  })

  const three = (layout: 'main-side' | 'side-main'): PaneState => ({
    v: 1,
    layout,
    panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
    focused: 'b',
    sizes: { cols: [0.7, 0.3], rows: [0.4, 0.6] }
  })

  it('keeps the remaining two stacked when the big pane of main-side closes', () => {
    const result = closePane(three('main-side'), 'a')
    expect(result.layout).toBe('rows-2')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['b', 'c'])
    expect(result.sizes).toBeUndefined()
  })

  it('keeps the remaining two stacked when the big pane of side-main closes', () => {
    const result = closePane(three('side-main'), 'c')
    expect(result.layout).toBe('rows-2')
    expect(result.panes.map((p) => p.sessionId)).toEqual(['a', 'b'])
  })

  it('keeps main-side/side-main when a stacked pane closes', () => {
    expect(closePane(three('main-side'), 'b').layout).toBe('main-side')
    expect(closePane(three('side-main'), 'a').layout).toBe('side-main')
  })
})

describe('setFocus', () => {
  it('focuses a session that is actually in a pane', () => {
    const state: PaneState = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a'
    }
    expect(setFocus(state, 'b').focused).toBe('b')
  })

  it('leaves the state unchanged when the session has no pane', () => {
    const state: PaneState = { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' }
    expect(setFocus(state, 'z')).toEqual(state)
  })
})

describe('setLayout', () => {
  it('trims excess panes from the end, keeping the focused one', () => {
    const state: PaneState = {
      v: 1,
      layout: 'grid-2x2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
      focused: 'd'
    }
    const frozen = structuredClone(state)
    const result = setLayout(state, 'cols-2')
    expect(result.panes.length).toBe(2)
    expect(result.panes.some((p) => p.sessionId === 'd')).toBe(true)
    expect(result.focused).toBe('d')
    expect(state).toEqual(frozen)
  })

  it('keeps the panes and just swaps the layout when there is room', () => {
    const state: PaneState = { v: 1, layout: 'single', panes: [{ sessionId: 'a' }], focused: 'a' }
    const result = setLayout(state, 'cols-3')
    expect(result.panes).toEqual([{ sessionId: 'a' }])
    expect(result.layout).toBe('cols-3')
  })

  it('falls back to the first pane when the focused one is not among the trimmed panes', () => {
    const state: PaneState = {
      v: 1,
      layout: 'grid-2x2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
      focused: 'a'
    }
    const result = setLayout(state, 'single')
    expect(result.panes).toEqual([{ sessionId: 'a' }])
    expect(result.focused).toBe('a')
  })
})

describe('normalize', () => {
  const known = ['a', 'b', 'c']

  it('recovers from a wrong v', () => {
    const result = normalize({ v: 99, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' }, known)
    expect(result.v).toBe(1)
    expect(result.panes).toEqual([{ sessionId: 'a' }])
  })

  it('falls back to single on an unknown layout', () => {
    const result = normalize(
      { v: 1, layout: 'nonsense', panes: [{ sessionId: 'a' }], focused: 'a' },
      known
    )
    expect(result.layout).toBe('single')
  })

  it('treats a non-array panes as empty', () => {
    expect(normalize({ v: 1, layout: 'cols-2', panes: 'oops', focused: '' }, known)).toEqual(
      emptyState()
    )
  })

  it('drops panes whose session no longer exists', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'ghost' }],
        focused: 'a'
      },
      known
    )
    expect(result.panes).toEqual([{ sessionId: 'a' }])
  })

  it('deduplicates, keeping the first occurrence', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'a' }, { sessionId: 'b' }],
        focused: 'b'
      },
      known
    )
    expect(result.panes).toEqual([{ sessionId: 'a' }, { sessionId: 'b' }])
  })

  it('cuts to the capacity of the layout', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
        focused: 'a'
      },
      known
    )
    expect(result.panes.length).toBe(2)
  })

  it('picks the first pane as focus when focused points nowhere', () => {
    const result = normalize(
      { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }, { sessionId: 'b' }], focused: 'ghost' },
      known
    )
    expect(result.focused).toBe('a')
  })

  it('never throws on outright garbage and settles on emptyState', () => {
    expect(normalize(null, known)).toEqual(emptyState())
    expect(normalize(undefined, known)).toEqual(emptyState())
    expect(normalize('garbage', known)).toEqual(emptyState())
    expect(normalize(42, known)).toEqual(emptyState())
    expect(normalize({}, known)).toEqual(emptyState())
    expect(normalize({ panes: [{}, { sessionId: 123 }, { sessionId: '' }] }, known)).toEqual(
      emptyState()
    )
  })

  it('does not mutate the input it is given', () => {
    const input = {
      v: 1,
      layout: 'cols-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'a' }],
      focused: 'a'
    }
    const frozen = structuredClone(input)
    normalize(input, known)
    expect(input).toEqual(frozen)
  })

  it('round-trips valid sizes, normalized to sum to 1', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
        focused: 'a',
        sizes: { cols: [1, 3] }
      },
      known
    )
    expect(result.sizes?.cols).toEqual([0.25, 0.75])
  })

  it('drops an axis whose length does not match the sanitized pane count', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-3',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
        focused: 'a',
        // Two fractions for three panes — length mismatch.
        sizes: { cols: [0.5, 0.5] }
      },
      known
    )
    expect(result.sizes).toBeUndefined()
  })

  it('drops an axis containing a NaN', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
        focused: 'a',
        sizes: { cols: [NaN, 1] }
      },
      known
    )
    expect(result.sizes).toBeUndefined()
  })

  it('drops an axis containing a zero', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'cols-2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
        focused: 'a',
        sizes: { cols: [0, 1] }
      },
      known
    )
    expect(result.sizes).toBeUndefined()
  })

  it('keeps grid fractions, which are per track and not per pane', () => {
    // Four panes share two columns and two rows in a 2x2, so an axis is validated
    // against the track count. Validating against the pane count instead threw every
    // grid fraction away on restore, and the splitters reset to equal on each restart.
    const result = normalize(
      {
        v: 1,
        layout: 'grid-2x2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
        focused: 'a',
        sizes: { cols: [0.6, 0.4], rows: [0.7, 0.3] }
      },
      ['a', 'b', 'c', 'd']
    )
    expect(result.sizes?.cols).toEqual([0.6, 0.4])
    expect(result.sizes?.rows).toEqual([0.7, 0.3])
  })

  it('still drops a grid axis with the wrong number of tracks', () => {
    const result = normalize(
      {
        v: 1,
        layout: 'grid-2x2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
        focused: 'a',
        sizes: { cols: [0.25, 0.25, 0.25, 0.25] }
      },
      ['a', 'b', 'c', 'd']
    )
    expect(result.sizes).toBeUndefined()
  })

  it('drops an axis whose length matched the raw panes but not the sanitized ones', () => {
    // Three raw panes, one of them a ghost session — sanitizing drops it to two,
    // so a three-long cols axis (valid against the raw list) must still be dropped.
    const result = normalize(
      {
        v: 1,
        layout: 'cols-3',
        panes: [{ sessionId: 'a' }, { sessionId: 'ghost' }, { sessionId: 'b' }],
        focused: 'a',
        sizes: { cols: [1, 1, 1] }
      },
      known
    )
    expect(result.sizes).toBeUndefined()
  })
})

describe('setSizes', () => {
  const base: PaneState = {
    v: 1,
    layout: 'cols-2',
    panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
    focused: 'a'
  }

  it('sets and normalizes the cols axis, leaving the rest untouched', () => {
    const frozen = structuredClone(base)
    const result = setSizes(base, { cols: [1, 1] })
    expect(result.sizes).toEqual({ cols: [0.5, 0.5] })
    expect(result.panes).toEqual(base.panes)
    expect(base).toEqual(frozen)
  })

  it('normalizes an uneven split', () => {
    const result = setSizes(base, { cols: [1, 4] })
    expect(result.sizes?.cols).toEqual([0.2, 0.8])
  })

  it('drops sizes entirely when given an empty axis and nothing else', () => {
    const withSizes = setSizes(base, { cols: [0.5, 0.5] })
    const result = setSizes(withSizes, { cols: [] })
    expect(result.sizes).toBeUndefined()
  })
})

describe('sizes discarded on pane-count changes', () => {
  it('closePane drops the cols axis', () => {
    const withSizes = setSizes(
      { v: 1, layout: 'cols-3', panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }], focused: 'a' },
      { cols: [0.2, 0.3, 0.5] }
    )
    const result = closePane(withSizes, 'b')
    expect(result.sizes).toBeUndefined()
  })

  it('openInNewPane drops the cols axis when it appends a pane', () => {
    const withSizes = setSizes(
      { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }], focused: 'a' },
      { cols: [1] }
    )
    const result = openInNewPane(withSizes, 'b')
    expect(result.sizes).toBeUndefined()
  })

  it('openInNewPane keeps sizes when it only moves focus to an already-open pane', () => {
    const withSizes = setSizes(
      { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }, { sessionId: 'b' }], focused: 'a' },
      { cols: [0.3, 0.7] }
    )
    const result = openInNewPane(withSizes, 'b')
    expect(result.sizes?.cols).toEqual([0.3, 0.7])
  })

  it('setLayout drops the cols axis when it trims panes', () => {
    const withSizes = setSizes(
      {
        v: 1,
        layout: 'grid-2x2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
        focused: 'a'
      },
      { cols: [0.25, 0.25, 0.25, 0.25] }
    )
    const result = setLayout(withSizes, 'cols-2')
    expect(result.sizes).toBeUndefined()
  })

  it('closePane drops the rows axis too', () => {
    const withSizes = setSizes(
      {
        v: 1,
        layout: 'grid-2x2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }],
        focused: 'a'
      },
      { cols: [0.5, 0.5, 0.5, 0.5], rows: [0.5, 0.5, 0.5, 0.5] }
    )
    const result = closePane(withSizes, 'b')
    expect(result.sizes).toBeUndefined()
  })

  it('setLayout drops the rows axis when the number of rows changes at equal pane count', () => {
    // cols-3 -> main-side keeps all three panes but goes from one row to two, and
    // from three columns to two: both axes stop describing the layout.
    const withSizes = setSizes(
      {
        v: 1,
        layout: 'cols-3',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
        focused: 'a'
      },
      { cols: [0.2, 0.3, 0.5], rows: [1, 1, 1] }
    )
    const result = setLayout(withSizes, 'main-side')
    expect(result.sizes).toBeUndefined()
  })

  it('setLayout keeps both axes when the shape does not change at all', () => {
    // grid-2x2 -> main-side with three panes: two columns and two rows either way.
    const withSizes = setSizes(
      {
        v: 1,
        layout: 'grid-2x2',
        panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
        focused: 'a'
      },
      { cols: [0.5, 0.5, 0.5], rows: [0.5, 0.5, 0.5] }
    )
    const result = setLayout(withSizes, 'main-side')
    expect(result.sizes?.cols).toEqual([1 / 3, 1 / 3, 1 / 3])
    expect(result.sizes?.rows).toEqual([1 / 3, 1 / 3, 1 / 3])
  })

  it('setLayout keeps sizes when the pane count does not change', () => {
    const withSizes = setSizes(
      { v: 1, layout: 'single', panes: [{ sessionId: 'a' }], focused: 'a' },
      { cols: [1] }
    )
    const result = setLayout(withSizes, 'cols-3')
    expect(result.sizes?.cols).toEqual([1])
  })
})

describe('movePane / swapPanes', () => {
  const three = { v: 1 as const, layout: 'cols-3' as const, panes: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }], focused: 'a' }

  it('takes the pane out and puts it back at the index among the others', () => {
    const next = movePane(three, 'c', 0, 'cols-3')
    expect(next.panes.map((p) => p.sessionId)).toEqual(['c', 'a', 'b'])
    expect(next.focused).toBe('c')
  })

  it('can change the shape: c under a makes a left stack', () => {
    const next = movePane(three, 'c', 1, 'side-main')
    expect(next.layout).toBe('side-main')
    expect(next.panes.map((p) => p.sessionId)).toEqual(['a', 'c', 'b'])
  })

  it('drops sizes on an axis whose track count changed, keeps them otherwise', () => {
    const sized = { ...three, sizes: { cols: [0.5, 0.25, 0.25] } }
    expect(movePane(sized, 'c', 0, 'cols-3').sizes).toEqual({ cols: [0.5, 0.25, 0.25] })
    expect(movePane(sized, 'c', 1, 'side-main').sizes).toBeUndefined()
  })

  it('stacks a lone pane into rows-2 and restores the stack’s row sizes', () => {
    const one: PaneState = { v: 1, layout: 'single', panes: [{ sessionId: 'a' }], focused: 'a' }
    const next = insertPane(one, 'x', 0, 'rows-2')
    expect(next.layout).toBe('rows-2')
    expect(next.panes.map((p) => p.sessionId)).toEqual(['x', 'a'])
    const restored = normalize({ ...next, sizes: { rows: [1, 3], cols: [1, 1] } }, ['a', 'x'])
    expect(restored.sizes).toEqual({ rows: [0.25, 0.75] })
  })

  it('reorders within a rows-2 stack and keeps its row sizes', () => {
    const stack: PaneState = {
      v: 1,
      layout: 'rows-2',
      panes: [{ sessionId: 'a' }, { sessionId: 'b' }],
      focused: 'a',
      sizes: { rows: [0.3, 0.7] }
    }
    const next = movePane(stack, 'a', 1, 'rows-2')
    expect(next.panes.map((p) => p.sessionId)).toEqual(['b', 'a'])
    expect(next.layout).toBe('rows-2')
    expect(next.sizes).toEqual({ rows: [0.3, 0.7] })
    // Into columns, the row axis no longer exists.
    expect(movePane(stack, 'a', 1, 'cols-2').sizes).toBeUndefined()
  })

  it('ignores a pane that is not open or a layout too small for the panes', () => {
    expect(movePane(three, 'z', 0, 'cols-3')).toBe(three)
    expect(movePane(three, 'a', 0, 'cols-2')).toBe(three)
  })

  it('swaps two panes and keeps layout and sizes', () => {
    const sized = { ...three, sizes: { cols: [0.5, 0.25, 0.25] } }
    const next = swapPanes(sized, 'c', 'a')
    expect(next.panes.map((p) => p.sessionId)).toEqual(['c', 'b', 'a'])
    expect(next.sizes).toEqual(sized.sizes)
    expect(next.focused).toBe('c')
    expect(swapPanes(three, 'a', 'a')).toBe(three)
  })
})

describe('restoreOver', () => {
  const saved: PaneState = { v: 1, layout: 'cols-2', panes: [{ sessionId: 'a' }, { sessionId: 'b' }], focused: 'b' }

  it('applies the saved layout to a window with nothing open', () => {
    expect(restoreOver(emptyState(), saved, 'a')).toBe(saved)
  })

  it('keeps a pane opened while the window was loading, beside the saved ones', () => {
    const early = openInFocused(emptyState(), 'launched')
    const out = restoreOver(early, saved, 'a')
    expect(out.panes.map((p) => p.sessionId)).toEqual(['a', 'b', 'launched'])
    expect(out.layout).toBe('cols-3')
    expect(out.focused).toBe('launched')
  })

  it('keeps the early pane alone when nothing was saved', () => {
    const early = openInFocused(emptyState(), 'launched')
    expect(restoreOver(early, emptyState(), 'a')).toBe(early)
  })

  it('does not open a chat twice when the early one was also saved', () => {
    const early = openInFocused(emptyState(), 'b')
    const out = restoreOver(early, saved)
    expect(out.panes.map((p) => p.sessionId)).toEqual(['a', 'b'])
    expect(out.focused).toBe('b')
  })

  it('opens the fallback chat when neither left anything open', () => {
    const out = restoreOver(emptyState(), emptyState(), 'a')
    expect(out.panes).toEqual([{ sessionId: 'a' }])
    expect(out.focused).toBe('a')
  })

  it('stays empty with no fallback', () => {
    expect(restoreOver(emptyState(), emptyState()).panes).toEqual([])
  })
})
