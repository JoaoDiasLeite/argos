import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { unseenBadge } from '../lib/assistant-presence-pure'
import type { AssistantPresence } from '../types'
import './AssistantOrbMini.css'

// The mini orb (assistant.html#orb): Argos's state as a small coloured orb, always on top,
// with the count of unseen notices and a warm ring when something waits on the user. No
// text: no caption and no names, so it can sit on a shared screen. A CSS orb rather than the
// view's canvas, so an always-up window costs no animation loop of its own; it breathes only
// while Argos works, and not at all under reduced motion.
//
// Main moves the window: a press says so, the release says so again, and main tells a click
// (toggles the summon window) from a drag (the orb goes where it was dropped, remembered
// per display). Pointer capture keeps the release coming here however fast the cursor goes;
// a release that never comes, main gives up on after a while. No tooltip: no visible text.

export default function AssistantOrbMini() {
  const t = useT()
  const [presence, setPresence] = useState<AssistantPresence | null>(null)
  const pressed = useRef(false)

  useEffect(() => {
    // Listen first, so a change between the two is not lost.
    const off = window.electronAPI.onAssistantPresence(setPresence)
    let live = true
    window.electronAPI
      .assistantPresence()
      .then((p) => {
        if (live && p) setPresence((now) => now ?? p)
      })
      .catch(() => undefined)
    return () => {
      live = false
      off()
    }
  }, [])

  const state = presence?.state ?? 'idle'
  const unseen = presence?.unseen ?? 0
  const needsYou = presence?.needsYou === true
  const badge = unseenBadge(unseen)

  const label = [
    t('app.assistant.orb.toggle'),
    t(`app.assistant.state.${state}`),
    ...(needsYou ? [t('app.assistant.orb.needsYou')] : []),
    ...(unseen > 0 ? [plural(t, 'app.assistant.orb.unseen', unseen)] : [])
  ].join('. ')

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pressed.current = true
    window.electronAPI.assistantOrbDrag('start')
  }
  const release = (phase: 'end' | 'cancel'): void => {
    if (!pressed.current) return
    pressed.current = false
    window.electronAPI.assistantOrbDrag(phase)
  }

  return (
    <div
      className={`orb-mini ${state}${needsYou ? ' needs-you' : ''}`}
      role="button"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerUp={() => release('end')}
      onPointerCancel={() => release('cancel')}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="orb-mini-ball" aria-hidden="true" />
      {badge && (
        <span className="orb-mini-badge" aria-hidden="true">
          {badge}
        </span>
      )}
    </div>
  )
}
