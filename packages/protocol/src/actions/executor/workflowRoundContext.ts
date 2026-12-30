import { REVIEW_PREPARE_ROUND_ACTION_ID_V1 } from '../actionIds.js';
import { rewriteWorkflowBlockReferences, walkWorkflowBlocks } from '../../workflows/workflowDefinitionEditV1.js';
import { workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../../workflows/workflowV1.js';
import type { WorkflowValueReference } from '../../workflows/workflowReferenceV1.js';
import { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '../../workflows/workflowStartPreparationV1.js';

/** Read history only for consumers of outcomes, including an unprojected context. */
export function workflowReadsPreviousRoundField(definitions: Iterable<WorkflowDefinitionV1>, field: 'outcomes' | 'continuation' | 'replacement'): boolean {
  const keep = <T>(value: T): T => value;
  const readsField = (reference: WorkflowValueReference) => reference.kind === 'input'
    && reference.name === WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1
    && (reference.path?.[0] === field || (field === 'outcomes' && !reference.path?.length));
  for (const definition of definitions) {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
      // Review preparation consumes consent and reviewer selection, never outcomes.
      // Keep its nullable/optional context intact instead of projecting missing paths.
      const reviewContext = block.kind === 'action' && block.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1
        ? block.input.previousRoundContext : undefined;
      let needed = false;
      rewriteWorkflowBlockReferences(block, { producer: keep, inputName: keep, child: keep,
        reference: reference => {
          if (readsField(reference)
            && !(reference === reviewContext && reference.kind === 'input' && !reference.path?.length)) needed = true;
          return reference;
        } });
      if (needed) return true;
    }
  }
  return false;
}
