// Settings → General → Agent CLIs: keeping the CLIs current.
//
// Two rows: the switch for updating them each time Argos opens, and what the last run did
// with a button to run one now. The state lives in main (cli-updates.ts), so a run started
// at launch shows here as running, and its results as soon as this is opened after it.

import { useEffect, useState } from 'react'
import type { CliUpdateResult, CliUpdatesState } from '../types'
import Hint from './Hint'
import { useT } from '../i18n'

const CLI_NAME: Record<CliUpdateResult['cli'], string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  gemini: 'Gemini CLI'
}

export default function CliUpdatesSettings() {
  const t = useT()
  const [state, setState] = useState<CliUpdatesState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    window.electronAPI
      .cliUpdatesState()
      .then((s) => {
        if (!alive) return
        setState(s)
        // A run already in flight (the one at launch): wait for it. Waiting starts nothing,
        // so a run that ended in the meantime is not followed by a second one.
        if (s.running) void window.electronAPI.cliUpdatesWait().then((done) => alive && setState(done))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  if (!state) return null

  const setAuto = async (on: boolean) => {
    setBusy(true)
    try {
      setState(await window.electronAPI.cliUpdatesSetAuto(on))
    } finally {
      setBusy(false)
    }
  }

  const runNow = async () => {
    setState({ ...state, running: true })
    try {
      setState(await window.electronAPI.cliUpdatesRun())
    } catch {
      setState({ ...state, running: false })
    }
  }

  const describe = (r: CliUpdateResult): string => {
    switch (r.status) {
      case 'updated':
        return t('settings.general.cliUpdates.status.updated', { from: r.from ?? '?', to: r.to ?? '?' })
      case 'current':
        return t('settings.general.cliUpdates.status.current', { version: r.from ?? '?' })
      case 'skipped':
        return t('settings.general.cliUpdates.status.skipped', { version: r.from ?? '?' })
      case 'failed':
        return t('settings.general.cliUpdates.status.failed', { detail: r.detail ?? '' })
      case 'busy':
        return t('settings.general.cliUpdates.status.busy')
      default:
        return t('settings.general.cliUpdates.status.missing')
    }
  }

  // A CLI that is simply not installed somewhere is not news; listing it for every distro
  // would bury the lines that say something.
  const shown = state.results.filter((r) => r.status !== 'missing')
  const value = state.running
    ? t('settings.general.cliUpdates.running')
    : state.at === null
      ? t('settings.general.cliUpdates.never')
      : t('settings.general.cliUpdates.lastRun', { time: new Date(state.at).toLocaleTimeString() })

  return (
    <>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.general.cliUpdates.auto.label')}
            <Hint text={t('settings.general.cliUpdates.auto.hint')} />
          </span>
        </div>
        <label className="toggle-switch">
          <input
            type="checkbox"
            checked={state.auto}
            disabled={busy}
            onChange={(e) => void setAuto(e.target.checked)}
            aria-label={t('settings.general.cliUpdates.auto.label')}
          />
          <span className="toggle-track">
            <span className="toggle-thumb" />
          </span>
        </label>
      </div>
      <div className="srow">
        <div className="srow-text">
          <span className="srow-label">
            {t('settings.general.cliUpdates.now.label')}
            <span className="srow-value" role="status">{value}</span>
          </span>
          {!state.running &&
            shown.map((r) => (
              <span key={`${r.env}:${r.cli}`} className={`help${r.status === 'failed' ? ' settings-error' : ''}`}>
                {r.env === 'local' ? t('settings.general.cliUpdates.local') : r.env} · {CLI_NAME[r.cli]}: {describe(r)}
              </span>
            ))}
        </div>
        <button type="button" className="btn-ghost small" onClick={() => void runNow()} disabled={state.running}>
          {t('settings.general.cliUpdates.now.action')}
        </button>
      </div>
    </>
  )
}
