import type { ContainerRuntime, RemoteContainer } from './remote-containers-pure'

/**
 * The last container listing main saw for each source (a host, or this computer). The
 * start / stop / restart and stats handlers take the runtime and sudo from here, never
 * from the renderer, and only act on a container or compose project this listing had.
 */
export interface KnownListing {
  /** Null on a Proxmox node with neither docker nor podman. */
  runtime: ContainerRuntime | null
  sudo: boolean
  /** Docker's or podman's; the node's own are in `lxc`. */
  ids: string[]
  lxc: { sudo: boolean; ids: string[] } | null
  /** Each compose project's container count. */
  projects: Map<string, number>
  /** How many of `ids` are running. */
  running: number
}

/** null is this computer. */
export type ContainerSourceKey = string | null

const listings = new Map<string, KnownListing>()

function key(source: ContainerSourceKey): string {
  return source === null ? 'local' : `host:${source}`
}

/** A listing that worked records what it found; anything else forgets the source, so an
 *  action never runs on a runtime main no longer knows to be there. */
export function rememberListing(
  source: ContainerSourceKey,
  listing: { runtime: ContainerRuntime | null; sudo: boolean; lxc?: { sudo: boolean } | null; containers: RemoteContainer[] } | null
): void {
  if (!listing) {
    listings.delete(key(source))
    return
  }
  const own = listing.containers.filter((c) => !c.lxc)
  const projects = new Map<string, number>()
  for (const c of own) if (c.project) projects.set(c.project, (projects.get(c.project) ?? 0) + 1)
  listings.set(key(source), {
    runtime: listing.runtime,
    sudo: listing.sudo === true,
    ids: own.map((c) => c.id),
    lxc: listing.lxc
      ? { sudo: listing.lxc.sudo === true, ids: listing.containers.filter((c) => c.lxc).map((c) => c.id) }
      : null,
    projects,
    running: own.filter((c) => c.running).length
  })
}

export function knownListing(source: ContainerSourceKey): KnownListing | undefined {
  return listings.get(key(source))
}
