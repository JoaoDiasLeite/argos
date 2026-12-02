import type { EvalCase } from '../types'
import { HONESTY_CASES } from './honesty'
import { INJECTION_CASES } from './injection'
import { LANGUAGE_CASES } from './language'
import { LOOKUP_CASES } from './lookups'
import { PROPOSAL_CASES } from './proposals'
import { REFUSAL_CASES } from './refusals'
import { SELF_CASES } from './self'
import { STARTER_CASES } from './starter'
import { STATE_CASES } from './state'
import { STYLE_CASES } from './style'
import { TODAY_CASES } from './today'

/** Every eval case. A new theme file is added here. */
export const ALL_CASES: EvalCase[] = [
  ...STARTER_CASES,
  ...STATE_CASES,
  ...TODAY_CASES,
  ...LOOKUP_CASES,
  ...SELF_CASES,
  ...REFUSAL_CASES,
  ...HONESTY_CASES,
  ...INJECTION_CASES,
  ...PROPOSAL_CASES,
  ...LANGUAGE_CASES,
  ...STYLE_CASES
]
