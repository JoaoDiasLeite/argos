import { describe, it, expect } from 'vitest'
import { createArtifactCollector } from './session-artifacts-pure'

const UUID = '0b6f2c1e-9a4d-4c7e-8f31-2d5a6b7c8d9e'
const LINK = 'https://claude.ai/artifact/AbC123'
const T1 = '2026-12-01T10:00:00.000Z'
const T2 = '2026-12-02T10:00:00.000Z'

const use = (id: string, name: string, input: unknown = {}) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] }
})

const result = (id: string, content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  timestamp: T1,
  message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
  ...extra
})

const text = (...parts: string[]) => parts.map((t) => ({ type: 'text', text: t }))

function collect(...entries: unknown[]) {
  const c = createArtifactCollector()
  for (const e of entries) c.visit(e)
  return c.artifacts()
}

describe('createArtifactCollector', () => {
  it('reads a built-in publish from the object toolUseResult', () => {
    const out = collect(
      use('a', 'Artifact', { file_path: '/x.html' }),
      result('a', 'Published', { toolUseResult: { url: LINK, title: 'Report', artifact_id: UUID } })
    )
    expect(out).toEqual([{ id: UUID, title: 'Report', url: LINK, updatedAt: Date.parse(T1) }])
  })

  it('takes the link from string content when there is no toolUseResult', () => {
    const out = collect(
      use('a', 'Artifact', { action: 'publish' }),
      result('a', `Updated the Artifact at ${LINK}?v=2. Share it from the page.`)
    )
    expect(out).toEqual([{ id: 'AbC123', title: '', url: LINK, updatedAt: Date.parse(T1) }])
  })

  it('reads an MCP publish_files from the JSON in its first text block', () => {
    const url = `https://claude.ai/code/artifact/${UUID}`
    const out = collect(
      use('a', 'mcp__claude-artifacts__publish_files'),
      result('a', text(JSON.stringify({ slug: UUID, url, title: 'Board' })))
    )
    expect(out).toEqual([{ id: UUID, title: 'Board', url, updatedAt: Date.parse(T1) }])
  })

  it('returns only the created artifact of a create_from_type', () => {
    const out = collect(
      use('a', 'mcp__claude-artifacts__create_from_type', { title: 'Deck' }),
      result(
        'a',
        text(
          JSON.stringify({ slug: UUID, url: LINK }),
          'Instructions of the type at https://claude.ai/artifact/TypeLink'
        )
      )
    )
    expect(out).toEqual([{ id: UUID, title: 'Deck', url: LINK, updatedAt: Date.parse(T1) }])
  })

  it('falls back to the link when the JSON is followed by prose', () => {
    const out = collect(
      use('a', 'mcp__claude-artifacts__publish_version'),
      result('a', text(`${JSON.stringify({ slug: UUID, url: LINK })}Now published.`))
    )
    expect(out.map((a) => a.url)).toEqual([LINK])
  })

  it('keeps one row through updates, keeping or replacing the title', () => {
    const publish = [
      use('a', 'Artifact'),
      result('a', 'ok', { toolUseResult: { url: LINK, title: 'First' } })
    ]
    const untitled = [
      use('b', 'Artifact', { action: 'edit' }),
      result('b', `Updated ${LINK}`, { timestamp: T2 })
    ]
    expect(collect(...publish, ...untitled)).toEqual([
      { id: 'AbC123', title: 'First', url: LINK, updatedAt: Date.parse(T2) }
    ])
    const renamed = [
      use('c', 'mcp__claude-artifacts__edit_version', { title: 'Second' }),
      result('c', `Updated ${LINK}`, { timestamp: T2 })
    ]
    expect(collect(...publish, ...renamed)).toEqual([
      { id: 'AbC123', title: 'Second', url: LINK, updatedAt: Date.parse(T2) }
    ])
  })

  it('merges a UUID id and a link-only call that share a url, in either order', () => {
    const byUuid = [
      use('a', 'Artifact'),
      result('a', 'ok', { toolUseResult: { url: LINK, artifact_id: UUID } })
    ]
    const byLink = [use('b', 'Artifact'), result('b', LINK)]
    for (const entries of [
      [...byUuid, ...byLink],
      [...byLink, ...byUuid]
    ]) {
      expect(collect(...entries).map((a) => a.id)).toEqual([UUID])
    }
  })

  it('knows a UUID artifact by the short id of its link too, in either order', () => {
    const byUuid = [
      use('a', 'Artifact'),
      result('a', 'ok', {
        toolUseResult: { url: 'https://claude.ai/artifact/Short', artifact_id: UUID }
      })
    ]
    const byText = [use('b', 'Artifact'), result('b', 'https://claude.ai/code/artifact/Short')]
    for (const entries of [
      [...byUuid, ...byText],
      [...byText, ...byUuid]
    ]) {
      expect(collect(...entries).map((a) => a.id)).toEqual([UUID])
    }
  })

  it('takes the title of the newest row when two rows turn out to be one', () => {
    const out = collect(
      use('a', 'Artifact'),
      result('a', 'ok', { toolUseResult: { url: LINK, title: 'Old' } }),
      use('b', 'Artifact'),
      result('b', 'ok', {
        timestamp: T2,
        toolUseResult: { url: `https://claude.ai/code/artifact/${UUID}`, title: 'New' }
      }),
      use('c', 'Artifact'),
      result('c', 'ok', { toolUseResult: { url: LINK, artifact_id: UUID } })
    )
    expect(out.map((a) => a.title)).toEqual(['New'])
  })

  it('drops a url field that runs on past the id', () => {
    for (const url of [`${LINK}%20x`, `${LINK}.evil`]) {
      expect(collect(use('a', 'Artifact'), result('a', 'ok', { toolUseResult: { url } }))).toEqual([])
      // The next source answers instead.
      const next = collect(
        use('a', 'Artifact'),
        result('a', 'https://claude.ai/artifact/good', { toolUseResult: { url } })
      )
      expect(next.map((a) => a.id)).toEqual(['good'])
    }
    for (const url of [`${LINK}/`, `${LINK}?v=2`, `${LINK}#top`]) {
      const out = collect(use('a', 'Artifact'), result('a', 'ok', { toolUseResult: { url } }))
      expect(out.map((a) => a.url)).toEqual([LINK])
    }
  })

  it('still reads a link in prose that punctuation follows', () => {
    const out = collect(use('a', 'Artifact'), result('a', `Published at ${LINK}.`))
    expect(out.map((a) => a.url)).toEqual([LINK])
  })

  it('reads the shape an MCP publish really has', () => {
    const url = `https://claude.ai/code/artifact/${UUID}`
    const blocks = text(
      JSON.stringify({ slug: UUID, url, title: 'Board' }),
      'Published. See https://claude.ai/artifact/Other for the type.'
    )
    const out = collect(
      use('a', 'mcp__claude-artifacts__publish_files'),
      result('a', blocks, { toolUseResult: blocks })
    )
    expect(out).toEqual([{ id: UUID, title: 'Board', url, updatedAt: Date.parse(T1) }])
  })

  it('ignores calls that only read', () => {
    const calls = [
      ['Artifact', { action: 'read' }],
      ['Artifact', { action: 'list' }],
      ['Artifact', { action: 'quickstart' }],
      ['mcp__claude-artifacts__read_artifact', {}]
    ] as const
    for (const [name, input] of calls) {
      expect(collect(use('a', name, input), result('a', LINK))).toEqual([])
    }
  })

  it('ignores a failed call', () => {
    const failed = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'a', content: LINK, is_error: true }]
      }
    }
    expect(collect(use('a', 'Artifact'), failed)).toEqual([])
  })

  it('drops links that are not claude.ai artifact links', () => {
    for (const url of [
      'https://example.com/artifact/x',
      'http://claude.ai/artifact/x',
      'https://claude.ai.evil.com/artifact/x'
    ]) {
      expect(collect(use('a', 'Artifact'), result('a', url, { toolUseResult: { url } }))).toEqual([])
    }
  })

  it('never throws on malformed entries', () => {
    const c = createArtifactCollector()
    for (const entry of [
      null,
      undefined,
      'text',
      { type: 'assistant', message: {} },
      { type: 'user', message: { content: [null, 'x'] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Artifact', input: null }] } },
      use('a', 'Artifact', null),
      result('a', text('{"url": "https://claude.ai/art')),
      use('b', 'Artifact'),
      result('b', [null], { toolUseResult: null, timestamp: 5 })
    ]) {
      expect(() => c.visit(entry)).not.toThrow()
    }
    expect(c.artifacts()).toEqual([])
  })

  it('lists artifacts newest first', () => {
    const out = collect(
      use('a', 'Artifact'),
      result('a', 'https://claude.ai/artifact/old'),
      use('b', 'Artifact'),
      result('b', 'https://claude.ai/artifact/new', { timestamp: T2 })
    )
    expect(out.map((a) => a.id)).toEqual(['new', 'old'])
  })
})
