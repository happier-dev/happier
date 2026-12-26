import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionApprovalRequestCreatedResult } from './dtos/pluginActionDtoSupport.generated.js';

/** Narrows a host Action result to the canonical policy-deferral result. */
export function isPluginActionApprovalRequestCreated(
  value: unknown,
): value is ActionApprovalRequestCreatedResult {
  return ActionApprovalRequestCreatedResultSchema.safeParse(value).success;
}
