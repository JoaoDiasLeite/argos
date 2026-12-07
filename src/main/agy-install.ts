// The question before Argos runs Google's remote installer for Antigravity. Asked once:
// after the user agrees it is stored (per machine, in the config) and never asked again.
// A refusal is not stored, so the next chat or sign-in on a machine without `agy` asks
// again. What is decided and said lives in agy-install-pure.ts.
import { dialog } from 'electron'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { getConfig, setAgyInstallConsent } from './config'
import { t } from './i18n'
import { agyInstallDecision, agyInstallDialogText, agyInstalledIn, agyLineMode } from './agy-install-pure'
import type { AgyLineMode } from './terminal-ops-pure'

let asking: Promise<boolean> | null = null

/** Argos can only look at its own PATH and the installer's folder. On Windows that is the
 *  whole story; on macOS and Linux an app started from the desktop may not carry the
 *  shell's PATH, so not finding `agy` there is not proof it is missing. */
function agyIsInstalled(): boolean {
  const win32 = process.platform === 'win32'
  const own = win32
    ? process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin')
      : ''
    : path.join(os.homedir(), '.local', 'bin')
  return agyInstalledIn([own, ...(process.env.PATH ?? '').split(path.delimiter)], win32, fs.existsSync, path.join)
}

function askOnce(): Promise<boolean> {
  // Two chats opened together share one question.
  asking ??= (async () => {
    const text = agyInstallDialogText(t, process.platform === 'win32')
    const result = await dialog.showMessageBox({
      type: 'question',
      title: text.title,
      message: text.message,
      detail: text.detail,
      buttons: [text.dontInstall, text.install],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    const agreed = result.response === 1
    if (agreed) setAgyInstallConsent()
    return agreed
  })().finally(() => {
    asking = null
  })
  return asking
}

/** How the line for a local `agy` launch or sign-in treats a missing install. Asks, if it
 *  has to, before anything is typed or spawned. */
export async function agyLineModeForLaunch(): Promise<AgyLineMode> {
  const decision = agyInstallDecision({ installed: agyIsInstalled(), consented: getConfig().agyInstallConsent === true })
  return agyLineMode(decision, decision === 'ask' ? await askOnce() : false)
}
