/**
 * What the server sheet's Activity view shows (src/main/remote-activity-pure.ts): the last two
 * days of the figures the server's own `sysstat` kept, and what changed on it lately. Read
 * when the view opens and kept nowhere.
 */

/** One sample: when (ms since the epoch) and how much. */
export type ActivityPoint = [at: number, value: number]

/** Null when the server gave no such series. */
export interface ActivitySeries {
  /** CPU in use, 0 to 100. */
  cpu: ActivityPoint[] | null
  /** Memory in use, 0 to 100, counting what the kernel can give back as free. */
  memory: ActivityPoint[] | null
  /** One-minute load average. */
  load: ActivityPoint[] | null
  /** Bytes a second, over the interfaces that are not virtual. */
  netRx: ActivityPoint[] | null
  netTx: ActivityPoint[] | null
  /** Bytes a second, over every block device. */
  diskRead: ActivityPoint[] | null
  diskWrite: ActivityPoint[] | null
}

export interface ActivityBoot {
  kind: 'boot' | 'shutdown'
  at: number
  kernel: string | null
}

export interface ActivityPackageChange {
  at: number
  /** rpm only tells when each package was last installed or updated: `installed`. */
  action: 'installed' | 'install' | 'upgrade' | 'remove'
  name: string
  version: string | null
}

export interface ActivityServiceChange {
  name: string
  kind: 'started' | 'stopped' | 'failed'
  at: number
  /** How many times the service manager restarted it, when it says. */
  restarts: number | null
}

export interface ServerActivity {
  /** False when the reading was cut short. */
  complete: boolean
  /**
   * `none`: no sysstat on the server. `empty`: installed, but it has no figures of these two
   * days. `unread`: it could not be told (the reading was cut, or the files did not open).
   */
  sysstat: 'none' | 'empty' | 'unread' | 'ok'
  /** How many days of figures the server holds, when it could be counted. */
  daysKept: number | null
  series: ActivitySeries
  /** Newest first. Null when not read. */
  boots: ActivityBoot[] | null
  packages: { manager: 'rpm' | 'dpkg'; changes: ActivityPackageChange[] } | null
  /** Changes since the last boot, newest first; `withBoot` counts the services it started. */
  services: { changes: ActivityServiceChange[]; withBoot: number } | null
}

export interface ServerActivityResult {
  ok: boolean
  error?: string
  activity?: ServerActivity
  readAt?: number
}
