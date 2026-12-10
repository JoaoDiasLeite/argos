import type { Session } from '../types'
import { NEW_CHAT_NAME } from './chat-name'

/** What one read of a terminal chat's transcript says about it. */
export interface TranscriptRead {
  /** The conversation id the transcript was read under. */
  sessionId: string
  /** The CLI's own title for the conversation, if it gave one. */
  title?: string | null
  /** The conversation's first message, which names it when the CLI gave no title. */
  firstMessage?: string | null
  /** When the last turn was written. */
  lastAt?: number
  /** The last turn's text, on one line and cut short, for Home's "Pick up" rows. */
  preview: string
  /** The transcript grew since the last complete read. */
  grew: boolean
}

/**
 * The changes a transcript read makes to a chat, decided against the chat as it is now,
 * or null when it changes nothing. Called again inside the state update, against the
 * chat as it is then: the read is awaited, and a rename made meanwhile is the user's and
 * must not be replaced by the CLI's title.
 *
 * The CLI's title names a chat still on the placeholder or on its first message; a
 * conversation the CLI never titles is named from its first message, as Projects names it.
 * `seen`: the chat is on screen, so new turns do not make it unread.
 */
export function transcriptPatch(cur: Session, read: TranscriptRead, seen: boolean): Partial<Session> | null {
  const nameFromTitle =
    read.title && (cur.name === NEW_CHAT_NAME || cur.nameFromPreview) && read.title !== cur.name ? read.title : undefined
  const nameFromPreview =
    !read.title && cur.name === NEW_CHAT_NAME && read.firstMessage ? read.firstMessage : undefined
  const movedAt = read.lastAt && read.lastAt > cur.updatedAt ? read.lastAt : undefined
  const sessionIdChanged = cur.claudeSessionId !== read.sessionId
  const previewChanged = read.preview !== (cur.preview ?? '')
  const markUnread = read.grew && !cur.unread && !seen
  // A read where nothing moved would still make a new session object, and this runs on a
  // timer: every terminal chat would be saved again on every tick.
  if (!sessionIdChanged && !nameFromTitle && !nameFromPreview && !movedAt && !markUnread && !previewChanged) return null
  return {
    claudeSessionId: read.sessionId,
    ...(nameFromTitle ? { name: nameFromTitle, nameFromPreview: undefined } : {}),
    ...(nameFromPreview ? { name: nameFromPreview, nameFromPreview: true } : {}),
    ...(movedAt ? { updatedAt: movedAt } : {}),
    ...(previewChanged ? { preview: read.preview } : {}),
    ...(markUnread ? { unread: true } : {})
  }
}
