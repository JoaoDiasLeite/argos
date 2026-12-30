import { useCallback, useEffect, useReducer, useRef, type RefObject } from 'react'
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm'
import { awayNews, type AwayNews } from '../lib/away-news'

/** Where the user left off: a line of the scrollback, that far below `anchor`. */
interface LeftAt {
  anchor: IMarker | undefined
  offset: number
  line: number
}

/**
 * Remembers the top of the CLI's input box, where what comes next will start. Not with a
 * marker there: a CLI erases and redraws those rows all the time, and xterm drops the markers
 * on them. The marker goes a screen higher, out of its reach, to follow the lines as old ones
 * fall off the scrollback; before there is a screen above, nothing has fallen off yet and the
 * plain line number holds.
 */
function leftAt(term: Terminal | null): LeftAt | null {
  const buf = term?.buffer.active
  if (!term || buf?.type !== 'normal') return null
  const cursor = buf.baseY + buf.cursorY
  const line = Math.max(0, cursor - 1)
  const offset = Math.min(line, term.rows)
  return { anchor: term.registerMarker(line - offset - cursor), offset, line }
}

/** That line's number now, or null when it is still on the last screen: nothing to go back to. */
function lineToReturnTo(term: Terminal | null, left: LeftAt | null): number | null {
  if (!term || !left || term.buffer.active.type !== 'normal') return null
  const line = left.anchor && !left.anchor.isDisposed ? left.anchor.line + left.offset : left.line
  return line < term.buffer.active.baseY ? line : null
}

/**
 * The notice a chat's own window shows when something came while it had no focus.
 *
 * `jump` goes to where the user left off and draws the "New" line there. Only a CLI that
 * writes into the terminal's own scrollback allows it: one that takes the whole screen (Claude
 * Code's fullscreen mode) keeps its history to itself, so there `jump` is null, as it is
 * when all that came still fits on the screen.
 */
export function useAwayNews(
  terminalId: string,
  termRef: RefObject<Terminal | null>,
  enabled: boolean,
  lineLabel: string
): { news: AwayNews; seen: () => void; jump: (() => void) | null } {
  const [news, dispatch] = useReducer(awayNews, { away: false, answers: 0, waiting: false })
  const leftRef = useRef<LeftAt | null>(null)
  const lineRef = useRef<IDecoration | undefined>(undefined)
  const pending = news.answers > 0 || news.waiting
  const pendingRef = useRef(pending)
  pendingRef.current = pending

  useEffect(() => {
    if (!enabled) return
    const api = window.electronAPI
    const leave = () => {
      // Unseen news keeps its mark: the place to go back to is where the user first left.
      if (!pendingRef.current) {
        lineRef.current?.dispose()
        lineRef.current = undefined
        leftRef.current?.anchor?.dispose()
        leftRef.current = leftAt(termRef.current)
      }
      dispatch({ type: 'leave' })
    }
    const back = () => dispatch({ type: 'return' })
    if (!document.hasFocus()) leave()
    window.addEventListener('blur', leave)
    window.addEventListener('focus', back)
    const offs = [
      api.onTerminalBusy((e) => {
        if (e.id === terminalId && !e.busy) dispatch({ type: 'idle' })
      }),
      api.onTerminalNotify((e) => {
        if (e.id === terminalId) dispatch({ type: 'waiting', waiting: e.reason !== null })
      })
    ]
    return () => {
      window.removeEventListener('blur', leave)
      window.removeEventListener('focus', back)
      offs.forEach((off) => off())
    }
  }, [enabled, terminalId, termRef])

  const seen = useCallback(() => dispatch({ type: 'seen' }), [])

  // Typing is having read it.
  useEffect(() => {
    if (!pending) return
    const sub = termRef.current?.onKey(seen)
    return () => sub?.dispose()
  }, [pending, seen, termRef])

  const jump = () => {
    const term = termRef.current
    const line = lineToReturnTo(term, leftRef.current)
    if (!term || line === null) return
    const buf = term.buffer.active
    lineRef.current?.dispose()
    lineRef.current = term.registerDecoration({
      marker: term.registerMarker(line - buf.baseY - buf.cursorY),
      width: term.cols
    })
    lineRef.current?.onRender((el) => {
      el.classList.add('chat-terminal-new-line')
      el.dataset.label = lineLabel
    })
    term.scrollToLine(Math.max(0, line - 1))
  }
  const canJump = pending && lineToReturnTo(termRef.current, leftRef.current) !== null
  return { news, seen, jump: canJump ? jump : null }
}
