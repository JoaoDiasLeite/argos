/**
 * What the terminal-chat sync needs from a transcript, without the transcript.
 *
 * The sync runs every few seconds for every open chat and only ever looks at how many
 * messages there are, when the last one was written and what it said. Sending every
 * message (tool inputs and results included) across IPC for that was most of its cost,
 * so main reduces a read to this and keeps only this.
 *
 * Pure: no `fs`, no `electron`.
 */

/** Longest `lastText` sent. The sync shows the first 120 characters. */
export const CHAT_LAST_TEXT_MAX = 1000

export interface ChatTail {
  messageCount: number
  /** The last message's timestamp, 0 when there is none or it carries none. */
  lastTimestamp: number
  /** The last message's text on one line (whitespace runs collapsed), capped. */
  lastText: string
}

export function chatTail(messages: readonly { text?: string; timestamp?: number }[]): ChatTail {
  const last = messages[messages.length - 1]
  return {
    messageCount: messages.length,
    lastTimestamp: last?.timestamp ?? 0,
    lastText: (last?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, CHAT_LAST_TEXT_MAX)
  }
}
