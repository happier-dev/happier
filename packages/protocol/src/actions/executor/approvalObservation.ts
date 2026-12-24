import { isWorkspaceSyncRelationshipWriteActionId } from '../actionIds.js';
import { ActionIdSchema } from '../actionIds.js';
import { projectApprovalRequestForPublicRead } from '../actionApprovalPresentation.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { readAccountChangeRefusalV1 } from '../actionRequestAttributionV1.js';
import { readOwnSessionId } from './sessionListAccess.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { ApprovalRequestV2Schema, ApprovalRequestV2StatusSchema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { ApprovalRequestPublicReadSchema, projectDeploymentApprovalReceiptV1 } from '../../approvals/approvalRequestPublicRead.js';
import { canAuthorApprovalAutomaticConsentV1 } from './automaticApprovalContinuation.js';
import { WorkspaceSyncRelationshipWriteActionInputV1Schema, WorkspaceSyncRelationshipCreationObservationV1Schema } from '../../sessions/control/handoff/workspaceSyncSchemas.js';
import { isApprovalArtifactObservationGrantedV1, readApprovalArtifactObservationRequestV1,
  readApprovalArtifactObservationSubjectV1 } from '../../approvals/approvalArtifactHeaderV1.js';

async function reconcileWorkspaceLink(request: ApprovalRequest, artifactId: string, context: ActionExecutorContext,
  deps: Pick<ActionExecutorDeps, 'workspaceSyncRelationshipObserveCreation' | 'approvalsUpdate'>): Promise<ApprovalRequest> {
  if (request.v !== 2 || !isWorkspaceSyncRelationshipWriteActionId(request.actionId)
    || request.status !== 'outcome_unknown' || !request.execution || request.execution.effectAttempted === false
    || !deps.workspaceSyncRelationshipObserveCreation || !deps.approvalsUpdate) return request;
  const input = WorkspaceSyncRelationshipWriteActionInputV1Schema.safeParse(request.actionArgs);
  if (!input.success) return request;
  try {
    // The immutable origin may name another device's profile; read and settle on this reader's Home.
    const serverId = context.serverId?.trim() || request.executionOriginV1.serverId;
    const observed = WorkspaceSyncRelationshipCreationObservationV1Schema.parse(await deps.workspaceSyncRelationshipObserveCreation({
      input: input.data,
      operationId: request.handoffTargetReplacementApproval?.operationId ?? request.executionOriginV1.requestId,
      serverId,
      ...(context.signal ? { signal: context.signal } : {}),
    }));
    if (observed.outcome === 'unknown') return request;
    const next = ApprovalRequestV2Schema.parse({ ...request, updatedAtMs: Math.max(Date.now(), request.updatedAtMs),
      status: observed.outcome === 'succeeded' ? 'executed' : 'failed',
      execution: { executedAtMs: request.execution.executedAtMs,
        ...(request.execution.effectAttempted !== undefined ? { effectAttempted: request.execution.effectAttempted } : {}),
        ...(observed.outcome === 'succeeded' ? { ok: true, result: observed }
          : { ok: false, errorCode: observed.errorCode, error: observed.errorCode }) },
    });
    const updated = await deps.approvalsUpdate({ artifactId, request: next, serverId });
    return updated.ok ? next : request;
  } catch { return request; }
}

/** Public observation shares the private queue's body-authoritative scope owner. */
export async function executeApprovalObservationAction(params: Readonly<{
  actionId: 'approval.request.list' | 'approval.request.get';
  input: Readonly<Record<string, unknown>>;
  context: ActionExecutorContext;
  deps: Pick<ActionExecutorDeps, 'approvalsList' | 'approvalsGet' | 'approvalsUpdate' | 'workspaceSyncRelationshipObserveCreation' | 'resolveApiTokenGrantSessionMachineId'>;
}>): Promise<ActionExecuteResult> {
  const { actionId, input, context, deps } = params;
  const serverId = context.serverId?.trim() || null;
  // Work another person asked for sees only what this Session's work requested.
  const otherPersonRefusal = readAccountChangeRefusalV1(context);
  const ownSessionId = otherPersonRefusal && readOwnSessionId(context);
  if (otherPersonRefusal && !ownSessionId) return otherPersonRefusal;
  const sessionId = ownSessionId || (context.externalActionTarget?.kind === 'session' ? context.externalActionTarget.sessionId : null);
  const grant = context.externalActionCredential?.grant;
  const resolveSessionMachine = deps.resolveApiTokenGrantSessionMachineId;
  const resolveSessionMachineId = resolveSessionMachine
    ? (sessionId: string) => resolveSessionMachine({ actionId, sessionId, context }) : undefined;
  if (actionId === 'approval.request.list') {
    if (!deps.approvalsList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
    const status = ApprovalRequestV2StatusSchema.safeParse(input.status);
    const listed = await deps.approvalsList({
      status: status.success ? status.data : null,
      ...(typeof input.workflowRunId === 'string' ? { workflowRunId: input.workflowRunId } : {}),
      ...(typeof input.actionId === 'string' ? { actionId: ActionIdSchema.parse(input.actionId) } : {}),
      ...(typeof input.cursor === 'string' ? { cursor: input.cursor } : {}),
      limit: typeof input.limit === 'number' ? input.limit : null,
      // Run correspondence is portable across device-local Home profile ids.
      // V1 queue history keeps its incumbent profile-scoped selection.
      serverId: typeof input.workflowRunId === 'string' ? context.serverIdentityId?.trim() || serverId : serverId,
      ...(sessionId ? { sessionId } : {}),
      ...(input.includeRequests === true && status.success && status.data === 'open' && sessionId && grant
        ? { projectPublicRequest: request => {
          const projected = ApprovalRequestPublicReadSchema.safeParse(projectApprovalRequestForPublicRead(request));
          return projected.success ? projected.data : undefined;
        } } : {}),
      ...(grant?.targets ? { targetGrant: grant, ...(resolveSessionMachineId ? { resolveSessionMachineId } : {}) } : {}),
    });
    return { ok: true, result: listed };
  }
  if (!deps.approvalsGet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
  const artifactId = typeof input.artifactId === 'string' ? input.artifactId.trim() : '';
  if (!artifactId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  const request = await deps.approvalsGet({ artifactId, serverId });
  const parsed = request ? readApprovalArtifactObservationRequestV1(request) : null;
  if (!parsed || sessionId && readApprovalArtifactObservationSubjectV1(parsed).sessionId !== sessionId
    || !await isApprovalArtifactObservationGrantedV1(parsed, grant, resolveSessionMachineId)) {
    return { ok: false, errorCode: 'approval_not_found', error: 'approval_not_found' };
  }
  const observed = parsed.family === 'built_in' ? await reconcileWorkspaceLink(parsed.request, artifactId, context, deps) : parsed.request;
  const deploymentReceipt = parsed.family === 'built_in' ? projectDeploymentApprovalReceiptV1(artifactId, parsed.request) : null;
  const automaticRequest = parsed.family === 'target_action' ? parsed.request : observed.v === 2 ? observed : null;
  const canAllow = automaticRequest?.automaticChecks?.consents.some(row => row.decision === 'pending') === true
    && canAuthorApprovalAutomaticConsentV1(automaticRequest, context, actionId);
  return { ok: true, result: { artifactId, request: projectApprovalRequestForPublicRead(observed),
    canAllow,
    ...(deploymentReceipt ? { deploymentReceipt } : {}),
    queryPlan: { kind: 'approval_artifact_id_lookup', backingStore: 'ArtifactStore',
      boundedBy: 'approval artifact id', hydratedTranscripts: false } } };
}
