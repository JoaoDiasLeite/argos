import { defineConfig } from 'vitest/config'

// The assistant eval only (src/main/assistant-eval/README.md): real questions that spend
// plan usage, one at a time. `npm test` has no config and never picks up *.eval.ts.
export default defineConfig({
  test: {
    include: ['src/main/assistant-eval/**/*.eval.ts'],
    testTimeout: 90_000,
    fileParallelism: false
  }
})
