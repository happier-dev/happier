import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '../workflowStarterOriginV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, type WorkflowDefinitionV1 } from '../workflowV1.js';

export const experimentCommandStepsV1: Readonly<Record<string, readonly string[]>> = {
  measurement: ['baseline'],
  confirmation: ['confirm-independent', 'confirm-independent-after-reset'],
  confirmationReset: ['confirm-reset'],
};

export function readSavedExperimentCommandsV1(definition: Pick<Partial<WorkflowDefinitionV1>, 'blocks' | 'alwaysAtEnd' | 'onRunFailure' | 'starterOrigin'>): Readonly<Record<string, string>> {
  if (!definition.blocks || definition.starterOrigin !== IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) return {};
  const blocks = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1({ ...definition, blocks: definition.blocks }));
  return Object.fromEntries(Object.entries(experimentCommandStepsV1).flatMap(([name, ids]) => {
    const step = blocks.find(block => ids.includes(block.id));
    const command = step?.kind === 'action' && step.actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 ? step.input.command : undefined;
    return command?.kind === 'literal' && typeof command.value === 'string' ? [[name, command.value]] : [];
  }));
}
