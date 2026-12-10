import { describe, it, expect } from 'vitest'
import { groupGatewayRiders, groupHosts, groupRouteChange, groupToSave, mayDeleteGroup, parseFolded, serializeFolded } from './host-groups'
import { filterHosts } from './host-filter'

const groups = [
  { id: 'g_z', name: 'Zeta' },
  { id: 'g_a', name: 'água' },
  { id: 'g_e', name: 'Empty' }
]

const hosts = [
  { id: '1', name: 'one', host: 'h1', username: 'u', groupId: 'g_z' },
  { id: '2', name: 'two', host: 'h2', username: 'u', groupId: 'g_a', tags: ['db'] },
  { id: '3', name: 'three', host: 'h3', username: 'u' },
  { id: '4', name: 'four', host: 'h4', username: 'u', groupId: 'g_z', favorite: true },
  { id: '5', name: 'five', host: 'h5', username: 'u', groupId: 'g_gone' }
]

const ids = (sections: ReturnType<typeof groupHosts>) => sections.map((s) => [s.group?.id ?? null, s.hosts.map((h) => (h as { id: string }).id)])

describe('groupHosts', () => {
  it('sorts groups by name, keeps favourites first inside each, and lists ungrouped hosts last', () => {
    const sections = groupHosts(filterHosts(hosts, '', []), groups, false)
    expect(ids(sections)).toEqual([
      ['g_a', ['2']],
      ['g_e', []],
      ['g_z', ['4', '1']],
      [null, ['3', '5']]
    ])
  })

  it('hides a group with no matching host while a filter is on', () => {
    const sections = groupHosts(filterHosts(hosts, '', ['db']), groups, true)
    expect(ids(sections)).toEqual([['g_a', ['2']]])
  })

  it('puts a host whose group is gone with the ungrouped ones', () => {
    expect(ids(groupHosts(hosts, [], false))).toEqual([[null, ['1', '2', '3', '4', '5']]])
  })

  it('has no ungrouped section when every host is in a group', () => {
    expect(ids(groupHosts([hosts[0]], groups, false)).map((s) => s[0])).toEqual(['g_a', 'g_e', 'g_z'])
  })
})

describe('folded groups in storage', () => {
  it('round-trips and tolerates garbage', () => {
    expect([...parseFolded(serializeFolded(new Set(['b', 'a'])))]).toEqual(['a', 'b'])
    expect(parseFolded(null).size).toBe(0)
    expect(parseFolded('{not json').size).toBe(0)
    expect(parseFolded('{"a":1}').size).toBe(0)
    expect([...parseFolded('["x", 3, null]')]).toEqual(['x'])
  })
})

describe('groupRouteChange', () => {
  const gw = { jumpHostId: 'gw', vpnId: 'v1' }

  it('says a server joining a group with a gateway goes through it, with its VPN', () => {
    expect(groupRouteChange(undefined, {}, gw)).toEqual({ kind: 'through', jumpHostId: 'gw', vpnId: 'v1' })
    expect(groupRouteChange('', {}, { jumpHostId: 'gw' })).toEqual({ kind: 'through', jumpHostId: 'gw' })
  })

  it("leaves the group's VPN out when the server sets its own, or none", () => {
    expect(groupRouteChange('', { vpnId: '' }, gw)).toEqual({ kind: 'through', jumpHostId: 'gw' })
  })

  it('says a server leaving its gateway group connects directly again', () => {
    expect(groupRouteChange('gw', {}, undefined)).toEqual({ kind: 'direct', jumpHostId: 'gw' })
    expect(groupRouteChange('gw', {}, { jumpHostId: undefined })).toEqual({ kind: 'direct', jumpHostId: 'gw' })
  })

  it('stays quiet when the route does not move', () => {
    expect(groupRouteChange(undefined, {}, undefined)).toBeNull()
    expect(groupRouteChange('gw', {}, gw)).toBeNull()
    // A gateway of its own (or Direct, '') wins over the group's.
    expect(groupRouteChange('own', { jumpHostId: 'own' }, gw)).toBeNull()
    expect(groupRouteChange('', { jumpHostId: '' }, gw)).toBeNull()
  })

  it('names the new gateway when a server moves between two gateway groups', () => {
    expect(groupRouteChange('gw', {}, { jumpHostId: 'gw2' })).toEqual({ kind: 'through', jumpHostId: 'gw2' })
  })
})

describe('groupToSave', () => {
  it('keeps the credential, gateway and VPN a form left untouched (the experimental features off)', () => {
    const editing = { id: 'g1', name: 'Client', credentialId: 'c1', jumpHostId: 'gw', vpnId: 'v1', vpnAutoUp: true }
    expect(groupToSave(editing)).toEqual(editing)
  })

  it('sends empty choices as absent, and no VPN without a gateway', () => {
    expect(groupToSave({ name: 'x', credentialId: '', jumpHostId: '', vpnId: 'v1', vpnAutoUp: true })).toEqual({
      name: 'x',
      credentialId: undefined,
      jumpHostId: undefined,
      vpnId: undefined,
      vpnAutoUp: undefined
    })
  })
})

describe('mayDeleteGroup', () => {
  it('deletes any group with the experimental features on', () => {
    expect(mayDeleteGroup(true, 0)).toBe(true)
    expect(mayDeleteGroup(true, 3)).toBe(true)
  })

  it('with them off, deletes a group only when no server inherits its credential', () => {
    expect(mayDeleteGroup(false, 0)).toBe(true)
    expect(mayDeleteGroup(false, 1)).toBe(false)
  })
})

describe('groupGatewayRiders', () => {
  it("counts the group's servers that go through its gateway, not those with their own", () => {
    const hosts = [
      { groupId: 'g', jumpSource: 'group' },
      { groupId: 'g', jumpSource: 'host' },
      { groupId: 'g', jumpSource: 'none' },
      { groupId: 'other', jumpSource: 'group' },
      {}
    ]
    expect(groupGatewayRiders(hosts, 'g')).toBe(1)
    expect(groupGatewayRiders(hosts, 'none')).toBe(0)
  })
})
