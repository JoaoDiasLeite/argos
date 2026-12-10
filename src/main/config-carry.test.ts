import { describe, it, expect, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// config.ts reads userData when it loads, so the folder exists before the import.
const { dir } = vi.hoisted(() => ({
  dir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'argos-config-')) as string
}))

vi.mock('electron', () => ({
  app: { getPath: () => dir, getVersion: () => '0.0.0' },
  nativeTheme: { shouldUseDarkColors: true }
}))

import { getConfig, loadConfig, setCompanionPrefs, setOpsPrefs, setUiPrefs } from './config'

const file = path.join(dir, 'config.json')
const readBack = (): Record<string, Record<string, unknown>> => JSON.parse(fs.readFileSync(file, 'utf8'))

describe('config.json after a downgrade', () => {
  it('keeps the settings a newer build wrote through this build’s saves, and never reads them', () => {
    const reports = path.join(os.tmpdir(), 'argos-reports')
    fs.writeFileSync(
      file,
      JSON.stringify({
        ui: { theme: 'dark', language: 'fr', newerUiKey: 1 },
        ops: { reportsDir: reports, newerOpsKey: 'x' },
        companion: { walk: true, newerCompanionKey: [1, 2] },
        futureTopLevel: { a: 1 }
      })
    )
    loadConfig()
    // This build does not take what it does not know.
    expect(getConfig().ui.language).toBeUndefined()
    expect((getConfig().ops as Record<string, unknown>).newerOpsKey).toBeUndefined()
    expect((getConfig().companion as unknown as Record<string, unknown>).newerCompanionKey).toBeUndefined()

    setCompanionPrefs({ walk: false })
    let saved = readBack()
    expect(saved.ui.language).toBe('fr')
    expect(saved.ui.newerUiKey).toBe(1)
    expect(saved.ops).toEqual({ reportsDir: reports, newerOpsKey: 'x' })
    expect(saved.companion.newerCompanionKey).toEqual([1, 2])
    expect(saved.companion.walk).toBe(false)
    expect(saved.futureTopLevel).toEqual({ a: 1 })

    // What the user changes here wins over what was carried.
    setUiPrefs({ language: 'en' })
    setOpsPrefs({ reportsDir: null })
    saved = readBack()
    expect(saved.ui.language).toBe('en')
    expect(saved.ui.newerUiKey).toBe(1)
    expect(saved.ops).toEqual({ newerOpsKey: 'x' })

    fs.rmSync(dir, { recursive: true, force: true })
  })
})
