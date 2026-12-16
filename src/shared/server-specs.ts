/**
 * What the server sheet's slow reading says about a server (src/main/remote-specs-pure.ts
 * reads it, the sheet shows it). Names and numbers only. Each part is null when the server
 * could not answer it; the others still show.
 */

export interface SpecsSystem {
  os: string | null
  kernel: string | null
  arch: string | null
  hostname: string | null
  /** `kvm`, `vmware`, `none` (bare metal)… as systemd-detect-virt says; null when not read. */
  virtualization: string | null
  timezone: string | null
  cpuModel: string | null
  cpus: number | null
}

export interface SpecsNetRate {
  iface: string
  /** Bytes per second over the sample. */
  rxBps: number
  txBps: number
}

export interface SpecsBlockDevice {
  name: string
  sizeBytes: number
  /** A spinning disk; null when the server does not say. */
  rotational: boolean | null
  model: string | null
}

export interface SpecsMount {
  filesystem: string
  type: string
  mount: string
  /** Inodes in use; null when the filesystem has no fixed number of them. */
  inodesPercent: number | null
}

export interface SpecsAddress {
  iface: string
  family: 'inet' | 'inet6'
  /** With its prefix length, as `ip` prints it. */
  address: string
}

export interface SpecsPort {
  proto: 'tcp' | 'udp'
  /** The address it is bound to: `*`, `0.0.0.0`, `127.0.0.1`, `[::]`… */
  address: string
  port: number
}

export interface SpecsPackages {
  manager: 'rpm' | 'dpkg'
  /** Every installed package, whatever was listed. */
  count: number
  list: { name: string; version: string }[]
  /** True when the list stops before `count`. */
  truncated: boolean
}

export interface ServerSpecs {
  /** False when the end marker never came: what is there is still shown. */
  complete: boolean
  system: SpecsSystem
  /** CPU in use over the sample, 0 to 100; null when the two samples do not allow it. */
  cpuPercent: number | null
  /** Physical-looking interfaces only; null when the counters were not read. */
  net: SpecsNetRate[] | null
  blocks: SpecsBlockDevice[] | null
  mounts: SpecsMount[] | null
  addresses: SpecsAddress[] | null
  gateway: string | null
  dns: string[] | null
  ports: SpecsPort[] | null
  packages: SpecsPackages | null
}

/** The reading as main keeps and hands it: the specifications and when they were read. */
export interface ServerSpecsResult {
  ok: boolean
  error?: string
  specs?: ServerSpecs
  /** When `specs` was read, in ms since the epoch. */
  readAt?: number
}
