import type { WorkflowBlock, WorkflowStep } from '@happier-dev/protocol';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

export { walkWorkflowBlocks };

export function findWorkflowStepById(
  blocks: readonly WorkflowBlock[],
  blockId: string,
): WorkflowStep | undefined {
  for (const block of walkWorkflowBlocks(blocks)) {
    if (block.kind === 'step' && block.id === blockId) return block;
  }
  return undefined;
}
