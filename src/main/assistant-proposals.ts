import { randomUUID } from 'crypto'
import type { OpsAuditEvent } from './ops-types'
import {
  PROPOSAL_TTL_MS,
  createProposalBook,
  proposalAuditEvent,
  resolveProposal,
  withCardEdit,
  type ExpiredBy,
  type HeldProposal,
  type ProposalCard,
  type ProposalContext,
  type ProposalIntent,
  type ProposalToolName
} from './assistant-proposals-pure'

// The cards of Argos, the assistant (labs), as main holds them, and their lines in the ops
// ledger. What a proposal is and how it is checked is assistant-proposals-pure.ts; this
// adds the clock, the random ids and the audit, and fails closed on the audit: a proposal
// that cannot be logged is not shown, and a confirmation that cannot be logged returns no
// intent, so nothing Argos proposed ever runs unrecorded. The gate is the caller's
// (assistant-ipc.ts): every handler there checks it before calling in here.

/** What a proposal tool answers the model: that it was taken, or why not. Nothing else. */
export type ProposeAnswer = { proposed: true } | { error: string }

export interface AssistantProposals {
  /** A question starts: every card of an earlier one expires. */
  beginAsk(askId: string): Promise<void>
  /** A proposal tool was called in `askId`, whose snapshot is `ctx`. */
  propose(askId: string, ctx: ProposalContext, tool: ProposalToolName, input: unknown): Promise<ProposeAnswer>
  /** The question answered: its cards, for the view. */
  cardsFor(askId: string): ProposalCard[]
  /** The question is over: it takes no more proposals. Not `delivered` (it failed, was
   *  stopped or timed out): its cards expire unseen. */
  endAsk(askId: string, delivered: boolean): Promise<void>
  /** The user's click: the intent, once, or null (unknown, used, expired, or not logged).
   *  `edit` is what the user changed on an add card (its title, its due), checked before the
   *  card is spent: an edit the card does not allow leaves it as it was and returns null. */
  confirm(id: unknown, edit?: unknown): Promise<ProposalIntent | null>
  dismiss(id: unknown): Promise<boolean>
  /** Every card expires: the gate or the proposals switch went off. */
  expireAll(by: Extract<ExpiredBy, 'gate' | 'proposals-off'>): Promise<void>
}

const ID_MAX = 64

export function createAssistantProposals(deps: {
  append: (event: OpsAuditEvent) => Promise<{ ok: boolean }>
  now?: () => number
  newId?: () => string
}): AssistantProposals {
  const now = deps.now ?? Date.now
  const book = createProposalBook({ now, newId: deps.newId ?? (() => `prop_${randomUUID()}`) })

  const log = async (event: OpsAuditEvent): Promise<boolean> => {
    try {
      return (await deps.append(event)).ok
    } catch {
      return false
    }
  }
  const logExpired = async (list: HeldProposal[], by: ExpiredBy): Promise<void> => {
    for (const h of list) await log(proposalAuditEvent('assistant.expired', h, by))
  }
  /** Cards past their time, logged as such before anything else is answered. */
  const sweep = (): Promise<void> => logExpired(book.sweep(), 'time')

  const idOf = (id: unknown): string | null => (typeof id === 'string' && id.length > 0 && id.length <= ID_MAX ? id : null)

  return {
    async beginAsk(askId) {
      await sweep()
      await logExpired(book.begin(askId), 'next-question')
    },

    async propose(askId, ctx, tool, input) {
      const r = resolveProposal(tool, input, ctx)
      if (!r.ok) return { error: r.error }
      const added = book.add(askId, r.proposal)
      if (!added.ok) return { error: added.error }
      if (!(await log(proposalAuditEvent('assistant.proposed', added.held)))) {
        book.remove(added.held.card.id)
        return { error: 'the proposal could not be recorded, so it was not shown' }
      }
      // Its expiry is logged when it comes, not only at the next click or question.
      const timer = setTimeout(() => void sweep(), PROPOSAL_TTL_MS + 1000)
      timer.unref?.()
      return { proposed: true }
    },

    cardsFor(askId) {
      return book.cardsFor(askId)
    },

    async endAsk(askId, delivered) {
      book.end(askId)
      if (!delivered) await logExpired(book.expire(askId), 'question-failed')
    },

    async confirm(raw, edit) {
      const id = idOf(raw)
      if (!id) return null
      await sweep()
      // The edit first, so a title the card does not allow never spends the card.
      const peeked = book.peek(id)
      const edited = peeked ? withCardEdit(peeked.intent, edit) : null
      if (peeked && !edited) return null
      const t = book.take(id)
      if (!t.ok) {
        if (t.expired) await logExpired([t.expired], 'time')
        return null
      }
      // Logged before it is handed over: a confirmation the ledger did not take runs nothing.
      return (await log(proposalAuditEvent('assistant.confirmed', t.held))) ? (edited ?? t.held.intent) : null
    },

    async dismiss(raw) {
      const id = idOf(raw)
      if (!id) return false
      await sweep()
      const t = book.dismiss(id)
      if (!t.ok) {
        if (t.expired) await logExpired([t.expired], 'time')
        return false
      }
      await log(proposalAuditEvent('assistant.dismissed', t.held))
      return true
    },

    async expireAll(by) {
      await logExpired(book.expire(), by)
    }
  }
}
