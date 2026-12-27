import { describe, expect, it } from 'vitest'
import { barOverlay, droppedBounds, isOutside, sizeToRemember } from './chat-popout-pure'

const area = { x: 0, y: 0, width: 1920, height: 1040 }
const size = { width: 960, height: 680 }

describe('droppedBounds', () => {
  it('puts the bar under the cursor', () => {
    expect(droppedBounds({ x: 500, y: 200 }, size, area)).toEqual({ x: 380, y: 180, ...size })
  })
  it('keeps the whole window on the display it was dropped on', () => {
    expect(droppedBounds({ x: 1900, y: 1030 }, size, area)).toEqual({ x: 960, y: 360, ...size })
    // A display to the left of the main one has negative coordinates.
    const left = { x: -1280, y: 0, width: 1280, height: 984 }
    expect(droppedBounds({ x: -1270, y: 5 }, size, left)).toEqual({ x: -1280, y: 0, ...size })
  })
  it('shrinks a window larger than the display', () => {
    expect(droppedBounds({ x: 10, y: 10 }, { width: 3000, height: 2000 }, area)).toEqual(area)
  })
})

describe('sizeToRemember', () => {
  const opened = { width: 965, height: 684 }
  it('does not grow a window nobody resized', () => {
    expect(sizeToRemember(size, opened, opened)).toEqual(size)
    expect(sizeToRemember(size, opened, { width: 966, height: 683 })).toEqual(size)
  })
  it('keeps the size the user gave it', () => {
    expect(sizeToRemember(size, opened, { width: 1200, height: 684 })).toEqual({ width: 1200, height: 684 })
  })
})

describe('isOutside', () => {
  const r = { x: 100, y: 100, width: 200, height: 100 }
  it('tells a point in the window from one past its edges', () => {
    expect(isOutside({ x: 100, y: 100 }, r)).toBe(false)
    expect(isOutside({ x: 299, y: 199 }, r)).toBe(false)
    expect(isOutside({ x: 300, y: 150 }, r)).toBe(true)
    expect(isOutside({ x: 150, y: 99 }, r)).toBe(true)
  })
})

describe('barOverlay', () => {
  it('follows the theme and the page zoom', () => {
    expect(barOverlay('dark', 1).height).toBe(39)
    expect(barOverlay('dark', 1.25).height).toBe(49)
    expect(barOverlay('light', 1).symbolColor).not.toBe(barOverlay('dark', 1).symbolColor)
  })
})
