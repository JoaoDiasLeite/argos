import { useEffect, useState } from 'react'
import type { useT } from '../i18n'
import type { OrbCaption } from './assistant-orb-pure'
import type { Notice } from './assistant-notices-pure'

// What the assistant view says: the text of a caption or a notice, and the hook that types a
// note out. An answer is not revealed by the clock: it streams from main a few words at a
// time and is shown as it arrives. Split out of the view so it stays layout only.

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
