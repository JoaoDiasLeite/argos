import { useEffect, useState } from 'react'
import RemoteSessionView from '../views/RemoteSessionView'
import { applyTheme, zoomFor } from '../lib/theme'
import type { SshHostPublic } from '../types'
import { useT } from '../i18n'

/**
 * A server in a window of its own (src/main/server-window.ts): the session view the main
 * window shows, with a shell of its own on the server's connection, its files, its
 * containers and its sheet. Main says which server this window is on and holds it to that
 * one. Approvals, saved passwords, tunnels and interventions stay in the main window.
 */
export default function ServerWindow() {
  const t = useT()
  const [spec, setSpec] = useState<{ host: SshHostPublic; terminalId: string } | null | undefined>(undefined)

  useEffect(() => {
    window.electronAPI.getConfig().then((config) => {
      applyTheme(document.documentElement, config.ui)
      window.electronAPI.setZoom(zoomFor(config.ui))
    })
    // Follow theme changes made in the main window while this one is open.
    const off = window.electronAPI.onUiPrefs((ui) => {
      applyTheme(document.documentElement, ui)
      window.electronAPI.setZoom(zoomFor(ui))
    })
    window.electronAPI
      .serverWindowSpec()
      .then(setSpec)
      .catch(() => setSpec(null))
    return off
  }, [])

  if (spec === undefined) return null
  if (spec === null) {
    return (
      <div className="server-window">
        <p className="server-window-missing">{t('remote.window.missing')}</p>
      </div>
    )
  }
  return (
    <div className="server-window">
      <RemoteSessionView
        target={{ kind: 'ssh', host: spec.host }}
        seq={1}
        active
        onBack={() => window.close()}
        windowed={{ terminalId: spec.terminalId }}
      />
    </div>
  )
}
