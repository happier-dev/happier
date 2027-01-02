import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { readRequesterHomeActionFailure } from '@/daemon/sessionEncryption/requesterCurrentness';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import type { ApprovalRequestV2, TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readPluginActionError } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { redactPluginInvocationResultData } from '@happier-dev/cli-common/plugins/registration';
import { buildApprovalOriginSettlement, classifyApprovalExecutionOriginCurrentness } from '@happier-dev/protocol/actions/executor/approvalResults';
import { restoreApprovalAutomaticContextV1 } from '@happier-dev/protocol/actions/executor/automaticApprovalContinuation';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { projectTargetActionApprovalInvocationV1, StoredTargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { isApprovalPersonReviewedV1, readApprovingPersonV1 } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { createTargetActionApprovalDecision, buildTargetActionApprovalDecisionResult } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { ActionOperationCredentialUseV1Schema, projectActionFailureCauseV1, type ActionOperationCredentialUseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isAccountSettingsContentInvalidError } from '@/settings/accountSettings/accountSettingsRefreshError';
import { readOriginalRequesterSessionCustodyId } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { hasRequestPluginCollectionApproval, readRequesterAccountActionContext, retainApprovedAskPluginData, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';

import { acquireWorkflowApprovalRequester } from '../workflows/requesterCustody';
import { projectAutomationInvocationCaller, withWorkflowStepAdmissionWitness,
  type WorkflowApprovalReplayAdmission } from '../workflows/workflowActionAdmission';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import type { AdmittedWorkflowApprovalRequester, DaemonApprovalExecutionOriginCurrentness } from './daemonExternalActionTargetResolver';
import {
  executeContributedAction,
} from '@/plugins/runtime/invocation/actions/executeContributedAction';
import {
  createCommittedContributedActionDefinitionLister,
  createCommittedContributedActionInvoker,
} from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readPreparedDesignBuildAudience } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createCredentialedTargetActionCurrentIntent } from '@/session/actions/approvals/credentialedTargetActionCurrentIntent';
import { readAnsweredPluginStepApproval } from './answeredPluginStep';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import {
  acquireAuthoritativePluginRuntimeRegistryLease,
  acquireExecutableAuthoritativePluginRuntimeRegistryLease,
  tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';
import type {
  TargetActionCurrentIntentRequest,
  TargetActionCurrentIntentResult,
} from '@/plugins/runtime/invocation/actionExecutor';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { PluginExternalActionContext } from '@/plugins/runtime/invocation/services/types';
import type { HostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { settleTargetActionExecution } from '@/session/actions/approvals/targetActionSettlement';

type TargetActionApprovalStore = Pick<
  ReturnType<typeof createCliApprovalsArtifactStore>,
  'targetActionApprovalsGet' | 'targetActionApprovalsUpdate'
>;

function targetActionReplayFailure(
  errorCode: string,
  error = errorCode,
): ActionExecuteResult {
  return { ok: false, errorCode, error };
}

function projectTargetApprovalRequest(request: TargetActionApprovalRequestV1): ApprovalRequestV2 | null {
  const invocation = projectTargetActionApprovalInvocationV1(request);
  if (!invocation || !request.executionOriginV1) return null;
  return { v: 2, status: request.status, createdAtMs: request.createdAtMs, updatedAtMs: request.updatedAtMs,
    createdBy: request.createdBy, requestedSurface: request.requestedSurface, ...invocation,
    executionOriginV1: request.executionOriginV1, summary: request.summary,
    ...(request.requesterConfirmation ? { requesterConfirmation: request.requesterConfirmation } : {}),
    ...(request.detail ? { preview: { detail: request.detail } } : {}),
    ...(request.decision ? { decision: request.decision } : {}),
  };
}

/**
 * Adapts the public host Action `action.invoke` to the one committed-runtime
 * contributed-Action dispatcher. This adapter translates the public typed
 * contribution identity to the registry's canonical internal key; API caller
 * provenance remains host-owned and is deliberately not fabricated as a
 * plugin caller.
 */
export function createDaemonExternalActionContributedInvoker(input: Readonly<{
  managedProviderOperationAuthority?: import('@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority').ManagedProviderOperationAuthority;
  observePluginExecution?: HostActionOperationRuntime['observePluginExecution'];
  acquireRuntimeRegistryLease?: typeof acquireAuthoritativePluginRuntimeRegistryLease;
  requestCurrentIntent?: (
    request: TargetActionCurrentIntentRequest,
  ) => Promise<TargetActionCurrentIntentResult>;
}> = {}): (
  request: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0],
  credentials?: StoredCredentials,
  executeAdmittedSessionCollectorRead?: NonNullable<Parameters<typeof createCommittedContributedActionInvoker>[0]>['executeAdmittedSessionCollectorRead'],
) => Promise<ActionExecuteResult> {
  const acquireRuntimeRegistryLease = input.acquireRuntimeRegistryLease
    ?? acquireExecutableAuthoritativePluginRuntimeRegistryLease;

  const bind = (requestCurrentIntent: typeof input.requestCurrentIntent,
    executeAdmittedSessionCollectorRead?: NonNullable<Parameters<typeof createCommittedContributedActionInvoker>[0]>['executeAdmittedSessionCollectorRead'],
    callerApprovedBy?: Awaited<ReturnType<typeof readAnsweredPluginStepApproval>>,
  ) => createCommittedContributedActionInvoker({
    ...(callerApprovedBy ? { inheritedInvocation: { callerApprovedBy } } : {}),
    ...(executeAdmittedSessionCollectorRead ? { executeAdmittedSessionCollectorRead } : {}),
    managedProviderOperationAuthority: input.managedProviderOperationAuthority,
    daemonHoldsApprovalWaiter: true,
    ...(input.observePluginExecution ? { observePluginExecution: input.observePluginExecution } : {}),
    defaultInvocationSurface: 'api',
    acquireRuntimeRegistryLease: params => acquireRuntimeRegistryLease({
      happyHomeDir: configuration.happyHomeDir,
      ...(params?.signal ? { signal: params.signal } : {}),
    }),
    ...(requestCurrentIntent ? { requestCurrentIntent } : {}),
  });
  const uncredentialed = bind(input.requestCurrentIntent);
  return async (request, credentials, executeAdmittedSessionCollectorRead) => credentials
    ? await bind(createCredentialedTargetActionCurrentIntent(credentials), executeAdmittedSessionCollectorRead,
      await readAnsweredPluginStepApproval(request, credentials))(request)
    : uncredentialed(request);
}

/**
 * Settles target-action approvals at their admitting daemon. Live-only input
 * resumes the incumbent waiter; durable public input re-enters the canonical
 * contributed-Action dispatcher. `approval.request.decide` owns both decisions.
 */
export function createDaemonExternalActionContributedApprovalReplay(input: Readonly<{
  observePluginExecution?: HostActionOperationRuntime['observePluginExecution'];
  prepareApprovalExecutionAuthorization?: NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>;
  resolvePreparedApprovalExecutionOriginCurrentness?: (
    authorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>,
  ) => DaemonApprovalExecutionOriginCurrentness | undefined;
  createFileDownloadPublisher?: (context: ActionExecutorContext) => NonNullable<ActionExecutorContext['prepareFileDownload']>;
  credentials: StoredCredentials;
  isApprovalExecutionOriginCurrent?: DaemonApprovalExecutionOriginCurrentness;
  openRequesterSessionHere?: RpcActionExecutorContext['openRequesterSessionHere'];
  acquireRuntimeRegistryLease?: typeof acquireAuthoritativePluginRuntimeRegistryLease;
  targetActionApprovals?: TargetActionApprovalStore;
  readInstallationIdentity?: typeof readInstallationIdentityIfExistsSync;
  now?: () => number;
}>): NonNullable<ActionExecutorDeps['targetActionApprovalReplay']> {
  const acquireRuntimeRegistryLease = input.acquireRuntimeRegistryLease
    ?? acquireExecutableAuthoritativePluginRuntimeRegistryLease;
  const targetActionApprovals = input.targetActionApprovals
    ?? createCliApprovalsArtifactStore({ credentials: input.credentials });
  const now = input.now ?? Date.now;
  const readInstallationIdentity = input.readInstallationIdentity
    ?? readInstallationIdentityIfExistsSync;
  const disposePreparedRequester = async (
    prepared: Awaited<ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>> | undefined,
  ): Promise<void> => {
    try {
      await prepared?.dispose?.();
    } catch {
      logger.warnLocalFile('[ExternalAction] Replay requester teardown failed');
    }
  };
  const prepareExactRequester: NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']> = async request => {
    const prepared = await input.prepareApprovalExecutionAuthorization?.(request);
    if (!prepared || prepared.authorization.token !== request.authorization.token
      || !sameStrictJsonValue(prepared.authorization.binding, request.authorization.binding)) {
      await disposePreparedRequester(prepared);
      return null;
    }
    return prepared;
  };
  const prepareRequesterSource = async ({ externalActionExecutionAuthorization: authorization, originalActionEnvelope }:
    Pick<NonNullable<TargetActionApprovalRequestV1['executionOriginV1']>, 'externalActionExecutionAuthorization' | 'originalActionEnvelope'>,
    signal?: AbortSignal) => {
    if (!authorization || !input.prepareApprovalExecutionAuthorization) return undefined;
    const binding = authorization.binding;
    // Ordinary Account currentness uses the reopened requester. Session and
    // Workflow currentness are still decided by their existing source owners.
    if (!('authentication' in binding)
      || (binding.authentication.kind !== 'account' && binding.authentication.kind !== 'terminal')
      || binding.sessionActionOrigin || binding.workflowActionOrigin) return undefined;
    return await prepareExactRequester({ authorization, ...(originalActionEnvelope ? { originalActionEnvelope } : {}),
      ...(signal ? { signal } : {}) });
  };
  const isRequesterSourceCurrent = async (request: TargetActionApprovalRequestV1, signal?: AbortSignal): Promise<boolean> => {
    const projected = projectTargetApprovalRequest(request);
    if (!projected) return false;
    const prepared = await prepareRequesterSource(projected.executionOriginV1, signal);
    if (prepared === null) return false;
    try {
      const currentness = prepared ? input.resolvePreparedApprovalExecutionOriginCurrentness?.(prepared.authorization)
        : input.isApprovalExecutionOriginCurrent;
      return currentness !== undefined && await currentness({ origin: projected.executionOriginV1, request: projected,
        ...(signal ? { signal } : {}) });
    } finally { await disposePreparedRequester(prepared); }
  };
  type ReplayArgs = Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0];
  const createDecision = (preview: ReplayArgs['initialRead'], readWorkflowInvocation: ReplayArgs['readWorkflowInvocation']) => createTargetActionApprovalDecision({
    read: async (artifactId, initialRead) => {
      if (!initialRead) return targetActionApprovals.targetActionApprovalsGet({ artifactId });
      const retained = StoredTargetActionApprovalRequestV1Schema.safeParse(initialRead.request);
      return retained.success ? retained.data : null;
    },
    update: args => targetActionApprovals.targetActionApprovalsUpdate({ ...args, initialRead: preview }),
    now,
    hasLiveInvocation: artifactId => getSharedBlockingApprovalCoordinator().getLiveWaiterCount(artifactId) > 0,
    hasDecisionCollectionContinuation: hasRequestPluginCollectionApproval,
    isRequesterSourceCurrent,
    prepareApprovalEdit: async (request, edit, signal) => {
      const action = parseQualifiedPluginActionId(request.qualifiedActionId);
      if (!action) return null;
      const lease = await acquireRuntimeRegistryLease({ happyHomeDir: configuration.happyHomeDir, ...(signal ? { signal } : {}) });
      try {
        return lease.registry.targetActionInvocations.prepareApprovalEdit({ ...action, input: request.input, edit, ...(signal ? { signal } : {}) });
      } finally {
        await lease.release().catch(() => logger.warnLocalFile('[ExternalAction] Approval edit registry lease release failed'));
      }
    },
    executeApproved: async ({ artifactId, request, context, signal, persist, nextTimestamp }) => {
      let approved = request;
      const requestedSurface = approved.requestedSurface;
      if ((requestedSurface !== 'api' && requestedSurface !== 'cli' && requestedSurface !== 'agent' && requestedSurface !== 'mcp')
        || approved.replayPlacement === undefined) {
        return targetActionReplayFailure('approval_invalid');
      }
      // The durable placement is stamped once at admission; later status writes
      // below carry it forward unchanged, so it is captured here rather than
      // re-read from a reassigned request.
      const replayPlacement = approved.replayPlacement;
      const action = parseQualifiedPluginActionId(approved.qualifiedActionId);
      if (!action) return targetActionReplayFailure('approval_invalid');
      const origin = approved.executionOriginV1;
      if (!origin) return targetActionReplayFailure('approval_invalid');
      const originalAuthorization = origin.externalActionExecutionAuthorization;
      let workflowRequester: Awaited<ReturnType<typeof acquireWorkflowApprovalRequester>> | undefined;
      let replayRequesterAccount: RequesterAccountActionContext | null = null;
      let preparedSource: Awaited<ReturnType<NonNullable<ActionExecutorDeps['prepareApprovalExecutionAuthorization']>>> | undefined;
      try {
      const sourceBinding = origin.externalActionExecutionAuthorization?.binding;
      const sourceSession = sourceBinding && 'authentication' in sourceBinding ? sourceBinding.sessionActionOrigin : undefined;

      const approvalRequest = projectTargetApprovalRequest(approved);
      if (!approvalRequest) return targetActionReplayFailure('approval_invalid');
      const settleRefusal = async (failure: ActionExecuteFailure): Promise<ActionExecuteResult> => {
        const executedAtMs = nextTimestamp(approved);
        return await persist({ ...approved, status: 'failed', updatedAtMs: executedAtMs,
          execution: { ...failure, executedAtMs } }, { beforeExecution: true }) ?? failure;
      };
      let admittedWorkflowRequester: AdmittedWorkflowApprovalRequester | undefined;
      let workflowAdmission: WorkflowApprovalReplayAdmission | undefined;
      let workflowStepSecrets: Pick<ActionExecutorContext, 'admittedWorkflowStepSecrets'> = {};
      const currentness = await classifyApprovalExecutionOriginCurrentness({
        check: async reportStale => {
          // A Run's own encrypted Account was proven when the Run was accepted. Currentness admits
          // that person for the step; a step it admits nobody for still asks for the proof below.
          const provenAtRunStart = origin.caller.kind === 'workflowRun' && sourceBinding !== undefined
            && 'authentication' in sourceBinding && sourceBinding.accountEncryptionMode === 'e2ee'
            && sourceBinding.accountId === sourceBinding.custodianAccountId;
          if (!provenAtRunStart) preparedSource = await prepareRequesterSource(origin, signal);
          if (preparedSource === null) { reportStale('credential_changed'); return false; }
          const checkCurrentness = preparedSource
            ? input.resolvePreparedApprovalExecutionOriginCurrentness?.(preparedSource.authorization)
            : input.isApprovalExecutionOriginCurrent;
          if (!checkCurrentness) { reportStale('currentness_owner_unavailable'); return false; }
          if (!await checkCurrentness({
            origin,
            request: approvalRequest,
            replayArtifactId: artifactId,
            reportStale,
            onWorkflowRequesterAdmitted: requester => { admittedWorkflowRequester = requester; },
            onWorkflowStepAdmission: admission => { workflowAdmission = admission; },
            onWorkflowStepSecrets: fact => { workflowStepSecrets = fact; },
            ...(signal ? { signal } : {}),
          })) return false;
          if (provenAtRunStart && !admittedWorkflowRequester) {
            preparedSource = await prepareRequesterSource(origin, signal);
            if (preparedSource === null) { reportStale('credential_changed'); return false; }
          }
          // Home verified the original switched leaf. Replay can now open its
          // invocation on this installation, without consulting the Run's custody.
          if (originalAuthorization?.invocationTransportKey && originalAuthorization.binding.workflowActionOrigin) {
            preparedSource = await prepareExactRequester({ authorization: originalAuthorization,
              originalActionEnvelope: origin.originalActionEnvelope, ...(signal ? { signal } : {}) });
            if (!preparedSource) { reportStale('credential_changed'); return false; }
          }
          // PAT currentness verifies the retained root. Its original envelope
          // can then reopen the requester's private Account ports for the effect.
          if (originalAuthorization && 'credentialId' in originalAuthorization.binding
            && origin.caller.kind !== 'workflowRun'
            && input.prepareApprovalExecutionAuthorization) {
            preparedSource = await prepareExactRequester({
              authorization: originalAuthorization,
              approvedAction: { actionId: approvalRequest.actionId, actionArgs: approvalRequest.actionArgs },
              ...(origin.originalActionEnvelope ? { originalActionEnvelope: origin.originalActionEnvelope } : {}),
              ...(signal ? { signal } : {}),
            });
            if (!preparedSource) { reportStale('credential_changed'); return false; }
          }
          return true;
        },
      });
      if (currentness.status === 'requester_home_unavailable') {
        return readRequesterHomeActionFailure(currentness.error) ?? targetActionReplayFailure('project_requester_home_unavailable');
      }
      if (currentness.status !== 'current') {
        // The saved placement names this one installation, so a changed origin never becomes current again.
        const failure = buildApprovalOriginSettlement({ currentness, endsWhenStale: () => true,
          hasRequesterConfirmation: approved.requesterConfirmation !== undefined });
        logger.warnLocalFile('[RPC] Contributed approval origin is not current', { code: failure.errorCode,
          ...(currentness.status === 'stale' ? { reason: currentness.reason } : {}),
          ...(failure.failureCause ? { failureCause: failure.failureCause } : {}) });
        return failure.effectAttempted === false ? await settleRefusal(failure) : failure;
      }
      // Only the checked, signed asking Session may use the deciding person's Session custody.
      const askingSessionId = approved.decision?.kind === 'approve' && origin.caller.kind === 'session'
        && sourceSession?.caller.kind === 'session' ? sourceSession.caller.sessionId : undefined;
      const openSessionHere = input.openRequesterSessionHere;
      // The durable receipt carries the signed Session source, while its
      // private Account ports must be reopened at their original installation.
      if (sourceSession && originalAuthorization && input.prepareApprovalExecutionAuthorization
        && readOriginalRequesterSessionCustodyId(originalAuthorization.binding) !== null) {
        preparedSource = await prepareExactRequester({ authorization: originalAuthorization,
          ...(origin.originalActionEnvelope ? { originalActionEnvelope: origin.originalActionEnvelope } : {}), ...(signal ? { signal } : {}) });
        if (!preparedSource) return targetActionReplayFailure('approval_stale');
      }
      const installationIdentity = readInstallationIdentity();
      const workflowBuild = originalAuthorization && sourceBinding?.designBuildArtifactId !== undefined
        && sourceBinding.workflowActionOrigin?.sessionAuthority !== undefined;
      const ownWorkflowBuild = workflowBuild
        && sourceBinding.accountId === sourceBinding.custodianAccountId
        && sourceBinding.accountId === admittedWorkflowRequester?.accountId
        && sourceBinding.accountId === readAccountIdFromToken(input.credentials.token);
      if (admittedWorkflowRequester && installationIdentity && !ownWorkflowBuild) {
        // Acquisition precedes the execution claim, so a refusal here started no
        // effect. Consent settles with the typed cause instead of staying approved,
        // and the replay never continues without the admitted requester.
        let refusal: ActionExecuteFailure | undefined;
        try {
          workflowRequester = await acquireWorkflowApprovalRequester({ requester: admittedWorkflowRequester,
            serverHttpBaseUrl: resolveServerHttpBaseUrl(), happyHomeDir: configuration.happyHomeDir,
            installedCredentials: input.credentials, installationId: installationIdentity.installationId, ...(signal ? { signal } : {}) });
          // Acquisition can observe cancellation and resolve null; that is not a refusal.
          signal?.throwIfAborted();
          if (!workflowRequester) {
            refusal = { ok: false, errorCode: 'approval_requester_unavailable', error: APPROVAL_REQUESTER_UNAVAILABLE_MESSAGE_V1 };
          }
        } catch (error) {
          // A cancelled decision leaves the saved consent for its next replay.
          if (signal?.aborted) throw error;
          // Home could not answer, so nothing was refused: the consent stays approved for a retry.
          const homeUnavailable = readRequesterHomeActionFailure(error);
          if (homeUnavailable) return homeUnavailable;
          const errorCode = readPluginActionError(error)?.code
            ?? (isAccountSettingsContentInvalidError(error) ? 'ACCOUNT_SETTINGS_CONTENT_INVALID' : 'action_not_admitted');
          refusal = { ok: false, errorCode, error: errorCode, failureCause: projectActionFailureCauseV1(error,
            'external_action.approved_replay.requester', { allowUnknownErrorCode: false }) };
        }
        if (refusal) {
          logger.warnLocalFile('[ExternalAction] Approved Workflow requester acquisition refused', {
            code: refusal.errorCode, ...(refusal.failureCause ? { failureCause: refusal.failureCause } : {}) });
          return await settleRefusal({ ...refusal, effectAttempted: false });
        }
      }
      let replayAuthorization = preparedSource?.authorization;
      if (workflowBuild) {
        const credentials = ownWorkflowBuild ? input.credentials : workflowRequester?.credentials;
        if (!credentials || !admittedWorkflowRequester || !installationIdentity
          || sourceBinding.accountId !== admittedWorkflowRequester.accountId
          || readAccountIdFromToken(credentials.token) !== admittedWorkflowRequester.accountId) {
          return await settleRefusal({ ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false });
        }
        const serverHttpBaseUrl = resolveServerHttpBaseUrl();
        const isCurrent = async () => !signal?.aborted;
        const httpAuthorization = await projectExternalActionRequesterHttpAuthorization({
          authorization: originalAuthorization,
          target: sourceBinding.target,
          serverId: admittedWorkflowRequester.serverId,
          serverIdentityId: admittedWorkflowRequester.homeServerIdentityId,
          serverHttpBaseUrl,
          installationId: installationIdentity.installationId,
          privateKey: installationIdentity.privateKey,
          isCurrent,
          rootAdmitted: true,
          ...(signal ? { signal } : {}),
        });
        if (httpAuthorization && !ownWorkflowBuild) {
          replayRequesterAccount = await workflowRequester?.context.requesterSessionBootstrap?.projectRetainedActionAccountContext(
            httpAuthorization, admittedWorkflowRequester.homeServerIdentityId, signal,
          ) ?? null;
        }
        const projected = ownWorkflowBuild && httpAuthorization
          ? await projectRequesterAccountActionAuthorization({
            authorization: httpAuthorization,
            serverIdentityId: admittedWorkflowRequester.homeServerIdentityId,
            bootstrap: {
              credentials,
              attribution: {
                accountId: admittedWorkflowRequester.accountId,
                serverId: admittedWorkflowRequester.serverId,
                machineId: admittedWorkflowRequester.machineId,
                installationId: installationIdentity.installationId,
              },
              serverHttpBaseUrl,
              isCurrent,
            },
            ...(signal ? { signal } : {}),
          })
          : replayRequesterAccount?.authorization;
        signal?.throwIfAborted();
        if (!projected) {
          return await settleRefusal({ ok: false, errorCode: 'approval_stale', error: 'approval_stale', effectAttempted: false });
        }
        replayAuthorization = projected;
      }
      const executionClaim: TargetActionApprovalRequestV1 = {
        ...approved,
        status: 'executing',
        updatedAtMs: nextTimestamp(approved),
      };
      const claimFailure = await persist(executionClaim);
      if (claimFailure) {
        let persisted: TargetActionApprovalRequestV1 | null;
        try {
          persisted = await targetActionApprovals.targetActionApprovalsGet({ artifactId });
        } catch (error) {
          return recordFailureCause(error, 'target_action.approval.replay_read', targetActionReplayFailure('approval_unavailable'));
        }
        if (persisted && (persisted.status === 'executed' || persisted.status === 'failed' || persisted.status === 'outcome_unknown')
          && persisted.decision?.kind === 'approve') {
          return buildTargetActionApprovalDecisionResult(persisted);
        }
        if (persisted?.status === 'executing' && persisted.decision?.kind === 'approve') {
          return targetActionReplayFailure('approval_execution_outcome_unknown');
        }
        return claimFailure;
      }
      approved = executionClaim;

      const operationCredentialUses: ActionOperationCredentialUseV1[] = [];
      let observingCredentialUse = true;
      const recordOperationCredentialUse = (use: ActionOperationCredentialUseV1) => {
        if (!observingCredentialUse) return;
        const parsed = ActionOperationCredentialUseV1Schema.safeParse(use);
        if (!parsed.success || operationCredentialUses.some(existing => sameStrictJsonValue(existing, parsed.data))) return;
        operationCredentialUses.push(parsed.data);
        context?.recordOperationCredentialUse?.(parsed.data);
      };
      let executionResult: ActionExecuteResult | undefined;
      let externalActionContext: PluginExternalActionContext | undefined;
      if (executionResult === undefined && origin.externalActionExecutionAuthorization !== undefined) {
        if (
          !installationIdentity
          || !origin.serverIdentityId
          || !origin.accountId
          || ('grant' in origin.externalActionExecutionAuthorization.binding && (!origin.principalId || !origin.credentialId))
          || !origin.target
        ) {
          executionResult = targetActionReplayFailure('approval_stale');
        } else {
          const storedAuthorization = origin.externalActionExecutionAuthorization;
          // Reopened requester custody carries private ports on the original object.
          // A plain stored receipt needs its own immutable authorization carrier.
          const authorization = replayAuthorization ?? Object.freeze({
            ...storedAuthorization,
            binding: Object.freeze({
              ...storedAuthorization.binding,
              target: Object.freeze({ ...storedAuthorization.binding.target }),
            }),
          });
          const externalActionCredential = 'grant' in authorization.binding && origin.principalId && origin.credentialId ? Object.freeze({
            accountId: origin.accountId,
            principalId: origin.principalId,
            credentialId: origin.credentialId,
            ...(origin.parentTokenId === undefined ? {} : { parentTokenId: origin.parentTokenId }),
            grant: authorization.binding.grant,
          }) : undefined;
          const externalActionTarget = Object.freeze({ ...origin.target });
          externalActionContext = Object.freeze<PluginExternalActionContext>({
            authority: 'account_automation',
            serverId: origin.serverId,
            serverIdentityId: origin.serverIdentityId,
            actionRequestId: origin.requestId,
            ...(externalActionCredential ? { externalActionCredential } : {}),
            externalActionExecutionAuthorization: authorization,
            externalActionTarget,
            ...(preparedSource?.prepareNestedApprovalKeyEvidence
              ? { prepareNestedApprovalKeyEvidence: preparedSource.prepareNestedApprovalKeyEvidence } : {}),
            signExternalActionApprovalInput: ({ actionId, input: actionInput, target, requesterConfirmation, sessionTargetsV1 }) =>
              signExternalActionApprovalInputV1({
                authorizationToken: authorization.token,
                actionId,
                target,
                input: actionInput,
                privateKey: installationIdentity.privateKey,
                ...(requesterConfirmation ? { requesterConfirmation } : {}),
                ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}),
              }, signCliMachineInstallationMessage),
          });
        }
      }
      const asksRequester = externalActionContext?.externalActionExecutionAuthorization
        ?? workflowRequester?.context.requesterSessionBootstrap;
      const decisionAuthorization = context?.externalActionExecutionAuthorization;
      if (asksRequester && decisionAuthorization) retainApprovedAskPluginData(asksRequester, decisionAuthorization);
      const invocationSignal = signal ?? new AbortController().signal;
      if (executionResult === undefined) {
        try {
          invocationSignal.throwIfAborted();
          const reviewedAccountBuild = readPreparedDesignBuildAudience(approved.qualifiedActionId, approved.input);
          const lease = reviewedAccountBuild ? undefined : await acquireRuntimeRegistryLease({
            happyHomeDir: configuration.happyHomeDir,
            signal: invocationSignal,
          });
          try {
            invocationSignal.throwIfAborted();
            const replayContext: Omit<RpcActionExecutorContext, 'hostReviewedChild'> & {
              hostReviewedChild?: ActionExecutorContext['hostReviewedChild'];
            } = { authority: origin.authority, runtimeAccountId: origin.accountId,
              ...(origin.caller.kind === 'workflowRun'
                ? { executionRunWorkflowRunId: origin.caller.runId,
                    ...(origin.workflowInvocationRecordId === undefined ? {} : { workflowSessionInput: {
                      purpose: 'invocation' as const, runId: origin.caller.runId, invocationRecordId: origin.workflowInvocationRecordId,
                    } }) } : {}),
              ...workflowRequester?.context,
              ...(origin.caller.kind === 'plugin' && origin.workflowTriggerAsk ? { workflowTriggerAsk: true as const } : {}),
              actionRequestId: origin.requestId,
              ...workflowStepSecrets,
              recordOperationCredentialUse,
              serverId: origin.serverId,
              serverIdentityId: origin.serverIdentityId,
              ...(replayPlacement.defaultSessionId === undefined ? {} : { defaultSessionId: replayPlacement.defaultSessionId }),
              actionRequestAttributionV1: origin.actionRequestAttributionV1,
              actionCaller: origin.caller,
              callerPermissionMode: origin.callerPermissionMode,
              causalPermissionAuthority: origin.causalPermissionAuthority,
              sessionTargetsV1: origin.sessionTargetsV1,
              sessionInputSource: origin.sessionInputSource,
              sessionAgentSpawnPolicyV1: origin.sessionAgentSpawnPolicyV1,
              workspaceWrites: sourceSession?.workspaceWrites,
              ...(sourceSession && preparedSource ? { sessionActionOrigin: sourceSession } : {}),
              ...(context?.executeHostReviewedChildAction ? { executeHostReviewedChildAction: context.executeHostReviewedChildAction } : {}),
              ...(externalActionContext ?? {}),
              ...(askingSessionId && openSessionHere ? {
                openRequesterSessionHere: async (sessionId: string, signal?: AbortSignal) =>
                  sessionId === askingSessionId ? await openSessionHere(sessionId, signal) : undefined,
              } : {}),
            };
            // Replay consumes the admitted review: a check-only pass never admits host effects.
            const personReviewed = isApprovalPersonReviewedV1(approved);
            const approvedBy = readApprovingPersonV1(approved);
            replayContext.hostReviewedChild = createHostReviewedChildPortV1({
              actionId: 'action.invoke', input: { action, input: approved.input }, context: replayContext,
              ...(personReviewed ? { reviewAdmitted: true as const } : {}),
            });
            const restored = restoreApprovalAutomaticContextV1(approved, approved.qualifiedActionId,
              replayContext, context?.actionAutomationPort);
            const approvalContext = workflowAdmission ? withWorkflowStepAdmissionWitness({
              ...restored, actionRequestId: origin.requestId,
            }, workflowAdmission) : restored;
            const caller = workflowAdmission?.caller ?? projectAutomationInvocationCaller(origin.caller);
            const observe = input.observePluginExecution;
            const decidingRequester = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization);
            const replayRequester = readRequesterAccountActionContext(approvalContext.externalActionExecutionAuthorization);
            const retainObservation = decidingRequester && replayRequester
              && decidingRequester.authorization.binding.accountId === replayRequester.authorization.binding.accountId
              && decidingRequester.serverHttpBaseUrl === replayRequester.serverHttpBaseUrl ? decidingRequester.retain : undefined;
            const observePluginExecution: typeof observe = observe && retainObservation ? operation => observe({
              ...operation,
              execute: async operationContext => {
                // Keep the shared Account observation's approving ingress alive
                // through settlement. The replay spends its original private ports.
                const releaseObservation = retainObservation();
                try { return await operation.execute(operationContext); }
                finally {
                  await releaseObservation().catch(() => logger.warnLocalFile('[ExternalAction] Replay observation release failed'));
                }
              },
            }) : observe;
            const replayInvocation = {
              actionId: buildQualifiedPluginContributionKey(action),
              input: approved.input,
              ...(isJsonObject(approved.decision?.narrowedInput) ? { approvedInputEdit: approved.decision.narrowedInput } : {}),
              expectedApprovalReplayPlacement: replayPlacement,
              approvedEnvironmentScope: approved.environmentApprovalScope,
              ...(approved.approvalPreparation ? { approvedActionPreparation: approved.approvalPreparation } : {}),
              ...(installationIdentity ? { approvalReplayInstallationId: installationIdentity.installationId } : {}),
              // The decision owner already claimed this Ask. The gate binds
              // its stored fingerprint to the operands about to execute.
              requestCurrentIntent: async () => ({
                status: 'approved', fingerprint: approved.subjectFingerprint, artifactId, personReviewed,
                ...(approvedBy ? { approvedBy } : {}),
                ...(personReviewed && decisionAuthorization ? { decisionAuthorization } : {}),
              }),
              approvalContext: { ...approvalContext,
                ...(readWorkflowInvocation && (origin.caller.kind === 'workflowRun'
                  || approvalContext.externalActionExecutionAuthorization?.binding.workflowActionOrigin)
                  ? { readWorkflowInvocation: reference => readWorkflowInvocation(reference, approvalContext) } : {}),
                ...(input.createFileDownloadPublisher ? { prepareFileDownload: input.createFileDownloadPublisher(approvalContext) } : {}),
              },
              approvalExecutionOrigin: origin,
              context: {
                ...(observePluginExecution ? { observePluginExecution } : {}),
                surface: requestedSurface,
                invocationSurface: requestedSurface,
                ...(caller ? { caller } : {}),
                initiatingActionCaller: origin.caller,
                ...(externalActionContext ? { externalActionContext } : {}),
                ...(replayPlacement.defaultSessionId === undefined
                  ? {}
                  : { defaultSessionId: replayPlacement.defaultSessionId }),
                signal: invocationSignal,
              },
            } satisfies Omit<Parameters<typeof executeContributedAction>[0], 'runtimeRegistry'>;
            const executeInRuntime = async (runtimeRegistry: Parameters<typeof executeContributedAction>[0]['runtimeRegistry']) => {
              const attempt = await executeContributedAction({ ...replayInvocation, runtimeRegistry });
              if (!attempt.matched) return attempt;
              const result = attempt.result.ok || (reviewedAccountBuild && attempt.result.details !== undefined)
                ? attempt.result : projectContributedActionFailure(attempt.result);
              return { matched: true as const, result };
            };
            const attempt = lease ? await executeInRuntime(lease.registry) : await (async () => {
              const { withAccountPluginActionRuntime } = await import('@/session/actions/executeAccountPluginAction');
              return await withAccountPluginActionRuntime({
                host: {
                  credentials: input.credentials,
                  serverId: configuration.activeServerId,
                  serverIdentityId: origin.serverIdentityId,
                  serverHttpBaseUrl: decidingRequester?.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(),
                  runtimeActionMachineId: replayPlacement.machineId,
                  happyHomeDir: configuration.happyHomeDir,
                  ...(installationIdentity ? {
                    externalActionMachineRequestPrivateKey: installationIdentity.privateKey,
                    externalActionMachineInstallationId: installationIdentity.installationId,
                  } : {}),
                },
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action, input: approved.input },
                context: { ...approvalContext, signal: invocationSignal },
              }, runtime => executeInRuntime(runtime.registry));
            })();
            executionResult = attempt.matched ? attempt.result : targetActionReplayFailure('contributed_action_unavailable');
          } finally {
            await lease?.release().catch(() => logger.debug(
              '[ExternalAction] Approved contributed Action registry lease release failed (non-fatal)',
              { error: 'external_action_registry_lease_release_failed' },
            ));
          }
        } catch (error) {
          const failure = readPluginActionError(error);
          const failureCode = failure ? failure.code : 'plugin_action_execution_failed';
          executionResult = failure ? projectContributedActionFailure({
            errorCode: failure.code,
            error: projectPluginFailureMessage(failure.message),
            ...(failure.data === undefined ? {} : {
              data: redactPluginInvocationResultData(failure.data, projectPluginFailureMessage),
            }),
          }) : targetActionReplayFailure('plugin_action_execution_failed');
          logger.warnLocalFile('[ExternalAction] Approved contributed Action replay failed', { code: failureCode,
            failureCause: projectActionFailureCauseV1(error, 'external_action.approved_replay', { allowUnknownErrorCode: false }) });
        }
      }
      observingCredentialUse = false;

      return await settleTargetActionExecution({ request: approved, result: executionResult,
        operationCredentialUses, persist, executedAtMs: nextTimestamp(approved) });
      } finally {
        await replayRequesterAccount?.dispose().catch(() => {
          logger.warnLocalFile('[ExternalAction] Replay requester Account release failed');
        });
        try {
          await workflowRequester?.release();
        } catch {
          logger.warnLocalFile('[ExternalAction] Replay Workflow requester release failed');
        }
        await disposePreparedRequester(preparedSource);
      }
    },
  });
  return args => createDecision(args.initialRead, args.readWorkflowInvocation)(args);
}

/**
 * Reads the current committed runtime's contributed Action declarations for
 * the canonical `action.spec.search` and `action.spec.get` owner. The lease
 * is released after the immutable declaration snapshot is copied; execution
 * keeps its own currentness checks through the committed invoker above.
 */
export function createDaemonExternalActionContributedDefinitionLister(input: Readonly<{
  tryAcquireRuntimeRegistryLease?: typeof tryAcquireAuthoritativePluginRuntimeRegistryLease;
}> = {}): NonNullable<ActionExecutorDeps['listContributedActionDefinitions']> {
  const tryAcquireRuntimeRegistryLease = input.tryAcquireRuntimeRegistryLease
    ?? tryAcquireAuthoritativePluginRuntimeRegistryLease;

  return createCommittedContributedActionDefinitionLister({
    tryAcquireRuntimeRegistryLease: () => tryAcquireRuntimeRegistryLease({
      happyHomeDir: configuration.happyHomeDir,
    }),
    onLeaseReleaseError: () => logger.debug(
      '[ExternalAction] Contributed Action discovery registry lease release failed (non-fatal)',
      { error: 'external_action_catalog_registry_lease_release_failed' },
    ),
  });
}
