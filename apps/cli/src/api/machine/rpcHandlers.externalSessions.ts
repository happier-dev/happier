import { ExternalSessionMaterializeStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { captureNativeImportAccountAdmission } from '@/session/actions/externalSessions/nativeImportAdmission';
import { EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { readForeignRetainedSessionTranscriptTargetV1 } from '@happier-dev/protocol/actions/externalActionBindingAuthority';
import { ExternalSessionTranscriptPageRequestSchema, ExternalSessionTranscriptReadAfterRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { readStoppedScopedSessionTranscript } from '@/daemon/sessionRegistry';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { projectExternalSessionCloudActionScopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openExternalSessionCloudReadScope } from '@/session/actions/externalSessions/externalSessionCloudReadScope';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createExternalSessionActionOperationOwner } from '@/session/actions/externalSessions/actionOperationOwner';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { EXTERNAL_SESSION_IMPORT_PUBLICATION_FENCE_VERSION_V1, EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import { PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID } from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import type { ActionExecuteResult, ActionId, ExternalSessionTranscriptInvalidationV1, ExternalSessionSourceUnavailableOccurrenceV1, ExternalSessionOperationActionResponseV1, ExternalSessionOperationRecordV1 } from '@happier-dev/protocol';
import type { ExternalSessionOperationStatusResponseV1 } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';

import { createExternalSessionFollowLeaseManager } from '@/api/session/external/leases/createExternalSessionFollowLeaseManager';
import { writeExternalSessionFollowStatus } from '@/api/session/external/backgroundFollow/externalSessionBackgroundFollowMetadata';
import { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { createNativeUsageDaemonRuntime, type NativeUsageDaemonRuntimeInput } from '@/usage/collector/nativeUsageDaemonRuntime';
import { registerMachineUsageSourceRpcHandlers } from './rpcHandlers.usageSources';
import { applyExternalSessionStatusDemandBatch } from '@/api/session/external/leases/applyExternalSessionStatusDemandBatch';
import {
  startExternalSessionPassiveObservation,
} from '@/api/session/external/leases/startExternalSessionPassiveObservation';
import {
  bindExternalSessionStatusDemand,
  type ExternalSessionStatusDemandChannel,
} from '@/daemon/machine/externalSessionStatusDemandBinding';
import type { RpcActionExecutor, RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { EXTERNAL_SESSION_REQUIRED_GENERIC_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { registerActionSpecRpcHandlers } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import type { ExternalSessionActionContext } from '@/session/actions/externalSessions/externalSessionActionContext';
import {
  externalSessionsError,
  internalErrorResponse,
  logExternalSessionsInternalError,
} from '@/session/actions/externalSessions/responseErrors';

import { mapCanonicalExternalSessionResponseToLegacyDirectSession } from './legacyDirectSessionResponseCompatibility';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import {
  resolveExternalTakeoverSpawnOptions,
  spawnResolvedExternalTakeoverSession,
} from '@/api/session/external/takeover/resolveExternalTakeoverSpawnOptions';
import { configuration } from '@/configuration';
import {
  createExternalSessionOperationExclusion,
  type ExternalSessionOperationExclusionOwner,
} from '@/session/external/operationExclusion';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
  executeExternalSessionImportActivation,
  isExternalSessionHostedAdmissionAvailable,
} from '@/session/actions/externalSessions/importActivationFence';
import {
  createDefaultExternalSessionMaterializeActionExecutor,
} from '@/session/actions/externalSessions/materializeDefault';
import {
  createDefaultExternalSessionMaterializeStartActionExecutor,
  type ExternalSessionMaterializeStartActionExecutor,
} from '@/session/actions/externalSessions/materializeStartAction';
import type {
  ExternalSessionPluginAdmissionOwner,
} from '@/session/actions/externalSessions/pluginExternalSessionAdmissionOwner';
import {
  publishExternalSessionOperationProgress,
  repairExternalSessionOperationProgressProjections,
} from '@/session/actions/externalSessions/operationProgressPublisher';
import {
  createDefaultExternalSessionTakeoverStartActionExecutor,
  type ExternalSessionTakeoverStartActionExecutor,
} from '@/session/actions/externalSessions/takeoverStartAction';
import {
  createExternalSessionTakeoverAdmissionActionExecutor,
  isExternalSessionPersistedTakeoverAdmissionReady,
  type ExternalSessionTakeoverAdmissionActionExecutor,
} from '@/session/actions/externalSessions/takeoverAdmissionAction';
import {
  createExternalSessionPersistedTakeoverAdmissionOwner,
  type ExternalSessionPersistedTakeoverAdmissionOwner,
} from '@/session/actions/externalSessions/persistedTakeoverAdmission';
import type { PersistedTakeoverAdmissionWaiter } from '@/daemon/spawn/persistedTakeoverAdmission';
import {
  abandonExternalSessionOperationsForDeletedSession,
  readExternalSessionOperationRecord,
  readExternalSessionOperationStoredEntry,
  captureExternalSessionOperationAccountAdmission,
  type ExternalSessionOperationAccountAdmission,
  type ExternalSessionOperationAccountScope,
  type ExternalSessionOperationStoredEntry,
} from '@/session/actions/externalSessions/operationRecordStore';
import type { ExternalSessionMaterializeActionExecutor, ExternalSessionMaterializeContinuationContext } from '@/session/actions/externalSessions/materializeAction';
import type { ExternalSessionAgentStatusReader } from '@/api/session/external/takeover/inspectExternalSessionDestructiveQuiescence';
import { acknowledgeExternalSessionOperationAdmission } from '@/session/actions/externalSessions/operationAdmission';
import {
  createExternalSessionExternalLinkedTakeoverPhaseRunner,
  replayCompletedExternalLinkedTakeover,
  createExternalSessionPersistedTakeoverPhaseRunner,
  createExternalSessionPersistedTakeoverPreparation,
  loadCurrentExternalSessionExternalLinkedTakeoverSource,
  type ExternalSessionExternalLinkedTakeoverPhaseRunner,
  type ExternalSessionPersistedTakeoverPhaseRunner,
} from '@/session/actions/externalSessions/takeoverPhaseRunner';
import { randomUUID } from 'node:crypto';
import {
  createExternalSessionFollowHostOperation,
} from '@/session/external/followHostOperation';
import {
  createExternalSessionFollowTargetHostOperation,
} from '@/session/external/followTargetHostOperation';
import type {
  ExternalSessionHostOperationInstallation,
  ExternalSessionHostOperationSet,
} from '@/session/external/hostOperationOwner';
import {
  createPluginSessionHookManagementActionExecutor,
  type PluginSessionHookManagementActionExecutor,
  type PluginSessionHookManagementActionId,
  type PluginSessionHookManagementHost,
} from '@/session/actions/externalSessions/pluginSessionHookManagementActionExecutor';
import {
  createPluginSessionHookManagementHost,
  type PluginSessionHookManagementDaemonHost,
} from '@/session/actions/externalSessions/pluginSessionHookManagementHost';
import {
  createQualifiedExternalSessionHookDaemonIngress,
} from '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookDaemonIngress';
import {
  startQualifiedExternalSessionHookListener,
  type QualifiedExternalSessionHookListener,
} from '@/plugins/runtime/hooks/session/qualifiedExternalSessionHookTransport';
import { resolveCliFeatureDecision } from '@/features/featureDecisionService';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import type { MemoryWorkerHandle } from '@/daemon/memory/memoryWorker';

export type ExternalSessionArchivedStateChange = Readonly<{
  sessionId: string;
  archived: boolean;
}>;

export type ExternalSessionDeletedChange = Readonly<{
  sessionId: string;
  cursor: number;
  /**
   * Pinned scope of the authenticated Account whose authoritative changes
   * feed delivered the deletion fact. Cleanup must target exactly this
   * Account's operation partition even if the ambient credentials rotate
   * before the listener runs.
   */
  accountScope: ExternalSessionOperationAccountScope;
}>;

function unsupportedExternalSessionAction(actionId: ActionId): Extract<ActionExecuteResult, { ok: false }> {
  return {
    ok: false,
    errorCode: 'unsupported_action',
    error: `unsupported_action:${actionId}`,
  };
}

export async function executeExternalSessionOperationContinuation(input: Readonly<{
  actionId:
    | 'sessions.external.operation.resume'
    | 'sessions.external.operation.retry'
    | 'sessions.external.operation.cancel';
  raw: unknown;
  record?: ExternalSessionOperationRecordV1;
  readRecord(): Promise<ExternalSessionOperationRecordV1 | Extract<ExternalSessionOperationStoredEntry, { kind: 'terminal_receipt' }> | null>;
  materialize: ExternalSessionMaterializeActionExecutor | null;
  takeoverPhaseRunner: ExternalSessionPersistedTakeoverPhaseRunner | null;
  externalLinkedTakeoverPhaseRunner:
    ExternalSessionExternalLinkedTakeoverPhaseRunner | null;
  takeoverAdmission: ExternalSessionTakeoverAdmissionActionExecutor | null;
  accountAdmission?: ExternalSessionOperationAccountAdmission;
  executionContext?: Parameters<ExternalSessionTakeoverAdmissionActionExecutor['resume']>[2];
}>): Promise<
  | { ok: true; result: ExternalSessionOperationStatusResponseV1 }
  | Extract<ActionExecuteResult, { ok: false }>
> {
  // Import continuations outlive their RPC, just like materialize Start. Only
  // the executor's committed running revision acknowledges admission; early
  // refusals and settled results still answer through the completion promise.
  const continueImport = async (
    execute: (context: ExternalSessionMaterializeContinuationContext) =>
      Promise<ExternalSessionOperationActionResponseV1>,
  ): Promise<{ ok: true; result: ExternalSessionOperationActionResponseV1 }> => {
    return {
      ok: true,
      result: await acknowledgeExternalSessionOperationAdmission(
        (onAdmitted) => execute({ onAdmitted, ...(input.accountAdmission ? { accountAdmission: input.accountAdmission } : {}) }), 'operation.continue',
      ),
    };
  };
  const stored = input.record ?? await input.readRecord();
  const receipt = stored && 'kind' in stored ? stored.receipt : null;
  if (receipt && input.actionId === 'sessions.external.operation.retry') {
    const replay = replayCompletedExternalLinkedTakeover(receipt, input.raw);
    if (replay) return { ok: true, result: replay };
  }
  const record = stored && !('kind' in stored) ? stored : null;
  if (record?.request.plan === 'takeover') {
    if (record.request.targetStorageMode === 'external-linked') {
      if (!input.externalLinkedTakeoverPhaseRunner) {
        return unsupportedExternalSessionAction(input.actionId);
      }
      return {
        ok: true,
        result: input.actionId === 'sessions.external.operation.retry'
          ? await input.externalLinkedTakeoverPhaseRunner.retry(input.raw, input.accountAdmission)
          : input.actionId === 'sessions.external.operation.cancel'
            ? await input.externalLinkedTakeoverPhaseRunner.cancel(input.raw, input.accountAdmission)
            : await input.externalLinkedTakeoverPhaseRunner.resume(input.raw, input.accountAdmission),
      };
    }
    if (input.actionId === 'sessions.external.operation.cancel') {
      return input.materialize
        ? { ok: true, result: await input.materialize.cancel(input.raw, input.accountAdmission ? { accountAdmission: input.accountAdmission } : undefined) }
        : unsupportedExternalSessionAction(input.actionId);
    }
    if (
      input.takeoverAdmission
      && isExternalSessionPersistedTakeoverAdmissionReady(record)
    ) {
      return {
        ok: true,
        result: input.actionId === 'sessions.external.operation.retry'
          ? await input.takeoverAdmission.retry(input.raw, input.accountAdmission, input.executionContext)
          : await input.takeoverAdmission.resume(input.raw, input.accountAdmission, input.executionContext),
      };
    }
    if (input.actionId === 'sessions.external.operation.resume') {
      const { takeoverPhaseRunner, takeoverAdmission } = input;
      return takeoverPhaseRunner
        ? await continueImport(async (context) => {
          if (!takeoverAdmission) return await takeoverPhaseRunner.resume(input.raw, context);
          let publishCheckpoint: (() => Promise<unknown>) | undefined;
          try {
            const imported = await takeoverPhaseRunner.resume(input.raw, {
              ...context,
              deferTakeoverAdmissionCheckpoint: (publish) => { publishCheckpoint = publish; },
            });
            const ready = imported.ok && imported.progress.phase === 'admitting'
              ? await input.readRecord()
              : null;
            if (!ready || 'kind' in ready || !isExternalSessionPersistedTakeoverAdmissionReady(ready)) return imported;
            const admitted = await takeoverAdmission.resume({
              sessionId: ready.request.sessionId, operationId: ready.operationId, revision: ready.revision,
            }, input.accountAdmission, input.executionContext);
            if (admitted.ok) publishCheckpoint = undefined;
            return admitted;
          } finally {
            await publishCheckpoint?.().catch((error) => {
              logExternalSessionsInternalError('external_session.takeover_checkpoint_publish', error);
            });
          }
        })
        : unsupportedExternalSessionAction(input.actionId);
    }
    return {
      ok: true,
      result: {
        ok: false,
        error: {
          code: 'not_allowed',
          message: 'Persisted takeover phase recovery requires explicit Resume.',
        },
      },
    };
  }
  if (!input.materialize) {
    return unsupportedExternalSessionAction(input.actionId);
  }
  const materialize = input.materialize;
  if (input.actionId === 'sessions.external.operation.cancel') {
    return { ok: true, result: await materialize.cancel(input.raw, input.accountAdmission ? { accountAdmission: input.accountAdmission } : undefined) };
  }
  return await continueImport((context) =>
    input.actionId === 'sessions.external.operation.resume'
      ? materialize.resume(input.raw, context)
      : materialize.retry(input.raw, context));
}

export function resolveExternalSessionOperationRequiredPublicationFenceVersion(
  actionId: ActionId,
  record: Awaited<ReturnType<typeof readExternalSessionOperationRecord>>,
): number | undefined {
  if (
    actionId !== 'sessions.external.operation.resume'
    && actionId !== 'sessions.external.operation.retry'
  ) {
    return undefined;
  }
  if (!record) return undefined;
  if (record.request.plan !== 'takeover') {
    return EXTERNAL_SESSION_IMPORT_PUBLICATION_FENCE_VERSION_V1;
  }
  return record.request.targetStorageMode === 'persisted'
    ? EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3
    : undefined;
}

async function captureExternalSessionOperationExecutionContext(
  actionId: ActionId,
  input: unknown,
  context?: RpcActionExecutorContext,
): Promise<RpcActionExecutorContext | undefined> {
  if (context?.externalSessionOperationAdmission) return context;
  if (actionId === EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID) {
    const parsed = ExternalSessionMaterializeStartInputV1Schema.safeParse(input);
    if (parsed.success && parsed.data.request.targetAgent) {
      const admission = await captureNativeImportAccountAdmission({
        activeServerDir: configuration.activeServerDir, context, signal: context?.signal,
      });
      return admission ? { ...context, externalSessionOperationAdmission: admission } : context;
    }
  }
  switch (actionId) {
    case 'sessions.external.takeover.start':
    case EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID:
    case 'sessions.external.operation.resume':
    case 'sessions.external.operation.retry':
    case 'sessions.external.operation.cancel':
    case 'sessions.external.operation.discard': {
      const admission = await captureExternalSessionOperationAccountAdmission(configuration.activeServerDir);
      return admission ? { ...context, externalSessionOperationAdmission: admission } : context;
    }
    default: return context;
  }
}

export function createExternalSessionRpcActionExecutor(
  context: ExternalSessionActionContext,
  materialize: ExternalSessionMaterializeActionExecutor | null,
  materializeStart: ExternalSessionMaterializeStartActionExecutor | null,
  takeoverStart: ExternalSessionTakeoverStartActionExecutor,
  takeoverPhaseRunner: ExternalSessionPersistedTakeoverPhaseRunner | null,
  externalLinkedTakeoverPhaseRunner:
    ExternalSessionExternalLinkedTakeoverPhaseRunner | null,
  takeoverAdmission: ExternalSessionTakeoverAdmissionActionExecutor | null,
  sessionHooks: PluginSessionHookManagementActionExecutor | null,
  machineId?: string,
): RpcActionExecutor {
  const readTakeoverOperation = async (input: unknown, admission?: ExternalSessionOperationAccountAdmission) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
    const operationId = (input as Readonly<Record<string, unknown>>).operationId;
    if (typeof operationId !== 'string' || !operationId.trim()) return false;
    const stored = await readExternalSessionOperationStoredEntry(
      admission?.accountScope?.activeServerDir ?? configuration.activeServerDir,
      operationId,
      admission?.accountScope,
    );
    if (stored?.kind === 'terminal_receipt') return stored;
    return stored?.record.request.plan === 'takeover' ? stored.record : null;
  };
  async function dispatchExternalSessionAction(
    actionId: ActionId,
    input: unknown,
    executionContext: RpcActionExecutorContext | undefined,
    cloudRead?: NonNullable<ReturnType<typeof openExternalSessionCloudReadScope>>,
  ): Promise<ActionExecuteResult> {
    const accountAdmission = executionContext?.externalSessionOperationAdmission;
    switch (actionId) {
      case 'sessions.external.follow':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionAttachAction(input, context) };
      case 'sessions.external.unfollow':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionDetachAction(input, context) };
      case 'sessions.external.backgroundFollow.set':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionFollowPolicySetAction(input, context) };
      case 'sessions.external.candidates.list':
        return {
          ok: true,
          result: await (await import('@/session/actions/externalSessions')).executeExternalSessionCandidatesListAction(
            input,
            {
              ...(executionContext?.signal ? { signal: executionContext.signal } : {}),
              ...(executionContext?.deadlineAtMs === undefined ? {} : { deadlineAtMs: executionContext.deadlineAtMs }),
              ...(executionContext?.requestStartedAtMs === undefined ? {} : { requestStartedAtMs: executionContext.requestStartedAtMs }),
              ...(cloudRead ? { cloudRead } : {}),
            },
          ),
        };
      case 'sessions.external.candidate.delete':
        return {
          ok: true,
          result: await (await import('@/session/actions/externalSessions')).executeExternalSessionCandidateDeleteAction(
            input,
            executionContext?.signal
              ? { signal: executionContext.signal }
              : undefined,
          ),
        };
      case 'sessions.external.link.ensure':
        return {
          ok: true,
          result: await (await import('@/session/actions/externalSessions')).executeExternalSessionLinkEnsureAction(
            input,
            { admittedMachineId: machineId,
              ...(executionContext?.signal ? { signal: executionContext.signal } : {}),
              ...(executionContext?.deadlineAtMs === undefined ? {} : { deadlineAtMs: executionContext.deadlineAtMs }),
              ...(cloudRead ? { cloudRead } : {}) },
          ),
        };
      case 'sessions.external.status.get':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionStatusGetAction(input, context) };
      case 'sessions.external.transcript.page':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionTranscriptPageAction(input, {
          ...context, admittedMachineId: machineId, signal: executionContext?.signal,
          deadlineAtMs: executionContext?.deadlineAtMs, ...(cloudRead ? { cloudRead } : {}),
        }) };
      case 'sessions.external.transcript.readAfter':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionTranscriptReadAfterAction(input, {
          ...context, signal: executionContext?.signal, deadlineAtMs: executionContext?.deadlineAtMs,
          ...(cloudRead ? { cloudRead } : {}),
        }) };
      case 'sessions.external.takeover':
        return { ok: true, result: await (await import('@/session/actions/externalSessions')).executeExternalSessionTakeoverAction(input, context) };
      case 'sessions.external.takeover.start':
        return {
          ok: true,
          result: await takeoverStart.start(
            input,
            executionContext || accountAdmission
              ? { ...(accountAdmission ?? {}), ...(executionContext ? { executionContext, signal: executionContext.signal } : {}) }
              : undefined,
          ),
        };
      case EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID:
        return materializeStart
          ? {
            ok: true,
            result: await materializeStart.start(
              input,
              {
                accountAdmission,
                approvalContext: executionContext,
                signal: executionContext?.signal,
                deadlineAtMs: executionContext?.deadlineAtMs,
              },
            ),
          }
          : unsupportedExternalSessionAction(actionId);
      case 'sessions.external.operation.status.get':
        return materialize
          ? { ok: true, result: await materialize.status(input) }
          : unsupportedExternalSessionAction(actionId);
      case 'sessions.external.operation.cancel':
        return await executeExternalSessionOperationContinuation({
          actionId,
          raw: input,
          readRecord: async () => await readTakeoverOperation(input, accountAdmission) || null,
          accountAdmission,
          materialize,
          takeoverPhaseRunner,
          externalLinkedTakeoverPhaseRunner,
          takeoverAdmission,
        });
      case 'sessions.external.operation.resume':
      case 'sessions.external.operation.retry':
        return await executeExternalSessionOperationContinuation({
          actionId,
          raw: input,
          readRecord: async () => await readTakeoverOperation(input, accountAdmission) || null,
          accountAdmission,
          executionContext,
          materialize,
          takeoverPhaseRunner,
          externalLinkedTakeoverPhaseRunner,
          takeoverAdmission,
        });
      case 'sessions.external.operation.discard':
        return materialize
          ? { ok: true, result: await materialize.discard(input, accountAdmission ? { accountAdmission } : undefined) }
          : unsupportedExternalSessionAction(actionId);
      case 'plugins.sessionHooks.status.get':
      case 'plugins.sessionHooks.install':
      case 'plugins.sessionHooks.disable':
      case 'plugins.sessionHooks.enable':
      case 'plugins.sessionHooks.uninstall':
        return sessionHooks
          ? await sessionHooks.execute(
            actionId as PluginSessionHookManagementActionId,
            input,
            { context: executionContext, signal: executionContext?.signal },
          )
          : unsupportedExternalSessionAction(actionId);
      default:
        return unsupportedExternalSessionAction(actionId);
    }
  }
  return {
    execute: async (actionId, input, executionContext) => {
      const admitted = await captureExternalSessionOperationExecutionContext(actionId, input, executionContext);
      const authorization = admitted?.externalActionExecutionAuthorization;
      const binding = authorization?.binding;
      const usesCloud = projectExternalSessionCloudActionScopeV1(actionId, input) === true;
      const transcriptTarget = !usesCloud && binding?.actionId === actionId
        ? readForeignRetainedSessionTranscriptTargetV1(binding) : undefined;
      if (binding && transcriptTarget) {
        const page = actionId === EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID;
        const parsed = (page ? ExternalSessionTranscriptPageRequestSchema : ExternalSessionTranscriptReadAfterRequestSchema).safeParse(input);
        if (!parsed.success || parsed.data.source.kind !== 'runningSession' || parsed.data.machineId !== binding.machineId
            || parsed.data.remoteSessionId !== transcriptTarget.sessionId) {
          return { ok: true, result: externalSessionsError('invalid_request') };
        }
        const { sessionId } = transcriptTarget;
        const openedWithSessionKey = readRetainedVerifiedExternalActionRequester(authorization)?.retainedSessionKeyOpened === true;
        const source = await readStoppedScopedSessionTranscript({ sessionId, serverId: binding.serverIdentityId,
          accountId: binding.accountId, machineId: binding.machineId, installationId: binding.installationId }, openedWithSessionKey);
        if (!source) return { ok: true, result: externalSessionsError('agent_unavailable', 'session_asleep') };
        const { maxBytes, maxItems } = parsed.data;
        const request = { ...source, machineId: binding.machineId, maxBytes, maxItems };
        const reader = await import('@/session/actions/externalSessions');
        const readContext = { recordedByAgent: { nativeStoreScope: { sessionId, accountId: binding.accountId } },
          signal: admitted?.signal, deadlineAtMs: admitted?.deadlineAtMs };
        const result = 'direction' in parsed.data
          ? await reader.executeExternalSessionTranscriptPageAction({
              ...request, cursor: parsed.data.cursor, direction: parsed.data.direction,
            }, readContext)
          : await reader.executeExternalSessionTranscriptReadAfterAction({ ...request, cursor: parsed.data.cursor }, readContext);
        if ('transientMediaReadFiles' in result) {
          const { transientMediaReadFiles: _privatePaths, ...transcript } = result;
          return { ok: true, result: transcript };
        }
        return { ok: true, result };
      }
      const cloudRead = usesCloud ? openExternalSessionCloudReadScope({
        authorization: admitted?.externalActionExecutionAuthorization,
        signal: admitted?.signal ?? new AbortController().signal,
      }) : null;
      if (usesCloud && !cloudRead) return {
        ok: false, errorCode: 'plugin_connected_account_binding_out_of_scope',
        error: 'plugin_connected_account_binding_out_of_scope', effectAttempted: false,
      };
      if (!cloudRead) return await dispatchExternalSessionAction(actionId, input, admitted);
      try {
        return await runWithServerHttpBaseUrl(cloudRead.serverHttpBaseUrl,
          () => dispatchExternalSessionAction(actionId, input, admitted, cloudRead));
      } finally {
        await cloudRead.dispose();
      }
    },
  };
}

function readExternalSessionGenericFailure(actionId: ActionId): string {
  switch (actionId) {
    case 'sessions.external.candidates.list':
      return 'external_sessions_candidates_list_failed';
    case 'sessions.external.candidate.delete':
      return 'external_session_candidate_delete_failed';
    case 'sessions.external.link.ensure':
      return 'external_session_link_ensure_failed';
    case 'sessions.external.follow':
      return 'external_session_attach_failed';
    case 'sessions.external.unfollow':
      return 'external_session_detach_failed';
    case 'sessions.external.backgroundFollow.set':
      return 'follow_policy_set_failed';
    case 'sessions.external.status.get':
      return 'external_session_status_get_failed';
    case 'sessions.external.transcript.page':
      return 'external_session_transcript_page_failed';
    case 'sessions.external.transcript.readAfter':
      return 'external_session_transcript_read_after_failed';
    default:
      return 'external_session_action_failed';
  }
}

const EXTERNAL_SESSION_DURABLE_OPERATION_ACTION_IDS = new Set<ActionId>([
  EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID,
  'sessions.external.takeover.start',
  'sessions.external.operation.status.get',
  'sessions.external.operation.cancel',
  'sessions.external.operation.resume',
  'sessions.external.operation.retry',
  'sessions.external.operation.discard',
]);

function isExternalSessionDurableOperationAction(
  actionId: ActionId,
): boolean {
  return EXTERNAL_SESSION_DURABLE_OPERATION_ACTION_IDS.has(actionId);
}

function internalExternalSessionOperationActionFailure(): ActionExecuteResult {
  return {
    ok: true,
    result: {
      ok: false,
      error: {
        code: 'internal_error',
        message: 'External session operation failed.',
      },
    },
  };
}

function createExternalSessionGenericRpcActionExecutor(
  executor: RpcActionExecutor,
): RpcActionExecutor {
  return {
    execute: async (actionId, input, context) => {
      try {
        // The generic registrar owns Action failure projection and output encoding.
        return await executor.execute(actionId, input, context);
      } catch (error) {
        const failure = parseActionExecuteFailure(error);
        if (failure) return failure;
        if (readRpcErrorCode(error)) throw error;
        if (isExternalSessionDurableOperationAction(actionId)) {
          return internalExternalSessionOperationActionFailure();
        }
        return {
          ok: true,
          result: internalErrorResponse(
            `external_session_generic.${actionId}`,
            error,
            readExternalSessionGenericFailure(actionId),
          ),
        };
      }
    },
  };
}

export function registerMachineExternalSessionsRpcHandlers(params: Readonly<{
  memoryWorker?: Pick<MemoryWorkerHandle, 'attachExternalObservation'>;
  nativeUsage?: Omit<NativeUsageDaemonRuntimeInput, 'observation'>;
  actionOperations?: Pick<import('@/daemon/actionOperations/createHostActionOperationRuntime').HostActionOperationRuntime, 'attachOwner'>;
  rpcHandlerManager: RpcHandlerManager;
  operationExclusion?: ExternalSessionOperationExclusionOwner;
  spawnSession?: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  stopSession?: (sessionId: string) => Promise<boolean>;
  emitExternalSessionTranscriptUpdate?: (payload: ExternalSessionTranscriptInvalidationV1) => void | Promise<void>;
  emitExternalSessionSourceUnavailableOccurrence?: (payload: ExternalSessionSourceUnavailableOccurrenceV1) => void | Promise<void>;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  transientMediaReadAllowance?: ExternalSessionActionContext['transientMediaReadAllowance'];
  actionExecutor?: RpcActionExecutor;
  getServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined;
  machineId?: string;
  predecessorDaemonPid?: number;
  executeExternalSessionHistoricalImportCommand?: Parameters<
    typeof createDefaultExternalSessionMaterializeActionExecutor
  >[0]['sendHistoricalCommand'];
  persistedTakeoverAdmissionWaiter?: PersistedTakeoverAdmissionWaiter;
  attachPersistedTakeoverAdmissionOwner?: (
    owner: ExternalSessionPersistedTakeoverAdmissionOwner,
  ) => () => void;
  installExternalSessionHostOperations?: (
    operations: ExternalSessionHostOperationSet,
  ) => Promise<ExternalSessionHostOperationInstallation>;
  readMaterializedStateObservationBinding?: NonNullable<Parameters<
    typeof createExternalSessionObservationDaemonProjection
  >[0]>['readMaterializedStateObservationBinding'];
  statusDemand?: Readonly<{
    channel: ExternalSessionStatusDemandChannel;
    machineId: string;
    subscribeConnectedAccountInvalidations?: (listener: () => void) => () => void;
  }>;
  startPassiveObservation?: typeof startExternalSessionPassiveObservation;
  subscribeSessionArchivedStateChanges?: (
    listener: (
      change: ExternalSessionArchivedStateChange,
    ) => void | Promise<void>,
  ) => () => void;
  subscribeSessionDeletedChanges?: (
    listener: (change: ExternalSessionDeletedChange) => void | Promise<void>,
  ) => () => void;
}>): Readonly<{
  pluginAdmissionOwner?: ExternalSessionPluginAdmissionOwner;
  /**
   * The exact fenced RPC executor also owns host-stamped external Action
   * dispatch. It is exposed as one owner rather than rebuilding an Action
   * switch at the public HTTP boundary.
   */
  hostExternalSessionActionExecutor: RpcActionExecutor;
  requestNativeUsagePublication?: () => void;
  connectivityResource?: Readonly<{
    name: string;
    pause(): void | Promise<void>;
    resume(): void | Promise<void>;
  }>;
  dispose(): Promise<void>;
}> {
  const { rpcHandlerManager, emitExternalSessionTranscriptUpdate } = params;
  const sourceUnavailableMachineId = params.machineId;
  const emitSourceUnavailable = params.emitExternalSessionSourceUnavailableOccurrence;
  const followLeaseManager = createExternalSessionFollowLeaseManager({
    writeFollowStatus: writeExternalSessionFollowStatus,
    ...(sourceUnavailableMachineId && emitSourceUnavailable
      ? { publishSourceUnavailableOccurrence: ({ sessionId, observedAtMs }) =>
          emitSourceUnavailable({
            v: 1,
            type: EXTERNAL_SESSION_SOURCE_UNAVAILABLE_OCCURRENCE_EVENT_V1,
            sessionId,
            machineId: sourceUnavailableMachineId,
            observedAtMs,
          }) }
      : {}),
  });
  const observationProjection = createExternalSessionObservationDaemonProjection({
    readMaterializedStateObservationBinding: params.readMaterializedStateObservationBinding,
    shouldSendReadyNotification: (sessionId) =>
      followLeaseManager.isBackgroundFollowEnabled(sessionId)
      && followLeaseManager.countActiveLeases(sessionId) === 0,
    requestTranscriptRefresh: async (input) =>
      await followLeaseManager.requestTranscriptRefresh(input),
    isTranscriptRefreshDemanded: (input) =>
      followLeaseManager.hasTranscriptDemand(input),
  });
  const readAgentStatus: ExternalSessionAgentStatusReader = async (input) =>
    (await (await import('@/session/actions/externalSessions/statusAction')).reconcileExternalAgentStatus({ context: { observationProjection }, ...input }))?.status ?? null;
  const nativeUsage = params.nativeUsage
    ? createNativeUsageDaemonRuntime({ ...params.nativeUsage, observation: observationProjection })
    : null;
  const detachMemoryObservation = params.memoryWorker?.attachExternalObservation?.(observationProjection);
  if (nativeUsage) registerMachineUsageSourceRpcHandlers({ rpcHandlerManager, ...nativeUsage.owner });
  const statusDemand = params.statusDemand;
  const statusDemandBinding = statusDemand
    ? bindExternalSessionStatusDemand({
      channel: statusDemand.channel,
      machineId: statusDemand.machineId,
      onDemandChanges: async (changes) => {
        const result = await applyExternalSessionStatusDemandBatch({
          machineId: statusDemand.machineId,
          changes,
          projection: observationProjection,
          ...(statusDemandBinding ? { loadCurrentLink: statusDemandBinding.loadCurrentLink } : {}),
        });
        if (result.state === 'retryable-failure') {
          throw new Error(
            `External-session status demand reconciliation failed during ${result.phase}`,
          );
        }
      },
    })
    : null;
  const passiveObservation = statusDemand
    ? (params.startPassiveObservation ?? startExternalSessionPassiveObservation)({
      machineId: statusDemand.machineId,
      projection: observationProjection,
      followLeaseManager,
      startPaused: true,
      ...(statusDemand.subscribeConnectedAccountInvalidations
        ? {
            subscribeConnectedAccountInvalidations:
              statusDemand.subscribeConnectedAccountInvalidations,
          }
        : {}),
      reconcileSharedCredentialDemand: async () => {
        await statusDemandBinding?.reconcileCredentialInvalidation();
      },
    })
    : null;
  const operationExclusion = params.operationExclusion
    ?? createExternalSessionOperationExclusion({
      activeServerDir: configuration.activeServerDir,
      ownerId: `cli-daemon:${process.pid}:external-session-operations:${randomUUID()}`,
    });
  const resolveSessionHookFeatureDecision = () => resolveCliFeatureDecision({
    featureId: PLUGIN_SESSION_HOOK_MANAGEMENT_FEATURE_ID,
    env: process.env,
    serverSnapshot: params.getServerFeaturesSnapshot?.(),
  });
  let sessionHookHost: PluginSessionHookManagementDaemonHost | null = null;
  let sessionHookListener: Promise<QualifiedExternalSessionHookListener> | null = null;
  let sessionHookTransition: Promise<PluginSessionHookManagementDaemonHost | null>
    = Promise.resolve(null);
  const sessionHookLifecycleStop = new AbortController();
  const reconcileSessionHookLifecycle =
    (refreshUnavailable = false): Promise<PluginSessionHookManagementDaemonHost | null> => {
      sessionHookTransition = sessionHookTransition
        .catch(() => null)
        .then(async () => {
        const enabled = !sessionHookLifecycleStop.signal.aborted
          && params.machineId !== undefined
          && resolveSessionHookFeatureDecision().state === 'enabled';
        const refreshListener = enabled && refreshUnavailable && await sessionHookListener?.then(
          () => false,
          () => true,
        );
        if (!enabled || refreshListener) {
          const priorHost = sessionHookHost;
          const priorListener = sessionHookListener;
          sessionHookHost = null;
          sessionHookListener = null;
          await priorHost?.dispose();
          await priorListener?.then(
            async (listener) => await listener.stop(),
            () => undefined,
          );
          if (!enabled) return null;
        }
        if (sessionHookHost) return sessionHookHost;
        let expectedHost:
          PluginSessionHookManagementDaemonHost | null = null;
        let expectedListener:
          Promise<QualifiedExternalSessionHookListener> | null = null;
        let bootstrap: Promise<void> | null = null;
        const ingress = createQualifiedExternalSessionHookDaemonIngress({
          machineId: params.machineId!,
          projection: observationProjection,
          // The retained endpoint binds before its durable grants are restored.
          waitForBootstrap: (signal) => bootstrap && raceWithAbort(
            bootstrap,
            AbortSignal.any([signal, sessionHookLifecycleStop.signal]),
          ),
          isFeatureEnabled: () =>
            resolveSessionHookFeatureDecision().state === 'enabled',
          shouldCommit: () => (
            !sessionHookLifecycleStop.signal.aborted
            && expectedHost !== null
            && expectedListener !== null
            && sessionHookHost === expectedHost
            && sessionHookListener === expectedListener
          ),
        });
        const listener = startQualifiedExternalSessionHookListener({
          activeServerDir: configuration.activeServerDir,
          ingress,
          predecessorPid: params.predecessorDaemonPid,
          signal: sessionHookLifecycleStop.signal,
        });
        const host = createPluginSessionHookManagementHost({
          machineId: params.machineId!,
          listener,
          activeServerDir: configuration.activeServerDir,
          isFeatureEnabled: () =>
            resolveSessionHookFeatureDecision().state === 'enabled',
        });
        expectedListener = listener;
        expectedHost = host;
        sessionHookListener = listener;
        sessionHookHost = host;
        try {
          bootstrap = host.hydrate();
          await bootstrap;
        } catch (error) {
          // Listener startup gates active monitoring hydration, not the host's
          // durable passive-status and exact-custody cleanup operations. Keep
          // the host available for passive operations when the listener is
          // absent. An explicit management request can rebuild it here.
          const listenerUnavailable = await listener.then(
            () => false,
            () => true,
          );
          if (listenerUnavailable) return host;
          if (
            sessionHookHost === host
            && sessionHookListener === listener
          ) {
            sessionHookHost = null;
            sessionHookListener = null;
          }
          await host.dispose().catch(() => undefined);
          await listener.then(
            async (started) => await started.stop(),
            () => undefined,
          );
          throw error;
        } finally {
          bootstrap = null;
        }
        return host;
      });
      return sessionHookTransition;
    };
  const readSessionHookFeatureDecision = () => {
    const decision = resolveSessionHookFeatureDecision();
    if (decision.state !== 'enabled') {
      void reconcileSessionHookLifecycle().catch(() => undefined);
    }
    return decision;
  };
  const waitForSessionHookHost = (signal?: AbortSignal, refreshUnavailable = false) =>
    raceWithAbort(reconcileSessionHookLifecycle(refreshUnavailable), signal);
  const sessionHookHostProxy: PluginSessionHookManagementHost = {
    status: async (target, options) => {
      const host = await waitForSessionHookHost(options?.signal, target.intent !== 'passive_inventory');
      return host
        ? await host.status(target, options)
        : {
            ok: false,
            diagnostic: { code: 'listener_unavailable', retryable: true },
          };
    },
    install: async (target, options) => {
      const host = await waitForSessionHookHost(options?.signal, true);
      return host
        ? await host.install(target, options)
        : {
            ok: false,
            diagnostic: { code: 'listener_unavailable', retryable: true },
          };
    },
    disable: async (target, options) => {
      const host = await waitForSessionHookHost(options?.signal);
      return host
        ? await host.disable(target, options)
        : {
            ok: false,
            diagnostic: { code: 'listener_unavailable', retryable: true },
          };
    },
    enable: async (target, options) => {
      const host = await waitForSessionHookHost(options?.signal, true);
      return host
        ? await host.enable(target, options)
        : {
            ok: false,
            diagnostic: { code: 'listener_unavailable', retryable: true },
          };
    },
    uninstall: async (target, options) => {
      const host = await waitForSessionHookHost(options?.signal);
      return host
        ? await host.uninstall(target, options)
        : {
            ok: false,
            diagnostic: { code: 'listener_unavailable', retryable: true },
          };
    },
  };
  const unsubscribeSessionHookHydration = params.machineId
    ? pluginReloadController.subscribe(() => {
      void reconcileSessionHookLifecycle()
        .then(async (host) => {
          await host?.hydrate({ reason: 'plugin_reload' });
        })
        .catch(() => undefined);
    })
    : null;
  if (params.machineId) {
    void reconcileSessionHookLifecycle().catch(() => undefined);
  }
  const pauseArchivedSession = async (sessionId: string): Promise<void> => {
    if (passiveObservation) {
      await passiveObservation.releaseSession(sessionId);
      return;
    }
    const hasManagerDemand =
      followLeaseManager.isBackgroundFollowEnabled(sessionId)
      || followLeaseManager.countActiveLeases(sessionId) > 0
      || followLeaseManager.hasBackgroundFollowLease(sessionId);
    if (!hasManagerDemand) return;
    await followLeaseManager.archiveSession({
      sessionId,
    });
  };
  const resumeArchivedSession = async (sessionId: string): Promise<void> => {
    if (passiveObservation) {
      await passiveObservation.reconcileSession(sessionId);
      return;
    }
    const archived = await followLeaseManager.archiveSession({ sessionId });
    if (!archived.releaseSettled) return;
    await followLeaseManager.resumeSession({
      sessionId,
      reason: 'session_archived',
    });
  };
  const archiveStateTransitions = new Set<Promise<void>>();
  const unregisterSessionArchivedStateChanges =
    params.subscribeSessionArchivedStateChanges?.((change) => {
      let tracked: Promise<void>;
      tracked = (
        change.archived
          ? pauseArchivedSession(change.sessionId)
          : resumeArchivedSession(change.sessionId)
      )
        .then(() => undefined)
        .catch((error) => {
          logExternalSessionsInternalError(
            'external_session.archive_state_reconcile',
            error,
          );
        })
        .finally(() => {
          archiveStateTransitions.delete(tracked);
        });
      archiveStateTransitions.add(tracked);
      return tracked;
    }) ?? (() => {});

  const publishExternalSessionOperationProgressForServer = (
    input: Omit<
      Parameters<typeof publishExternalSessionOperationProgress>[0],
      'activeServerDir'
    >,
  ) => publishExternalSessionOperationProgress({
    ...input,
    activeServerDir: configuration.activeServerDir,
  });
  const externalSessionActionContext: ExternalSessionActionContext = {
    followLeaseManager,
    operationExclusion,
    operationProgress: {
      activeServerDir: configuration.activeServerDir,
      publish: async (input) => {
        await publishExternalSessionOperationProgressForServer(input);
      },
    },
    observationProjection,
    ...(passiveObservation
      ? {
          reconcilePassiveFollowSession: (sessionId, admission) =>
            passiveObservation.reconcileSession(sessionId, admission),
        }
      : {}),
    ...(params.getServerFeaturesSnapshot
      ? { getServerFeaturesSnapshot: params.getServerFeaturesSnapshot }
      : {}),
    ...(params.deviceLocalSecretStorage
      ? { deviceLocalSecretStorage: params.deviceLocalSecretStorage }
      : {}),
    emitExternalSessionTranscriptUpdate,
    transientMediaReadAllowance: params.transientMediaReadAllowance,
    spawnSession: params.spawnSession,
    stopSession: params.stopSession,
  };
  const materializeActionExecutor = params.executeExternalSessionHistoricalImportCommand
    ? createDefaultExternalSessionMaterializeActionExecutor({
      activeServerDir: configuration.activeServerDir,
      operationExclusion,
      sendHistoricalCommand: params.executeExternalSessionHistoricalImportCommand,
      preparePersistedTakeover:
        createExternalSessionPersistedTakeoverPreparation({
          followLeaseManager,
          readAgentStatus,
        }),
    })
    : null;
  const abandonOperationsForDeletedSession = async (
    change: ExternalSessionDeletedChange,
  ): Promise<void> => {
    const result = await abandonExternalSessionOperationsForDeletedSession({
      activeServerDir: configuration.activeServerDir,
      sessionId: change.sessionId,
      accountScope: change.accountScope,
      withSessionOperationBarrier:
        operationExclusion.withPassiveRepairSessionBarrier,
      cleanupPrivateOperation: async (record) => {
        if (materializeActionExecutor?.cleanupAbandonedOperation) {
          // The deletion fact's pinned Account scope owns this cleanup: the
          // executor must address that partition directly, never the ambient
          // credentials, so an A→B rotation cannot orphan A's private state
          // or consume B's partition.
          await materializeActionExecutor.cleanupAbandonedOperation(
            record,
            change.accountScope,
          );
          return;
        }
        if (
          record.request.plan === 'materialize'
          || record.request.targetStorageMode === 'persisted'
        ) {
          throw new Error(
            'external_session_operation_abandonment_cleanup_owner_unavailable',
          );
        }
      },
    });
    if (result.deferred > 0) {
      throw new Error('external_session_operation_abandonment_claim_active');
    }
  };
  const unregisterSessionDeletedChanges =
    params.subscribeSessionDeletedChanges?.(
      abandonOperationsForDeletedSession,
    ) ?? (() => {});
  const takeoverPhaseRunner = materializeActionExecutor
    ? createExternalSessionPersistedTakeoverPhaseRunner({
      importExecutor: materializeActionExecutor,
    })
    : null;
  const materializeStartActionExecutor = materializeActionExecutor || params.machineId
    ? createDefaultExternalSessionMaterializeStartActionExecutor({
      activeServerDir: configuration.activeServerDir,
      ...(params.machineId ? { machineId: params.machineId } : {}),
      ...(materializeActionExecutor ? { materialize: materializeActionExecutor } : {}),
    })
    : null;
  const persistedTakeoverAdmissionOwner =
    params.executeExternalSessionHistoricalImportCommand
    && params.persistedTakeoverAdmissionWaiter
      ? createExternalSessionPersistedTakeoverAdmissionOwner({
          activeServerDir: configuration.activeServerDir,
          admissionWaiter: params.persistedTakeoverAdmissionWaiter,
          readAgentStatus,
          isFollowSuspended: (input) =>
            followLeaseManager.isSessionSuspended(input),
          suspendFollow: async (input) => {
            await followLeaseManager.suspendSession(input);
          },
          ...(passiveObservation
            ? {
              reconcilePassiveFollowSession: (sessionId: string) =>
                passiveObservation.reconcileSession(sessionId),
            }
            : {}),
          sendHistoricalCommand:
            params.executeExternalSessionHistoricalImportCommand,
          ...(materializeActionExecutor?.cleanupTerminalStaging
            ? {
              cleanupTerminalStaging:
                materializeActionExecutor.cleanupTerminalStaging,
            }
            : {}),
        })
      : null;
  const externalLinkedTakeoverPhaseRunner = params.spawnSession
    && params.executeExternalSessionHistoricalImportCommand
    && params.persistedTakeoverAdmissionWaiter
    && persistedTakeoverAdmissionOwner
    ? createExternalSessionExternalLinkedTakeoverPhaseRunner({
      activeServerDir: configuration.activeServerDir,
      operationExclusion,
      loadCurrent: async (record, admittedSource, credentials) =>
        await loadCurrentExternalSessionExternalLinkedTakeoverSource(
          record, admittedSource, credentials, undefined, readAgentStatus,
        ),
      followLeaseManager,
      resolveSpawn: resolveExternalTakeoverSpawnOptions,
      spawnResolvedTakeoverSession:
        spawnResolvedExternalTakeoverSession,
      spawnSession: params.spawnSession,
      admissionWaiter: params.persistedTakeoverAdmissionWaiter,
      reconcileRuntimeBindingFailure:
        persistedTakeoverAdmissionOwner.reconcileRuntimeBindingFailure,
      publishProgress: publishExternalSessionOperationProgressForServer,
    })
    : null;
  // Recovery is deliberately local-only: it CASes the durable operation row
  // before the ordinary public-safe projection publish and may remove private
  // staging only after the operation row is terminal. It never invokes
  // admission commands, source reads, authority reconciliation, or spawn.
  const projectionRepairStop = new AbortController();
  const pendingProjectionRepairs = new Set<Promise<void>>();
  const repairOperationProgressProjections = async (): Promise<void> => {
    try {
      await repairExternalSessionOperationProgressProjections(
        configuration.activeServerDir,
        {
          signal: projectionRepairStop.signal,
          inspectOperationClaim:
            operationExclusion.inspectPassiveRepairClaim,
          withOperationClaimBarrier:
            operationExclusion.withPassiveRepairClaimBarrier,
          ...(materializeActionExecutor?.cleanupTerminalStaging
            ? {
              cleanupTerminalStaging:
                materializeActionExecutor.cleanupTerminalStaging,
            }
            : {}),
        },
      );
    } catch (error) {
      if (projectionRepairStop.signal.aborted) return;
      logExternalSessionsInternalError(
        'external_session.operation_projection_repair_lifecycle',
        error,
      );
    }
  };
  const startProjectionRepair = (): Promise<void> => {
    const pending = repairOperationProgressProjections()
      .finally(() => { pendingProjectionRepairs.delete(pending); });
    pendingProjectionRepairs.add(pending);
    return pending;
  };
  void startProjectionRepair();
  const detachPersistedTakeoverAdmissionOwner =
    persistedTakeoverAdmissionOwner
    && params.attachPersistedTakeoverAdmissionOwner
      ? params.attachPersistedTakeoverAdmissionOwner(
          persistedTakeoverAdmissionOwner,
        )
      : null;
  const takeoverAdmissionActionExecutor = params.spawnSession
    && persistedTakeoverAdmissionOwner
    && params.persistedTakeoverAdmissionWaiter
    ? createExternalSessionTakeoverAdmissionActionExecutor({
      activeServerDir: configuration.activeServerDir,
      operationExclusion,
      prepareSpawn: persistedTakeoverAdmissionOwner.prepareSpawn,
      reconcileAuthority: persistedTakeoverAdmissionOwner.reconcileAuthority,
      reconcileRuntimeBindingFailure:
        persistedTakeoverAdmissionOwner.reconcileRuntimeBindingFailure,
      spawnSession: params.spawnSession,
      spawnResolvedTakeoverSession:
        spawnResolvedExternalTakeoverSession,
      admissionWaiter: params.persistedTakeoverAdmissionWaiter,
      isHostedAdmissionAvailable: () =>
        isExternalSessionHostedAdmissionAvailable(
          params.getServerFeaturesSnapshot?.(),
        ),
      publishProgress: publishExternalSessionOperationProgressForServer,
    })
    : null;
  const takeoverStartActionExecutor =
    createDefaultExternalSessionTakeoverStartActionExecutor({
      activeServerDir: configuration.activeServerDir,
      operationExclusion,
      publishProgress: publishExternalSessionOperationProgressForServer,
      runAdmitted: async (record, accountAdmission, executionContext) => {
        const response = await executeExternalSessionOperationContinuation({
          actionId: 'sessions.external.operation.resume',
          raw: { sessionId: record.request.sessionId, operationId: record.operationId, revision: record.revision },
          record,
          readRecord: async () => await readExternalSessionOperationRecord(
            configuration.activeServerDir, record.operationId, accountAdmission?.accountScope,
          ),
          accountAdmission,
          executionContext,
          materialize: materializeActionExecutor,
          takeoverPhaseRunner,
          externalLinkedTakeoverPhaseRunner,
          takeoverAdmission: takeoverAdmissionActionExecutor,
        });
        // Resume of a live record answers with its progress, never with a finished receipt.
        return response.ok && (!response.result.ok || 'progress' in response.result) ? response.result : {
          ok: false,
          error: {
            code: 'upgrade_required',
            message: 'External-session takeover continuation is unavailable.',
          },
        };
      },
      sendHistoricalCommand: async (command) => {
        if (!params.executeExternalSessionHistoricalImportCommand) {
          return {
            v: 1,
            kind: 'error',
            errorCode: 'upgrade_required',
            message: 'External-session private storage inspection is unavailable.',
          };
        }
        return await params.executeExternalSessionHistoricalImportCommand(command);
      },
    });
  const sessionHookActionExecutor = params.machineId
    ? createPluginSessionHookManagementActionExecutor({
      machineId: params.machineId,
      readFeatureDecision: readSessionHookFeatureDecision,
      host: sessionHookHostProxy,
    })
    : null;
  const externalSessionRpcActionExecutor = params.actionExecutor
    ?? createExternalSessionRpcActionExecutor(
      externalSessionActionContext,
      materializeActionExecutor,
      materializeStartActionExecutor,
      takeoverStartActionExecutor,
      takeoverPhaseRunner,
      externalLinkedTakeoverPhaseRunner,
      takeoverAdmissionActionExecutor,
      sessionHookActionExecutor,
      params.machineId,
    );
  const publicationFenceAwareActionExecutor: RpcActionExecutor = {
    execute: async (actionId, input, context) => {
      context = await captureExternalSessionOperationExecutionContext(actionId, input, context);
      let requiredPublicationFenceVersion: number | undefined;
      if (
        actionId === 'sessions.external.operation.resume'
        || actionId === 'sessions.external.operation.retry'
      ) {
        const operationId = input
          && typeof input === 'object'
          && !Array.isArray(input)
          && typeof (input as Readonly<Record<string, unknown>>).operationId === 'string'
          ? (input as Readonly<Record<string, string>>).operationId
          : null;
        const record = operationId
          ? await readExternalSessionOperationRecord(
            context?.externalSessionOperationAdmission?.accountScope?.activeServerDir ?? configuration.activeServerDir,
            operationId,
            context?.externalSessionOperationAdmission?.accountScope,
          )
          : null;
        requiredPublicationFenceVersion =
          resolveExternalSessionOperationRequiredPublicationFenceVersion(
            actionId,
            record,
          );
      }
      return await executeExternalSessionImportActivation({
        actionId,
        input,
        serverSnapshot: params.getServerFeaturesSnapshot?.(),
        ...(requiredPublicationFenceVersion === undefined
          ? {}
          : { requiredPublicationFenceVersion }),
        execute: async () =>
          await externalSessionRpcActionExecutor.execute(
            actionId,
            input,
            context,
          ),
      });
    },
  };

  const detachActionOperationOwner = params.actionOperations?.attachOwner(createExternalSessionActionOperationOwner({
    activeServerDir: configuration.activeServerDir,
    execute: publicationFenceAwareActionExecutor.execute,
  }));

  const followHostOperation = params.machineId
      ? createExternalSessionFollowHostOperation({
          machineId: params.machineId,
          followLeaseManager,
          observationProjection,
        })
    : null;
  const followTargetHostOperation = params.machineId
    ? createExternalSessionFollowTargetHostOperation({
        machineId: params.machineId,
      })
    : null;
  const hostOperationInstallation = params.installExternalSessionHostOperations
    ? params.installExternalSessionHostOperations({
        followTargetOperation: followTargetHostOperation,
        followOperation: followHostOperation,
      })
    : null;
  // Own the installation failure now instead of first observing it at teardown: an
  // unobserved rejection here is what the daemon turns into an exception shutdown.
  // `dispose()` still awaits this exact promise and records the failure as the
  // `host_operations` cleanup phase, so nothing is swallowed.
  void hostOperationInstallation?.catch(() => undefined);

  registerActionSpecRpcHandlers({
    rpcHandlerManager,
    actionExecutor: createExternalSessionGenericRpcActionExecutor(publicationFenceAwareActionExecutor),
    scopes: EXTERNAL_SESSION_REQUIRED_GENERIC_RPC_SCOPES,
    mapResponseForMethod: ({ method, response }) => method.startsWith('daemon.directSessions.')
      ? mapCanonicalExternalSessionResponseToLegacyDirectSession(response)
      : response,
  });

  return {
    hostExternalSessionActionExecutor: publicationFenceAwareActionExecutor,
    pluginAdmissionOwner: {
      ...(materializeStartActionExecutor
        ? {
            materializeStart:
              materializeStartActionExecutor.startPluginMaterialize,
          }
        : {}),
      takeoverStart: takeoverStartActionExecutor.startPluginTakeover,
      ...(sessionHookActionExecutor
        ? { hookManagementAction: sessionHookActionExecutor.execute }
        : {}),
    },
    ...(nativeUsage ? {
      requestNativeUsagePublication: () => nativeUsage.requestPendingPublication({ replayCoverage: false }),
    } : {}),
    connectivityResource: {
      name: 'externalSessionPassiveFollow',
      pause: () => passiveObservation?.pause(),
      resume: async () => {
        if (projectionRepairStop.signal.aborted) return;
        nativeUsage?.requestPendingPublication();
        await startProjectionRepair();
        if (!projectionRepairStop.signal.aborted) await passiveObservation?.resume();
      },
    },
    async dispose() {
      projectionRepairStop.abort();
      detachMemoryObservation?.();
      detachActionOperationOwner?.();
      const cleanupFailures: Error[] = [];
      const recordCleanupFailure = (phase: string, error: unknown): void => {
        logExternalSessionsInternalError(
          `external_session.daemon_dispose.${phase}`,
          error,
        );
        cleanupFailures.push(
          new Error(`external_session_daemon_cleanup_failed:${phase}`),
        );
      };
      const runCleanup = async (
        phase: string,
        cleanup: () => unknown | Promise<unknown>,
      ): Promise<void> => {
        try {
          await cleanup();
        } catch (error) {
          recordCleanupFailure(phase, error);
        }
      };

      await runCleanup('operation_projection_repair', () => Promise.all(pendingProjectionRepairs));
      await runCleanup(
        'persisted_takeover_admission_owner',
        () => detachPersistedTakeoverAdmissionOwner?.(),
      );
      await runCleanup(
        'session_hook_hydration',
        () => unsubscribeSessionHookHydration?.(),
      );
      sessionHookLifecycleStop.abort();
      await runCleanup(
        'session_hook_lifecycle',
        reconcileSessionHookLifecycle,
      );
      await runCleanup('host_operations', async () => {
        const installation = await hostOperationInstallation;
        await installation?.dispose();
      });
      await runCleanup(
        'session_archived_state_changes',
        unregisterSessionArchivedStateChanges,
      );
      await runCleanup(
        'session_deleted_changes',
        unregisterSessionDeletedChanges,
      );
      const archivedTransitionResults = await Promise.allSettled(
        [...archiveStateTransitions],
      );
      for (const result of archivedTransitionResults) {
        if (result.status === 'rejected') {
          recordCleanupFailure('session_archived_transition', result.reason);
        }
      }
      await runCleanup(
        'status_demand_binding',
        async () => await statusDemandBinding?.dispose(),
      );
      await runCleanup(
        'passive_observation',
        async () => await passiveObservation?.dispose(),
      );
      await runCleanup(
        'follow_lease_manager',
        async () => await followLeaseManager.dispose(),
      );
      await runCleanup(
        'native_usage_accounting',
        async () => await nativeUsage?.dispose(),
      );
      await runCleanup(
        'observation_projection',
        async () => await observationProjection.dispose(),
      );
      if (cleanupFailures.length > 0) {
        throw new AggregateError(
          cleanupFailures,
          'External Session daemon cleanup failed',
        );
      }
    },
  };
}
