// Whether Argos may run Google's remote installer for Antigravity (`agy`) on this machine.
// A chat or a sign-in on a machine without `agy` used to install it with no question; the
// owner's rule is to ask once, then not again. The dialog itself (Electron) is in
// agy-install.ts; what is decided and what it says is here, where it can be tested.
import { AGY_INSTALL_PS1, AGY_INSTALL_SH, type AgyLineMode } from './terminal-ops-pure'
import type { MessageKey, MessageParams } from '../shared/i18n'

export type AgyInstallDecision = 'launch' | 'ask' | 'install'

/**
 * `installed`: Argos found `agy` (agyInstalledIn). Not finding it is not proof it is missing
 * (a PATH main cannot see), and then asking is the safe answer, never installing unasked.
 * `consented`: the user agreed to the installer on this machine before.
 */
export function agyInstallDecision(input: { installed: boolean; consented: boolean }): AgyInstallDecision {
  if (input.installed) return 'launch'
  return input.consented ? 'install' : 'ask'
}

/** The line mode for what the decision came to; `agreed` is the answer to an 'ask'. */
export function agyLineMode(decision: AgyInstallDecision, agreed: boolean): AgyLineMode {
  if (decision === 'launch') return 'launch'
  if (decision === 'install') return 'install'
  return agreed ? 'install' : 'declined'
}

/** Whether `agy` is in one of `dirs`. `exists` is fs.existsSync; `win32` also takes the
 *  .cmd and .bat shims a shell runs but a spawn cannot. */
export function agyInstalledIn(dirs: string[], win32: boolean, exists: (file: string) => boolean, join: (...p: string[]) => string): boolean {
  const names = win32 ? ['agy.exe', 'agy.cmd', 'agy.bat'] : ['agy']
  return dirs.some((dir) => !!dir && names.some((name) => exists(join(dir, name))))
}

/** The exact installer command that agyEnsured puts in the line for this platform. */
export function agyInstallCommand(win32: boolean): string {
  return win32 ? AGY_INSTALL_PS1 : AGY_INSTALL_SH
}

export interface AgyInstallDialogText {
  title: string
  message: string
  detail: string
  dontInstall: string
  install: string
}

/** The dialog's words, in the language of `t`. The command shown is the one that runs. */
export function agyInstallDialogText(t: (key: MessageKey, params?: MessageParams) => string, win32: boolean): AgyInstallDialogText {
  const command = agyInstallCommand(win32)
  const url = /https:\/\/\S+/.exec(command)?.[0] ?? ''
  return {
    title: t('main.agyInstall.title'),
    message: t('main.agyInstall.message'),
    detail: t('main.agyInstall.detail', { command, url }),
    dontInstall: t('main.agyInstall.dontInstall'),
    install: t('main.agyInstall.install')
  }
}
