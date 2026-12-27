import type { HTMLAttributes } from 'react'

/**
 * What PaneGrid adds to its chats' headers. Every header is a drag handle, a lone pane's too:
 * it can be dragged out of the window. Only a split has a pane to close.
 */
export interface PaneHead {
  /** The chat's display name, as the drag ghost and the close button's label read it. */
  name: string
  /** Makes the header the pane's drag handle (draggable, onDragStart/End, title). */
  dragProps: HTMLAttributes<HTMLDivElement>
  /** Drops the pane from the layout. The chat and its CLI keep running. Only in a split. */
  onClosePane?: () => void
}
