import { useEffect, useState } from 'react'
import ChatTerminal from '../components/ChatTerminal'
import { applyTheme, zoomFor } from '../lib/theme'
import type { ChatPopoutSpec } from '../types'
import { useT } from '../i18n'
import { chatDisplayName } from '../lib/chat-name'

/** The chat's run state, seeded from main and then kept by the terminal's own events. */
function useTerminalStatus(terminalId: string | undefined): { busy: boolean; waiting: boolean } {
  const [status, setStatus] = useState({ busy: false, waiting: false })
  useEffect(() => {
    if (!terminalId) return
    const api = window.electronAPI
    let live = true
    void Promise.all([api.terminalBusyList(), api.terminalWaitingList()])
      .then(([busy, waiting]) => {
        if (live) setStatus({ busy: busy.includes(terminalId), waiting: waiting.some((w) => w.id === terminalId) })
      })
      .catch(() => undefined)
    const offs = [
      api.onTerminalBusy((e) => {
        if (e.id === terminalId) setStatus((s) => ({ ...s, busy: e.busy }))
      }),
      api.onTerminalNotify((e) => {
        if (e.id === terminalId) setStatus((s) => ({ ...s, waiting: e.reason !== null }))
      }),
      api.onTerminalExit((e) => {
        if (e.id === terminalId) setStatus({ busy: false, waiting: false })
      })
    ]
    return () => {
      live = false
      offs.forEach((off) => off())
    }
  }, [terminalId])
  return status
}

/**
 * A chat popped out of the main window (src/main/chat-popout.ts): its terminal alone,
 * attached to the pty the pane had. Main keeps the pty and its scrollback, so mounting
 * here reattaches and replays rather than starting the CLI again. Closing the window
 * hands the chat back to the main window's panes; the pty keeps running throughout.
 */
export default function Popout() {
  const t = useT()
  const sessionId = new URLSearchParams(window.location.search).get('sessionId') ?? ''
  const [spec, setSpec] = useState<ChatPopoutSpec | null | undefined>(undefined)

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
    // A rename in the main window: main sends the new spec, the header follows. (The window
    // title, with its busy/waiting mark, is main's to set.)
    const offSpec = window.electronAPI.onPopoutSpecChanged((next) => {
      if (next?.sessionId === sessionId) setSpec(next)
    })
    window.electronAPI
      .popoutSpec(sessionId)
      .then(setSpec)
      .catch(() => setSpec(null))
    return () => {
      off()
      offSpec()
    }
  }, [sessionId])

  const { busy, waiting } = useTerminalStatus(spec?.terminalId)

  if (spec === undefined) return null
  if (spec === null) {
    return (
      <div className="popout">
        <div className="popout-bar" />
        <p className="popout-missing">{t('app.popout.missing')}</p>
      </div>
    )
  }
  return (
    <div className={`popout${window.electronAPI.platform === 'darwin' ? ' mac' : ''}`}>
      <div className="popout-term">
        <ChatTerminal
          terminalId={spec.terminalId}
          // The raw stored name: an unnamed chat carries the untranslated sentinel.
          title={chatDisplayName(spec.name, t)}
          headLead={
            <span
              className={`popout-dot${waiting ? ' waiting' : busy ? ' busy' : ''}`}
              title={waiting ? t('app.popout.waiting') : busy ? t('app.popout.busy') : undefined}
            />
          }
          cwd={spec.cwd}
          accountId={spec.accountId}
          provider={spec.provider}
          wslDistro={spec.wslDistro}
          remoteHostId={spec.remoteHostId}
          resumeSessionId={spec.resumeSessionId}
          pinSessionId={spec.pinSessionId}
          active
          closable={false}
          // Closing the window is what hands the chat back (chat-popout.ts 'closed' →
          // the main window restores a pane); the button is the discoverable way to it.
          onPopIn={() => window.close()}
        />
      </div>
    </div>
  )
}
