// The settings of Argos, the assistant (labs), as one object (config.json `assistantPrefs`)
// for every phase of it, so a new setting is a field here and not another round through
// config, preload and the renderer's types. Its own on/off switch is not here: that stays
// config.json `assistant`, beside labs.

export type AssistantModelTier = 'fast' | 'balanced' | 'app'

/**
 * What speaks Argos's answers (phase 6, assistant-speech.ts). 'os': a voice installed in the
 * system, spoken by the window itself (Web Speech). 'local': a Piper voice run on this
 * computer through sherpa-onnx, not built yet; while no engine is registered for it, nothing
 * is spoken and the answer reports 'no-voice' (speechEngineFor).
 */
export type AssistantVoiceEngine = 'os' | 'local'
export const ASSISTANT_VOICE_ENGINES: readonly AssistantVoiceEngine[] = ['os', 'local']

export interface AssistantPrefs {
  /** Keep the conversations on disk. */
  saveConversations: boolean
  /** How long a saved conversation is kept, in days (1 to 365). */
  retentionDays: number
  /** Which model answers, as a tier resolved per provider from the catalogue. */
  model: AssistantModelTier
  /** What Argos may spend in a day, in USD (0 to 100); 0 is no budget. */
  dailyBudgetUsd: number
  /** Say the day's first line when the app opens in the morning. */
  morningLine: boolean
  /** The global shortcut that brings Argos up; '' is none. */
  summonShortcut: string
  /** A small orb that stays on screen outside the view. */
  miniOrb: boolean
  /** Argos may propose actions, each confirmed by a click. */
  proposals: boolean
  /** Ask by voice. */
  voiceIn: boolean
  /** Answers spoken aloud. */
  voiceOut: boolean
  /** What speaks them. */
  voiceEngine: AssistantVoiceEngine
}

export const ASSISTANT_PREFS_DEFAULTS: AssistantPrefs = {
  saveConversations: true,
  retentionDays: 30,
  model: 'balanced',
  dailyBudgetUsd: 1,
  morningLine: true,
  summonShortcut: '',
  miniOrb: false,
  proposals: false,
  voiceIn: false,
  voiceOut: false,
  voiceEngine: 'os'
}

const RETENTION_MIN = 1
const RETENTION_MAX = 365
const BUDGET_MAX = 100
const SHORTCUT_MAX = 64

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))

/**
 * `patch` laid over `base`, a key at a time: a value of the wrong type, a NaN or an
 * infinity keeps `base`'s, a number out of range is clamped, and a key that is not a
 * setting is dropped. The same function cleans a hand-edited config on load and a save
 * from the renderer.
 */
export function cleanAssistantPrefs(base: AssistantPrefs, patch: unknown): AssistantPrefs {
  const raw = (typeof patch === 'object' && patch !== null && !Array.isArray(patch) ? patch : {}) as Record<string, unknown>
  // Own keys only: nothing comes in through a prototype.
  const p: Partial<Record<keyof AssistantPrefs, unknown>> = {}
  for (const key of Object.keys(ASSISTANT_PREFS_DEFAULTS) as (keyof AssistantPrefs)[]) {
    if (Object.prototype.hasOwnProperty.call(raw, key)) p[key] = raw[key]
  }
  const bool = (key: keyof AssistantPrefs, fallback: boolean): boolean => {
    const v = p[key]
    return typeof v === 'boolean' ? v : fallback
  }
  return {
    saveConversations: bool('saveConversations', base.saveConversations),
    retentionDays: finite(p.retentionDays) ? clamp(Math.round(p.retentionDays), RETENTION_MIN, RETENTION_MAX) : base.retentionDays,
    model: p.model === 'fast' || p.model === 'balanced' || p.model === 'app' ? p.model : base.model,
    dailyBudgetUsd: finite(p.dailyBudgetUsd) ? clamp(p.dailyBudgetUsd, 0, BUDGET_MAX) : base.dailyBudgetUsd,
    morningLine: bool('morningLine', base.morningLine),
    summonShortcut:
      typeof p.summonShortcut === 'string' && p.summonShortcut.trim().length <= SHORTCUT_MAX ? p.summonShortcut.trim() : base.summonShortcut,
    miniOrb: bool('miniOrb', base.miniOrb),
    proposals: bool('proposals', base.proposals),
    voiceIn: bool('voiceIn', base.voiceIn),
    voiceOut: bool('voiceOut', base.voiceOut),
    voiceEngine: (ASSISTANT_VOICE_ENGINES as readonly unknown[]).includes(p.voiceEngine)
      ? (p.voiceEngine as AssistantVoiceEngine)
      : base.voiceEngine
  }
}
