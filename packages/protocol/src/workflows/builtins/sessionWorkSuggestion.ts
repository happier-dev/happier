import { SESSION_WORK_STATE_GET_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { QualifiedPluginActionIdSchema, parseQualifiedPluginActionId, type QualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { matchesWorkflowAcceptedDefinitionV1 } from '../workflowValidationV1.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { input, result } from './definitionParts.js';

/** The Account reference carried by an admitted contributed fixed-read operand. */
export function readWorkflowFixedReadActionAccountRefV1({ actionId, input }: Readonly<{ actionId: string; input: unknown }>) {
  if (!parseQualifiedPluginActionId(actionId)) return undefined;
  const { binding } = readRecord(readRecord(input).instance);
  const account = QualifiedConnectedAccountRefSchema.safeParse(readRecord(binding).account);
  return account.success ? account.data : undefined;
}

export const WORK_SUGGESTION_SESSION_READ_BLOCK_ID = 'read-work-state';
export const WORK_SUGGESTION_JOIN_BLOCK_ID = 'read-sources';
export const WORK_SUGGESTION_SESSION_BRANCH_ID = 'session';
export const WORK_SUGGESTION_SOURCE_BRANCH_ID = 'connected';
export const WORK_SUGGESTION_SOURCE_READ_BLOCK_ID = 'read-connected-source';

/** One selected work item in an exact Session, with no executable inputs or model step. */
export function createSessionWorkSuggestionWorkflowV1(): WorkflowDefinitionV1 {
  const reading = result(WORK_SUGGESTION_SESSION_READ_BLOCK_ID);
  return {
    version: 1,
    inputs: [
      { name: 'sessionId', valueType: 'string', required: true },
      { name: 'itemId', valueType: 'string', required: true },
    ],
    defaults: {},
    blocks: [{ kind: 'action', id: WORK_SUGGESTION_SESSION_READ_BLOCK_ID, actionId: SESSION_WORK_STATE_GET_ACTION_ID_V1,
      input: { sessionId: input('sessionId') } }],
    observationFingerprint: reading,
    finalOutput: reading,
  };
}

export function isSessionWorkSuggestionWorkflowV1(definition: WorkflowDefinitionV1): boolean {
  return definition.blocks.length === 1 && definition.blocks[0]?.id === WORK_SUGGESTION_SESSION_READ_BLOCK_ID
    && matchesWorkflowAcceptedDefinitionV1(definition, createSessionWorkSuggestionWorkflowV1());
}

/** Compare one selected Session and one exact contributed read in the ordinary Workflow Run. */
export function createJoinedSessionWorkSuggestionWorkflowV1(actionId: QualifiedPluginActionId): WorkflowDefinitionV1 {
  if (!parseQualifiedPluginActionId(actionId)) throw new Error('invalid_qualified_action_id');
  const native = createSessionWorkSuggestionWorkflowV1();
  const reading = result(WORK_SUGGESTION_JOIN_BLOCK_ID);
  return {
    ...native,
    inputs: [...native.inputs, { name: 'sourceRead', valueType: 'json', required: true }],
    blocks: [{ kind: 'parallel', id: WORK_SUGGESTION_JOIN_BLOCK_ID, failurePolicy: 'collect_outcomes', branches: [
      { id: WORK_SUGGESTION_SESSION_BRANCH_ID, blocks: native.blocks },
      { id: WORK_SUGGESTION_SOURCE_BRANCH_ID, blocks: [{
        kind: 'action', id: WORK_SUGGESTION_SOURCE_READ_BLOCK_ID, actionId,
        input: {
          v: input('sourceRead', ['v']),
          instance: input('sourceRead', ['instance']),
          page: input('sourceRead', ['page']),
        },
      }] },
    ] }],
    observationFingerprint: reading,
    finalOutput: reading,
  };
}

export function isJoinedSessionWorkSuggestionWorkflowV1(
  definition: WorkflowDefinitionV1, actionId: QualifiedPluginActionId,
): boolean {
  return definition.blocks.length === 1 && definition.blocks[0]?.id === WORK_SUGGESTION_JOIN_BLOCK_ID
    && matchesWorkflowAcceptedDefinitionV1(definition, createJoinedSessionWorkSuggestionWorkflowV1(actionId));
}

/** Read the contributed source only from the exact published Workflow recipe. */
export function readJoinedSessionWorkSuggestionActionV1(definition: WorkflowDefinitionV1): QualifiedPluginActionId | undefined {
  const joined = definition.blocks[0];
  if (joined?.kind !== 'parallel' || joined.id !== WORK_SUGGESTION_JOIN_BLOCK_ID) return undefined;
  const leaf = joined.branches.find(branch => branch.id === WORK_SUGGESTION_SOURCE_BRANCH_ID)?.blocks[0];
  const action = QualifiedPluginActionIdSchema.safeParse(leaf?.kind === 'action' ? leaf.actionId : undefined);
  return action.success && isJoinedSessionWorkSuggestionWorkflowV1(definition, action.data) ? action.data : undefined;
}
