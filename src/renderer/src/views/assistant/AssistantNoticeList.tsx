import { useLanguage, useT } from '../../i18n'
import { noticeText } from '../../lib/assistant-caption'
import type { Notice } from '../../lib/assistant-notices-pure'

interface Props {
  /** Newest first. */
  notices: Notice[]
  openNotice?: (n: Notice) => (() => void) | undefined
}

/** What Argos said unasked, the last few: small, under the line to ask. */
export default function AssistantNoticeList({ notices, openNotice }: Props) {
  const t = useT()
  const { locale } = useLanguage()
  if (notices.length === 0) return null
  return (
    <ul className="assistant-notices" aria-label={t('app.assistant.notices.title')}>
      {notices.map((n) => {
        const open = openNotice?.(n)
        return (
          <li key={`${n.key}:${n.at}`}>
            <time>{new Date(n.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time>
            <span>{noticeText(t, n)}</span>
            {open && (
              <button type="button" className="btn-ghost" onClick={open}>
                {t('app.assistant.notices.open')}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
