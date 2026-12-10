import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { Pane } from '../lib/panes'

/**
 * The main window's keyboard shortcuts, one window-level keydown listener registered once.
 * It reads the refs it is given at key time, so the actions it calls are always the
 * latest ones; `setFocus` and `closePane` are usePanes' stable callbacks.
 */
export function useGlobalShortcuts({
  setPaletteOpen,
  setShortcutsOpen,
  createSessionRef,
  panesRef,
  activeIdRef,
  setFocus,
  closePane
}: {
  setPaletteOpen: Dispatch<SetStateAction<boolean>>
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>
  createSessionRef: MutableRefObject<(projectPath?: string) => void>
  panesRef: MutableRefObject<Pane[]>
  activeIdRef: MutableRefObject<string>
  setFocus: (sessionId: string) => void
  closePane: (sessionId: string) => void
}): void {
  // Global shortcuts: Ctrl/Cmd-K toggles the command palette, Ctrl/Cmd-N starts a new
  // chat, Ctrl/Cmd-/ shows the shortcut sheet, Ctrl/Cmd-1..3 focuses a pane by position,
  // Ctrl/Cmd-Shift-W closes the focused pane. Anything added here belongs in
  // lib/shortcuts.ts too — that is what the sheet reads, and it cannot tell that a key
  // has moved. None of these filter by event target (matching Ctrl-K/N above) — none of them
  // type a literal character, so stealing them from a focused input/textarea/xterm is
  // harmless, and bubbling order means xterm's own handler (on the terminal element)
  // already ran by the time this window-level listener sees the event.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        createSessionRef.current()
      } else if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        // Toggles, like the palette: the same key that asked for the sheet puts it away.
        e.preventDefault()
        setShortcutsOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && ['1', '2', '3'].includes(e.key)) {
        // Focus the 1st/2nd/3rd pane by position. A no-op past the end of `panes`
        // (e.g. Ctrl+3 with a single pane open) — nothing to focus, so don't preventDefault
        // and let the key fall through to whatever's typing it.
        const pane = panesRef.current[Number(e.key) - 1]
        if (pane) {
          e.preventDefault()
          setFocus(pane.sessionId)
        }
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'w') {
        // Close the focused pane only — just removes it from the layout, same as the
        // sidebar's close affordance; the session/chat itself is untouched. Closing the
        // last remaining pane correctly lands back on the welcome pane (closePane's job).
        if (activeIdRef.current) {
          e.preventDefault()
          closePane(activeIdRef.current)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
