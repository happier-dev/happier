import type { ActionSessionAddressV1 } from '../actions/sessionAddressV1.js';
import { VoiceTrackedSessionAddressV1Schema } from '../sessions/follow/voiceTrackedSessionAddressV1.js';
import { workflowChildLists, workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowInputDefinition, type WorkflowStep } from './workflowV1.js';

export function isWorkflowSessionListInputV1(field: WorkflowInputDefinition): boolean {
  return field.valueType === 'json' && field.multiple === true && field.inputType !== undefined
    && 'hostType' in field.inputType && field.inputType.hostType === 'session';
}

/** A Session list uses the ordinary qualified Session value for every selection. */
export function readWorkflowInputSessionListV1(
  value: unknown, { minItems, uniqueItems }: Pick<WorkflowInputDefinition, 'minItems' | 'uniqueItems'>,
): ActionSessionAddressV1[] | null {
  if (!Array.isArray(value) || (minItems !== undefined && value.length < minItems)) return null;
  const addresses: ActionSessionAddressV1[] = [];
  const seen = uniqueItems ? new Set<string>() : undefined;
  for (const item of value) {
    const parsed = VoiceTrackedSessionAddressV1Schema.safeParse(item);
    if (!parsed.success) return null;
    if (seen) {
      const key = JSON.stringify([parsed.data.serverId, parsed.data.sessionId]);
      if (seen.has(key)) return null;
      seen.add(key);
    }
    addresses.push(parsed.data);
  }
  return addresses;
}

/** An existing Session keeps its own folder; only a fresh Agent or model can start in the workspace a step chooses. */
export function workflowStepAcceptsExistingSessionV1(execution: WorkflowStep['execution']): boolean {
  return execution?.executionTarget?.kind !== 'detached_run'
    && (execution?.workspace === undefined || execution.workspace.kind === 'inherit');
}

/** The first step that takes its participant from this input and can't work in an existing Session. */
export function findWorkflowStepRefusingSessionV1(
  definition: Pick<WorkflowDefinitionV1, 'blocks' | 'defaults' | 'onRunFailure' | 'alwaysAtEnd'>, inputName: string,
): string | undefined {
  // `item` names the input whose list the surrounding repeat goes through.
  const search = (blocks: readonly WorkflowBlock[], item?: string): string | undefined => {
    for (const block of blocks) {
      if (block.kind === 'step') {
        const participant = block.execution?.participant ?? definition.defaults.participant;
        const source = participant?.kind === 'input' ? participant.name : participant?.kind === 'item' ? participant.roster ?? item : undefined;
        if (source === inputName && !workflowStepAcceptsExistingSessionV1(block.execution)) return block.id;
      }
      const repetition = block.kind === 'loop' ? block.repetition : undefined;
      const items = repetition?.kind === 'items' ? repetition.items : undefined;
      const bodyItem = items === undefined || items.kind === 'item' ? item : items.kind === 'input' ? items.name : undefined;
      const found = (repetition?.kind === 'evaluate' ? search([repetition.evaluator], item) : undefined)
        ?? workflowChildLists(block).map(child => search(child.blocks, bodyItem)).find(id => id !== undefined);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(workflowDefinitionInvocationBlocksV1(definition));
}
