import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { transcriptsIn } from './usage-transcripts'

let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'argos-transcripts-'))
  for (const f of [
    's1.jsonl',
    'notes.txt',
    's1/subagents/agent-a.jsonl',
    's1/subagents/agent-a.meta.json',
    's1/subagents/workflows/w1/agent-b.jsonl',
    's1/tool-results/dump.jsonl',
    's2/tool-results/x.txt',
    'archived/s3.jsonl',
    'archived/s3/subagents/agent-c.jsonl'
  ]) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), '')
  }
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('transcriptsIn', () => {
  it("finds the conversations, the archived ones and all their subagents', and nothing else", async () => {
    const found = (await transcriptsIn(dir)).map((f) => path.relative(dir, f).replace(/\\/g, '/'))
    expect(found[0]).toBe('s1.jsonl')
    expect(found.sort()).toEqual(
      ['s1.jsonl', 's1/subagents/agent-a.jsonl', 's1/subagents/workflows/w1/agent-b.jsonl', 'archived/s3.jsonl', 'archived/s3/subagents/agent-c.jsonl'].sort()
    )
  })

  it('has none for a folder that is not there', async () => {
    expect(await transcriptsIn(path.join(dir, 'gone'))).toEqual([])
  })
})
