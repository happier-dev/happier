import { isAgentStateRequestCoveredByCompletedRequests } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { readSessionQuestionHandoverV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SessionPlanOfferResponseV1 } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { sessionUnarchiveWithServerScope } from './sessionArchive';
import { t } from '@/text';
/**
 * Session operations for remote procedure calls
 */

import { apiSocket } from '../api/session/apiSocket';
import { buildSessionStopHoldV1, resolveSessionAutoResumeAdmissionV1, writeSessionExplicitStopV1ToMetadata, type SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { Platform } from 'react-native';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { publishDisplayTitleToMetadata } from '@/sync/state/displayTitlePublish';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { createRpcCallError, isRpcMethodNotAvailableError, readRpcErrorCode as readSessionRpcErrorCode } from '../runtime/rpcErrors';
import { isRpcError, readMachineRpcFailureReply } from '@happier-dev/protocol/rpcErrors';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { supportsPendingNativeAnswers } from '@/sync/engine/pending/pendingInputServerWireContract';
import { TurnIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION, PENDING_NATIVE_ANSWER_UNSUPPORTED } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { assertRpcResponseWithSuccess } from '../runtime/assertRpcResponseWithSuccess';
import { buildResumeHappySessionRpcParams, ResumeSessionInputValidationError, type ResumeHappySessionRpcParams } from '../domains/session/resume/resumeSessionPayload';
import { resolveTerminalSpawnOptions } from '../domains/settings/terminalSettings';
import { readAccountSettingsForScope } from '../domains/state/accountSettingsPersistence';
import { readSpawnSessionRpcTimeoutMsFromEnv } from '../domains/session/spawn/spawnSessionRpcTimeout';
import { storage } from '../domains/state/storage';
import type { PendingMessage } from '../domains/state/storageTypes';
import { refreshMachineAgentsAfterLaunchRefusal } from '@/agents/machineAgents/useMachineAgents';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readMachineDaemonCliVersionForServerScope } from '../domains/machines/readMachineDaemonCliVersionForServerScope';
import { nowServerMs } from '../runtime/time';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { emitSessionMetadataUpdateWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/emitSessionMetadataUpdateWithServerScope';
import { readScopedSessionForPendingAnswer } from '@/sync/domains/session/pending/publishedQuestionOccurrences';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { sessionRpcWithPreferredSessionScope } from '@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope';
import {
    sessionRpcWithServerAccountScope,
    sessionRpcWithServerScope,
} from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc';
import { prepareAccountSettingsForDaemonSpawnIfNeeded } from './accountSettingsDaemonSpawnPreparation';
import type {
    ActionExecutorContext} from '@happier-dev/protocol/actions/executor/types';
import type {
    BackendTargetRefV1} from '@happier-dev/protocol/backends/targets/backendTargetRef';
import type {
    CheckpointCodeRollbackRequest,
    CheckpointCodeRollbackResult} from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import type {
    LlmTaskRunnerChoiceV1} from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import type {
    SessionAttachMetadataIdentityPolicy} from '@happier-dev/protocol/sessions/attach/metadataIdentityPolicy';
import type {
    SessionAuthoringValueV1} from '@happier-dev/protocol/sessions/authoring/index';
import type {
    SessionInitialGoalRequestV1} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import {
    encodeSessionPermissionResponseV1,
    type SessionPermissionRespondRpcParamsV1,
    type SessionUserActionAnswerRpcParamsV1,
    SessionPermissionRespondDecisionV1Schema,
    type SessionUserActionResponseRpcParamsV1,
} from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type {
    SessionForkPoint,
    SessionForkRpcResult,
    SessionForkStrategy} from '@happier-dev/protocol/sessions/fork';
import type {
    SpawnSessionExecutionAuthorization,
    SpawnSessionResult,
} from '@happier-dev/protocol/spawnSession';
import { CheckpointCodeRollbackResultSchema } from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import { SessionForkRpcResultSchema } from '@happier-dev/protocol/sessions/fork';
import { isSessionStopConfirmed, SessionStopResultSchema, type SessionStopResult } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionMetadataMutationFailureCodeV1, type SessionMetadataMutationFailureCodeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionAuthoringValueV1Schema } from '@happier-dev/protocol/sessions/authoring/index';
import { SESSION_MANAGED_TARGET_BUSY_CODE, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { StructuredQuestionAnswersV1 } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizeSpawnSessionResult } from './_shared';
import { isSessionSpawnBrokerUnavailable, normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { isAccountSettingsScopeChangedDuringSpawnPreparationError } from '@/sync/engine/settings/accountSettingsSpawnPreparationError';
import { isSocketIoAckTimeoutError, readRpcRequestDisposition, type NativeAnswerRetentionOptions } from '@happier-dev/sync-client';
import { readRpcFailureCode } from './actions/rpcFailureCode';
import { isMachineRpcTimeoutError, MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcTimeoutError';
import { readAccountSessionControlTarget, readMachineControlTargetForSession } from './sessionMachineTarget';
import { stopSessionUsingCanonicalStrategy } from './sessionStopStrategy';
import {
    isProviderSafeDaemonSessionMethodAbsent,
    requiresProviderSafeSessionRpc,
} from './providerDaemonSessionCompatibility';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { supportsSessionForkRequestId } from '@/utils/system/versionUtils';
import { machineResolveSpawnSessionByNonceUntilSettled } from './machines';
import { captureLazyActionAccountContext, withActionAccountRequestSignal } from './actions/actionAccountContext';
import { executeAccountHomeCloudAction, executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { randomUUID } from '@/platform/randomUUID';
import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { resolveAccountProofKeys } from './actions/requesterSessionSpawnPreparation';
import { log } from '@/log';
import { ManagedMachineActionInputSchemasV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { isMachineReachable } from '@/sync/domains/machines/reachability/machineReachability';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readMachineAvailabilityReason } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { mergeAbortSignals, throwIfAborted } from '@/utils/runtime/abortSignals';
export {
    sessionScmBranchCheckout,
    sessionScmBranchCreate,
    sessionScmBranchMerge,
    sessionScmBranchOperationAbort,
    sessionScmBranchOperationContinue,
    sessionScmBranchOperationSkip,
    sessionScmConflictAcceptSide,
    sessionScmConflictMarkResolved,
    sessionScmBranchRebase,
    sessionScmBranchList,
    sessionScmChangeDiscard,
    sessionScmChangeExclude,
    sessionScmChangeInclude,
    sessionScmCommitBackout,
    sessionScmCommitCreate,
    sessionScmCommitUndoLast,
    sessionScmDiffCommit,
    sessionScmDiffFile,
    sessionScmLogList,
    sessionScmRemoteAdd,
    sessionScmRemoteFetch,
    sessionScmRemotePull,
    sessionScmRemotePublish,
    sessionScmRemoteRemove,
    sessionScmRemotePush,
    sessionScmRemoteSetUrl,
    sessionScmHostingRepositoryDescribePublishTargets,
    sessionScmHostingRepositoryPublish,
    sessionScmPullRequestOpenCompose,
    sessionScmPullRequestOpenOrReuse,
    sessionScmRepositoryInit,
    sessionScmRepositoryRemoveIndexLock,
    sessionScmStatusSnapshot,
    sessionScmStashApply,
    sessionScmStashDrop,
    sessionScmStashList,
    sessionScmStashCreate,
    sessionScmStashPop,
    sessionScmStashShow,
} from './sessionScm';

function resolveSessionPermissionTurnId(
    sessionId: string,
    requestId: string,
    explicitTurnId?: string,
    serverId?: string,
): string | undefined {
    const session = storage.getState().sessions[sessionId];
    const owningServerId = typeof session?.serverId === 'string' && session.serverId.trim().length > 0
        ? session.serverId
        : getActiveServerSnapshot().serverId;
    const loadedRequest = (serverId === undefined || areServerProfileIdentifiersEquivalent(serverId, owningServerId)
        ? session
        : undefined)?.agentState?.requests?.[requestId];
    // The live pending-request projection owns turn custody. Transcript rows can
    // survive rebinding and therefore supply an older turn for the same request.
    // A loaded turnless request is also authoritative: adding a transcript turn
    // would make the runner reject an otherwise valid legacy response.
    const candidate = loadedRequest ? loadedRequest.turnId : explicitTurnId;
    return typeof candidate === 'string' && candidate.trim().length > 0
        ? candidate.trim()
        : undefined;
}

// Mode change operation types
interface SessionModeChangeRequest {
    to: 'remote' | 'local';
}

// Bash operation types
interface SessionBashRequest {
    command: string;
    cwd?: string;
    timeout?: number;
}

interface SessionBashResponse {
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    error?: string;
}

// Read file operation types
// Session log tail operation types
interface SessionReadLogTailRequest {
    maxBytes?: number;
}

interface SessionReadLogTailResponse {
    success: boolean;
    path?: string;
    tail?: string;
    truncated?: boolean;
    bytesRead?: number;
    totalBytes?: number;
    error?: string;
}

// Ripgrep operation types
interface SessionRipgrepRequest {
    args: string[];
    cwd?: string;
}

interface SessionRipgrepResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

// Response types for spawn session
// Resume's in-process callers retain a typed launch or transport refusal without
// changing the established spawn wire envelope or exposing private error prose.
export type ResumeSessionResult = Exclude<SpawnSessionResult, { type: 'error' }>
    | (Omit<Extract<SpawnSessionResult, { type: 'error' }>, 'errorCode'> & Readonly<{
        errorCode: Extract<SpawnSessionResult, { type: 'error' }>['errorCode'] | 'plugin_disabled';
        rpcErrorCode?: string;
        failureCause?: ActionExecuteFailure['failureCause'];
        effectAttempted?: ActionExecuteFailure['effectAttempted'];
    }>);
/** Local pending-input projection, not a daemon spawn acknowledgement. */
export type PendingInputRuntimeEnsureResult = ResumeSessionResult | Readonly<{ type: 'pending' }>;

/**
 * Options for resuming an inactive session.
 */
export interface ResumeSessionOptions {
    /** The Happy session ID to resume */
    sessionId: string;
    /** The mode already observed for this Session. */
    sessionEncryptionMode?: ResumeHappySessionRpcParams['sessionEncryptionMode'];
    /** The machine ID where the session was running */
    machineId: string;
    /** The directory where the session was running */
    directory: string;
    /** Canonical manifest-qualified Agent to resume. */
    agentTarget?: import('@happier-dev/protocol/agents/executionTargetV1').AgentExecutionTargetV1;
    /** Released configured-ACP/daemon compatibility target. */
    backendTarget?: import('@happier-dev/protocol/backends/targets/backendTargetRefV2').BackendTargetRefV2Input;
    /** Optional vendor resume id (e.g. Claude/Codex session id). */
    resume?: string;
    environmentVariables?: Record<string, string>;
    connectedServices?: unknown;
    connectedServicesUpdatedAt?: number;
    transcriptStorage?: 'direct' | 'persisted';
    attachMetadataIdentityPolicy?: SessionAttachMetadataIdentityPolicy;
    /** Optional explicit server scope for resume spawn routing. */
    serverId?: string;
    /** Exact route credential lifetime; fences daemon admission and forbids ambient Account fallback. */
    accountLifetime?: ServerAccountScopeLifetime;
    /** Original Action's reviewed child port; never serialized into the spawn RPC. */
    actionContext?: ActionExecutorContext;
    /** The originating surface may stop waiting without undoing an admitted resume. */
    signal?: AbortSignal;
    /** Host-private accepted-input authority; never serialized into the spawn RPC. */
    pendingActivationAuthorization?: import('@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1').PendingActivationAuthorizationV1;
    /**
     * Optional: publish an explicit UI-selected permission mode at resume time.
     * Use only when the UI selection is newer than metadata.permissionModeUpdatedAt.
     */
    permissionMode?: PermissionMode;
    permissionModeUpdatedAt?: number;
    /** Optional explicit target-bound model selection. Omission means keep the persisted session intent. */
    modelSelection?: SessionModelSelection;
    runtimeDescriptorV1?: import('@happier-dev/protocol/sessions/metadata/runtime-descriptor').RuntimeDescriptorV1;
    /**
     * Transcript cursor to use when the resume request is caused by a just-committed
     * wake message. The daemon should catch up after this seq so that prompt is
     * consumed without replaying older turns.
     */
    initialTranscriptAfterSeq?: number;
    executionAuthorization?: SpawnSessionExecutionAuthorization;
    /** Action callers retain their admitted authority when requesting explicit Resume. */
    executionAuthority?: ActionExecutorContext['authority'];
    /** Explicit consent from private-folder recovery; never inferred by automatic wake. */
    approvedNewDirectoryCreation?: boolean;
    initialGoal?: SessionInitialGoalRequestV1;
    /**
     * Internal daemon freshness barrier. Resume callers should normally omit this and let
     * `resumeSession` capture a freshly flushed account-settings version at the RPC boundary.
     */
    accountSettingsVersionHint?: number;
    /**
     * When true, use the requested machine/directory even if the current session metadata
     * still points at a previously reachable machine. This is required for session handoff
     * cutover where the source machine target remains visible until metadata is patched.
     */
    preferRequestedMachineTarget?: boolean;
    /**
     * When true, skip the active-machine RPC path and use server-scoped machine RPC directly.
     * This is required for cross-machine handoff cutover where the target daemon may not be
     * reachable yet through the app's active machine socket route.
     */
    preferScopedMachineRpc?: boolean;
    /** Stable operation identity used by the existing daemon spawn-readiness owner. */
    spawnNonce?: string;
    /** Do not expose spawn acknowledgement as an active Session runtime. */
    waitForReady?: boolean;
}

async function runResumeSession(
    options: ResumeSessionOptions,
    presentation: 'explicit_resume' | 'ensure_pending_consumer',
): Promise<ResumeSessionResult> {
    options.signal?.throwIfAborted();
    const exactAccountLifetime = options.accountLifetime;
    const exactAccountScopeRetiredError = () => Object.assign(
        new Error('Session Account authority retired before runtime admission'),
        { code: 'session_account_scope_retired' },
    );
    const assertExactAccountCurrent = (): void => {
        if (!exactAccountLifetime) return;
        if (
            !exactAccountLifetime.isCurrent()
            || (options.serverId !== undefined
                && !areServerProfileIdentifiersEquivalent(options.serverId, exactAccountLifetime.scope.serverId))
        ) {
            throw exactAccountScopeRetiredError();
        }
    };
    assertExactAccountCurrent();
    // Pending input does not authorize restoring an archived Session. Exact Account
    // requests already avoid ambient Session state and its unarchive path below.
    if (!exactAccountLifetime && presentation === 'ensure_pending_consumer'
        && storage.getState().sessions[options.sessionId]?.archivedAt != null) {
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
            errorMessage: 'session_archived',
        };
    }
    let providerSafeRpcRequired = false;
    const canProjectResumePresentation = (): boolean => {
        if (!exactAccountLifetime) return true;
        const focusedSession = storage.getState().sessions[options.sessionId];
        return exactAccountLifetime.isCurrent()
            && areServerAccountScopesEqual(getActiveServerAccountScope(), exactAccountLifetime.scope)
            && typeof focusedSession?.serverId === 'string'
            && areServerProfileIdentifiersEquivalent(focusedSession.serverId, exactAccountLifetime.scope.serverId);
    };
    // A scoped RPC may remain valid for a background Account. Its local status
    // belongs only to the still-focused Account and matching Session Home.
    const shouldPresentAsResuming = canProjectResumePresentation() && (
        presentation === 'explicit_resume'
        || storage.getState().sessions[options.sessionId]?.active !== true
    );
    if (shouldPresentAsResuming && canProjectResumePresentation()) {
        storage.getState().markSessionResuming(options.sessionId);
    }
    try {
        assertExactAccountCurrent();
        const serverId = exactAccountLifetime?.scope.serverId
            ?? (typeof options.serverId === 'string' ? options.serverId.trim() : null);
        const session = exactAccountLifetime ? null : storage.getState().sessions[options.sessionId];
        if (session?.archivedAt != null) {
            const unarchiveResult = await sessionUnarchiveWithServerScope(options.sessionId, { serverId });
            if (!unarchiveResult.success) {
                if (shouldPresentAsResuming && canProjectResumePresentation()) {
                    storage.getState().clearSessionResuming(options.sessionId);
                }
                return {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                    errorMessage: unarchiveResult.message ?? 'Failed to unarchive session',
                    ...(unarchiveResult.code === SESSION_MANAGED_TARGET_BUSY_CODE ? { rpcErrorCode: unarchiveResult.code } : {}),
                };
            }
        }

        const {
            sessionId,
            sessionEncryptionMode: requestedSessionEncryptionMode,
            machineId: rawMachineId,
            directory: rawDirectory,
            agentTarget,
            backendTarget,
            resume,
            environmentVariables,
            connectedServices,
            connectedServicesUpdatedAt,
            transcriptStorage,
            attachMetadataIdentityPolicy,
            permissionMode,
            permissionModeUpdatedAt,
            modelSelection,
            runtimeDescriptorV1,
            accountSettingsVersionHint,
            initialTranscriptAfterSeq,
            executionAuthorization,
            approvedNewDirectoryCreation,
            initialGoal,
            preferRequestedMachineTarget,
            preferScopedMachineRpc,
            spawnNonce,
            waitForReady,
        } = options;

        const machineTarget = exactAccountLifetime ? null : readMachineControlTargetForSession(sessionId);
        const useRequestedMachineTarget = Boolean(exactAccountLifetime) || preferRequestedMachineTarget;
        const machineId = useRequestedMachineTarget ? rawMachineId.trim() : machineTarget?.machineId ?? rawMachineId.trim();
        const requestedDirectory = readWorkspacePathSpellingV1(rawDirectory);
        const directory = useRequestedMachineTarget ? requestedDirectory : machineTarget?.basePath ?? requestedDirectory;
        if (!machineId || !directory) {
            if (shouldPresentAsResuming && canProjectResumePresentation()) {
                storage.getState().clearSessionResuming(sessionId);
            }
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: 'No reachable machine target found to resume session',
            };
        }

        const storedSession = exactAccountLifetime ? null : storage.getState().sessions[sessionId];
        const storedSessionOwnerMetadata = storedSession
            ? readSessionOwnerMetadataView(storedSession)
            : null;
        providerSafeRpcRequired = requiresProviderSafeSessionRpc({
            modelSelection,
            existingSessionMetadata: storedSessionOwnerMetadata
                ? { state: 'known', metadata: storedSessionOwnerMetadata }
                : { state: 'unknown' },
        });

        const preparation = exactAccountLifetime
            ? {}
            : await prepareAccountSettingsForDaemonSpawnIfNeeded(options.accountSettingsVersionHint);
        assertExactAccountCurrent();

        const parsedConnectedServicesRaw: SessionAuthoringValueV1['connectedServices'] | undefined =
            connectedServices === undefined
                ? undefined
                : (SessionAuthoringValueV1Schema.shape.connectedServices.parse(connectedServices) as SessionAuthoringValueV1['connectedServices']);
        const parsedConnectedServices = parsedConnectedServicesRaw == null ? undefined : parsedConnectedServicesRaw;
        const state = storage.getState();
        const terminalSettings = exactAccountLifetime
            ? readAccountSettingsForScope({ scope: exactAccountLifetime.scope, focusedScope: state.settingsScope, focusedSettings: state.settings })
            : state.settings;
        const activeServerId = getActiveServerSnapshot().serverId;
        const knownSession = !exactAccountLifetime || canProjectResumePresentation()
            ? selectHomeQualifiedSession(state, sessionId, serverId || activeServerId, activeServerId)
            : null;
        const sessionEncryptionMode = knownSession?.encryptionMode === 'e2ee' ? 'e2ee'
            : requestedSessionEncryptionMode ?? knownSession?.encryptionMode;
        const terminal = resolveTerminalSpawnOptions({ settings: terminalSettings, machineId });
        const params: ResumeHappySessionRpcParams = buildResumeHappySessionRpcParams({
            sessionId,
            machineId,
            directory,
            ...(sessionEncryptionMode ? { sessionEncryptionMode } : {}),
            ...(terminal ? { terminal } : {}),
            ...(agentTarget ? { agentTarget } : {}),
            backendTarget,
            ...(resume ? { resume } : {}),
            ...(environmentVariables ? { environmentVariables } : {}),
            ...(parsedConnectedServices !== undefined ? { connectedServices: parsedConnectedServices } : {}),
            ...(parsedConnectedServices !== undefined && typeof connectedServicesUpdatedAt === 'number' && Number.isFinite(connectedServicesUpdatedAt)
                ? { connectedServicesUpdatedAt }
                : {}),
            ...(transcriptStorage ? { transcriptStorage } : {}),
            ...(attachMetadataIdentityPolicy ? { attachMetadataIdentityPolicy } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(typeof permissionModeUpdatedAt === 'number' ? { permissionModeUpdatedAt } : {}),
            ...(modelSelection ? { modelSelection } : {}),
            ...(typeof accountSettingsVersionHint === 'number' ? { accountSettingsVersionHint } : {}),
            ...(typeof initialTranscriptAfterSeq === 'number' ? { initialTranscriptAfterSeq } : {}),
            ...(executionAuthorization ? { executionAuthorization } : {}),
            ...(approvedNewDirectoryCreation !== undefined ? { approvedNewDirectoryCreation } : {}),
            ...(initialGoal ? { initialGoal } : {}),
            ...(spawnNonce ? { spawnNonce } : {}),
            ...preparation,
            ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
        });

        const retirementAbort = exactAccountLifetime ? new AbortController() : null;
        const retirementSubscription = exactAccountLifetime?.onRetire(() => retirementAbort?.abort());
        const cancellation = mergeAbortSignals([retirementAbort?.signal, options.signal]);
        let result: unknown;
        let actionFailure: ActionExecuteFailure | undefined;
        try {
            const account = await captureLazyActionAccountContext(serverId ?? getActiveServerSnapshot().serverId, cancellation.signal);
            try {
                if (exactAccountLifetime && account.accountId !== exactAccountLifetime.scope.accountId) {
                    throw new Error(`Session resume requires Account ${exactAccountLifetime.scope.accountId}`);
                }
                const execution = await executeOriginalAccountMachineAction({ account, actionId: 'session.open',
                    requestId: params.executionAuthorization?.requestId ?? params.spawnNonce ?? randomUUID(),
                    machineId, foreignTargetOnly: true, authority: options.executionAuthority,
                    input: { serverId: account.serverId, sessionId, intent: 'resume', resumeRequest: params },
                    ...(options.actionContext ? { requesterContext: options.actionContext } : {}),
                    ...(cancellation.signal ? { signal: cancellation.signal } : {}),
                });
                if (execution) {
                    if (!execution.ok) actionFailure = execution;
                    result = execution.ok ? { type: 'success', sessionId } : {
                        type: 'error', errorCode: execution.errorCode, errorMessage: execution.error,
                        errorDetail: execution.details && typeof execution.details === 'object'
                            ? normalizeSpawnSessionErrorDetail(Reflect.get(execution.details, 'errorDetail')) : undefined,
                    };
                } else {
                    const method = providerSafeRpcRequired
                        ? RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE : RPC_METHODS.SPAWN_HAPPY_SESSION;
                    result = await machineRpcWithServerScope<unknown, ResumeHappySessionRpcParams>({
                        machineId, method,
                        payload: proveMachineRpcAccountRequestV1({ machineId, method }, params, resolveAccountProofKeys(account.credentials)),
                        serverId, accountId: account.accountId,
                        timeoutMs: readSpawnSessionRpcTimeoutMsFromEnv(),
                        ...(exactAccountLifetime ? { preferScoped: true, onIssued: assertExactAccountCurrent }
                            : preferScopedMachineRpc ? { preferScoped: true } : {}),
                        ...(cancellation.signal ? { signal: cancellation.signal } : {}),
                    });
                }
            } finally { account.dispose(); }
        } finally {
            cancellation.dispose();
            retirementSubscription?.dispose();
        }
        assertExactAccountCurrent();
        let normalizedResult = normalizeSpawnSessionResult(result);
        if (
            waitForReady
            && normalizedResult.type === 'success'
            && (normalizedResult.sessionIdStatus === 'pending' || normalizedResult.sessionId !== sessionId)
        ) {
            const readinessNonce = normalizedResult.spawnNonce ?? spawnNonce;
            if (!readinessNonce) {
                normalizedResult = {
                    type: 'error',
                    errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
                    errorMessage: 'Session resume was accepted without a readiness identity',
                };
            } else {
                const readiness = await machineResolveSpawnSessionByNonceUntilSettled({
                    machineId,
                    spawnNonce: readinessNonce,
                    serverId,
                    signal: options.signal,
                });
                normalizedResult = readiness.status === 'success' && readiness.sessionId === sessionId
                    ? { type: 'success', sessionId }
                    : readiness.status === 'error'
                        ? {
                            type: 'error',
                            errorCode: readiness.errorCode,
                            errorMessage: readiness.errorMessage,
                            ...(readiness.errorDetail ? { errorDetail: readiness.errorDetail } : {}),
                        }
                        : {
                            type: 'error',
                            errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
                            errorMessage: 'Session resume was accepted but runtime readiness is still unknown',
                        };
            }
        }
        const resumedAgentTarget = params.agentTarget ?? params.backendTarget;
        if (exactAccountLifetime && resumedAgentTarget && normalizedResult.type === 'error') {
            await refreshMachineAgentsAfterLaunchRefusal({
                accountLifetime: exactAccountLifetime, machineId, target: resumedAgentTarget,
                failureCode: normalizedResult.errorDetail?.kind === 'launch_error'
                    ? normalizedResult.errorDetail.code : normalizedResult.errorCode,
                signal: options.signal,
            });
        }
        if (shouldPresentAsResuming && canProjectResumePresentation()) {
            if (normalizedResult.type === 'error') {
                storage.getState().clearSessionResuming(sessionId);
            } else {
                storage.getState().armSessionResumingFallback(sessionId);
            }
        }
        if (normalizedResult.type !== 'error') return normalizedResult;
        if (normalizedResult.errorDetail?.kind === 'launch_error' && normalizedResult.errorDetail.code === 'plugin_disabled') {
            return { ...normalizedResult, errorCode: 'plugin_disabled' };
        }
        // Lifecycle decisions consume the spawn envelope. Action callers consume the owner's refusal.
        const detail = normalizedResult.errorDetail;
        const failure = actionFailure ?? readActionFailureEnvelope(result);
        const failureCause = failure?.failureCause ?? (detail?.kind === 'launch_error' ? detail.failureCause?.actionCause : undefined);
        const detailCode = readSpawnSessionRefusalCode(detail);
        const actionErrorCode = actionFailure?.errorCode;
        const refusalCode = actionErrorCode && actionErrorCode !== 'resume_failed' ? actionErrorCode : detailCode ?? actionErrorCode;
        return { ...normalizedResult,
            ...(refusalCode && refusalCode !== normalizedResult.errorCode ? { rpcErrorCode: refusalCode } : {}),
            ...(failureCause ? { failureCause } : {}),
            ...(failure?.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }) };
    } catch (error) {
        if (shouldPresentAsResuming && canProjectResumePresentation()) {
            storage.getState().clearSessionResuming(options.sessionId);
        }
        if (isAccountSettingsScopeChangedDuringSpawnPreparationError(error)) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.ACCOUNT_SCOPE_CHANGED,
                errorMessage: 'Account changed while syncing settings. Please retry from the current account.',
            };
        }
        if (
            (providerSafeRpcRequired && isProviderSafeDaemonSessionMethodAbsent(error))
            || isRpcMethodNotAvailableError(error)
            || readSessionRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
        ) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE,
                errorMessage:
                    `Daemon RPC is not available (RPC method not available). ` +
                    `The daemon may be stopped, still starting, or not connected to the server.`,
            };
        }
        if (error instanceof ResumeSessionInputValidationError) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
                errorMessage: error.message,
            };
        }
        const rpcErrorCode = readRpcFailureCode(error);
        if (rpcErrorCode !== RPC_ERROR_CODES.OUTCOME_UNKNOWN && (isSocketIoAckTimeoutError(error) || isMachineRpcTimeoutError(error))) {
            return {
                type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
                errorMessage: 'Session startup timed out',
            };
        }
        return {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : 'Failed to resume session',
            ...(rpcErrorCode ? { rpcErrorCode } : {}),
        };
    }
}

/**
 * Resume an inactive session by spawning a new CLI process that reconnects
 * to the existing Happy session and resumes the agent.
 */
export async function resumeSession(options: ResumeSessionOptions): Promise<ResumeSessionResult> {
    return await runResumeSession({
        ...options,
        executionAuthorization: options.executionAuthority === 'present_user'
            ? options.executionAuthorization ?? {
                provenance: 'user_request',
                requestId: options.spawnNonce ?? randomUUID(),
            }
            : undefined,
    }, 'explicit_resume');
}

/**
 * Ask the daemon to prove that the durable Pending queue has a serviceable consumer.
 * The daemon may adopt an existing runner or spawn a replacement when the UI's active
 * snapshot is stale; an already-active snapshot must not be presented as a user resume.
 */
export async function ensureSessionRuntimeForPendingInput(
    options: ResumeSessionOptions,
): Promise<PendingInputRuntimeEnsureResult> {
    const activation = options.pendingActivationAuthorization;
    const target = activation?.managedWakeTargetV1;
    if (target) {
        // The admitted Pending target selects the exact public Machine projection.
        // Home owns native qualification; scoped presence owns guest reachability.
        const serverId = options.accountLifetime?.scope.serverId ?? options.serverId;
        if (!serverId || options.accountLifetime?.isCurrent() === false || activation.status !== 'waiting'
            || target.origin.kind !== 'session-input' || target.origin.session.sessionId !== options.sessionId
            || target.origin.session.homeId !== target.homeId || target.enrolledMachineId !== options.machineId
            || target.origin.pendingRequestId !== activation.requestId || target.origin.requestedAt !== activation.requestedAt) {
            return { type: 'pending' };
        }
        const account = await captureLazyActionAccountContext(serverId);
        try {
            if (account.serverIdentityId !== target.homeId
                || (options.accountLifetime && !areServerAccountScopesEqual(account.accountLifetime.scope, options.accountLifetime.scope))) return { type: 'pending' };
            if (!target.controller) {
                const port = options.actionContext?.hostReviewedChild;
                const child = port?.preparedChildren?.find(candidate => {
                    if (candidate.action !== 'machines.managed.power.set' || candidate.role !== 'managed-wake') return false;
                    const input = ManagedMachineActionInputSchemasV1['machines.managed.power.set'].safeParse(candidate.input);
                    return input.success && input.data.homeId === target.homeId && input.data.managedId === target.managedId;
                });
                if (port && child) {
                    // Enqueue/ACK and the protected pending target precede this
                    // exact already-reviewed child. Never rebuild its operand.
                    const wake = await port.invoke(child);
                    if (!wake.ok) return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
                        rpcErrorCode: wake.errorCode, errorMessage: wake.errorCode };
                }
            }
            account.assertCurrent();
            const guest = resolveServerScopedMachine(storage.getState(), account.serverId, target.enrolledMachineId);
            if (options.accountLifetime?.isCurrent() === false || !guest
                || guest.managedMachineRef?.homeId !== target.homeId || guest.managedMachineRef.managedId !== target.managedId
                || guest.managedInputRuntime?.nativeReady !== true
                || !isMachineReachable(account.accountLifetime.scope, guest)) return { type: 'pending' };
        } catch {
            // An unavailable projection leaves accepted Pending input waiting.
            // Server/controller wake and guest activation retain their owners.
            return { type: 'pending' };
        } finally { account.dispose(); }
    }
    const result = await runResumeSession(options, 'ensure_pending_consumer');
    return result.type === 'error' && isSessionSpawnBrokerUnavailable(result) ? { type: 'pending' } : result;
}

export type ForkSessionOptions = Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    parentSessionId: string;
    forkPoint: SessionForkPoint;
    strategy?: SessionForkStrategy;
    replaySummaryRunner?: LlmTaskRunnerChoiceV1;
    replayMaxSeedChars?: number;
    /**
     * Stable idempotency key for one user-visible fork attempt. Retries of the
     * SAME attempt must reuse it so the daemon coalesces them onto the in-flight
     * fork instead of committing a second provider-side fork. Callers that have
     * no attempt identity omit it and keep today's behavior.
     */
    requestId?: string;
}>;

/** A fork result, or the signed transport's typed refusal kept whole (code, cause, request id). */
export type ForkSessionResult = SessionForkRpcResult | ActionExecuteFailure;

export async function forkSession(options: ForkSessionOptions): Promise<ForkSessionResult> {
    const serverId = typeof options.serverId === 'string' ? options.serverId.trim() : null;
    const parentTarget = readMachineControlTargetForSession(options.parentSessionId);
    const explicitMachineId = typeof options.machineId === 'string' ? options.machineId.trim() : '';
    const machineId = parentTarget?.machineId ?? explicitMachineId;
    if (!machineId) {
        return {
            ok: false,
            errorCode: 'machine_not_found',
            errorMessage: 'No reachable machine target found for session fork',
        };
    }
    const state = storage.getState();
    const daemonCliVersion = readMachineDaemonCliVersionForServerScope({
        state,
        machineId,
        serverId,
        activeServerId: state.profileScope?.serverId,
    });
    const requestId = supportsSessionForkRequestId(daemonCliVersion)
        && typeof options.requestId === 'string'
        && options.requestId.trim().length > 0
        ? options.requestId
        : null;
    const storedParentSession = storage.getState().sessions[options.parentSessionId];
    const storedParentOwnerMetadata = storedParentSession
        ? readSessionOwnerMetadataView(storedParentSession)
        : null;
    const providerSafeRpcRequired = requiresProviderSafeSessionRpc({
        existingSessionMetadata: storedParentOwnerMetadata
            ? { state: 'known', metadata: storedParentOwnerMetadata }
            : { state: 'unknown' },
    });
    try {
        // The same owner decision Session resume makes: another person's Machine takes the signed
        // original-Account session.fork, which Home admits as the requester's own work; its raw fork
        // RPCs stay custodian-only. An own Machine keeps the incumbent RPC below (null).
        const account = await captureLazyActionAccountContext(serverId ?? getActiveServerSnapshot().serverId);
        const execution = await (async () => {
            try {
                return await executeOriginalAccountMachineAction({ account, actionId: 'session.fork',
                    requestId: options.requestId?.trim() || randomUUID(), machineId, foreignTargetOnly: true,
                    timeoutMs: readSpawnSessionRpcTimeoutMsFromEnv(),
                    input: { sessionId: options.parentSessionId, serverId: account.serverId, forkPoint: options.forkPoint,
                        ...(options.strategy ? { strategy: options.strategy } : {}),
                        ...(options.replaySummaryRunner ? { replaySummaryRunner: options.replaySummaryRunner } : {}),
                        ...(options.replayMaxSeedChars !== undefined ? { replayMaxSeedChars: options.replayMaxSeedChars } : {}),
                        ...(options.requestId?.trim() ? { requestId: options.requestId } : {}) } });
            } finally { account.dispose(); }
        })();
        if (execution) {
            if (!execution.ok) return execution;
            const parsed = SessionForkRpcResultSchema.safeParse(execution.result);
            return parsed.success ? parsed.data
                : { ok: false, errorCode: 'UNEXPECTED', errorMessage: 'Unsupported fork response from daemon' };
        }
        const raw = await machineRpcWithServerScope<unknown, unknown>({
            machineId,
            method: providerSafeRpcRequired
                ? RPC_METHODS.SESSION_FORK_PROVIDER_SAFE
                : RPC_METHODS.SESSION_FORK,
            authorization: { kind: 'session.write', sessionId: options.parentSessionId },
            payload: {
                v: 1,
                parentSessionId: options.parentSessionId,
                forkPoint: options.forkPoint,
                strategy: options.strategy,
                replaySummaryRunner: options.replaySummaryRunner,
                replayMaxSeedChars: options.replayMaxSeedChars,
                ...(requestId
                    ? { requestId }
                    : {}),
            },
            serverId,
            timeoutMs: readSpawnSessionRpcTimeoutMsFromEnv(),
            // Fork can create durable provider/session state. Once the request is emitted,
            // an acknowledgement timeout is outcome-unknown and must not trigger another route.
            onIssued: () => {},
        });

        const parsed = SessionForkRpcResultSchema.safeParse(raw);
        if (!parsed.success) {
            return { ok: false, errorCode: 'UNEXPECTED', errorMessage: 'Unsupported fork response from daemon' };
        }
        return parsed.data;
    } catch (error) {
        if (
            (providerSafeRpcRequired && isProviderSafeDaemonSessionMethodAbsent(error))
            || isRpcMethodNotAvailableError(error)
            || readSessionRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
        ) {
            return {
                ok: false,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
                errorMessage: 'Daemon RPC method not available',
                effectAttempted: false,
            };
        }
        // Preserve setup failures only when the transport proves this attempt
        // was not sent. An issued fork still requires lineage reconciliation.
        const notSent = readRpcRequestDisposition(error) === 'notSent';
        const setupErrorCode = notSent
            ? (isRpcError(error) ? readMachineAvailabilityReason(error.details) : undefined)
                ?? readSessionRpcErrorCode(error)
                ?? (isMachineRpcTimeoutError(error) ? MACHINE_RPC_TIMEOUT_ERROR_CODE : undefined)
            : undefined;
        return {
            ok: false,
            errorCode: setupErrorCode ?? SPAWN_SESSION_ERROR_CODES.UNEXPECTED,
            errorMessage: error instanceof Error ? error.message : 'Failed to fork session',
            ...(notSent ? { effectAttempted: false as const } : {}),
            // Home's typed refusal phase reaches the person's Technical details.
            ...(isRpcError(error) && error.failureCause ? { failureCause: error.failureCause } : {}),
        };
    }
}

function coerceCheckpointCodeRollbackResult(raw: unknown): CheckpointCodeRollbackResult | null {
    const schema = CheckpointCodeRollbackResultSchema as unknown as { safeParse?: (value: unknown) => { success: boolean; data?: CheckpointCodeRollbackResult } };
    const parsed = typeof schema?.safeParse === 'function' ? schema.safeParse(raw) : null;
    if (parsed?.success && parsed.data) return parsed.data;
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as Partial<CheckpointCodeRollbackResult>;
    if (
        (candidate.status === 'conversation_only'
            || candidate.status === 'applied'
            || candidate.status === 'conflict'
            || candidate.status === 'unavailable'
            || candidate.status === 'aborted')
        && Array.isArray(candidate.changedPaths)
        && Array.isArray(candidate.skippedPaths)
        && Array.isArray(candidate.receipts)
        && Array.isArray(candidate.diagnostics)
    ) {
        return {
            status: candidate.status,
            ...(typeof candidate.backupCheckpointRef === 'string' ? { backupCheckpointRef: candidate.backupCheckpointRef } : {}),
            ...(typeof candidate.gitStashRef === 'string' ? { gitStashRef: candidate.gitStashRef } : {}),
            changedPaths: candidate.changedPaths.filter((path): path is string => typeof path === 'string' && path.length > 0),
            skippedPaths: candidate.skippedPaths.filter((path): path is string => typeof path === 'string' && path.length > 0),
            receipts: candidate.receipts.filter((receipt): receipt is CheckpointCodeRollbackResult['receipts'][number] =>
                receipt === 'checkpoint.rollback_backup_captured'
                || receipt === 'checkpoint.rollback_applied'
                || receipt === 'checkpoint.rollback_conflict'
                || receipt === 'checkpoint.rollback_aborted',
            ),
            diagnostics: candidate.diagnostics.filter((diagnostic): diagnostic is string => typeof diagnostic === 'string' && diagnostic.length > 0),
        };
    }
    return null;
}

export async function rollbackSessionCheckpointCode(options: Readonly<{
    request: CheckpointCodeRollbackRequest;
    signal?: AbortSignal;
    serverId?: string | null;
}>): Promise<CheckpointCodeRollbackResult> {
    try {
        const raw = await sessionRpcWithServerScope<unknown, unknown>({
            sessionId: options.request.sessionId,
            serverId: options.serverId,
            method: SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK,
            payload: options.request,
            ...(options.signal ? { signal: options.signal } : {}),
        });
        const parsed = coerceCheckpointCodeRollbackResult(raw);
        if (!parsed) {
            return {
                status: 'unavailable',
                changedPaths: [],
                skippedPaths: [],
                receipts: ['checkpoint.rollback_aborted'],
                diagnostics: ['unsupported_checkpoint_code_rollback_response'],
            };
        }
        return parsed;
    } catch (error) {
        if (isRpcMethodNotAvailableError(error as any) || readSessionRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
            return {
                status: 'unavailable',
                changedPaths: [],
                skippedPaths: [],
                receipts: ['checkpoint.rollback_aborted'],
                diagnostics: ['session_checkpoint_code_rollback_unavailable'],
            };
        }
        return {
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: [],
            receipts: ['checkpoint.rollback_aborted'],
            diagnostics: [error instanceof Error ? error.message : 'failed_to_roll_back_checkpoint_code'],
        };
    }
}

function applySessionThinkingDecisionRecovery(
    sessionId: string,
    scope: ServerAccountScope | null,
    serverId: string,
): void {
    const activeScope = getActiveServerAccountScope();
    if (scope === null ? activeScope !== null : !areServerAccountScopesEqual(scope, activeScope)) return;
    if (!areServerProfileIdentifiersEquivalent(serverId, getActiveServerSnapshot().serverId)) return;
    const session = storage.getState().sessions[sessionId];
    storage.getState().clearSessionOptimisticThinking(sessionId);
    if (!session || session.thinking !== true) return;
    storage.getState().applySessions([{ ...session, thinking: false, updatedAt: nowServerMs() }], 'projection');
}

export async function sessionAbort(sessionId: string, options?: Readonly<{ serverId?: string; signal?: AbortSignal }>): Promise<unknown> {
    const recoveryScope = getActiveServerAccountScope();
    const preferredServerId = options?.serverId ?? resolvePreferredServerIdForSessionId(sessionId);
    const serverId = preferredServerId ?? getActiveServerSnapshot().serverId;
    let acknowledgement: unknown;
    try {
        acknowledgement = await sessionRpcWithPreferredSessionScope<unknown, { reason: string }>({
            sessionId,
            ...(options?.serverId !== undefined ? { serverId: options.serverId } : {}),
            method: 'abort',
            ...(options?.signal ? { signal: options.signal } : {}),
            payload: {
                reason: `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.`
            },
        });
        if (readActionFailureEnvelope(acknowledgement, { treatReturnedErrorEnvelopeAsFailure: true })) return acknowledgement;
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        const errorCode = readSessionRpcErrorCode(error);
        if (errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE || errorCode === 'unsupported_action') {
            return { ok: false, errorCode, error: error.message };
        }
        if (errorCode !== 'scoped_session_encryption_unavailable' && errorCode !== 'session_encryption_not_found') {
            throw error;
        }
        // The provider may already be detached. Keep local recovery best-effort
        // but let the Action report that the abort could not be delivered.
        acknowledgement = { ok: false, errorCode, error: error.message };
    }

    if (!options?.signal?.aborted) {
        // Best-effort recovery belongs only to the Account and Home captured before issuance.
        applySessionThinkingDecisionRecovery(sessionId, recoveryScope, serverId);
    }
    return acknowledgement;
}

/** Omits per approval variant, so `approved` keeps its discriminant instead of collapsing to `boolean | undefined`. */
export type SessionPermissionResponseParams<Omitted extends string> = SessionPermissionRespondRpcParamsV1 extends infer Params
    ? Params extends unknown ? Omit<Params, Omitted> : never : never;

type SessionAnswerDeliveryOptions = Readonly<{ serverId?: string; signal?: AbortSignal; onIssued?: () => void; retainNativeAnswer?: true }>;
type RetainedSessionAnswer = Readonly<{ ok: true; pendingAnswerLocalId: string }>;

export function readRetainedSessionAnswer(result: unknown): RetainedSessionAnswer | undefined {
    if (result && typeof result === 'object' && 'ok' in result && result.ok === true
        && 'pendingAnswerLocalId' in result && typeof result.pendingAnswerLocalId === 'string') {
        return { ok: true, pendingAnswerLocalId: result.pendingAnswerLocalId };
    }
    return undefined;
}

/** The request's card shows the accepted answer from here on; the next read of the queue replaces this row. */
function showRetainedSessionAnswer(sessionId: string, retained: RetainedSessionAnswer,
    answer: NonNullable<PendingMessage['pendingNativeAnswer']>, scope: ServerAccountScope | null, serverId: string): void {
    if (!scope || !areServerProfileIdentifiersEquivalent(scope.serverId, serverId)) return;
    const localId = retained.pendingAnswerLocalId;
    const now = nowServerMs();
    storage.getState().upsertPendingMessage(sessionId, {
        id: localId, localId, createdAt: now, updatedAt: now, source: 'server_pending', pendingOutboxScope: scope,
        pendingRequestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, pendingNativeAnswer: answer, text: '', rawRecord: null,
    });
}

export async function readHomeSupportsRetainedSessionAnswers(serverId: string, signal?: AbortSignal): Promise<boolean> {
    return supportsPendingNativeAnswers(await getServerFeaturesSnapshot({ serverId, signal }));
}

export function isRetainedSessionAnswerUnsupported(error: unknown): boolean {
    return isRpcError(error) && error.rpcErrorCode === PENDING_NATIVE_ANSWER_UNSUPPORTED
        && 'effectAttempted' in error && error.effectAttempted === false && readRpcRequestDisposition(error) === 'notSent';
}

/**
 * Respond to one Session permission request, including the composed Stop action.
 */
export async function sessionRespondToPermission(
    sessionId: string,
    params: SessionPermissionResponseParams<'answers'>,
    options?: SessionAnswerDeliveryOptions,
): Promise<RetainedSessionAnswer | undefined> {
    if (params.decision !== 'abort') return await sendSessionPermissionResponse(sessionId, params, options);
    // Stop is one composed Session action. Retain its target Account across
    // permission admission and abort instead of borrowing the next login.
    const serverId = options?.serverId ?? resolvePreferredServerIdForSessionId(sessionId)
        ?? getActiveServerSnapshot().serverId;
    const account = await captureLazyActionAccountContext(serverId, options?.signal);
    try {
        await withActionAccountRequestSignal(account, options?.signal, async (signal) => {
            account.assertCurrent();
            await sendSessionPermissionResponse(sessionId, params, { serverId, signal, onIssued: options?.onIssued });
            account.assertCurrent();
            await sessionAbort(sessionId, { serverId, signal });
        });
    } finally {
        account.dispose();
    }
}

type ScopedSessionPermissionResponseOptions = Readonly<{
    scope: ServerAccountScope;
    networkMode?: 'background-task';
    signal?: AbortSignal;
    onIssued?: () => void;
    retainNativeAnswer?: true;
}>;

/** Respond to an exact notification request without rebinding its turn to mounted UI state. */
export async function sessionRespondToPermissionWithServerAccountScope(
    sessionId: string,
    params: SessionPermissionResponseParams<'answers' | 'decision' | 'turnId'> & Readonly<{
        turnId: string;
        decision?: Exclude<SessionPermissionRespondRpcParamsV1['decision'], 'abort'>;
    }>,
    options: ScopedSessionPermissionResponseOptions,
): Promise<RetainedSessionAnswer | undefined> {
    const request = !params.approved && params.reason === undefined
        ? { ...params, reason: 'Denied from notification' }
        : params;
    return await sendSessionPermissionResponse(sessionId, request, options);
}

function assertSessionInteractionResponseApplied(result: unknown): void {
    // The receiver's established success result is void. Plain Socket.IO ACKs
    // serialize its positional undefined as null; E2EE retains undefined inside
    // the response envelope. Structured success is also accepted.
    if (result === undefined || result === null) return;
    if (result && typeof result === 'object' && 'ok' in result) {
        if (result.ok === true) return;
        if (result.ok === false && 'errorCode' in result
            && typeof result.errorCode === 'string' && result.errorCode.length > 0) {
            const error = createRpcCallError({ error: result.errorCode, errorCode: result.errorCode,
                ...('failureCause' in result ? { failureCause: result.failureCause } : {}) });
            if (result.errorCode === 'permission_request_not_found' && 'details' in result && result.details
                && typeof result.details === 'object' && 'decision' in result.details) {
                const decision = SessionPermissionRespondDecisionV1Schema.safeParse(result.details.decision);
                if (decision.success) Object.assign(error, { details: { decision: decision.data } });
            }
            throw error;
        }
    }
    const failed = readMachineRpcFailureReply(result);
    if (failed) throw failed;
    throw createRpcCallError({
        error: 'Invalid Session interaction response',
        errorCode: 'session_interaction_response_invalid',
    });
}

function qualifyNativeAnswerRetention(
    sessionId: string,
    scope: ServerAccountScope | null,
    serverId: string,
    response: SessionPermissionRespondRpcParamsV1 | undefined,
    lifetime?: ServerAccountScopeLifetime,
): NativeAnswerRetentionOptions {
    if (!scope || !areServerProfileIdentifiersEquivalent(scope.serverId, serverId)
        || !response || response.requestCreatedAt === undefined) return true;
    const session = readScopedSessionForPendingAnswer(storage.getState(), scope, sessionId, lifetime);
    const state = session?.agentState;
    const request = Object.hasOwn(state?.requests ?? {}, response.id) ? state?.requests?.[response.id] : undefined;
    if (!session || !request || request.turnId !== response.turnId || request.createdAt !== response.requestCreatedAt) return true;
    if (response.handoverLocalId !== undefined
        && readSessionQuestionHandoverV1(request.currentHandler)?.localId !== response.handoverLocalId) return true;
    if (isAgentStateRequestCoveredByCompletedRequests({
        requestId: response.id, request, completedRequests: state?.completedRequests,
    })) return true;
    return { observedAgentStateVersion: session.agentStateVersion };
}

/**
 * The offer lives in the runtime. Only a known stopped Session needs the same
 * running-required Resume request used before sending an attached Task.
 */
export async function wakeSessionForPlanOffer(sessionId: string, accountLifetime: ServerAccountScopeLifetime): Promise<ActionExecuteFailure | null> {
    const { scope } = accountLifetime;
    const session = selectHomeQualifiedSession(storage.getState(), sessionId, scope.serverId, getActiveServerSnapshot().serverId);
    if (session?.active !== false || session.archivedAt != null) return null;
    return withActionAccountRequestSignal({ accountLifetime }, undefined, async signal => {
        const { projectSessionMessageTarget, startSessionAtHomeForImmediateWork } = await import('./actions/sessionMessageDelivery');
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            const target = projectSessionMessageTarget(await readAccountSessionControlTarget(account, sessionId, signal));
            if (!target.stopped) return null;
            const started = await startSessionAtHomeForImmediateWork({ account, target, signal, renew: !target.isRecipient,
                readActive: async () => (await readAccountSessionControlTarget(account, sessionId, signal)).session.active });
            return started.ok ? null : started;
        } finally {
            account.dispose();
        }
    });
}

export async function sessionRespondPlanOffer(
    sessionId: string,
    payload: SessionPlanOfferResponseV1,
    accountLifetime: ServerAccountScopeLifetime,
): Promise<void> {
    await withActionAccountRequestSignal({ accountLifetime }, undefined, async signal => {
        const result = await sessionRpcWithServerAccountScope<unknown, SessionPlanOfferResponseV1>({
            sessionId, scope: accountLifetime.scope, signal,
            method: SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, payload,
        });
        if (result === null || result === undefined) {
            throw createRpcCallError({ error: 'session_interaction_response_invalid', errorCode: 'session_interaction_response_invalid' });
        }
        if (result && typeof result === 'object' && 'errorCode' in result && result.errorCode === 'plan_offer_stale') {
            const { status, responseId } = readRecord(readRecord(result).details);
            throw Object.assign(createRpcCallError({ error: result.errorCode, errorCode: result.errorCode }), {
                offerStatus: status, offerResponseId: responseId,
            });
        }
        assertSessionInteractionResponseApplied(result);
    });
}

async function sendSessionPermissionResponse(
    sessionId: string,
    params: SessionPermissionResponseParams<'answers'>,
    options?: SessionAnswerDeliveryOptions | ScopedSessionPermissionResponseOptions,
): Promise<RetainedSessionAnswer | undefined> {
    const exactScope = options && 'scope' in options ? options : null;
    const serverId = options && 'serverId' in options ? options.serverId : undefined;
    const activeAccount = exactScope ? null : captureActiveServerAccountScopeLifetime();
    const recoveryScope = exactScope?.scope ?? activeAccount?.scope ?? null;
    const recoveryServerId = exactScope?.scope.serverId ?? serverId
        ?? resolvePreferredServerIdForSessionId(sessionId) ?? getActiveServerSnapshot().serverId;
    const request = encodeSessionPermissionResponseV1({
        ...params,
        answeringClientCategory: readAnsweringClientCategory(),
        turnId: exactScope || params.requestCreatedAt !== undefined
            ? params.turnId : resolveSessionPermissionTurnId(sessionId, params.id, params.turnId, serverId),
    });
    const call = {
        sessionId,
        method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
        payload: request,
        ...(options?.signal ? { signal: options.signal } : {}),
        // The permission owner settles the admitted answer. Connection setup
        // stays bounded; the generic RPC cutoff cannot declare its effect failed.
        timeoutMs: null,
        ...(options?.retainNativeAnswer && TurnIdSchema.safeParse(request.turnId).success
            ? { retainNativeAnswer: qualifyNativeAnswerRetention(sessionId, recoveryScope, recoveryServerId, request, activeAccount ?? undefined) } : {}),
        ...(options?.onIssued ? { onIssued: options.onIssued } : {}),
    };
    let result: unknown;
    try {
        result = exactScope
            ? await sessionRpcWithServerAccountScope<unknown, SessionPermissionRespondRpcParamsV1>({
                ...call, scope: exactScope.scope, networkMode: exactScope.networkMode, onIssued: exactScope.onIssued,
            })
            : await sessionRpcWithPreferredSessionScope<unknown, SessionPermissionRespondRpcParamsV1>({
                ...call, ...(serverId !== undefined ? { serverId } : {}),
            });
        assertSessionInteractionResponseApplied(result);
    } catch (error) {
        if (readSessionRpcErrorCode(error) === 'permission_request_not_found'
            && activeAccount?.isCurrent() && !options?.signal?.aborted
            && areServerProfileIdentifiersEquivalent(activeAccount.scope.serverId, recoveryServerId)) {
            try {
                await getSyncSingleton().ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId: recoveryServerId, fresh: true, hydrateMessages: false,
                    signal: options?.signal, scopeCurrentness: activeAccount.isCurrent,
                });
            } catch {
                // Refresh is best effort. The handler's refusal is still the result of the answer.
            }
        }
        throw error;
    }
    const retained = readRetainedSessionAnswer(result);
    if (retained) {
        showRetainedSessionAnswer(sessionId, retained, request, recoveryScope, recoveryServerId);
        return retained;
    }
    if (params.approved) return;
    // Keep deny's existing best-effort thinking recovery on the applied Home.
    // Exact external decisions must also prove the mounted Account. A known
    // newer same-ID turn cannot inherit recovery from the admitted response.
    const currentRequest = storage.getState().sessions[sessionId]?.agentState?.requests?.[params.id];
    if (currentRequest && currentRequest.turnId !== request.turnId) return;
    applySessionThinkingDecisionRecovery(sessionId, recoveryScope, recoveryServerId);
}

/** The executing client's category, as stamped on an answer; the question card compares it to say where one was given. */
export function readAnsweringClientCategory(): SessionPermissionRespondRpcParamsV1['answeringClientCategory'] {
    // Platform evidence describes this executing client, never the Account or
    // the Session's machine. A desktop browser is still a web client.
    if (Platform.OS === 'web' && isDesktopHost()) return 'desktop';
    return Platform.OS === 'ios' || Platform.OS === 'android' || Platform.OS === 'web'
        ? Platform.OS : undefined;
}

export async function sessionAllow(
    sessionId: string,
    id: string,
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan',
    allowedTools?: string[],
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment',
    execPolicyAmendment?: { command: string[] },
    turnId?: string,
    options?: Readonly<{ serverId?: string; signal?: AbortSignal }>,
): Promise<void> {
    const request: SessionPermissionRespondRpcParamsV1 = {
        id,
        turnId,
        approved: true,
        mode,
        allowedTools,
        decision,
        execPolicyAmendment
    };
    await sessionRespondToPermission(sessionId, request, options);
}

/**
 * Allow a permission request and attach provider permission updates.
 *
 * Used when the backend exposes structured permission suggestions that can be applied in-runtime
 * (e.g. Claude Agent SDK `permission_suggestions`).
 */
export async function sessionAllowWithPermissionUpdates(
    sessionId: string,
    id: string,
    params: Readonly<{
        mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
        allowedTools?: string[];
        decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment';
        updatedPermissions: unknown;
        turnId?: string;
        serverId?: string;
        signal?: AbortSignal;
    }>,
): Promise<void> {
    const request: SessionPermissionRespondRpcParamsV1 = {
        id,
        turnId: params.turnId,
        approved: true,
        mode: params.mode,
        allowedTools: params.allowedTools,
        decision: params.decision,
        updatedPermissions: params.updatedPermissions,
    };
    await sessionRespondToPermission(sessionId, request, { serverId: params.serverId, signal: params.signal });
}

/**
 * Allow a permission request and attach structured answers (AskUserQuestion).
 *
 * AskUserQuestion is a user-action request and uses the canonical user-action RPC.
 */
export async function sessionAllowWithAnswers(
    sessionId: string,
    id: string,
    answers: StructuredQuestionAnswersV1,
    options?: Readonly<{ serverId?: string; signal?: AbortSignal }>,
): Promise<void> {
    const request: SessionPermissionRespondRpcParamsV1 = {
        id,
        approved: true,
        answers,
    };
    await sessionRespondToUserAction(sessionId, request, options);
}

/** Shared user-action response effect below canonical Action admission. */
export async function sessionRespondToUserAction(
    sessionId: string,
    params: SessionUserActionAnswerRpcParamsV1,
    options?: SessionAnswerDeliveryOptions & Readonly<{
        scope?: ServerAccountScope; networkMode?: 'background-task'; workEventLifetime?: ServerAccountScopeLifetime;
    }>,
): Promise<unknown> {
    const serverId = options?.serverId ?? (options?.scope ? undefined : resolvePreferredServerIdForSessionId(sessionId));
    if (!options?.scope) {
        const activeServerId = getActiveServerSnapshot().serverId;
        const session = selectHomeQualifiedSession(storage.getState(), sessionId, serverId ?? activeServerId, activeServerId);
        const admission = resolveSessionAutoResumeAdmissionV1({
            metadata: session?.metadata,
            archivedAt: session?.archivedAt,
            authorityAvailable: session !== null,
            machineAvailable: true,
        });
        if (admission === 'archived') {
            throw createRpcCallError({ error: 'session_archived', errorCode: 'session_archived' });
        }
    }
    const activeAccount = options?.scope || !options?.retainNativeAnswer ? null : captureActiveServerAccountScopeLifetime();
    const request = {
        sessionId,
        method: RPC_METHODS.SESSION_USER_ACTION_ANSWER,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.onIssued ? { onIssued: options.onIssued } : {}),
        ...(options?.retainNativeAnswer && !('disposition' in params && params.disposition === 'later')
            && 'turnId' in params && TurnIdSchema.safeParse(params.turnId).success
            ? { retainNativeAnswer: qualifyNativeAnswerRetention(
                sessionId, options.scope ?? activeAccount?.scope ?? null,
                options.scope?.serverId ?? serverId ?? getActiveServerSnapshot().serverId,
                'disposition' in params ? undefined : params, activeAccount ?? undefined,
            ) } : {}),
        payload: 'disposition' in params ? params
            : 'answerConsentOutcome' in params ? { ...params, answeringClientCategory: readAnsweringClientCategory() }
            : encodeSessionPermissionResponseV1({ ...params, answeringClientCategory: readAnsweringClientCategory() }),
    };
    const result = options?.scope
        ? await sessionRpcWithServerAccountScope<unknown, SessionUserActionAnswerRpcParamsV1>({
            ...request, scope: options.scope, networkMode: options.networkMode,
        })
        : await sessionRpcWithPreferredSessionScope<unknown, SessionUserActionAnswerRpcParamsV1>({
            ...request, ...(serverId !== undefined ? { serverId } : {}),
        });
    assertSessionInteractionResponseApplied(result);
    const lifetime = options?.workEventLifetime;
    if (lifetime && !('disposition' in params)) {
        const kind = params.approved ? 'answered' : 'dismissed';
        fireAndForget(import('./sessions/sessionWorkEvents').then(({ recordHelperWorkEvent }) =>
            recordHelperWorkEvent({ lifetime, kind, sessionId, requestId: params.id, requestCreatedAt: params.requestCreatedAt })), { tag: 'sessionUserAction.workEvent' });
    }
    const retained = readRetainedSessionAnswer(result);
    if (retained && !('disposition' in request.payload
        && (request.payload.disposition === 'pass_up' || request.payload.disposition === 'later'))) {
        showRetainedSessionAnswer(sessionId, retained, request.payload, options?.scope ?? getActiveServerAccountScope(),
            options?.scope?.serverId ?? serverId ?? getActiveServerSnapshot().serverId);
    }
    return result;
}

/**
 * Deny a permission request
 */
export async function sessionDeny(
    sessionId: string,
    id: string,
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan',
    allowedTools?: string[],
    decision?: 'denied' | 'abort',
    reason?: string,
    turnId?: string,
    options?: Readonly<{ serverId?: string; signal?: AbortSignal }>,
): Promise<void> {
    const request: SessionPermissionRespondRpcParamsV1 = {
        id,
        turnId,
        approved: false,
        mode,
        allowedTools,
        decision,
        reason,
    };
    // Legacy callers compose their own abort after deny; preserve that API
    // while sharing the single response transport and recovery owner.
    await sendSessionPermissionResponse(sessionId, request, options);
}

/**
 * Request mode change for a session
 */
export async function sessionSwitch(
    sessionId: string,
    to: 'remote' | 'local',
    options?: Readonly<{
        serverId?: string | null;
        accountLifetime?: ServerAccountScopeLifetime;
        signal?: AbortSignal;
        onIssued?: () => void;
    }>,
): Promise<boolean> {
    const request: SessionModeChangeRequest = { to };
    if (options?.accountLifetime) {
        const lifetime = options.accountLifetime;
        const assertCurrent = (): void => {
            if (
                !lifetime.isCurrent()
                || (options.serverId !== undefined
                    && options.serverId !== null
                    && !areServerProfileIdentifiersEquivalent(options.serverId, lifetime.scope.serverId))
            ) {
                throw Object.assign(
                    new Error('Session Account authority retired before control switch'),
                    { code: 'session_account_scope_retired' },
                );
            }
        };
        assertCurrent();
        const retired = new AbortController();
        const retirement = lifetime.onRetire(() => retired.abort());
        const cancellation = mergeAbortSignals([options.signal, retired.signal]);
        try {
            const response = await sessionRpcWithServerAccountScope<boolean, SessionModeChangeRequest>({
                sessionId,
                scope: lifetime.scope,
                method: 'switch',
                payload: request,
                onIssued: () => {
                    assertCurrent();
                    options.onIssued?.();
                },
                signal: cancellation.signal,
            });
            assertCurrent();
            return response;
        } finally {
            cancellation.dispose();
            retirement.dispose();
        }
    }
    const response = await sessionRpcWithPreferredSessionScope<boolean, SessionModeChangeRequest>({
        sessionId,
        ...(options?.serverId ? { serverId: options.serverId } : {}),
        method: 'switch',
        payload: request,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.onIssued ? { onIssued: options.onIssued } : {}),
    });
    return response;
}

/**
 * Push provider meta updates to the CLI session without sending a user message.
 *
 * Deprecated: provider meta updates should be driven by account settings sync instead of ad-hoc session RPCs.
 */

/**
 * Execute a bash command in the session
 */
export async function sessionBash(sessionId: string, request: SessionBashRequest, options?: Readonly<{ signal?: AbortSignal }>): Promise<SessionBashResponse> {
    try {
        const response = await sessionRpcWithPreferredSessionScope<SessionBashResponse, SessionBashRequest>({
            sessionId,
            method: 'bash',
            payload: request,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        return response;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Read the tail of a session log file from the running CLI session process.
 */
export async function sessionReadLogTail(
    sessionId: string,
    options?: SessionReadLogTailRequest & Readonly<{ signal?: AbortSignal }>,
): Promise<SessionReadLogTailResponse> {
    try {
        const request: SessionReadLogTailRequest = {};
        if (typeof options?.maxBytes === 'number' && Number.isFinite(options.maxBytes)) {
            request.maxBytes = options.maxBytes;
        }
        const response = await sessionRpcWithPreferredSessionScope<SessionReadLogTailResponse, SessionReadLogTailRequest>({
            sessionId,
            method: RPC_METHODS.SESSION_LOG_TAIL,
            payload: request,
            ...(options?.signal ? { signal: options.signal } : {}),
        });
        return assertRpcResponseWithSuccess<SessionReadLogTailResponse>(response);
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
}

export type SessionStopResponse = SessionStopResult & Readonly<{
    ok?: false;
    errorCode?: string;
    success: boolean;
    message?: string;
    code?: import('./sessionStopContract').SessionStopResponseCode;
    recovery?: import('./sessionStopContract').SessionStopRecovery;
}>;

/**
 * Stop a session.
 *
 * Primary behavior: stop through the supervising daemon when the hosting machine is reachable.
 * Compatibility fallback: ask the runner to terminate via session RPC.
 * If neither lifecycle owner is reachable, report unavailable control without changing reachability.
 */
export async function sessionStop(sessionId: string, stopIntent: SessionStopIntent): Promise<SessionStopResponse> {
    return await sessionStopWithServerScope(sessionId, {
        serverId: resolvePreferredServerIdForSessionId(sessionId),
        stopIntent,
    });
}

export async function sessionStopWithServerScope(
    sessionId: string,
    opts: Omit<Parameters<typeof stopSessionUsingCanonicalStrategy>[0], 'sessionId' | 'recordStopHold' | 'stopAtHome'> & Readonly<{
        actionContext?: ActionExecutorContext;
        account?: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    }>,
): Promise<SessionStopResponse> {
    let accountContext: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    let stopResult: Awaited<ReturnType<typeof stopSessionUsingCanonicalStrategy>>;
    let holdFailure: SessionMetadataMutationFailureCodeV1 | undefined;
    try {
        const requestId = opts.actionContext?.actionRequestId ?? randomUUID();
        const hold = buildSessionStopHoldV1({ rawSession: { id: sessionId }, actionContext: opts.actionContext,
            stopIntent: opts.stopIntent, requestId, requestedAtMs: nowServerMs() });
        if (hold.kind === 'refused') throw new Error('Explicit Stop caller unavailable');
        let serverId = opts.scope?.serverId ?? opts.serverId ?? null;
        if (opts.stopIntent === 'explicit_stop' && !opts.scope) {
            serverId ??= resolvePreferredServerIdForSessionId(sessionId) ?? getActiveServerSnapshot().serverId;
            accountContext = await captureLazyActionAccountContext(serverId, opts.signal);
        }
        const scope = opts.scope ?? accountContext?.accountLifetime.scope;
        const isCurrent = opts.isCurrent ?? accountContext?.accountLifetime.isCurrent;
        const accountLifetime = scope ? { scope, isCurrent: isCurrent ?? (() => true) } : undefined;
        stopResult = await stopSessionUsingCanonicalStrategy({
            ...opts, sessionId, serverId,
            ...(scope ? { scope } : {}), ...(isCurrent ? { isCurrent } : {}),
            stopAtHome: async session => {
                if (!scope) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
                const account = opts.account ?? accountContext ?? (accountContext = await captureLazyActionAccountContext(
                    scope.serverId, opts.signal, undefined, scope,
                ));
                const input = opts.stopIntent === 'explicit_stop' ? { sessionId } : { sessionId, stopIntent: opts.stopIntent };
                return await executeAccountHomeCloudAction({
                    account, actionId: SESSION_STOP_ACTION_ID_V1, input,
                    sessionEncryptionMode: session.encryptionMode, requestId, context: opts.actionContext, signal: opts.signal,
                });
            },
            ...(hold.kind === 'hold' && accountLifetime ? { recordStopHold: async () => {
                // The scoped metadata owner writes the hold. Physical Stop can still proceed if its write fails.
                await getSyncSingleton().patchSessionMetadataWithRetry(sessionId,
                    metadata => writeSessionExplicitStopV1ToMetadata(metadata, hold.stop), {
                        serverId, accountLifetime,
                        shouldContinue: () => !opts.signal?.aborted && accountLifetime.isCurrent(),
                    }).catch(error => {
                        holdFailure = readSessionMetadataMutationFailureCodeV1(error);
                        log.log(`[SESSION STOP] Stop hold not recorded (${holdFailure})`);
                    });
            } } : {}),
        });
    } catch (error) {
        return { sessionId, stopped: false, success: false, code: 'session_stop_control_unavailable',
            ...(holdFailure ? { holdRecorded: false, holdFailure } : {}),
            message: error instanceof Error ? error.message : 'Session Stop control unavailable' };
    } finally {
        accountContext?.dispose();
    }
    if ('homeAction' in stopResult) {
        const { homeAction } = stopResult;
        if (!homeAction.ok) return { ...homeAction, sessionId, stopped: false, success: false };
        const receipt = SessionStopResultSchema.safeParse(homeAction.result);
        if (!receipt.success || receipt.data.sessionId !== sessionId) {
            return { ok: false, errorCode: 'outcome_unknown', sessionId, stopped: false, success: false };
        }
        return { ...receipt.data, success: isSessionStopConfirmed(receipt.data) };
    }
    if (!stopResult.success && stopResult.reason === 'refused') {
        return { ...stopResult.refusal, sessionId, stopped: false, success: false,
            ...(holdFailure ? { holdRecorded: false, holdFailure } : {}),
            message: t('newSession.cloudWhere.vendorControl') };
    }
    let confirmation: SessionStopResult = stopResult.success
        ? stopResult.stopOutcome
            ? { sessionId, stopped: false, stopOutcome: stopResult.stopOutcome }
            : { sessionId, stopped: true }
        : { sessionId, stopped: false,
            ...(stopResult.reason === 'failed' ? {
                ...(stopResult.failureCause ? { failureCause: stopResult.failureCause } : {}),
                ...(stopResult.effectAttempted !== undefined ? { effectAttempted: stopResult.effectAttempted } : {}),
                ...(stopResult.processFailure ? { processFailure: stopResult.processFailure } : {}),
            } : {}) };
    if (holdFailure) confirmation = { ...confirmation, holdRecorded: false, holdFailure };
    // The hold message only speaks for a Stop that succeeded; any other Stop result keeps its own typed cause.
    if (holdFailure && stopResult.success) {
        return { ...confirmation, success: false, code: holdFailure, message: t('sessionInfo.stopSessionHoldFailed') };
    }
    if (stopResult.success) {
        return { ...confirmation, success: true };
    }

    if (stopResult.reason === 'requested') {
        return {
            ...confirmation,
            success: false,
            message: stopResult.message,
            code: 'session_stop_requested',
            recovery: stopResult.recovery,
        };
    }

    if (stopResult.reason === 'not_found') {
        return { ...confirmation, success: false, message: stopResult.message, code: 'session_stop_not_found' };
    }

    if (stopResult.reason === 'control_unavailable') {
        return {
            ...confirmation,
            success: false,
            message: stopResult.message,
            code: 'session_stop_control_unavailable',
            recovery: stopResult.recovery,
        };
    }

    return { ...confirmation, success: false, message: stopResult.message, code: 'session_stop_failed',
        ...(stopResult.errorCode ? { ok: false, errorCode: stopResult.errorCode } as const : {}) };
}

export { sessionArchiveWithServerScope, sessionUnarchiveWithServerScope, type SessionArchiveResponse } from './sessionArchive';

// Session rename types
interface SessionRenameRequest {
    title: string;
}

interface SessionRenameResponse {
    success: boolean;
    message?: string;
}

/**
 * Rename a session by updating its metadata summary
 * This updates the session title displayed in the UI
 */
export async function sessionRename(
    sessionId: string,
    title: string,
    options?: Readonly<{ serverId?: string | null }>,
): Promise<SessionRenameResponse> {
    try {
        const sid = String(sessionId ?? '').trim();
        const normalizedTitle = String(title ?? '').trim();
        if (!sid || !normalizedTitle) {
            return { success: false, message: 'invalid_parameters' };
        }

        const sync = getSyncSingleton();
        await publishDisplayTitleToMetadata({
            sessionId: sid,
            title: normalizedTitle,
            updateSessionMetadataWithRetry: async (targetSessionId, updater) => {
                await sync.patchSessionMetadataWithRetry(
                    targetSessionId,
                    updater,
                    {
                        serverId: options?.serverId ?? null,
                        mutationIntent: 'rename_session',
                    },
                );
            },
        });

        return { success: true };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

// Export types for external use
export type {
    SessionBashRequest,
    SessionBashResponse,
    SessionRipgrepResponse,
    SessionRenameResponse,
};
