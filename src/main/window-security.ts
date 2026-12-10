import { BrowserWindow, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { isSafeExternalUrl, navigationStaysInApp } from './window-trust-pure'

/**
 * Lock down a window's web contents: window.open only reaches the default browser
 * for http(s)/mailto URLs, and in-window navigation away from the app is blocked.
 * Renderers run with sandbox:false, so a page that navigated to remote content
 * would inherit the preload bridge and its full IPC surface — never allow it.
 */
export function hardenWebContents(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (e, url) => {
    // Dev-server reloads (vite full-reload does a page-initiated reload) stay in-app;
    // everything else is blocked, with safe links bounced to the default browser.
    if (navigationStaysInApp(url, process.env['ELECTRON_RENDERER_URL'], is.dev)) return
    e.preventDefault()
    if (isSafeExternalUrl(url)) shell.openExternal(url)
  })
}
