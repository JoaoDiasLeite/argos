import type { OrbCaption } from './assistant-orb-pure'

/**
 * What the polite live region says. The caption itself is not a live region: an answer
 * streams in a piece at a time and a note is typed out letter by letter, and a screen
 * reader would re-read each step. This returns the whole text once it is settled (a
 * finished answer, a notice or a fresh note, a refusal) and nothing while it still moves,
 * so the region changes once per thing said. Empty clears it.
 */
export function announcementFor(caption: OrbCaption, text: string): string {
  switch (caption.kind) {
    case 'answer':
      return caption.streaming ? '' : text
    case 'note':
      return caption.fresh ? text : ''
    case 'notice':
    case 'talk-error':
      return text
    default:
      return ''
  }
}
