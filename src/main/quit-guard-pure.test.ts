import { describe, expect, it } from 'vitest'
import { makeT } from '../shared/i18n'
import { liveRunServers, quitConfirmText, quitDecision } from './quit-guard-pure'

describe('quitDecision', () => {
  it('quits as before when nothing is live', () => {
    expect(quitDecision({ liveRuns: 0, busyChats: 0, confirmed: false })).toBe('proceed')
    expect(quitDecision({ liveRuns: 0, busyChats: 0, confirmed: false, systemShutdown: true })).toBe('proceed')
  })
  it('asks when an intervention or a working chat would be cut off', () => {
    expect(quitDecision({ liveRuns: 1, busyChats: 0, confirmed: false })).toBe('ask')
    expect(quitDecision({ liveRuns: 0, busyChats: 2, confirmed: false })).toBe('ask')
  })
  it('after a yes, ends live runs properly first and has nothing to wait for with only chats', () => {
    expect(quitDecision({ liveRuns: 1, busyChats: 1, confirmed: true })).toBe('drain')
    expect(quitDecision({ liveRuns: 0, busyChats: 1, confirmed: true })).toBe('proceed')
  })
  it('never asks while the OS shuts down, but still ends the runs', () => {
    expect(quitDecision({ liveRuns: 2, busyChats: 0, confirmed: false, systemShutdown: true })).toBe('drain')
    expect(quitDecision({ liveRuns: 0, busyChats: 3, confirmed: false, systemShutdown: true })).toBe('proceed')
  })
})

describe('liveRunServers', () => {
  const hosts = [
    { id: 'h1', name: 'web-01' },
    { id: 'h2', name: 'db-01' }
  ]
  it('names the locked host of a host-scoped run, not the whole runbook', () => {
    expect(liveRunServers({ runbook: 'nginx', hosts, scopeHostId: 'h2', approvedHostIds: [] })).toEqual(['db-01'])
  })
  it('names the hosts an open run was allowed so far', () => {
    expect(liveRunServers({ runbook: 'nginx', hosts, approvedHostIds: ['h1', 'h2'] })).toEqual(['web-01', 'db-01'])
  })
  it('falls back to the runbook when an open run touched no host yet', () => {
    expect(liveRunServers({ runbook: 'nginx', hosts, approvedHostIds: [] })).toEqual(['nginx'])
  })
})

describe('quitConfirmText', () => {
  const en = makeT('en')
  const pt = makeT('pt-PT')

  it('says one intervention and its server, with "stay" first', () => {
    const r = quitConfirmText(en, [['web-01']], 0)
    expect(r.title).toBe('Quit Argos?')
    expect(r.message).toBe('1 intervention is running on web-01.')
    expect(r.detail).toMatch(/stops them/)
    expect(r.buttons).toEqual(["Don't quit", 'Quit anyway'])
  })

  it('counts runs and chats in the plural, lists each server once and caps the list', () => {
    const r = quitConfirmText(en, [['web-01', 'db-01'], ['db-01', 'app-01', 'app-02']], 3)
    expect(r.message).toBe('2 interventions are running on web-01, db-01, app-01, +1.\n3 chats are still working.')
  })

  it('with only a working chat, says so and nothing about servers', () => {
    const r = quitConfirmText(en, [], 1)
    expect(r.message).toBe('1 chat is still working.')
    expect(r.detail).toBe('Quitting ends them where they are.')
  })

  it('in pt-PT, addresses the user with "tu"', () => {
    const one = quitConfirmText(pt, [['web-01']], 1)
    expect(one.title).toBe('Sair do Argos?')
    expect(one.message).toBe('1 intervenção está a decorrer em web-01.\n1 chat ainda está a trabalhar.')
    expect(one.detail).toMatch(/^Se saíres/)
    expect(one.buttons).toEqual(['Não sair', 'Sair mesmo assim'])
    expect(quitConfirmText(pt, [['a'], ['b']], 2).message).toBe('2 intervenções estão a decorrer em a, b.\n2 chats ainda estão a trabalhar.')
  })
})
