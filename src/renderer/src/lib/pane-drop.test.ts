import { describe, it, expect } from 'vitest'
import { dropKindAt, dropLabel, dropPreview, paneRect, planDrop, SESSION_DRAG_TYPE, type DropKind } from './pane-drop'
import type { LayoutId } from './panes'
import { makeT } from '../../../shared/i18n'

const t = makeT('en')

// Thirds across: 100..200 | 200..300 | 300..400. Thirds down: 50..110 | 110..170 | 170..230.
const rect = { left: 100, width: 300, top: 50, height: 180 }
const MIDDLE = 250 // x inside the central band, where the vertical zones live
const MIDDLE_Y = 140 // y inside the central band, where 'center' lives

describe('SESSION_DRAG_TYPE', () => {
  it('is not a type the file drop path would ever see', () => {
    // Chat recognizes files by 'Files'; a custom type guarantees the two
    // drags never get confused.
    expect(SESSION_DRAG_TYPE).not.toBe('Files')
    expect(SESSION_DRAG_TYPE).not.toBe('text/plain')
  })
})

describe('dropKindAt', () => {
  it('splits the pane into thirds', () => {
    expect(dropKindAt(110, rect, true)).toBe('left')
    expect(dropKindAt(250, rect, true)).toBe('center')
    expect(dropKindAt(390, rect, true)).toBe('right')
  })

  it('puts the boundaries on the outer side of the centre', () => {
    expect(dropKindAt(199.9, rect, true)).toBe('left')
    expect(dropKindAt(200, rect, true)).toBe('center')
    expect(dropKindAt(299.9, rect, true)).toBe('center')
    expect(dropKindAt(300, rect, true)).toBe('right')
  })

  it('clamps a cursor outside the pane to the nearest edge zone', () => {
    expect(dropKindAt(0, rect, true)).toBe('left')
    expect(dropKindAt(9999, rect, true)).toBe('right')
  })

  it('offers only the centre when there is no room for another pane', () => {
    expect(dropKindAt(110, rect, false)).toBe('center')
    expect(dropKindAt(390, rect, false)).toBe('center')
  })

  it('never divides by a zero width', () => {
    expect(dropKindAt(100, { left: 100, width: 0 }, true)).toBe('center')
  })

  it('reads the pane as a single band when no clientY is given', () => {
    // The column-only caller keeps the behaviour it always had.
    expect(dropKindAt(MIDDLE, rect, true)).toBe('center')
  })

  it('opens the vertical zones inside the central band', () => {
    expect(dropKindAt(MIDDLE, rect, true, 60)).toBe('top')
    expect(dropKindAt(MIDDLE, rect, true, MIDDLE_Y)).toBe('center')
    expect(dropKindAt(MIDDLE, rect, true, 220)).toBe('bottom')
  })

  it('never lets the vertical zones eat into the side ones', () => {
    // Same y that would be 'top'/'bottom' in the middle, but over a side third:
    // columns are the common case and keep their full-height hit area.
    expect(dropKindAt(110, rect, true, 60)).toBe('left')
    expect(dropKindAt(110, rect, true, 220)).toBe('left')
    expect(dropKindAt(390, rect, true, 60)).toBe('right')
    expect(dropKindAt(390, rect, true, 220)).toBe('right')
  })

  it('puts the vertical boundaries on the outer side of the centre', () => {
    expect(dropKindAt(MIDDLE, rect, true, 109.9)).toBe('top')
    expect(dropKindAt(MIDDLE, rect, true, 110)).toBe('center')
    expect(dropKindAt(MIDDLE, rect, true, 169.9)).toBe('center')
    expect(dropKindAt(MIDDLE, rect, true, 170)).toBe('bottom')
  })

  it('clamps a cursor above or below the pane to the nearest vertical zone', () => {
    expect(dropKindAt(MIDDLE, rect, true, -9999)).toBe('top')
    expect(dropKindAt(MIDDLE, rect, true, 9999)).toBe('bottom')
  })

  it('offers only the centre vertically too when there is no room for another pane', () => {
    expect(dropKindAt(MIDDLE, rect, false, 60)).toBe('center')
    expect(dropKindAt(MIDDLE, rect, false, 220)).toBe('center')
  })

  it('never divides by a zero height', () => {
    expect(dropKindAt(MIDDLE, { left: 100, width: 300, top: 50, height: 0 }, true, 60)).toBe(
      'center'
    )
  })
})

const EDGES = ['left', 'right', 'top', 'bottom'] as const

/** A drop from the sidebar, or a move by the header with `fromPane`. */
const drop = (layout: LayoutId, ids: string, sessionId: string, target: string, kind: DropKind, maxPanes = 4) =>
  planDrop({
    paneIds: [...ids],
    targetIndex: ids.indexOf(target),
    sessionId,
    kind,
    maxPanes,
    layout,
    fromPane: ids.includes(sessionId)
  })
/** The arrangement as `layout:order`, or the plan's type when it is not one. */
const shape = (...args: Parameters<typeof drop>) => {
  const plan = drop(...args)
  return plan.type === 'insert' || plan.type === 'move' ? `${plan.layout}:${plan.order.join('')}` : plan.type
}

describe('planDrop: the chat lands on the edge it was dropped on', () => {
  // Every arrangement the grid can show, a stack counted once full.
  const SCREENS: [LayoutId, string][] = [
    ['single', 'a'],
    ['cols-2', 'ab'],
    ['rows-2', 'ab'],
    ['grid-2x2', 'ab'],
    ['cols-3', 'abc'],
    ['main-side', 'abc'],
    ['side-main', 'abc'],
    ['grid-2x2', 'abc'],
    ['grid-2x2', 'abcd']
  ]
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

  for (const [layout, ids] of SCREENS) {
    // 'x' opens from the sidebar while there is room; every open pane can also move.
    for (const dragged of [...(ids.length < 4 ? ['x'] : []), ...ids]) {
      for (const target of ids) {
        if (target === dragged) continue
        for (const kind of EDGES) {
          const plan = drop(layout, ids, dragged, target, kind)
          // The one edge with no layout: a third pane in a stack. PaneGrid does not offer it.
          if (plan.type === 'replace' && layout === 'rows-2' && (kind === 'top' || kind === 'bottom')) continue
          it(`${layout} ${ids}: ${dragged} on the ${kind} of ${target}`, () => {
            if (plan.type !== 'insert' && plan.type !== 'move') throw new Error(`planned a ${plan.type}`)
            const expected = new Set([...ids, dragged])
            expect(new Set(plan.order)).toEqual(expected)
            expect(plan.order).toHaveLength(expected.size)
            const at = (id: string) => paneRect(plan.layout, plan.order.length, plan.order.indexOf(id))
            const d = at(dragged)
            const o = at(target)
            const overlapX = Math.min(d.left + d.width, o.left + o.width) - Math.max(d.left, o.left)
            const overlapY = Math.min(d.top + d.height, o.top + o.height) - Math.max(d.top, o.top)
            // They share the border that was aimed at.
            if (kind === 'left') expect(near(d.left + d.width, o.left) && overlapY > 0).toBe(true)
            if (kind === 'right') expect(near(o.left + o.width, d.left) && overlapY > 0).toBe(true)
            if (kind === 'top') expect(near(d.top + d.height, o.top) && overlapX > 0).toBe(true)
            if (kind === 'bottom') expect(near(o.top + o.height, d.top) && overlapX > 0).toBe(true)
          })
        }
      }
    }
  }
})

describe('planDrop: opening from the sidebar', () => {
  it('opens the first pane when nothing is open', () => {
    expect(planDrop({ paneIds: [], targetIndex: 0, sessionId: 'x', kind: 'center', maxPanes: 4, layout: 'cols-2' })).toEqual({
      type: 'insert',
      sessionId: 'x',
      order: ['x'],
      layout: 'single'
    })
  })

  it('splits one or two panes without moving the others', () => {
    expect(shape('single', 'a', 'x', 'a', 'right')).toBe('cols-2:ax')
    expect(shape('single', 'a', 'x', 'a', 'top')).toBe('rows-2:xa')
    expect(shape('cols-2', 'ab', 'x', 'b', 'left')).toBe('cols-3:axb')
    // The stack goes on the side of the pane that was split; the other stays whole.
    expect(shape('cols-2', 'ab', 'x', 'a', 'top')).toBe('side-main:xab')
    expect(shape('cols-2', 'ab', 'x', 'b', 'bottom')).toBe('main-side:abx')
  })

  it('keeps a rows-2 stack whole beside a side drop, whichever pane was aimed at', () => {
    for (const target of ['a', 'b']) {
      expect(shape('rows-2', 'ab', 'x', target, 'left')).toBe('main-side:xab')
      expect(shape('rows-2', 'ab', 'x', target, 'right')).toBe('side-main:abx')
    }
  })

  it('splits the big pane of three in place, the stacked ones staying on their side', () => {
    // a big on the left, b over c on the right: x goes over a, b and c do not move.
    expect(shape('main-side', 'abc', 'x', 'a', 'top')).toBe('grid-2x2:xbac')
    expect(shape('side-main', 'abc', 'x', 'c', 'bottom')).toBe('grid-2x2:acbx')
    expect(shape('grid-2x2', 'abc', 'x', 'c', 'right')).toBe('grid-2x2:abcx')
  })

  it('opens a fourth pane on a side drop too, instead of replacing the chat there', () => {
    expect(shape('cols-3', 'abc', 'x', 'a', 'right')).toBe('grid-2x2:axbc')
    expect(shape('cols-3', 'abc', 'x', 'c', 'right')).toBe('grid-2x2:abcx')
  })

  it('replaces on the centre, on a full stack’s ends and when there is no room', () => {
    expect(drop('cols-2', 'ab', 'x', 'b', 'center')).toEqual({ type: 'replace', index: 1 })
    expect(drop('rows-2', 'ab', 'x', 'a', 'top')).toEqual({ type: 'replace', index: 0 })
    expect(drop('grid-2x2', 'abcd', 'x', 'c', 'top')).toEqual({ type: 'replace', index: 2 })
    expect(drop('cols-3', 'abc', 'x', 'c', 'right', 3)).toEqual({ type: 'replace', index: 2 })
  })

  it('never duplicates a chat already open: it moves focus, or does nothing on itself', () => {
    const open = { paneIds: ['a', 'b'], sessionId: 'b', maxPanes: 4, layout: 'cols-2' as const }
    expect(planDrop({ ...open, targetIndex: 0, kind: 'top' })).toEqual({ type: 'focus', sessionId: 'b' })
    expect(planDrop({ ...open, targetIndex: 1, kind: 'right' })).toEqual({ type: 'none' })
  })
})

describe('planDrop: moving a pane by its header', () => {
  it('does nothing on itself and swaps on another pane’s centre', () => {
    expect(drop('cols-2', 'ab', 'a', 'a', 'left')).toEqual({ type: 'none' })
    expect(drop('cols-2', 'ab', 'a', 'b', 'center')).toEqual({ type: 'swap', sessionId: 'a', withSessionId: 'b' })
  })

  it('moves to a side', () => {
    expect(shape('cols-3', 'abc', 'c', 'a', 'left')).toBe('cols-3:cab')
    expect(shape('cols-3', 'abc', 'a', 'c', 'right')).toBe('cols-3:bca')
  })

  it('stacks on the side the target is on, not on the side its index suggests', () => {
    // b and c are stacked on the right: a dropped on b stays on the right with it.
    expect(shape('main-side', 'abc', 'a', 'b', 'top')).toBe('main-side:cab')
    expect(shape('side-main', 'abc', 'c', 'a', 'bottom')).toBe('side-main:acb')
  })

  it('keeps the stack when the big pane moves to its other side', () => {
    expect(shape('main-side', 'abc', 'a', 'c', 'right')).toBe('side-main:bca')
    expect(shape('side-main', 'abc', 'c', 'a', 'left')).toBe('main-side:cab')
  })

  it('moves within a full grid on every edge', () => {
    // d over a: they share the left column, b and c take the right one.
    expect(shape('grid-2x2', 'abcd', 'd', 'a', 'top')).toBe('grid-2x2:dbac')
    expect(shape('grid-2x2', 'abcd', 'a', 'd', 'left')).toBe('grid-2x2:bcad')
  })
})

describe('dropPreview', () => {
  it('covers the place the chat will have, not half of the pane under the cursor', () => {
    const screen = { paneIds: ['a', 'b'], layout: 'rows-2' as const }
    const plan = planDrop({ ...screen, targetIndex: 1, sessionId: 'x', kind: 'left', maxPanes: 4 })
    // Beside a stack the new chat takes the whole left column.
    expect(dropPreview(plan, screen)).toEqual({ left: 0, width: 0.5, top: 0, height: 1 })
  })

  it('covers the target for a replace, a swap or a focus, at its real size', () => {
    const screen = { paneIds: ['a', 'b'], layout: 'cols-2' as const, sizes: { cols: [0.25, 0.75], rows: [1] } }
    const b = { left: 0.25, width: 0.75, top: 0, height: 1 }
    expect(dropPreview({ type: 'replace', index: 1 }, screen)).toEqual(b)
    expect(dropPreview({ type: 'swap', sessionId: 'a', withSessionId: 'b' }, screen)).toEqual(b)
    expect(dropPreview({ type: 'focus', sessionId: 'b' }, screen)).toEqual(b)
    expect(dropPreview({ type: 'none' }, screen)).toBeNull()
  })
})

describe('dropLabel', () => {
  const label = (...args: Parameters<typeof drop>) => dropLabel(drop(...args), t)

  it('says what will happen before the drop', () => {
    expect(label('cols-2', 'ab', 'x', 'a', 'left')).toBe('Open in split view')
    expect(label('cols-2', 'ab', 'x', 'a', 'center')).toBe('Open here')
    expect(dropLabel({ type: 'focus', sessionId: 'a' }, t)).toBe('Already open')
  })

  it('names the grid, which costs height, but calls two stacked panes a split', () => {
    expect(label('cols-2', 'ab', 'x', 'a', 'top')).toBe('Open in grid')
    expect(label('cols-3', 'abc', 'x', 'a', 'left')).toBe('Open in grid')
    expect(label('single', 'a', 'x', 'a', 'top')).toBe('Open in split view')
  })

  it('names a move', () => {
    expect(label('cols-3', 'abc', 'a', 'b', 'center')).toBe('Swap')
    expect(label('cols-3', 'abc', 'a', 'c', 'right')).toBe('Move here')
    expect(label('cols-3', 'abc', 'a', 'b', 'bottom')).toBe('Move into grid')
    expect(label('cols-2', 'ab', 'a', 'b', 'bottom')).toBe('Move here')
  })
})
