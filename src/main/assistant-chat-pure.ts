// The Chats step of Argos's proposals (labs, docs/ASSISTANT_PLAN.md phase 5, step 4): what a
// "start a chat" card starts from. Pure, so it is tested without electron; the click runs in
// the main window, through the same function Home's start box calls.
//
// As with a todo (assistant-todo-pure.ts), the first prompt is the user's, never the
// model's (rule 2): the question the user typed, with a fixed pattern taken off the front
// ("start a chat in portal to", "abre um chat no portal para"), or the whole question when
// no pattern fits. Line breaks stay: it is a prompt, not a title. The card shows it whole,
// in a field the user can edit, and nothing reaches a CLI before the click. The model only
// picks the project, by its "n" in STATE.

import { END, QUOTED, capitalised, withoutCourtesy } from './assistant-todo-pure'
import { cleanChatPrompt } from '../shared/assistant-chat'

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const QUOTE = `["“”'‘’«»]`
/** A project as the user may write it: quoted, or one word (a folder name has no spaces, mostly). */
const ANY_PROJECT = `${QUOTE}[^"“”'‘’«»\\n]{1,80}${QUOTE}|[^\\s,:;.!?]+`

/** The project: by the name main resolved (any case, quotes allowed) first, else any one word. */
function projectPattern(name: string | undefined): string {
  const named = name ? `${QUOTE}?${escaped(name)}${QUOTE}?${END}` : null
  return named ? `(?:${named}|${ANY_PROJECT})` : `(?:${ANY_PROJECT})`
}

const EN_VERB = '(?:start|open|begin|launch|create|make|spin\\s+up|kick\\s+off|fire\\s+up|new)'
const EN_CHAT = '(?:(?:a|an|another|one|new|fresh|me)\\s+)*(?:chat|session|conversation|agent)s?'
const EN_IN = '(?:in|on|for|at|inside|under)\\s+(?:the\\s+|my\\s+)?(?:project\\s+|repo\\s+|repository\\s+|folder\\s+)?'
const EN_KIND = '(?:\\s+(?:project|repo|repository|folder))?'
/** What joins the request to the prompt: "to", "and ask it to", ": ", "with the prompt". */
const EN_JOIN =
  `(?:\\s*[:,\\-–]\\s*|\\s+)(?:(?:and\\s+)?(?:ask|tell)\\s+it\\s+to|asking\\s+it\\s+to|telling\\s+it\\s+to|` +
  `with\\s+(?:the\\s+|this\\s+)?(?:prompt|message|task)|saying|to|that|and)?${END}[\\s:]*`

const PT_VERB = '(?:abre|abrir|começa|comeca|começar|comecar|inicia|iniciar|cria|criar|lança|lanca|lançar|lancar|arranca|arrancar)(?:-me)?'
const PT_CHAT = '(?:(?:um|uma|outro|outra|novo|nova)\\s+)*(?:chat|conversa|sessão|sessao|agente)s?(?:\\s+(?:novo|nova))?'
const PT_IN = '(?:em|no|na|para\\s+o|para\\s+a|dentro\\s+d[eoa])\\s+(?:o\\s+|a\\s+)?(?:projeto\\s+|repo\\s+|repositório\\s+|repositorio\\s+|pasta\\s+)?'
const PT_KIND = '(?:\\s+(?:projeto|repo))?'
const PT_JOIN =
  `(?:\\s*[:,\\-–]\\s*|\\s+)(?:(?:e\\s+)?(?:pede|diz)(?:-lhe)?\\s+(?:para|que)|a\\s+pedir(?:-lhe)?\\s+(?:para|que)|` +
  `com\\s+o\\s+pedido|a\\s+dizer|para|que|e)?${END}[\\s:]*`

/** "Start a chat in portal to fix X", "abre um chat no portal para corrigir X". */
function prefixes(name: string | undefined): RegExp[] {
  const p = projectPattern(name)
  return [
    new RegExp(`^${EN_VERB}\\s+${EN_CHAT}\\s+${EN_IN}${p}${EN_KIND}(?:${EN_JOIN}|[\\s.!?]*$)`, 'iu'),
    new RegExp(`^${PT_VERB}\\s+${PT_CHAT}\\s+${PT_IN}${p}${PT_KIND}(?:${PT_JOIN}|[\\s.!?]*$)`, 'iu')
  ]
}

/** "Start a chat to fix X in portal", "abre um chat para corrigir X no portal": only with
 *  the project main resolved, so the end of the prompt is never cut at a guess. */
function arounds(name: string): RegExp[] {
  const p = `${QUOTE}?${escaped(name)}${QUOTE}?`
  return [
    new RegExp(`^${EN_VERB}\\s+${EN_CHAT}\\s+(?:to|that|and)\\s+([\\s\\S]+?)\\s+${EN_IN}${p}${EN_KIND}[\\s.!]*$`, 'iu'),
    new RegExp(`^${PT_VERB}\\s+${PT_CHAT}\\s+(?:para|que)\\s+([\\s\\S]+?)\\s+${PT_IN}${p}${PT_KIND}[\\s.!]*$`, 'iu')
  ]
}

export interface ChatDraft {
  /** The first prompt the card starts with. Empty when the question was only the request
   *  ("start a chat in portal"): the card then waits for the user to write one. */
  prompt: string
}

/**
 * What the start card's prompt starts from: the user's question with the request taken off
 * it. Only fixed patterns: no model reads it. `project` is the name of the project main
 * resolved from the model's "n", so the pattern can find it however it is spelled. When no
 * pattern fits, the whole question, line breaks and all.
 */
export function chatDraftFromQuestion(question: string, project?: string): ChatDraft {
  const whole = cleanChatPrompt(question) ?? ''
  if (!whole) return { prompt: '' }
  const rest = withoutCourtesy(whole)
  let prompt: string | null = null
  for (const re of prefixes(project)) {
    const m = re.exec(rest)
    if (m) {
      prompt = rest.slice(m[0].length)
      break
    }
  }
  if (prompt === null && project) {
    for (const re of arounds(project)) {
      const m = re.exec(rest)
      if (m) {
        prompt = m[1]
        break
      }
    }
  }
  if (prompt === null) return { prompt: capitalised(whole) }
  let p = prompt.trim()
  const quoted = QUOTED.exec(p)
  if (quoted) p = quoted[1].trim()
  return { prompt: capitalised(cleanChatPrompt(p) ?? '') }
}
