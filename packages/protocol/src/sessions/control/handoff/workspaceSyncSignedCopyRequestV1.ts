import type { ExternalActionExecutionAuthorizationV1 } from '../../../actions/externalActionApi.js';
import { isExternalActionAuthorizationBoundToEnvelope } from '../../../actions/externalActionExecutionAuthorization.js';
import { ProjectWorkerCopyRetireInputV1Schema } from '../../../actions/specs/projectWorkers.js';
import { isProjectWorkerCopyInspectActionIdV1, isProjectWorkerCopyRetireActionIdV1, readWorkspaceSyncCopyRetirementReceiptV1 } from '../../../actions/specs/projectWorkersActionIdsV1.js';
import { isSignedWorkspaceSyncRequesterPhaseV1, type WorkspaceSyncSourceWriterTargetRoutingV1 } from '../../../rpc/socket.js';
import { isSignedAtRoutedWorkspaceSyncSourceV1, WorkspaceSyncCommittedCopyPreviewV1Schema } from './workspaceSyncCommittedCopyV1.js';

/**
 * A linked copy's review or retirement travels as the person who signed it: for exactly the link and the computers
 * their readable request names. A sealed request is opened by the admitted source, and an approval names its saved
 * request; for both the target compares the link and both folders with the copy it holds.
 */
export function doesSignedWorkspaceSyncCopyRequestMatchRoutingV1(authorization: ExternalActionExecutionAuthorizationV1,
  routing: WorkspaceSyncSourceWriterTargetRoutingV1): boolean {
  const { binding } = authorization;
  const review = isProjectWorkerCopyInspectActionIdV1(binding.actionId);
  if (!review && readWorkspaceSyncCopyRetirementReceiptV1(binding) === null
    || !isSignedWorkspaceSyncRequesterPhaseV1(routing, authorization) || !isSignedAtRoutedWorkspaceSyncSourceV1(authorization, routing)) return false;
  if (!review && !isProjectWorkerCopyRetireActionIdV1(binding.actionId)) return true;
  const envelope = routing.source.originalActionEnvelope;
  if (!envelope || routing.source.operationId !== binding.requestId
    || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId, machineId: binding.machineId, envelope })) return false;
  if (envelope.v === 2) return true;
  const named = review ? WorkspaceSyncCommittedCopyPreviewV1Schema.safeParse(envelope.input)
    : ProjectWorkerCopyRetireInputV1Schema.safeParse(envelope.input);
  return named.success && named.data.machineId === routing.source.sourceMachineId
    && named.data.workspace.serverId === binding.serverIdentityId
    && named.data.expectedRelationship.relationshipId === routing.target.operationId
    && (!('targetMachineId' in named.data) || named.data.targetMachineId === routing.target.targetMachineId);
}
