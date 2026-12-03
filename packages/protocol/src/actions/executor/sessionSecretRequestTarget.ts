import type { ApprovalExecutionOriginV1 } from '../../approvals/approvalRequestV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { ActionExecutorDeps } from './types.js';

/** Resolve the exact Session instance captured when the secret request was admitted. */
export function resolveBoundSessionSecretRequestTarget(
  origin: Pick<ApprovalExecutionOriginV1, 'sessionId' | 'accountId' | 'machineId'>,
  preview: unknown,
  resolveTarget: ActionExecutorDeps['resolveSessionSecretRequestTarget'],
) {
  const { sessionId, accountId, machineId } = origin;
  const target = sessionId && accountId ? resolveTarget?.({ sessionId, accountId }) : null;
  return target && target.machineId === machineId && target.instanceKey === readRecord(preview).sessionSecretRequestInstance
    ? target : null;
}
