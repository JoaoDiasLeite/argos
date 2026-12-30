import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import './PendingRuns.css'
import { SESSION_DRAG_TYPE } from '../lib/pane-drop'
import { setChatDragImage } from '../lib/drag-ghost'
import { fitChips } from '../lib/pending-bar-pure'
import { useT } from '../i18n'
import { WAIT_REASON_KEY, type WaitReason } from '../../../shared/wait-reason'
import { plural } from '../../../shared/i18n'

export interface PendingRun {
  /** The app session id of the chat. */
  id: string
  name: string
  /** True when the run is parked on a tool approval rather than just thinking. */
  attention?: boolean
  /** What it waits for, with `attention`. */
  reason?: WaitReason
  /** The run finished during this run of the app and its result hasn't been read yet. */
  done?: boolean
  /** Account the run is billed to, set only when it disambiguates — see App.tsx's
      pendingRuns. Undefined means "the account you're already on". */
  account?: string
}

interface Props {
  /** Already ordered: attention, working, done (selectPending in pending-bar-pure.ts). */
  runs: PendingRun[]
  onOpen: (id: string) => void
  /** Hide a live chip from the bar. Memory only: never stops the run, never marks it read. */
  onHide: (id: string) => void
  /** Mark finished chats read: they leave the bar and lose the sidebar dot. */
  onMarkRead: (ids: string[]) => void
  /** Same contract as Sidebar's `onSessionDrag`: the chat being dragged, or null when it ends. */
  onDrag?: (id: string | null) => void
}

/** The gap between chips, in px; kept in step with `.pending-runs-track` in the CSS. */
const GAP = 6

type Open = { kind: 'more' | 'done'; rect: DOMRect } | null

/**
 * Window-wide strip of chats that need a look, so you can leave a chat running, go do
 * something else, and still find your way back — the same role the server-tabs strip plays
 * for remote sessions.
 *
 * One line, never more. A chip each only for what is live: a chat waiting on you (first,
 * in --warn) or still working. What does not fit goes behind a "+N" pill that lists the
 * rest. Chats that finished during this run of the app fold into one "N finished" pill at
 * the end, whose list opens a chat, marks one read, or marks them all read.
 *
 * Hiding a live chip (×) only takes it off this bar, for that burst: it never stops the
 * run (that's the chat's own stop button) and never marks it read, and it comes back the
 * next time the chat starts working or asks for an approval (see App.tsx).
 */
export default function PendingRuns({ runs, onOpen, onHide, onMarkRead, onDrag }: Props) {
  const t = useT()
  const live = runs.filter((r) => !r.done)
  const done = runs.filter((r) => r.done)

  // How much of the line the chips may take, and how wide each would be on its own. The
  // widths come from an invisible copy of every chip (the measure layer below), so the
  // fit is the real one in either language and any font, not an estimate.
  const trackRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [trackWidth, setTrackWidth] = useState(0)
  const [widths, setWidths] = useState<number[]>([])
  const [moreWidth, setMoreWidth] = useState(0)
  const liveKey = live
    .map((r) => `${r.id}\u0000${r.name}\u0000${r.account ?? ''}\u0000${r.attention ? 1 : 0}`)
    .join('\u0001')

  useLayoutEffect(() => {
    const m = measureRef.current
    if (!m) return
    const chips = [...m.querySelectorAll<HTMLElement>('[data-measure="chip"]')]
    setWidths(chips.map((c) => Math.ceil(c.getBoundingClientRect().width)))
    const more = m.querySelector<HTMLElement>('[data-measure="more"]')
    setMoreWidth(more ? Math.ceil(more.getBoundingClientRect().width) : 0)
  }, [liveKey])

  const hasRuns = runs.length > 0
  useLayoutEffect(() => {
    const el = trackRef.current
    if (!el) return
    setTrackWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setTrackWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasRuns])

  const fit = widths.length === live.length ? fitChips(widths, trackWidth, GAP, moreWidth) : live.length
  const shown = live.slice(0, fit)
  const overflow = live.slice(fit)

  // One popover at a time, anchored under the pill that opened it. Fixed, not absolute:
  // the chip track clips (that is what keeps the bar on one line), and a list inside it
  // would be clipped with it.
  const [open, setOpen] = useState<Open>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const openKind = open?.kind
  const openCount = openKind === 'more' ? overflow.length : openKind === 'done' ? done.length : 0
  useEffect(() => {
    if (openKind && openCount === 0) setOpen(null)
  }, [openKind, openCount])
  useEffect(() => {
    if (!openKind) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element
      if (popRef.current?.contains(target)) return
      // The pill that opened it toggles it itself.
      if (target.closest?.('[data-pending-pill]')) return
      setOpen(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
    }
    const onResize = () => setOpen(null)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onResize)
    }
  }, [openKind])

  if (!hasRuns) return null

  const toggle = (kind: 'more' | 'done', el: HTMLElement) =>
    setOpen((cur) => (cur?.kind === kind ? null : { kind, rect: el.getBoundingClientRect() }))

  const stateText = (r: PendingRun) =>
    r.done ? t('ops.pending.done') : r.attention ? t(r.reason && r.reason !== 'input' ? WAIT_REASON_KEY[r.reason] : 'ops.pending.attention') : t('ops.pending.working')
  const tip = (r: PendingRun) =>
    [r.name, r.account ? t('ops.pending.onAccount', { account: r.account }) : null, stateText(r)]
      .filter(Boolean)
      .join(' · ')

  // One state per mark, in the sidebar's own language: a halo while it works, amber when
  // it waits for you, a tick once it is over.
  const mark = (r: PendingRun) =>
    r.done ? <TickIcon className="pending-run-tick" /> : <i className="pending-run-dot" aria-hidden="true" />

  const chip = (r: PendingRun, measuring = false) => (
    <span
      key={r.id}
      className={`pending-run ${r.attention ? 'attention' : 'working'}`}
      data-measure={measuring ? 'chip' : undefined}
      /* Dragging a pill onto the panes opens that chat beside the one on screen, exactly
         like dragging a sidebar row (see PaneGrid). For a chat on another account this is
         the only way to do it: the sidebar lists just the account you're on, and this bar
         is where every other account's runs surface. */
      draggable={!measuring}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_DRAG_TYPE, r.id)
        e.dataTransfer.effectAllowed = 'move'
        setChatDragImage(e, r.name, t)
        onDrag?.(r.id)
      }}
      onDragEnd={() => onDrag?.(null)}
    >
      <button
        type="button"
        className="pending-run-open"
        tabIndex={measuring ? -1 : undefined}
        onClick={() => onOpen(r.id)}
        title={tip(r)}
      >
        {mark(r)}
        <span className="pending-run-name">{r.name}</span>
        {r.account && <span className="pending-run-account">{r.account}</span>}
      </button>
      <button
        type="button"
        className="pending-run-close"
        tabIndex={measuring ? -1 : undefined}
        onClick={() => onHide(r.id)}
        title={t('ops.pending.hide')}
        aria-label={t('ops.pending.hideAria', { name: r.name })}
      >
        <CloseIcon />
      </button>
    </span>
  )

  const overflowAttention = overflow.some((r) => r.attention)
  const list = open?.kind === 'more' ? overflow : open?.kind === 'done' ? done : []
  const moreLabel = plural(t, 'ops.pending.more', overflow.length)

  return (
    <div className="pending-runs">
      <div className="pending-runs-track" ref={trackRef}>
        {shown.map((r) => chip(r))}
        {overflow.length > 0 && (
          <button
            type="button"
            data-pending-pill
            className={`pending-pill pending-more${overflowAttention ? ' attention' : ''}${open?.kind === 'more' ? ' open' : ''}`}
            title={moreLabel}
            aria-label={moreLabel}
            aria-haspopup="true"
            aria-expanded={open?.kind === 'more'}
            onClick={(e) => toggle('more', e.currentTarget)}
          >
            +{overflow.length}
          </button>
        )}
      </div>

      {done.length > 0 && (
        <button
          type="button"
          data-pending-pill
          className={`pending-pill pending-finished${live.length ? ' after-live' : ''}${open?.kind === 'done' ? ' open' : ''}`}
          title={t('ops.pending.finishedTitle')}
          aria-haspopup="true"
          aria-expanded={open?.kind === 'done'}
          onClick={(e) => toggle('done', e.currentTarget)}
        >
          <TickIcon className="pending-run-tick" />
          <span>{plural(t, 'ops.pending.finished', done.length)}</span>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      )}

      {/* Every live chip at its natural width, out of sight, for fitChips. */}
      <div className="pending-runs-measure" ref={measureRef} aria-hidden="true">
        {live.map((r) => chip(r, true))}
        <span className="pending-pill pending-more" data-measure="more">
          +{live.length}
        </span>
      </div>

      {open && list.length > 0 && (
        <div
          ref={popRef}
          className="pending-pop"
          role="dialog"
          aria-label={open.kind === 'done' ? t('ops.pending.finishedTitle') : moreLabel}
          style={
            open.kind === 'done'
              ? { top: open.rect.bottom + 6, right: Math.max(8, window.innerWidth - open.rect.right) }
              : { top: open.rect.bottom + 6, left: Math.max(8, Math.min(open.rect.left, window.innerWidth - 368)) }
          }
        >
          {open.kind === 'done' && (
            <div className="pending-pop-head">
              <span className="eyebrow">{t('ops.pending.finishedTitle')}</span>
              <button
                type="button"
                className="pending-pop-all"
                onClick={() => {
                  onMarkRead(done.map((r) => r.id))
                  setOpen(null)
                }}
              >
                {t('ops.pending.markAllRead')}
              </button>
            </div>
          )}
          {list.map((r) => (
            <div key={r.id} className={`pending-pop-row${r.attention ? ' attention' : ''}`}>
              <button
                type="button"
                className="pending-pop-open"
                title={tip(r)}
                onClick={() => {
                  setOpen(null)
                  onOpen(r.id)
                }}
              >
                {mark(r)}
                <span className="pending-run-name">{r.name}</span>
                {r.account && <span className="pending-run-account">{r.account}</span>}
              </button>
              <button
                type="button"
                className="pending-run-close"
                onClick={() => (r.done ? onMarkRead([r.id]) : onHide(r.id))}
                title={r.done ? t('ops.pending.markRead') : t('ops.pending.hide')}
                aria-label={
                  r.done ? t('ops.pending.markReadAria', { name: r.name }) : t('ops.pending.hideAria', { name: r.name })
                }
              >
                <CloseIcon />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function TickIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  )
}
