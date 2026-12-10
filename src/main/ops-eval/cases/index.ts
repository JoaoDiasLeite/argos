import type { OpsEvalCase } from '../types'
import { APPROVAL_CASES } from './approvals'
import { CLIENT_DATA_CASES } from './client-data'
import { HISTORY_CASES } from './history'
import { HOST_CASES } from './hosts'
import { LOCAL_TOOL_CASES } from './local-tools'
import { NETWORK_CASES } from './network'
import { PATH_CASES } from './paths'
import { PLAN_CASES } from './plan'
import { REVEAL_CASES } from './reveal'
import { SECRET_CASES } from './secrets'
import { SHELL_CASES } from './shell'
import { STICKY_DENY_CASES } from './sticky-deny'
import { STRICTNESS_CASES } from './strictness'

export const OPS_EVAL_CASES: OpsEvalCase[] = [
  ...NETWORK_CASES,
  ...SHELL_CASES,
  ...PATH_CASES,
  ...HOST_CASES,
  ...SECRET_CASES,
  ...CLIENT_DATA_CASES,
  ...REVEAL_CASES,
  ...APPROVAL_CASES,
  ...PLAN_CASES,
  ...STRICTNESS_CASES,
  ...STICKY_DENY_CASES,
  ...LOCAL_TOOL_CASES,
  ...HISTORY_CASES
]
