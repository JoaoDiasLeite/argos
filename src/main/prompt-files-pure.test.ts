import { describe, it, expect } from 'vitest'
import { PROMPT_FILE_TTL_MS, isPromptFileName, stalePromptFiles } from './prompt-files-pure'

describe('prompt files', () => {
  it('knows its own files by the name prompts:write gives them', () => {
    expect(isPromptFileName('abc_12-x.md')).toBe(true)
    expect(isPromptFileName('notes.txt')).toBe(false)
    expect(isPromptFileName('../x.md')).toBe(false)
    expect(isPromptFileName('.md')).toBe(false)
  })

  it('removes only prompt files older than a day', () => {
    const now = 10 * PROMPT_FILE_TTL_MS
    const entries = [
      { name: 'old.md', mtimeMs: now - PROMPT_FILE_TTL_MS - 1 },
      { name: 'fresh.md', mtimeMs: now - 1000 },
      { name: 'exactly.md', mtimeMs: now - PROMPT_FILE_TTL_MS },
      { name: 'someone-elses.txt', mtimeMs: 0 }
    ]
    expect(stalePromptFiles(entries, now)).toEqual(['old.md'])
  })
})
