/**
 * The program status protocol (OSC 7501): a CLI telling its terminal whether it is at
 * work, done, or stopped, and on what.
 *
 * Measured against the real CLIs (Claude Code 2.1.358, Codex 0.180.0, Antigravity 1.6.6):
 *
 * - Codex reports by itself. Claude Code and Antigravity first ask whether the terminal
 *   takes such reports (`7501;?`) and stay quiet until it says so (statusAnswer).
 * - The Windows pseudo-console (conhost's, the one node-pty uses) lets reports out but
 *   drops an OSC written to it as input, so the answer never arrives. It does take
 *   win32-input-mode key records, and hands their characters on; Antigravity reads the
 *   answer put together that way. Claude Code does not, so on Windows it is not answered
 *   and its state comes from its session registry instead (live-sessions-pure.ts).
 */
import type { WaitReason } from '../shared/wait-reason'

/** The OSC code of a status report. */
export const OSC_STATUS_CODE = '7501'

const ESC = String.fromCharCode(27)

/** The states and kinds Argos has a use for, in the form the CLIs expect. */
const ANSWER = `${ESC}]${OSC_STATUS_CODE};?:states=idle,working,done,blocked,error:kinds=permission,question,auth${ESC}\\`

/** Whether a payload is the CLI asking if reports are taken, rather than a report. */
export function isStatusQuery(payload: string): boolean {
  return payload === '?'
}

/** Each character as a key-down record of win32-input-mode: `ESC [ Vk;Sc;Uc;Kd;Cs;Rc _`. */
function asKeyRecords(text: string): string {
  return Array.from(text, (c) => `${ESC}[0;0;${c.charCodeAt(0)};1;0;1_`).join('')
}

/** What to write back to a CLI that asked, or null when an answer would not reach it. */
export function statusAnswer(platform: string, provider: 'claude' | 'codex' | 'gemini'): string | null {
  if (platform !== 'win32') return ANSWER
  return provider === 'claude' ? null : asKeyRecords(ANSWER)
}

/**
 * What a report says about the user: the reason it needs them, or null when it does not.
 * Undefined for a report that says nothing about it, which must leave things as they are:
 * a state this does not know, or one about a task inside the program (it carries an `id`),
 * which can end without the turn ending.
 *
 * The `msg` field can hold the question itself. It is not read.
 */
export function waitReasonOf(payload: string): WaitReason | null | undefined {
  const fields = new Map<string, string>()
  for (const part of payload.split(':')) {
    const eq = part.indexOf('=')
    if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1))
  }
  const state = fields.get('state')
  if (fields.has('id') && state !== 'blocked') return undefined
  switch (state) {
    case 'blocked': {
      const kind = fields.get('kind')
      return kind === 'permission' || kind === 'question' ? kind : kind === 'auth' ? 'signin' : 'input'
    }
    case 'error':
      return 'error'
    case 'working':
    case 'done':
    case 'idle':
    case 'clear':
      return null
    default:
      return undefined
  }
}
