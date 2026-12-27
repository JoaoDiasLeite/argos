import type { Rectangle } from 'electron'

/** Height of the pop-out's own title bar, in page pixels: the chat's header (Popout.css). */
export const POPOUT_BAR_HEIGHT = 40

/** Where the cursor sits on a window that was just dropped: on its bar, clear of the name. */
const GRIP = { x: 120, y: POPOUT_BAR_HEIGHT / 2 }

/** Bounds for a window dropped at `cursor`, its bar under it, kept inside the work area. */
export function droppedBounds(
  cursor: { x: number; y: number },
  size: { width: number; height: number },
  area: Rectangle
): Rectangle {
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max)
  return {
    x: Math.round(clamp(cursor.x - GRIP.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(cursor.y - GRIP.y, area.y, area.y + area.height - height)),
    width,
    height
  }
}

/**
 * The size to remember when the window closes. Windows opens a window without a native title
 * bar a few pixels larger than it was asked to be, more on a scaled display, so remembering
 * what it measures would make it grow at every opening. One nobody resized (still `opened`,
 * give or take the rounding of a move between displays) keeps the size that was asked for.
 */
export function sizeToRemember(
  asked: { width: number; height: number },
  opened: { width: number; height: number },
  now: { width: number; height: number }
): { width: number; height: number } {
  const same = Math.abs(now.width - opened.width) <= 3 && Math.abs(now.height - opened.height) <= 3
  return same ? { width: asked.width, height: asked.height } : { width: now.width, height: now.height }
}

export function isOutside(point: { x: number; y: number }, r: Rectangle): boolean {
  return point.x < r.x || point.y < r.y || point.x >= r.x + r.width || point.y >= r.y + r.height
}

/** The native window buttons drawn over the bar (Windows and Linux). `zoom` is the page's. */
export function barOverlay(theme: string | undefined, zoom: number): Electron.TitleBarOverlay {
  return {
    // The bar's own colour shows through, whatever palette is on.
    color: '#00000000',
    symbolColor: theme === 'light' ? '#3d3a35' : '#d6d2ca',
    // One pixel short, so the bar's bottom border runs under the buttons too.
    height: Math.max(1, Math.round(POPOUT_BAR_HEIGHT * zoom) - 1)
  }
}
