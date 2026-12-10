import { describe, expect, it } from 'vitest'
import { makeT } from '../shared/i18n'
import {
  agyInstallCommand,
  agyInstallDecision,
  agyInstallDialogText,
  agyInstalledIn,
  agyLineMode
} from './agy-install-pure'
import { agyEnsured, agyLoginBat } from './terminal-ops-pure'

describe('agyInstallDecision', () => {
  it('launches when agy is there, whatever was agreed', () => {
    expect(agyInstallDecision({ installed: true, consented: false })).toBe('launch')
    expect(agyInstallDecision({ installed: true, consented: true })).toBe('launch')
  })
  it('installs on its own only once the user agreed', () => {
    expect(agyInstallDecision({ installed: false, consented: true })).toBe('install')
  })
  it('asks when it is missing (or cannot be proven there) and nothing was agreed', () => {
    expect(agyInstallDecision({ installed: false, consented: false })).toBe('ask')
  })
})

describe('agyLineMode', () => {
  it('maps each decision, and an answer only matters for an ask', () => {
    expect(agyLineMode('launch', false)).toBe('launch')
    expect(agyLineMode('install', false)).toBe('install')
    expect(agyLineMode('ask', true)).toBe('install')
    expect(agyLineMode('ask', false)).toBe('declined')
  })
})

describe('agyInstalledIn', () => {
  const join = (...p: string[]): string => p.join('/')
  it('finds agy in any folder, skipping empty ones', () => {
    const has = new Set(['/b/agy'])
    expect(agyInstalledIn(['', '/a', '/b'], false, (f) => has.has(f), join)).toBe(true)
    expect(agyInstalledIn(['/a'], false, (f) => has.has(f), join)).toBe(false)
  })
  it('takes the cmd shim on Windows only', () => {
    const has = new Set(['/a/agy.cmd'])
    expect(agyInstalledIn(['/a'], true, (f) => has.has(f), join)).toBe(true)
    expect(agyInstalledIn(['/a'], false, (f) => has.has(f), join)).toBe(false)
  })
})

describe('the install dialog text', () => {
  for (const lang of ['en', 'pt-PT'] as const) {
    for (const win32 of [true, false]) {
      it(`${lang} names the exact command and its URL (${win32 ? 'Windows' : 'unix'})`, () => {
        const text = agyInstallDialogText(makeT(lang), win32)
        const command = agyInstallCommand(win32)
        expect(text.detail).toContain(command)
        expect(text.detail).toContain(command.match(/https:\/\/\S+/)![0])
        // The command shown is the one the typed line runs.
        expect(agyEnsured(win32 ? 'pwsh' : 'unix', 'agy')).toContain(command)
        if (win32) expect(agyLoginBat()).toContain(command)
        for (const part of Object.values(text)) expect(part).not.toMatch(/^main\./)
      })
    }
  }
  it('has the two buttons in each language', () => {
    expect(agyInstallDialogText(makeT('en'), true)).toMatchObject({ dontInstall: "Don't install", install: 'Install' })
    expect(agyInstallDialogText(makeT('pt-PT'), true)).toMatchObject({ dontInstall: 'Não instalar', install: 'Instalar' })
  })
})

describe('agyEnsured and agyLoginBat by mode', () => {
  it('launch carries no installer', () => {
    for (const kind of ['pwsh', 'cmd', 'unix'] as const) {
      const line = agyEnsured(kind, 'agy', 'launch')
      expect(line).not.toMatch(/antigravity\.google/)
      expect(line.endsWith('agy')).toBe(true)
    }
    expect(agyLoginBat('launch')).not.toMatch(/antigravity\.google|powershell/)
  })
  it('declined carries the hint and no installer, then launches', () => {
    for (const kind of ['pwsh', 'cmd', 'unix'] as const) {
      const line = agyEnsured(kind, 'agy', 'declined')
      expect(line).toContain('Antigravity CLI not found')
      expect(line).not.toMatch(/install\.(ps1|sh)/)
      expect(line.endsWith('agy')).toBe(true)
    }
    expect(agyEnsured('cmd', 'agy', 'declined')).not.toContain('"')
    const bat = agyLoginBat('declined')
    expect(bat).not.toMatch(/install\.ps1/)
    expect(bat).toContain('echo Antigravity CLI not found')
    expect(bat.trimEnd().endsWith('call agy')).toBe(true)
  })
  it('defaults to the installing line', () => {
    expect(agyEnsured('pwsh', 'agy')).toBe(agyEnsured('pwsh', 'agy', 'install'))
  })
})
