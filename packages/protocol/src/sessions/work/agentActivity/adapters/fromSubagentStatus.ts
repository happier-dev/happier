import { z } from '../../../../zodRuntimePolicy.js';

import type { AgentActivityStatusV1 } from '../agentActivityStatusV1.js';

/** Canonical vocabulary for subagent statuses derived from transcript observation. */
export const SESSION_SUBAGENT_STATUS_SOURCES_V1 = [
  'running',
  'succeeded',
  'failed',
  'timedOut',
  'cancelled',
  'terminated',
  'unknown',
] as const;

export const SessionSubagentStatusSourceV1Schema = z.enum(SESSION_SUBAGENT_STATUS_SOURCES_V1);
export type SessionSubagentStatusSourceV1 = z.infer<typeof SessionSubagentStatusSourceV1Schema>;

/**
 * A new subagent status must be mapped here before the adapter compiles.
 */
export function fromSubagentStatus(status: SessionSubagentStatusSourceV1): AgentActivityStatusV1 {
  switch (status) {
    case 'running':
      return 'running';
    case 'succeeded':
      return 'succeeded';
    case 'failed':
      return 'failed';
    case 'timedOut':
      // Kept distinct from `failed`: the recovery is to raise the budget, not to read an error.
      return 'timedOut';
    case 'cancelled':
    case 'terminated':
      // `terminated` is a stop, not an error; it collapses into `cancelled` by design.
      return 'cancelled';
    case 'unknown':
      return 'unknown';
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}
