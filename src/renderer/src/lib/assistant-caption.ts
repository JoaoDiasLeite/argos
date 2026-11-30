import { useEffect, useRef, useState } from 'react'
import type { useT } from '../i18n'
import type { OrbCaption } from './assistant-orb-pure'
import type { Notice } from './assistant-notices-pure'

// What the assistant view says: the text of a caption or a notice, and the two hooks that
// reveal it a little at a time. Split out of the view so it stays layout only.

type T = ReturnType<typeof useT>

/** Types `text` out, a character every 35 ms, restarting when it changes. */
export function useTypewriter(text: string, on: boolean): string {
  const [n, setN] = useState(on ? 0 : text.length)
  useEffect(() => {
    if (!on) {
      setN(text.length)
      return
    }
    setN(0)
    const id = setInterval(() => {
      setN((prev) => {
        if (prev >= text.length) {
          clearInterval(id)
          return prev
        }
        return prev + 1
      })
    }, 35)
    return () => clearInterval(id)
  }, [text, on])
  return text.slice(0, n)
}

/** How fast an answer is revealed, in characters a second. */
const REVEAL_CPS = 80

/**
 * `text` revealed a little at a time, for an answer. Unlike the typewriter it keeps its
 * place while the text grows (a streamed answer) and starts over only for a new one. It
 * goes by the clock, not by counting ticks: a window in the background has its timers
 * slowed to one a second, and the answer must not crawl there or be half-said on return.
 */
export function useReveal(text: string): string {
  const [n, setN] = useState(text.length)
  // Where the reveal stood, and when, the last time the text changed.
  const from = useRef({ text, n: text.length, at: 0 })
  useEffect(() => {
    const prev = from.current
    if (text === prev.text) return
    const grows = !!prev.text && text.startsWith(prev.text)
    from.current = { text, n: grows ? Math.min(n, text.length) : 0, at: Date.now() }
    if (!grows) setN(0)
    // `n` is read as it stands when the text changes; it is not what triggers this.
  }, [text])
  useEffect(() => {
    if (n >= text.length) return
    const id = setTimeout(() => {
      const { n: base, at } = from.current
      setN(Math.min(text.length, Math.max(n + 1, base + Math.floor(((Date.now() - at) / 1000) * REVEAL_CPS))))
    }, 25)
    return () => clearTimeout(id)
  }, [n, text])
  return text.slice(0, Math.min(n, text.length))
}

export function noticeText(t: T, n: Notice): string {
  const name = n.name
  if (n.subject === 'intervention') {
    if (n.kind === 'ended') return t(n.followUps ? 'app.assistant.notice.intervention.followUps' : 'app.assistant.notice.intervention.ended', { name })
    if (n.waiting === 'plan') return t('app.assistant.notice.intervention.plan', { name })
    if (n.waiting === 'ask') return t('app.assistant.notice.intervention.ask', { name })
    if (n.waiting === 'approval') return t('app.assistant.notice.intervention.approval', { name })
    return t('app.assistant.notice.intervention.needs', { name })
  }
  if (n.kind === 'ended') return t('app.assistant.notice.chat.ended', { name })
  if (n.waiting === 'approval' || n.waiting === 'plan') return t('app.assistant.notice.chat.approval', { name })
  return t('app.assistant.notice.chat.needs', { name })
}

export function captionFor(t: T, c: OrbCaption): string {
  switch (c.kind) {
    case 'none':
      return t('app.assistant.caption.idle')
    case 'asking':
      switch (c.lookup) {
        case undefined:
          return t('app.assistant.caption.asking')
        case 'intervention_details':
          return t('app.assistant.lookup.intervention')
        case 'week_plan':
          return t('app.assistant.lookup.week')
        case 'sprints':
          return t('app.assistant.lookup.sprints')
        case 'plan_usage':
          return t('app.assistant.lookup.usage')
        default:
          return t('app.assistant.lookup.other')
      }
    case 'answer':
    case 'notice':
      return c.text
    case 'talk-error':
      return t(
        c.reason === 'timeout'
          ? 'app.assistant.ask.timeout'
          : c.reason === 'labs-off'
            ? 'app.assistant.ask.off'
            : c.reason === 'busy'
              ? 'app.assistant.ask.busy'
              : 'app.assistant.ask.failed'
      )
    case 'ended': {
      const how = t(`app.assistant.caption.ended.${c.outcome}`)
      return c.text ? `${how} ${c.text}` : how
    }
    case 'thinking':
      return t('app.assistant.caption.thinking')
    case 'ready':
      return c.text ?? t('app.assistant.caption.ready')
    case 'waiting':
      if (!c.text) return t('app.assistant.caption.waitingPlan')
      if (c.ask) return c.host ? t('app.assistant.caption.askOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.ask', { cmd: c.text })
      return c.host ? t('app.assistant.caption.waitingOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.waiting', { cmd: c.text })
    case 'call':
      return c.host ? t('app.assistant.caption.callOn', { cmd: c.text, host: c.host }) : t('app.assistant.caption.call', { cmd: c.text })
    case 'note':
      return c.text
  }
}
