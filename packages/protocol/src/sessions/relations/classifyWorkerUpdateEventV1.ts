import { AUTOMATION_RUN_TERMINAL_STATES_V3 } from '../../automations/automationRunStateV3.js';
import type { FollowEventV1 } from '../follow/sessionFollowPolicyV1.js';
import type { WorkerUpdateV1 } from './workerUpdateV1.js';

/** Run states that end the current work and can report an outcome, including a resumable interruption. */
export const WORKFLOW_RUN_WORKER_REPORT_STATES_V1 = [
  ...AUTOMATION_RUN_TERMINAL_STATES_V3, 'interrupted',
] as const;

/** Source outcome is authoritative; the legacy wake only carries live attention, never success. */
export function classifyWorkerUpdateEventV1(update: Readonly<
  Pick<WorkerUpdateV1, 'workerKind' | 'ownerState'> & Partial<Pick<WorkerUpdateV1, 'wake'>>
>): FollowEventV1['kind'] | null {
  if (update.workerKind === 'execution_run') {
    if (update.ownerState === 'running') return 'helper_quiet';
    return update.ownerState === 'succeeded' ? 'finished' : 'failed_or_stopped';
  }
  if (update.workerKind === 'workflow_run') {
    if (update.ownerState !== 'succeeded' && WORKFLOW_RUN_WORKER_REPORT_STATES_V1.some(state => state === update.ownerState)) return 'failed_or_stopped';
    if (update.wake === 'needs_you') return 'needs_you';
    return update.ownerState === 'succeeded' ? 'finished' : null;
  }
  switch (update.ownerState) {
    case 'failed': case 'cancelled': return 'failed_or_stopped';
    case 'needs_input': return 'needs_you';
    case 'stalled': return 'stalled';
    case 'running': return 'helper_quiet';
    case 'published': return 'update_posted';
    case 'settled': return update.wake === 'needs_you' ? 'needs_you' : 'finished';
    default: return null;
  }
}
