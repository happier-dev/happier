import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';

/**
 * What a step says that a Run holds no occurrence of. Only a complete history of an ended Run tells work it skipped
 * from later work a failure prevented; until then nothing is claimed.
 */
export function workflowUnreachedStepLabel(
  state: WorkflowRunStateV1,
  options: Readonly<{ historyComplete: boolean; notReached?: string }>,
): string | undefined {
  if (!isTerminalWorkflowRunState(state)) return t('workflows.invocationState.pending');
  if (!options.historyComplete) return undefined;
  if (state === 'succeeded') return t('workflows.invocationState.skipped');
  return state === 'failed' ? options.notReached ?? t('workflows.run.notReached') : undefined;
}
