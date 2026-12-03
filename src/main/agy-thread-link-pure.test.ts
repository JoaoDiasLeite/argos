import { describe, expect, it } from 'vitest'
import { agyHistoryLine, agyThreads, agyTranscriptStartMs, parseAgyConversationTitles } from './agy-thread-link-pure'
import { pickThreadsForChats, titleForThread } from './codex-thread-link-pure'

const ID_A = '18cce8d0-5d85-434f-9c35-545b02edda1b'
const ID_B = '94761de6-e127-4d1d-8681-8bf8440b95ff'
const T0 = Date.parse('2026-12-02T20:15:39.000Z')

describe('agyHistoryLine', () => {
  it('reads a line with and without a conversation', () => {
    expect(agyHistoryLine({ display: 'hi', timestamp: 5, workspace: 'C:\\w', conversationId: ID_A })).toEqual({
      display: 'hi',
      timestamp: 5,
      workspace: 'C:\\w',
      conversationId: ID_A
    })
    expect(agyHistoryLine({ display: 'hi', timestamp: 5, workspace: 'C:\\w', type: 'x' })).toEqual({ display: 'hi', timestamp: 5, workspace: 'C:\\w' })
  })

  it('refuses a line with no folder or no time', () => {
    expect(agyHistoryLine(null)).toBeNull()
    expect(agyHistoryLine('x')).toBeNull()
    expect(agyHistoryLine({ timestamp: 5 })).toBeNull()
    expect(agyHistoryLine({ workspace: '', timestamp: 5 })).toBeNull()
    expect(agyHistoryLine({ workspace: 'C:\\w', timestamp: '5' })).toBeNull()
  })
})

describe('agyTranscriptStartMs', () => {
  it('reads created_at', () => {
    expect(agyTranscriptStartMs({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-02T20:15:39Z' })).toBe(T0)
    expect(agyTranscriptStartMs({ created_at: 'soon' })).toBeNull()
    expect(agyTranscriptStartMs({})).toBeNull()
    expect(agyTranscriptStartMs(null)).toBeNull()
  })
})

describe('parseAgyConversationTitles', () => {
  // As `agy conversations list --sort age` printed it (agy 1.5.23).
  const TABLE = [
    'Saved conversations: 4 (total 16.9 MB)',
    '',
    'ID                                    SIZE      MODIFIED          STATUS  TITLE',
    `${ID_B}  168.0 KB  2026-11-13 14:36  idle    Agency Customizations Overview`,
    `${ID_A}  3.0 MB    2026-12-02 23:16  idle    ChatGPT vs Claude Opus 5.5 Comparison`,
    '4b7e945f-a776-4151-aaf6-3035822cbd7b  416.0 KB  2026-12-03 09:25  idle    (untitled)'
  ].join('\r\n')

  it('reads each title by id and leaves an untitled one out', () => {
    expect(parseAgyConversationTitles(TABLE)).toEqual({
      [ID_B]: 'Agency Customizations Overview',
      [ID_A]: 'ChatGPT vs Claude Opus 5.5 Comparison'
    })
  })

  it('is empty for anything else', () => {
    expect(parseAgyConversationTitles('')).toEqual({})
    expect(parseAgyConversationTitles('No saved conversations.')).toEqual({})
    expect(parseAgyConversationTitles(`${ID_A}  some other layout`)).toEqual({})
  })
})

describe('agyThreads', () => {
  it('places a conversation by the lines that name it, from its transcript start', () => {
    const threads = agyThreads(
      [
        { workspace: 'C:\\repo', timestamp: T0 + 885, display: 'first prompt' },
        { workspace: 'C:\\repo', timestamp: T0 + 120_000, display: 'second prompt', conversationId: ID_A }
      ],
      [{ id: ID_A, createdAtMs: T0 }],
      { [ID_A]: 'A Title' }
    )
    expect(threads).toEqual([{ id: ID_A, cwd: 'C:\\repo', preview: 'first prompt', createdAt: T0 / 1000, name: 'A Title' }])
  })

  it('places a one-prompt conversation by the id-less line of its first second', () => {
    const threads = agyThreads([{ workspace: 'C:\\repo', timestamp: T0 + 885, display: 'only prompt' }], [{ id: ID_A, createdAtMs: T0 }])
    expect(threads).toEqual([{ id: ID_A, cwd: 'C:\\repo', preview: 'only prompt', createdAt: T0 / 1000 }])
  })

  it('leaves out a conversation with no line to place it (started with -i)', () => {
    expect(agyThreads([{ workspace: 'C:\\repo', timestamp: T0 + 60_000, display: 'unrelated, a minute later' }], [{ id: ID_A, createdAtMs: T0 }])).toEqual([])
    expect(agyThreads([], [{ id: ID_A, createdAtMs: T0 }])).toEqual([])
  })

  it('gives one id-less line to one transcript only, the earlier one', () => {
    const threads = agyThreads(
      [{ workspace: 'C:\\one', timestamp: T0 + 900, display: 'p' }],
      [
        { id: ID_A, createdAtMs: T0 },
        { id: ID_B, createdAtMs: T0 + 1000 }
      ]
    )
    // Taken oldest transcript first: the second finds the line already used.
    expect(threads.map((t) => t.id)).toEqual([ID_A])
  })

  it('keeps a named conversation whose transcript was not read', () => {
    expect(agyThreads([{ workspace: 'C:\\repo', timestamp: T0 + 5000, display: 'later', conversationId: ID_B }], [])).toEqual([
      { id: ID_B, cwd: 'C:\\repo', preview: 'later', createdAt: (T0 + 5000) / 1000 }
    ])
  })

  it('gives two chats in one folder their own conversations, each placed by its first prompt', () => {
    const second = T0 + 300_000
    const threads = agyThreads(
      [
        { workspace: 'C:\\repo', timestamp: T0 + 400, display: 'chat one, first prompt' },
        { workspace: 'C:\\repo', timestamp: second + 400, display: 'chat two, first prompt' }
      ],
      [
        { id: ID_A, createdAtMs: T0 },
        { id: ID_B, createdAtMs: second }
      ]
    )
    const chats = [
      { id: 'two', cwd: 'C:\\repo', startedAt: second - 10_000 },
      { id: 'one', cwd: 'C:\\repo', startedAt: T0 - 10_000 }
    ]
    expect(pickThreadsForChats(chats, threads)).toEqual({ one: ID_A, two: ID_B })
  })

  it('cannot tell a chat whose own conversation is unplaced from the next one in its folder', () => {
    // Why the first message is typed and not given as -i (see agyLaunch): with chat one's
    // conversation missing from the history, chat one is handed chat two's.
    const second = T0 + 300_000
    const threads = agyThreads([{ workspace: 'C:\\repo', timestamp: second + 400, display: 'chat two' }], [
      { id: ID_A, createdAtMs: T0 },
      { id: ID_B, createdAtMs: second }
    ])
    expect(threads.map((t) => t.id)).toEqual([ID_B])
    expect(pickThreadsForChats([{ id: 'one', cwd: 'C:\\repo', startedAt: T0 - 10_000 }], threads)).toEqual({ one: ID_B })
  })

  it('feeds the Codex matcher: each chat takes the conversation it started', () => {
    const threads = agyThreads(
      [
        { workspace: 'C:\\repo', timestamp: T0 - 3_600_000, display: 'an hour before', conversationId: ID_B },
        { workspace: 'C:\\Repo\\', timestamp: T0 + 885, display: 'fix the build' },
        { workspace: 'C:\\Repo\\', timestamp: T0 + 90_000, display: 'and the tests', conversationId: ID_A }
      ],
      [
        { id: ID_B, createdAtMs: T0 - 3_700_000 },
        { id: ID_A, createdAtMs: T0 }
      ]
    )
    const chat = { id: 'chat1', cwd: 'C:\\repo', startedAt: T0 - 20_000 }
    const picked = pickThreadsForChats([chat], threads)
    expect(picked).toEqual({ chat1: ID_A })
    expect(titleForThread(threads.find((t) => t.id === ID_A)!)).toBe('fix the build')
    // A conversation another chat holds is not taken, however well it fits.
    expect(pickThreadsForChats([chat], threads, new Set([ID_A]))).toEqual({})
  })
})
