/**
 * Rows of the command palette for what lives outside the chat list: the saved servers
 * (opening one goes to its session, or starts one) and the interventions still running
 * (opening one selects its tab). With the rail's Servers entry hidden, this is the one way
 * to a particular server.
 */
export interface PaletteRow<T> {
  id: string
  title: string
  subtitle?: string
  /** What opening the row acts on. */
  item: T
}

/** One row per saved server, favourites first, then by name. */
export function serverPaletteRows<H extends { id: string; name: string; host: string; favorite?: boolean }>(
  hosts: readonly H[],
  locale?: string
): PaletteRow<H>[] {
  return [...hosts]
    .sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite) || a.name.localeCompare(b.name, locale))
    .map((h) => ({ id: `server:${h.id}`, title: h.name, subtitle: h.host, item: h }))
}

/**
 * One row per intervention still running, under its tab's title. An ended one (kept on
 * screen, greyed, until the operator leaves it) is not something to jump to. `waiting`
 * names the row of one whose approval waits on the operator.
 */
export function interventionPaletteRows<T extends { id: string; title: string; ended?: boolean; waiting: boolean }>(
  tabs: readonly T[],
  waiting: string
): PaletteRow<T>[] {
  return tabs
    .filter((t) => !t.ended)
    .map((t) => ({ id: `intervention:${t.id}`, title: t.title, subtitle: t.waiting ? waiting : undefined, item: t }))
}
