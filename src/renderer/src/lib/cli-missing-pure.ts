import type { ProviderId } from '../types'

/**
 * Telling "the CLI is not installed" apart from "the CLI ran and ended". A chat launches the
 * CLI through the shell, which answers a missing program in its own words; those few lines
 * are the only sign of it that reaches the terminal.
 */

/** The program each provider's chat runs, and how to install it (the command the app already
 *  uses elsewhere; Antigravity installs through its sign-in, so it has none). */
export const CLI_INSTALL: Record<ProviderId, { bin: string; command?: string }> = {
  claude: { bin: 'claude', command: 'npm i -g @anthropic-ai/claude-code' },
  codex: { bin: 'codex', command: 'npm i -g @openai/codex' },
  gemini: { bin: 'agy' }
}

// CSI sequences (colours, cursor moves) and OSC ones (titles), as a terminal prints them.
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g')

/**
 * Whether `output` (the first thing the terminal printed) is a shell saying it has no
 * `bin`: PowerShell and cmd ("'x' is not recognized"), bash ("x: command not found"),
 * zsh ("command not found: x"), sh ("x: not found"). Only a line that names the program
 * counts, so another tool's "not found" in a running session is not mistaken for it.
 */
export function cliNotFoundInOutput(bin: string, output: string): boolean {
  const name = bin.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`)
  const re = new RegExp(
    `['"]?${name}(?:\\.exe|\\.cmd)?['"]?\\s+is not recognized` +
      `|\\b${name}: (?:command )?not found` +
      `|\\b${name}: no such file or directory` +
      `|command not found: ${name}\\b`,
    'i'
  )
  return re.test(output.replace(ANSI_RE, ''))
}
