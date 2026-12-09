/**
 * The Servers list, grouped: one section per server group (by name), then the hosts in no
 * group. Kept free of React and storage so it can be tested; RemoteView persists the folded
 * groups with the two helpers at the end.
 */

export interface GroupLike {
  id: string
  name: string
}

export interface HostSection<H, G extends GroupLike> {
  /** null: the hosts in no group, or in a group that no longer exists. */
  group: G | null
  hosts: H[]
}

/**
 * `hosts` (already filtered and ordered, favourites first) split by group, keeping their
 * order inside each one, so favourites still float first within a group. Groups come sorted
 * by name, the ungrouped hosts last. While a filter is on, a group with no matching host is
 * left out; with no filter an empty group still shows, so it can be found and managed. The
 * ungrouped section only appears when it has hosts.
 */
export function groupHosts<H extends { groupId?: string }, G extends GroupLike>(
  hosts: H[],
  groups: G[],
  filtering: boolean,
  locale?: string
): HostSection<H, G>[] {
  const known = new Set(groups.map((g) => g.id))
  const byGroup = new Map<string, H[]>()
  const loose: H[] = []
  for (const h of hosts) {
    if (h.groupId && known.has(h.groupId)) {
      const list = byGroup.get(h.groupId)
      if (list) list.push(h)
      else byGroup.set(h.groupId, [h])
    } else {
      loose.push(h)
    }
  }
  const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: 'base' }))
  const out: HostSection<H, G>[] = []
  for (const g of sorted) {
    const members = byGroup.get(g.id) ?? []
    if (filtering && members.length === 0) continue
    out.push({ group: g, hosts: members })
  }
  if (loose.length > 0) out.push({ group: null, hosts: loose })
  return out
}

/** The section key used for folding: a group id, or this for the ungrouped hosts. */
export const UNGROUPED_KEY = '__ungrouped__'

/** The folded section keys as saved: a JSON list of strings. Anything else is none. */
export function parseFolded(raw: string | null): Set<string> {
  if (!raw) return new Set()
  try {
    const v: unknown = JSON.parse(raw)
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export function serializeFolded(folded: Set<string>): string {
  return JSON.stringify([...folded].sort())
}

/**
 * How a change of group in the server form moves its route, for the line the form shows when
 * the experimental features are off (their gateway select is hidden then). A server with no
 * gateway of its own (`jumpHostId` absent) goes through its group's, and needs its group's VPN
 * unless it sets its own (`vpnId` absent), so picking or leaving a group can add or drop a
 * gateway. `before` is the gateway in force as saved ('' or absent: direct, as for a new
 * server). null: the route stays as it is.
 */
export type GroupRouteChange =
  | { kind: 'through'; jumpHostId: string; vpnId?: string }
  | { kind: 'direct'; jumpHostId: string }

export function groupRouteChange(
  before: string | undefined,
  host: { jumpHostId?: string; vpnId?: string },
  group: { jumpHostId?: string; vpnId?: string } | undefined
): GroupRouteChange | null {
  const after = host.jumpHostId !== undefined ? host.jumpHostId : (group?.jumpHostId ?? '')
  const was = before ?? ''
  if (after === was) return null
  if (!after) return { kind: 'direct', jumpHostId: was }
  const fromGroup = host.jumpHostId === undefined
  const vpnId = fromGroup && host.vpnId === undefined && group?.vpnId ? group.vpnId : undefined
  return vpnId ? { kind: 'through', jumpHostId: after, vpnId } : { kind: 'through', jumpHostId: after }
}

/**
 * What the groups form sends to main. Every field the group carries is sent as it is in the
 * form, so one saved with the experimental features off (which hide its credential, gateway
 * and VPN) keeps them. A VPN belongs to the gateway: none without one.
 */
export function groupToSave<T extends { credentialId?: string; jumpHostId?: string; vpnId?: string; vpnAutoUp?: boolean }>(editing: T): T {
  return {
    ...editing,
    credentialId: editing.credentialId || undefined,
    jumpHostId: editing.jumpHostId || undefined,
    vpnId: (editing.jumpHostId && editing.vpnId) || undefined,
    vpnAutoUp: (editing.jumpHostId && editing.vpnId && editing.vpnAutoUp) || undefined
  }
}

/**
 * Whether a group can be deleted from the groups sheet. Deleting it leaves the servers that
 * inherit its credential with no login, and with the experimental features off nothing on
 * screen can give them another: such a group stays until the features are on again.
 */
export function mayDeleteGroup(labs: boolean, inheriting: number): boolean {
  return labs || inheriting === 0
}

/** How many servers of group `id` go through its gateway: deleting it sends them direct. */
export function groupGatewayRiders(hosts: readonly { groupId?: string; jumpSource?: string }[], id: string): number {
  return hosts.filter((h) => h.groupId === id && h.jumpSource === 'group').length
}
