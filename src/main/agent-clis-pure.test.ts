import { describe, expect, it } from 'vitest'
import { codexLoggedIn } from './agent-clis-pure'

describe('codexLoggedIn', () => {
  it('reads the answers of a signed-in CLI', () => {
    expect(codexLoggedIn(0, 'Logged in using ChatGPT\n')).toBe(true)
    expect(codexLoggedIn(0, 'Logged in using an API key - sk-***\r\n')).toBe(true)
    expect(codexLoggedIn(0, 'WARN: something else\nLogged in using ChatGPT\n')).toBe(true)
  })

  it('does not take "Not logged in" for a login, whatever the exit code', () => {
    expect(codexLoggedIn(1, 'Not logged in\n')).toBe(false)
    expect(codexLoggedIn(0, 'Not logged in\n')).toBe(false)
  })

  it('is signed out when the command fails or says nothing', () => {
    expect(codexLoggedIn(1, 'Logged in using ChatGPT\n')).toBe(false)
    expect(codexLoggedIn(1, '')).toBe(false)
    expect(codexLoggedIn(0, '')).toBe(false)
  })
})
