import { describe, expect, it } from 'vitest'
import { isMcpServerConfig, isMcpServerName, MCP_NAME_MAX } from './mcp-args-pure'

describe('isMcpServerName', () => {
  it('takes a name a person types', () => {
    expect(isMcpServerName('gitlab')).toBe(true)
    expect(isMcpServerName('my server.v2')).toBe(true)
  })

  it('refuses what is not an ordinary key of the servers list', () => {
    for (const v of ['', '   ', '__proto__', 'constructor', 'prototype', 'x'.repeat(MCP_NAME_MAX + 1), 42, null, undefined, ['a']]) {
      expect(isMcpServerName(v)).toBe(false)
    }
  })
})

describe('isMcpServerConfig', () => {
  it('takes the settings the view builds', () => {
    expect(isMcpServerConfig({ command: 'npx', args: ['-y', 'server'] })).toBe(true)
    expect(isMcpServerConfig({ type: 'http', url: 'https://example.test/mcp' })).toBe(true)
    // As structuredClone delivers it.
    expect(isMcpServerConfig(structuredClone({ command: 'x' }))).toBe(true)
  })

  it('refuses anything but a plain object', () => {
    for (const v of [null, undefined, 'npx', 3, [], [{ command: 'x' }], new Date(0)]) {
      expect(isMcpServerConfig(v)).toBe(false)
    }
  })
})
