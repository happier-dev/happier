import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '../actionIdsBrowser.js';
import { StoredApprovalRequestSchema, type ApprovalRequest, type StoredApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import { ConfidentialActionInputReviewV1Schema, PrivateConfidentialContinuationV1Schema, type PrivateConfidentialContinuationV1, type PrivateSecretContinuationV1, type PrivateActionInputContinuationV1 } from '../../approvals/privateSecretContinuationV1.js';
import { SECRET_REQUEST_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { matchesApprovalRequestInput } from '../../approvals/approvalRequestTransition.js';
import { isApiTokenGrantTargetMemberV1 } from '../../auth/apiTokenGrant.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { buildActionExecuteResultFromRecordedApprovalExecution } from './approvalResults.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readInputPath } from '../../inputs/inputPredicates.js';

async function isDecidingHumanAdmissionCurrent(ctx: ActionExecutorContext): Promise<boolean> {
  if (ctx.signal?.aborted) return false;
  try {
    const admitted = !ctx.verifyMachineAdmissionCurrent || await ctx.verifyMachineAdmissionCurrent();
    return admitted && !ctx.signal?.aborted;
  } catch {
    return false;
  }
}

/** Private choice admission shares the ordinary approval claim and execution owner. */
export function createConfidentialApprovalContinuation(deps: Pick<ActionExecutorDeps, 'approvalsGet' | 'approvalsUpdate'> & Readonly<{
  isActionEnabled(actionId: ActionId, context: ActionExecutorContext): boolean;
  declaredInputPaths(actionId: ActionId, input: unknown): readonly string[];
  isOriginCurrent(request: ApprovalRequest, signal?: AbortSignal, replayArtifactId?: string): Promise<boolean>;
  /** The Ask's automatic-check owner; the private answer is that Ask's human Approve. */
  approveAutomaticChecks(artifactId: string, request: StoredApprovalRequestV2, ctx: ActionExecutorContext):
    Promise<Readonly<{ request: StoredApprovalRequestV2; refused?: true }> | ActionExecuteFailure>;
  executeApproved(args: Readonly<{
    artifactId: string; request: ApprovalRequest; artifactServerId: string;
    ctx: ActionExecutorContext; privateSecretContinuation?: PrivateSecretContinuationV1;
    privateActionInputContinuation?: PrivateActionInputContinuationV1; observeExecution: true;
  }>): Promise<Readonly<{ ok: true; exec: ActionExecuteResult }> | ActionExecuteFailure>;
}>) {
  return async (input: unknown, ctx: ActionExecutorContext = {}): Promise<ActionExecuteResult> => {
    if (ctx.authority !== 'present_user') {
      return { ok: false, errorCode: 'present_user_required', error: 'present_user_required' };
    }
    const parsed = PrivateConfidentialContinuationV1Schema.safeParse(input);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    if (!deps.approvalsGet || !deps.approvalsUpdate) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    }
    let continuation: PrivateConfidentialContinuationV1 | null = parsed.data;
    try {
      const raw = await deps.approvalsGet({ artifactId: continuation.artifactId, serverId: null });
      const stored = StoredApprovalRequestSchema.safeParse(raw);
      if (!stored.success || stored.data.v !== 2) {
        return { ok: false, errorCode: raw ? 'approval_invalid' : 'approval_not_found', error: raw ? 'approval_invalid' : 'approval_not_found' };
      }
      let request: ApprovalRequest = stored.data;
      const origin = stored.data.executionOriginV1;
      const runFill = continuation.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 && !('kind' in continuation)
        && continuation.request.executionOrigin?.kind === 'run';
      if ((continuation.actionId === SECRET_REQUEST_ACTION_ID_V1 || runFill)
        && (!origin.accountId || ctx.runtimeAccountId !== origin.accountId || (runFill && (!ctx.verifiedRunSecretAnswer || ctx.externalActionCredential)))) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      const homeId = origin.serverIdentityId ?? origin.serverId;
      // Browser and daemon profile labels can differ. Their Home binding comes
      // from the host-authenticated identity, never the private answer's label.
      const isBoundHome = (serverId: string) => serverId === homeId || serverId === origin.serverId
        || (!!origin.serverIdentityId && ctx.serverIdentityId === origin.serverIdentityId);
      if (request.actionId !== continuation.actionId || origin.requestId !== continuation.requestId
        || (ctx.serverId && !isBoundHome(ctx.serverId))
        || (ctx.serverIdentityId && origin.serverIdentityId && ctx.serverIdentityId !== origin.serverIdentityId)
        || !matchesApprovalRequestInput(request, continuation.request)
        || (!('kind' in continuation) && continuation.submit && !continuation.request.submit)) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      if ('kind' in continuation) {
        if (continuation.machineId !== origin.machineId
          || !isBoundHome(continuation.serverId)) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
      }
      const recorded = buildActionExecuteResultFromRecordedApprovalExecution(request);
      if (recorded && !runFill) return recorded;
      if (request.status === 'executing') {
        return { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' };
      }
      if (request.status !== 'open') return { ok: false, errorCode: 'approval_not_open', error: 'approval_not_open' };
      if ('kind' in continuation) {
        const review = ConfidentialActionInputReviewV1Schema.safeParse(readRecord(request.preview).confidentialInputs);
        const paths = review.success ? review.data.paths : [];
        const declared = deps.declaredInputPaths(continuation.actionId, request.actionArgs);
        if (paths.length === 0 || paths.some(path => !declared.includes(path) || readInputPath(request.actionArgs, path) !== undefined)
          || paths.length !== continuation.choices.length
          || new Set(continuation.choices.map(item => item.path)).size !== paths.length
          || continuation.choices.some(item => !paths.includes(item.path))) {
          return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
        }
      }
      const callerGrant = ctx.externalActionCredential?.grant;
      const target = origin.target ?? { kind: 'session' as const, sessionId: origin.sessionId ?? '' };
      if (callerGrant && !isApiTokenGrantTargetMemberV1(callerGrant, target, origin.machineId)) {
        return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
      }
      // A requester whose Settings this computer can't open sent their decision for exactly this Ask along.
      if (!deps.isActionEnabled(continuation.actionId, { ...ctx, surface: origin.surface,
        approvedActionReplay: { artifactId: continuation.artifactId } })) {
        return { ok: false, errorCode: 'action_disabled', error: 'action_disabled' };
      }
      if (!await deps.isOriginCurrent(request, ctx.signal, runFill ? continuation.artifactId : undefined) || !await isDecidingHumanAdmissionCurrent(ctx)) {
        return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      if (stored.data.automaticChecks) {
        // Checks settle through their one owner, which records this Approve; never claim past them.
        const settled = await deps.approveAutomaticChecks(continuation.artifactId, stored.data, ctx);
        if ('ok' in settled) return settled;
        const refusal = settled.refused ? buildActionExecuteResultFromRecordedApprovalExecution(settled.request) : null;
        if (refusal) return refusal;
        if (settled.request.status !== 'approved') return { ok: false, errorCode: 'approval_not_open', error: 'approval_not_open' };
        request = settled.request;
      } else {
        const now = Date.now();
        request = { ...request, status: 'approved', updatedAtMs: Math.max(now, request.updatedAtMs),
          decision: { kind: 'approve', decidedAtMs: now, authority: 'present_user' } };
        const claimed = await deps.approvalsUpdate({ artifactId: continuation.artifactId, request, serverId: homeId, ...(runFill ? { expectedStatus: 'open' as const } : {}) });
        const failure = readActionFailureEnvelope(claimed);
        if (failure) return failure;
      }
      const execution = await deps.executeApproved({ artifactId: continuation.artifactId, request,
        artifactServerId: homeId, ctx,
        ...('kind' in continuation ? { privateActionInputContinuation: continuation }
          : { privateSecretContinuation: continuation }), observeExecution: true });
      return execution.ok ? execution.exec : execution;
    } finally {
      if (continuation && !('kind' in continuation) && continuation.choice.kind === 'once') continuation.choice.value = '';
      continuation = null;
    }
  };
}
