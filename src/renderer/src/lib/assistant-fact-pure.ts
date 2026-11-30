// "Remember that …": the one thing a question can ask Argos to keep. Pure, so it is tested.
// Nothing here runs a model: a match only opens a card with the user's own words, and the
// user's click on Save is what keeps them.

export const FACT_MAX = 200

const INTENT = /^(?:remember\s+that|lembra-te\s+(?:de\s+)?que|memoriza\s+que|n[ãa]o\s+te\s+esque[cç]as\s+(?:de\s+)?que)\s+(\S[\s\S]*)$/i

/** The text to keep when the question starts with a fixed "remember that" pattern (English
 *  or European Portuguese, any case), one line, at most FACT_MAX characters; null otherwise.
 *  A pattern in the middle of a sentence does not count. */
export function factIntent(question: string): string | null {
  const m = INTENT.exec(question.trim())
  if (!m) return null
  const text = clipFact(m[1])
  return text || null
}

/** One line, trimmed, at most FACT_MAX characters (what main keeps too). */
export function clipFact(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > FACT_MAX ? one.slice(0, FACT_MAX).trimEnd() : one
}
