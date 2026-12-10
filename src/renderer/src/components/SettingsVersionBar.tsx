// The foot of the Settings nav: what was the About section, now one line (SYSTEM-DESIGN.md
// §10). The version, the updater's state with a dot, and two icon buttons: check for
// updates and see changes. When an update waits, its one primary button takes their place.

import { useEffect, useState } from 'react'
import type { UpdaterState } from '../types'
import { useT } from '../i18n'

export default function SettingsVersionBar({ onShowChangelog }: { onShowChangelog: () => void }) {
  const t = useT()

  // ── Updater ──
  // Subscribed for as long as the screen is open, because a check can complete long
  // after it was started — the 4-hourly background one, for instance.
  const [updater, setUpdater] = useState<UpdaterState | null>(null)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    let cancelled = false
    window.electronAPI.updaterState().then((s) => {
      if (!cancelled) setUpdater(s)
    })
    const off = window.electronAPI.onUpdaterEvent((s) => {
      if (!cancelled) setUpdater((prev) => ({ ...(prev ?? s), ...s }))
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])
  const checkForUpdates = async () => {
    setChecking(true)
    try {
      setUpdater(await window.electronAPI.updaterCheck())
    } finally {
      setChecking(false)
    }
  }

  if (!updater) return null

  // ── The state's slot: one short line, the long text in its tooltip ──
  const status = ((): { text: string; title?: string; dot?: 'ok' | 'warn' | 'err' } | null => {
    const version = updater.version ?? ''
    if (checking || updater.state === 'checking') return { text: t('settings.about.status.checking') }
    switch (updater.state) {
      case 'disabled':
        return { text: t('settings.about.status.updatesOff'), title: t('settings.about.updater.disabled') }
      case 'available':
        return updater.manual
          ? { text: `v${version}`, title: t('settings.about.updater.availableManual', { version }), dot: 'warn' }
          : { text: t('settings.about.status.downloading', { version }), title: t('settings.about.updater.downloading', { version }) }
      case 'not-available':
        return { text: t('settings.about.status.upToDate'), dot: 'ok' }
      case 'downloaded':
        return { text: `v${version}`, title: t('settings.about.updater.downloaded', { version }), dot: 'warn' }
      case 'error':
        return { text: t('settings.about.status.failed'), title: updater.error || t('settings.about.updater.failed'), dot: 'err' }
      default:
        return null
    }
  })()
  // An update waiting for the operator: its one primary button replaces the two icons.
  const waiting = updater.state === 'downloaded' || (updater.state === 'available' && updater.manual)
  const version = `v${updater.currentVersion}`

  return (
    <div className="vbar">
      <span className="vbar-version plain">{version}</span>
      {status && (
        <span className={`vbar-status${status.dot === 'err' ? ' err' : ''}`} role="status" title={status.title}>
          {status.dot && <i className={`vbar-dot ${status.dot}`} />}
          <span className="vbar-status-text">{status.text}</span>
        </span>
      )}
      <span className="vbar-actions">
        {waiting ? (
          <button type="button" className="btn-primary small" onClick={() => window.electronAPI.updaterInstall()}>
            {updater.state === 'downloaded' ? t('settings.about.restart') : t('settings.about.downloadUpdate')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="icon-btn"
              onClick={checkForUpdates}
              disabled={checking || updater.state === 'disabled' || updater.state === 'checking'}
              aria-label={updater.state === 'error' ? t('settings.about.retry') : t('settings.about.checkUpdates')}
              title={updater.state === 'error' ? t('settings.about.retry') : t('settings.about.checkUpdates')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onShowChangelog}
              aria-label={t('settings.about.changelog.button')}
              title={t('settings.about.changelog.button')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
              </svg>
            </button>
          </>
        )}
      </span>
    </div>
  )
}
