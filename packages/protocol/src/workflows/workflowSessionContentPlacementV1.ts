import { ActionIdSchema, isWorkflowSessionContentReadActionIdV1 } from '../actions/actionIds.js';
import { listWorkflowActionFieldReferencesV1 } from './workflowActionTextV1.js';
import { collectWorkflowLeavesV1 } from './workflowDestinationsV1.js';
import type { MachineSetupV1 } from '../machines/managed/machineSetupV1.js';
import type { WorkflowSessionContentPlacementRefusalV1 } from './workflowProgressV1.js';
import { collectWorkflowConditionValueReferences, type WorkflowValueReference } from './workflowReferenceV1.js';
import { resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from './workflowV1.js';

export type WorkflowSessionContentPlacementV1 = 'unavailable' | 'restricted';
type WorkflowPlacementDefinition = Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>;

/** The first block that reads the given context. */
export function readWorkflowContextConsumerV1(definition: WorkflowPlacementDefinition, origin: 'session' | 'session_content' | 'discussion'): string | undefined {
  const isContext = (reference: WorkflowValueReference) => origin === 'discussion'
    ? reference.kind === 'discussion_context'
    : reference.kind === 'session_context' || (origin === 'session' && reference.kind === 'session_context_field');
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (origin === 'session_content' && block.kind === 'action' && isWorkflowSessionContentReadActionIdV1(block.actionId)) return block.id;
    if ('onlyWhen' in block && block.onlyWhen && collectWorkflowConditionValueReferences(block.onlyWhen).some(isContext)) return block.id;
    if ((block.kind === 'step' || block.kind === 'wait' || block.kind === 'code') && block.input?.some(isContext)) return block.id;
    if (block.kind === 'finish' && block.summary && isContext(block.summary)) return block.id;
    if (block.kind === 'action' || block.kind === 'workflow') {
      for (const binding of Object.values(block.input)) {
        if (listWorkflowActionFieldReferencesV1(binding)
          .some((reference) => reference.kind !== 'origin_session_id' && isContext(reference))) return block.id;
      }
    } else if (block.kind === 'if') {
      if (collectWorkflowConditionValueReferences(block.when).some(isContext)) return block.id;
    } else if (block.kind === 'loop') {
      if (block.repetition.kind === 'until' && collectWorkflowConditionValueReferences(block.repetition.stopWhen).some(isContext)) return block.id;
    }
  }
  return undefined;
}

/** The first step that can't run on this placement. A Restricted start and the choice of its Machine ask the same question. */
export function readWorkflowSessionContentPlacementRefusalV1(
  definitions: Iterable<WorkflowPlacementDefinition>,
  placement: WorkflowSessionContentPlacementV1,
): WorkflowSessionContentPlacementRefusalV1 | undefined {
  for (const definition of definitions) {
    const blockId = readWorkflowContextConsumerV1(definition, 'session_content');
    if (blockId !== undefined) return { code: 'placement_requires_session_machine', blockId };
    if (placement !== 'restricted') continue;
    // Restricted first runs have no Session Preset catalog reader, no contract of a built-in Action and no other Workflow.
    for (const leaf of collectWorkflowLeavesV1(definition)) {
      if (leaf.kind === 'workflow' || leaf.kind === 'action' && ActionIdSchema.safeParse(leaf.actionId).success)
        return { code: 'placement_cannot_run_step', blockId: leaf.id };
      if (leaf.kind !== 'step') continue;
      const { selection } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: leaf.execution, purpose: 'authoring' });
      if (selection.profileId) return { code: 'placement_cannot_read_private_session_preset', blockId: leaf.id };
    }
  }
}

/** A computer made for a held Workflow gets the preset's setup and no Account key, so it can't open the setup's saved secrets. */
export function readHeldWorkflowSetupRefusalV1(setup: Pick<MachineSetupV1, 'secretRefs'> | undefined): 'placement_cannot_open_setup_secrets' | undefined {
  return Object.keys(setup?.secretRefs?.bindings ?? {}).length > 0 ? 'placement_cannot_open_setup_secrets' : undefined;
}
