import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  consent: false,
  present: false,
  response: 0,
  asked: 0,
  stored: 0
}))

vi.mock('electron', () => ({
  dialog: {
    showMessageBox: async () => {
      state.asked++
      return { response: state.response }
    }
  }
}))
vi.mock('fs', () => ({ existsSync: () => state.present }))
vi.mock('./config', () => ({
  getConfig: () => ({ agyInstallConsent: state.consent }),
  setAgyInstallConsent: () => {
    state.consent = true
    state.stored++
  }
}))
vi.mock('./i18n', () => ({ t: (key: string) => key }))

import { agyLineModeForLaunch } from './agy-install'

describe('agyLineModeForLaunch', () => {
  beforeEach(() => {
    Object.assign(state, { consent: false, present: false, response: 0, asked: 0, stored: 0 })
  })

  it('does not ask when agy is there', async () => {
    state.present = true
    expect(await agyLineModeForLaunch()).toBe('launch')
    expect(state.asked).toBe(0)
  })

  it('stores the consent only when the user chooses Install', async () => {
    state.response = 1
    expect(await agyLineModeForLaunch()).toBe('install')
    expect(state.stored).toBe(1)
    // Asked once: the next time it just installs.
    expect(await agyLineModeForLaunch()).toBe('install')
    expect(state.asked).toBe(1)
  })

  it('does not store a refusal, and asks again the next time', async () => {
    state.response = 0
    expect(await agyLineModeForLaunch()).toBe('declined')
    expect(state.stored).toBe(0)
    expect(await agyLineModeForLaunch()).toBe('declined')
    expect(state.asked).toBe(2)
  })

  it('shares one question between two launches at once', async () => {
    state.response = 1
    const [a, b] = await Promise.all([agyLineModeForLaunch(), agyLineModeForLaunch()])
    expect([a, b]).toEqual(['install', 'install'])
    expect(state.asked).toBe(1)
  })
})
