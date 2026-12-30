import { useEffect, useId, useRef, useState } from 'react'
import Sheet from './Sheet'
import './ReportProblemSheet.css'
import { useT } from '../i18n'
import { rich } from '../lib/t-rich'

const SECURITY_URL = 'https://github.com/JoaoDiasLeite/argos/security/advisories/new'

/**
 * "Report a problem": what happened in the user's words, and what goes with it (versions
 * and the last errors, cleaned by main/problem-report-pure.ts), shown whole and editable.
 * Nothing leaves from here: it opens a filled-in issue on GitHub, or copies the text.
 */
export default function ReportProblemSheet({ onClose }: { onClose: () => void }) {
  const t = useT()
  const whatId = useId()
  const detailsId = useId()
  const whatRef = useRef<HTMLTextAreaElement>(null)
  const [what, setWhat] = useState('')
  const [details, setDetails] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [copied, setCopied] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  // After the sheet's own effect, which puts the focus on its close button; `autoFocus`
  // would come before it, and be lost.
  useEffect(() => whatRef.current?.focus(), [])

  useEffect(() => {
    let alive = true
    window.electronAPI
      .reportDetails()
      .catch(() => '')
      .then((text) => alive && setDetails(text))
    return () => {
      alive = false
    }
  }, [])

  const openIssue = async () => {
    setOpening(true)
    setNote(null)
    try {
      const r = await window.electronAPI.reportOpen(what, details ?? '')
      if (!r.ok) setNote({ text: r.error ?? t('settings.report.failed'), error: true })
      else if (r.copied) setNote({ text: t('settings.report.pasteIt'), error: false })
      else onClose()
    } catch {
      setNote({ text: t('settings.report.failed'), error: true })
    } finally {
      setOpening(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText([what.trim(), (details ?? '').trim()].filter(Boolean).join('\n\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      /* clipboard denied — the text is on screen and selectable anyway */
    }
  }

  const loading = details === null
  return (
    <Sheet
      title={t('settings.report.title')}
      width={560}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-primary" onClick={() => void openIssue()} disabled={loading || opening || !what.trim()}>
            {t('settings.report.github')}
          </button>
          <button type="button" className="btn-ghost" onClick={() => void copy()} disabled={loading}>
            {copied ? t('settings.report.copied') : t('common.copy')}
          </button>
        </>
      }
    >
      <div className="report-body">
        <div className="report-field">
          <label htmlFor={whatId}>{t('settings.report.what')}</label>
          <textarea
            id={whatId}
            ref={whatRef}
            className="text-input"
            rows={4}
            value={what}
            placeholder={t('settings.report.whatHint')}
            onChange={(e) => setWhat(e.target.value)}
          />
        </div>
        <div className="report-field">
          <label htmlFor={detailsId}>{t('settings.report.details')}</label>
          <textarea
            id={detailsId}
            className="text-input mono"
            rows={12}
            spellCheck={false}
            readOnly={loading}
            value={details ?? t('settings.report.gathering')}
            onChange={(e) => setDetails(e.target.value)}
          />
          <p className="help">{t('settings.report.detailsHelp')}</p>
        </div>
        <p className="help">{t('settings.report.public')}</p>
        <p className="help">
          {rich(t('settings.report.security'), {
            link: (
              <a href={SECURITY_URL} target="_blank" rel="noreferrer">
                {t('settings.report.securityLink')}
              </a>
            )
          })}
        </p>
        {note && (
          <div className={`block${note.error ? ' err' : ''}`} role={note.error ? 'alert' : 'status'}>
            {note.text}
          </div>
        )}
      </div>
    </Sheet>
  )
}
