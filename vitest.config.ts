import { defineConfig } from 'vitest/config'

// `npm test`. Only pins the time zone: many tests build dates with the local-time
// constructor (new Date(2026, 10, 30, 10, 0)) and the repeat tests cross Lisbon's
// 2027-03-28 DST change, so the suite must not depend on the machine's zone. The
// assistant eval has its own config (vitest.eval.config.ts).
const TZ = 'Europe/Lisbon'
process.env.TZ = TZ

export default defineConfig({
  test: {
    env: { TZ }
  }
})
