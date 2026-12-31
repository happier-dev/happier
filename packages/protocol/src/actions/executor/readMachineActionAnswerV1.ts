import { answerReader } from '../../json/storedReadSchema.js';
import type { z } from '../../zodRuntimePolicy.js';
import { hasVersionedMachineActionAnswerV1 } from '../actionIds.js';
import { SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS, type SignedRootActionId } from '../actionSpecs.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { settleActionOutput } from './resultProjection.js';

/** Read a correlated Session or Run answer at the requester, after plain or sealed transport decoding. */
export function readMachineActionAnswerV1(actionId: string, execution: ActionExecuteResult, requestId?: string): ActionExecuteResult {
  if (!execution.ok || !hasVersionedMachineActionAnswerV1(actionId)) return execution;
  const schemas: Readonly<Record<SignedRootActionId, z.ZodMiniType>> = SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS;
  return settleActionOutput(actionId, execution, requestId, answerReader(schemas[actionId]));
}
