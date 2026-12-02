// The foot of the Settings nav: what was the About section, now one line (SYSTEM-DESIGN.md
// §10). The version, the updater's state with a dot, and two icon buttons: check for
// updates and see changes. When an update waits, its one primary button takes their place.
//
// The version is also the way into developer mode. Locked, it looks inert, and seven taps
// unlock it (lib/labs-unlock.ts); the count shows in the state's slot from the fourth tap.
// Unlocked, it carries a wrench and opens the Alpha menu, the one place the unfinished
// features are listed, each with its switch and one sentence. "Turn off developer mode" at
// the foot of the menu locks it again: the experiments stop, their switches are kept.
//
// The menu is fixed to the window rather than placed in the nav, so the nav's scroll box
// cannot clip it; it opens above the version, or below it when the nav is the strip along
// the top of a narrow window.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { UpdaterState } from '../types'
import Hint from './Hint'
import Toggle from './Toggle'
import './Menu.css'
import { useT } from '../i18n'
import { plural } from '../../../shared/i18n'
import { NO_TAPS, tapVersion } from '../lib/labs-unlock'
import { useAssistantSwitch, useDevMode, useLabsSwitch } from '../hooks/useLabs'

/** The wrench of developer mode, in the app's icon style (§5). */
export function WrenchIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </svg>
  )
}

/** One unfinished feature in the Alpha menu. A new experiment is one more entry. */
interface AlphaFeature {
  id: string
  label: string
  /** One sentence under the label: what it is. */
  help: string
  /** More, behind the "i": what it sends where, say. */
  hint?: string
  on: boolean
  set: (on: boolean) => Promise<unknown>
}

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

  // ── Developer mode and the taps that unlock it ──
  const devMode = useDevMode()
  const tapsRef = useRef(NO_TAPS)
  const [tapsLeft, setTapsLeft] = useState<number | null>(null)
  const tapsHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (tapsHintTimer.current) clearTimeout(tapsHintTimer.current)
    },
    []
  )
  const [open, setOpen] = useState(false)
  const tapVersionLabel = () => {
    const r = tapVersion(tapsRef.current, Date.now())
    tapsRef.current = r.state
    setTapsLeft(r.remaining)
    if (tapsHintTimer.current) clearTimeout(tapsHintTimer.current)
    if (r.remaining !== null) tapsHintTimer.current = setTimeout(() => setTapsLeft(null), 1500)
    // The seventh tap unlocks and opens the menu straight away: there is no master switch.
    if (r.unlocked) void window.electronAPI.setDevMode(true).then((on) => on && setOpen(true))
  }

  // ── The Alpha menu ──
  const labsOn = useLabsSwitch()
  const assistantOn = useAssistantSwitch()
  const [busy, setBusy] = useState<string | null>(null)
  const features: AlphaFeature[] = [
    {
      id: 'remote',
      label: t('settings.alpha.remote.label'),
      help: t('settings.alpha.remote.help'),
      on: labsOn,
      set: (on) => window.electronAPI.setLabs(on)
    },
    {
      id: 'assistant',
      label: t('settings.about.assistant.label'),
      help: t('settings.alpha.assistant.help'),
      hint: t('settings.alpha.assistant.hint'),
      on: assistantOn,
      set: (on) => window.electronAPI.setAssistant(on)
    }
  ]
  const setFeature = async (f: AlphaFeature, on: boolean) => {
    setBusy(f.id)
    try {
      await f.set(on)
    } finally {
      setBusy(null)
    }
  }
  const lock = async () => {
    setOpen(false)
    await window.electronAPI.setDevMode(false)
  }

  const versionBtn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties>({})
  useLayoutEffect(() => {
    if (!open) return
    const r = versionBtn.current?.getBoundingClientRect()
    if (!r) return
    // Above the version at the foot of the nav; below it when the nav is a top strip.
    const nav = versionBtn.current?.closest('.settings-nav')?.getBoundingClientRect()
    const left = Math.max(8, (nav ? nav.left : r.left) + 10)
    setPlace(
      r.top > window.innerHeight / 2
        ? { left, bottom: window.innerHeight - r.top + 8 }
        : { left, top: r.bottom + 8 }
    )
    // devMode too: after the seventh tap the menu is asked for before the broadcast that
    // turns the plain version into the button it is placed from.
  }, [open, devMode])
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (menu.current?.contains(target) || versionBtn.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
      versionBtn.current?.focus()
    }
    const onResize = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open])
  // Locked from another window: the menu has nothing left to open from.
  useEffect(() => {
    if (!devMode) setOpen(false)
  }, [devMode])

  if (!updater) return null

  // ── The state's slot: one short line, the long text in its tooltip ──
  const status = ((): { text: string; title?: string; dot?: 'ok' | 'warn' | 'err' } | null => {
    if (tapsLeft !== null) return { text: plural(t, 'settings.about.labs.tapsLeft', tapsLeft) }
    const version = updater.version ?? ''
    if (checking || updater.state === 'checking') return { text: t('settings.about.status.checking') }
    switch (updater.state) {
      case 'disabled':
        return { text: t('settings.about.status.devBuild'), title: t('settings.about.updater.disabled') }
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
  const onCount = features.filter((f) => f.on).length

  return (
    <div className="vbar">
      {devMode ? (
        <button
          ref={versionBtn}
          type="button"
          className={`vbar-version alpha${open ? ' open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('settings.alpha.open', { version: updater.currentVersion })}
          onClick={() => setOpen((v) => !v)}
        >
          <WrenchIcon />
          {version}
        </button>
      ) : (
        // No affordance on purpose: tapping it is the hidden way in (see tapVersion).
        <span className="vbar-version plain" onClick={tapVersionLabel}>
          {version}
        </span>
      )}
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

      {/* In the body, after everything else: a drag region that comes later in the document
          (the Settings pane) wins over an earlier no-drag one, and the mouse then drags the
          window instead of reaching the switches. */}
      {open && devMode && createPortal(
        <div className="alpha-menu" role="menu" aria-label={t('settings.alpha.title')} ref={menu} style={place}>
          <div className="alpha-head">
            <WrenchIcon size={16} />
            <span className="alpha-title">{t('settings.alpha.title')}</span>
            <span className="chip">{t('settings.alpha.count', { on: onCount, total: features.length })}</span>
          </div>
          <p className="help alpha-note">{t('settings.alpha.note')}</p>
          <div className="alpha-body">
            {features.map((f) => (
              <div className="alpha-row" key={f.id}>
                <div className="srow-text">
                  <span>
                    <span className="srow-label">{f.label}</span>
                    {f.hint && <Hint text={f.hint} />}
                  </span>
                  <span className="help">{f.help}</span>
                </div>
                <Toggle checked={f.on} disabled={busy === f.id} label={f.label} onChange={(on) => void setFeature(f, on)} />
              </div>
            ))}
          </div>
          <div className="alpha-foot">
            <button type="button" className="ui-menu-item" role="menuitem" onClick={() => void lock()}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3v9" />
                <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
              </svg>
              {t('settings.alpha.lock')}
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
