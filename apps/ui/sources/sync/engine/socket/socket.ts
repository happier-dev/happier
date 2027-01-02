import { sessionRuntimeScheduledWakesEqual } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { resolveLastViewedSessionSeq } from '@/sync/domains/session/readCursor/resolveLastViewedSessionSeq';
import { notifyLocalServicePublicPreviewChange } from '@/sync/domains/local/services/publicPreview/changes';
import { type SessionMessageObservationFactsV1} from '@happier-dev/protocol/sessions';
import { type SessionMessagePageRowV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { clearStoppedRuntimePresence, didSessionRuntimeObservationRecover, readSessionFullPublicationUpdatedAt, sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';
import { resolveSessionViewerProjectionUpdate } from '@/sync/domains/session/readState/sessionViewer';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveRunnerMachineContentKeyTrustV1 } from '@/sync/domains/machines/runnerMachineContentKeyTrust';
import { readMachineInventoryRowReadiness, readObservedMachineDaemonStateVersion } from '@/sync/domains/machines/resolveServerScopedMachines';
import { homeAccountCredentialScope, isTokenOnlyAuthCredentials, readAccountE2eeCustody } from '@/auth/storage/tokenStorage';
import { admitMachineRowPlainMode } from '@happier-dev/sync-client';
import {
    isSessionAccessOwner,
    normalizeSessionAccessProjection,
} from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { ApiEphemeralActivityUpdate, ApiUpdateContainer } from '@/sync/api/types/apiTypes';
import type { Encryption } from '@/sync/encryption/encryption';
import type { SessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { areMachineEncryptionContextInputsEqual, readMachineEncryptionContextInput } from '@/sync/encryption/machineEncryption';
import { isDataKeyOpeningCancelled } from '@/sync/encryption/dataKeyOpenings';
import { AccessibleMachineAccessStoredReadV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineKeyBasisStoredReadV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { parseToken } from '@/utils/auth/parseToken';
import {
    createRawMessageNormalizationSequenceState,
    type NormalizedMessage,
    type RawMessageNormalizationSequenceState,
} from "@happier-dev/session-core/raw";
import type { EphemeralUpdate } from '@happier-dev/protocol/updates';
import type { ActionOperationRevisionEphemeralV1 } from '@happier-dev/protocol/actions/operations/v1';
import {
    isPlainMachineDataKeyMarker,
    resolvePublishedMachineDataEncryptionKeyV1,
} from '@happier-dev/protocol/machines/machineStoredContent';
import { normalizeActionOperationEphemeralIngress } from '@/sync/domains/actionOperations/actionOperationEphemeralIngress';
import type { PendingMessage, Session } from '@/sync/domains/state/storageTypes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { buildPendingChangedSessionPatch, readPendingChangedRecipient } from './pendingChangedSessionPatch';
import { buildCacheOnlyDurableMessageProjectionPatch, shouldRefreshViewerAfterNewMessage } from './durableMessageProjection';
import {
    getSessionSurfaceVisibilitySnapshot,
    getRouteAnchorSessionAddress,
    isSessionListRowVisible,
    isSessionSurfaceVisible,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import type { DeferredTranscriptMarker } from '@/sync/domains/session/realtime/deferredTranscriptState';
import { computeNextSessionSeqFromUpdate } from '@/sync/domains/session/sequence/realtimeSessionSeq';
import {
    applySessionListRenderablePatch,
    deriveSessionListRenderableHasUnreadMessagesFromMetadataPatch,
    summarizeSessionListReadableActivityFromMessageRecords,
    type SessionListRenderableSession,
} from '@/sync/domains/session/listing/sessionListRenderable';
import { storedSessionMessageAttentionImpactOrNull } from "@happier-dev/session-core/messages";
import type { MachineActivityUpdate } from '@/sync/domains/machines/machineActivity';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineWorkSummaryChanged } from '@/sync/store/domains/machines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateHostedVoiceBalance } from '@/sync/domains/voice/hostedVoiceBalanceResource';
import {
    normalizeSessionAddress,
    sessionAddressKey,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';
import { classifySessionTupleApplyCurrentness, reconcileSessionRequestProjection, reconcileSessionTupleProjection, shouldPreserveSessionRequestProjection } from '@/sync/domains/session/sessionTupleApplyCurrentness';
import { reconcileSessionLifecycleProjection } from '@/sync/domains/session/sessionLifecycleProjection';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { notifyExecutionRunActivityFromUpdate } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { notifyScmDiffSummaryResultActivity } from '@/sync/ops/scmDiffSummary/resultActivity';
import { notifyTeamCredentialUsageChanged } from '@/sync/engine/teams/teamCredentialUsageChanges';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import type { SessionListLatestMessageUpdateConsumer } from '@/sync/runtime/sessionListLatestMessage';
import { resolveSessionLiveConsumption } from '@/sync/runtime/sessionLiveConsumption';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { ingestWorkspaceMutationMessages } from '@/scm/refresh/workspaceMutationIngestionRuntime';
import { deliverHiddenSessionScmMutationSignal } from '@/sync/engine/sessions/hiddenSessionScmMutationSignal';
import { voiceHooks } from '@/voice/context/voiceHooks';
import { reportNewAgentRequestsFromSessionTransition } from '@/voice/context/reportNewAgentRequestsFromSessionTransition';
import { deriveNewAgentRequests } from '@/sync/domains/permissions/deriveNewAgentRequests';
import { notifyActivityAgentRequest, notifyActivityReady, notifyActivitySessionUpdate } from '@/activity/notifications/runtime/activityLocalNotificationBus';
import { compareSessionMetadataRevisions } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { SESSION_LIST_DOCUMENT_ADMISSION, observeSessionListDocumentVersions } from '@/sync/domains/session/sessionDocumentAdmission';
import { presentSessionPersonalEvent } from '@/activity/notifications/presentSessionPersonalEvent';
import { didControlReturnToMobile } from '@/sync/domains/session/control/controlledByUserTransitions';
import { writeSyncDebugLog } from '@/sync/runtime/syncDebugLogging';
import {
    resolveSessionRuntimePresenceFields,
} from '@/sync/domains/session/attention/runtimePresentation';
import {
    createSessionApplyCoalescer,
    type SessionApplyCoalescerSession,
} from '@/sync/engine/sessions/sessionApplyCoalescer';
import { createSessionListRenderableProjectionPatchCoalescer } from '@/sync/engine/sessions/sessionListRenderableProjectionPatchCoalescer';
import type { SessionListRowPatchOperation } from '@/sync/store/domains/sessions';
import { createSessionMessageApplyCoalescer, type SessionMessageApplyCallbacks } from '@/sync/engine/sessions/sessionMessageApplyCoalescer';
import { socketApplyFrame } from '@/sync/engine/sessions/socketApplyFrame';
import {
    setReceivedSessionMessageApplier,
    settleReceivedSessionMessages,
    trackSessionMessageMaterialization,
} from '@/sync/engine/sessions/sessionMessageMaterializationBarrier';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    isUiSessionEncryptionModeAllowed,
    resolveUiClientEncryptionRequirement,
} from '@/sync/domains/settings/clientEncryptionRequirement';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import {
    buildUpdatedSessionProjectionFromSocketUpdate,
    buildNewSessionFromSocketUpdate,
    buildUpdatedSessionListRenderablePatchFromSocketUpdate,
    buildUpdatedSessionFromSocketUpdate,
    handleDeleteSessionSocketUpdate,
    handleMessageUpdatedSocketUpdate,
    handleNewMessageSocketUpdate,
} from '@/sync/engine/sessions/syncSessions';
import { readExternalSessionStorageState } from '@/sync/engine/sessions/sessionHttpCompat';
import type { SessionReceivedMessages } from "@happier-dev/session-core/transcript";
import {
    buildSessionRuntimeActivityProjectionPatch,
    hasSessionRuntimeActivityProjectionFields,
    type SessionRuntimeActivityResyncHandler,
} from '@/sync/engine/sessions/sessionRuntimeActivityProjection';
import { handleTranscriptStreamSegmentEphemeralUpdate } from '@/sync/engine/sessions/handleTranscriptStreamSegmentEphemeralUpdate';
import { socketTranscriptStreamSegmentAssembler } from './socketTranscriptStreamSegmentAssembler';
import {
    createTranscriptStreamSegmentSocketQueueController,
    type TranscriptStreamSegmentSocketQueueEntry,
} from './transcriptStreamSegmentSocketQueue';
import {
    buildUpdatedMachineFromSocketUpdate,
} from '@/sync/engine/machines/syncMachines';
import { handleUpdateAccountSocketUpdate } from '@/sync/engine/account/syncAccount';
import {
    handleDeleteArtifactSocketUpdate,
    handleNewArtifactSocketUpdate,
    handleUpdateArtifactSocketUpdate,
    type ArtifactDataKeyCache,
} from '@/sync/engine/artifacts/syncArtifacts';
import {
    handleNewFeedPostUpdate,
    handleRelationshipUpdatedSocketUpdate,
} from '@/sync/engine/social/syncFeed';
import {
    dispatchKvBatchUpdate,
    recordPushedSelfContainedAccountSettingsCursor,
} from './kvUpdateDispatcher';
import { applyAutomationSocketUpdate } from '@/sync/engine/automations/automationSocketApply';
import type { AutomationRefreshOptions } from '@/sync/engine/automations/syncAutomations';
import { normalizeRelationshipUpdatedUpdateBody } from '@/sync/engine/social/relationshipUpdate';
import { notifySessionPublicLinkInvalidated } from '@/sync/domains/social/sessionPublicLinkInvalidation';
import { parseEphemeralUpdate, parseUpdateContainer } from './socketParse';
import { publishSessionMessageReplyInvalidation } from '@/sync/runtime/sessionMessageReplyInvalidation';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { applyUsageSocketUpdate } from './usageUpdates';
import type { ExternalSessionTranscriptUpdatedEphemeralUpdate } from './socketParse';
import { FeedBodySchema } from '@/sync/domains/social/feedTypes';
export { parseEphemeralUpdate, parseUpdateContainer } from './socketParse';

type ApplySessions = (sessions: Array<Omit<Session, 'presence'> & { presence?: 'online' | number }>) => void;

function normalizeNonnegativeInt(value: unknown, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(0, Math.trunc(value));
}

type DurableMessageProjectionPatchPayload = Readonly<{
    updateData: ApiUpdateContainer;
    rawMessage: SessionMessageObservationFactsV1 | SessionMessagePageRowV1 | undefined;
    messageSeq: number | null;
}>;

type CacheOnlySessionUpdateProjectionPatchPayload = Readonly<{
    updateCreatedAt: number | undefined;
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>;
    updateSeq: number;
    requestMetadataLayoutVersion: number | undefined;
}>;

type SessionStateUpdate = Extract<ApiUpdateContainer['body'], { t: 'update-session' }>;

function readNewAgentRequests(
    body: SessionStateUpdate,
    previous: Pick<Session, 'agentStateVersion' | 'metadataLayoutVersion'> | undefined,
) {
    const requests = body.newAgentRequests;
    if (!requests?.length || !body.agentState) return undefined;
    if (!previous) return requests;
    const incoming = {
        agentStateVersion: body.agentState.version,
        metadataLayoutVersion: body.metadataLayoutVersion,
    };
    if (!classifySessionTupleApplyCurrentness(previous, incoming).agentStateCurrent) return undefined;
    return incoming.agentStateVersion !== previous.agentStateVersion
        || (incoming.metadataLayoutVersion ?? 0) > (previous.metadataLayoutVersion ?? 0)
        ? requests
        : undefined;
}

type AgentRequestNotice = Omit<Parameters<typeof notifyActivityAgentRequest>[0], 'address'>;

function describeAgentRequests(
    requests: NonNullable<SessionStateUpdate['newAgentRequests']>,
    createdAtById: SessionStateUpdate['newAgentRequestCreatedAtById'],
    openedState?: Session['agentState'],
): AgentRequestNotice[] {
    return requests.map(({ requestId, sourceTurnId, requestKind }) => {
        const request = openedState?.requests?.[requestId];
        const sameTurn = request?.turnId === sourceTurnId;
        const committedTime = createdAtById && Object.hasOwn(createdAtById, requestId) ? createdAtById[requestId] : undefined;
        const requestCreatedAt = committedTime ?? (sameTurn ? request?.createdAt ?? undefined : undefined);
        return {
            requestId, turnId: sourceTurnId, requestKind,
            ...(requestCreatedAt !== undefined ? { requestCreatedAt } : {}),
            ...(sameTurn && (requestCreatedAt === undefined || request.createdAt === requestCreatedAt)
                ? { toolName: request.tool, toolArgs: request.arguments, questionV1: request.questionV1 } : {}),
        };
    });
}

function announceAgentRequests(address: SessionAddress | null, requests: readonly AgentRequestNotice[]): void {
    if (!address) return;
    for (const request of requests) notifyActivityAgentRequest({ address, ...request });
}

export type SocketSessionHydrationReason =
    | 'socket-update-missing-session'
    | 'socket-update-unpatchable'
    | 'socket-new-session-reconcile'
    | 'socket-update-turn-projection'
    | 'socket-update-owner-metadata'
    | 'socket-update-attention-unknown'
    | 'socket-update-runtime-activity-conflict'
    | 'socket-update-responsibility-invalid'
    | 'share-visibility-change';

type ActivityRenderablePatch = Readonly<{
    active: boolean;
    activeAt: number;
    thinking: boolean;
    thinkingAt: number;
    presence: 'online' | number | undefined;
    updatedAt: number;
}>;

type ActivityRenderableProjectionPatchPayload = Readonly<{
    patch: ActivityRenderablePatch;
}>;

let socketSessionApplyHandlers: { applySessions: ApplySessions } | null = null;
const socketSessionApplyTuning = loadSyncTuning();

function resolveSocketProjectionServerId(sourceServerId?: string | null): string | null {
    const declaredServerId = String(sourceServerId ?? '').trim();
    if (declaredServerId) return declaredServerId;
    return String(getActiveServerSnapshot().serverId ?? '').trim() || null;
}

function resolveSocketProjectionAddress(
    sessionId: string,
    sourceServerId?: string | null,
): SessionAddress | null {
    return normalizeSessionAddress(resolveSocketProjectionServerId(sourceServerId), sessionId);
}

function readSessionListRenderable(address: SessionAddress): SessionListRenderableSession | undefined {
    return storage.getState().sessionListRowsByServerId[address.serverId]?.[address.sessionId];
}

function applySessionListRenderablePatches(
    patches: ReadonlyArray<Readonly<{
        address: SessionAddress;
        patch: SessionListRowPatchOperation;
    }>>,
): void {
    const patchesByServerId = new Map<string, Array<{
        sessionId: string;
        patch: SessionListRowPatchOperation;
    }>>();
    for (const { address, patch } of patches) {
        const serverPatches = patchesByServerId.get(address.serverId) ?? [];
        serverPatches.push({ sessionId: address.sessionId, patch });
        patchesByServerId.set(address.serverId, serverPatches);
    }
    for (const [serverId, serverPatches] of patchesByServerId) {
        storage.getState().applyServerScopedSessionListRowPatches(serverId, serverPatches);
    }
}

const socketSessionApplyCoalescer = createSessionApplyCoalescer({
    getConfig: () => ({
        enabled: socketSessionApplyTuning.sessionSocketApplyCoalescingEnabled,
        windowMs: socketSessionApplyTuning.sessionSocketApplyCoalescingWindowMs,
        maxBatchSize: socketSessionApplyTuning.sessionSocketApplyCoalescingMaxBatchSize,
    }),
    applyBatch: (sessions) => {
        socketSessionApplyHandlers?.applySessions(sessions);
    },
});

const durableMessageProjectionPatchCoalescer = createSessionListRenderableProjectionPatchCoalescer<DurableMessageProjectionPatchPayload>({
    getConfig: () => ({
        enabled: socketSessionApplyTuning.sessionSocketApplyCoalescingEnabled,
        windowMs: socketSessionApplyTuning.activityUpdateDebounceMs,
        maxBatchSize: socketSessionApplyTuning.sessionSocketApplyCoalescingMaxBatchSize,
    }),
    buildPatch: ({ renderable, payload }) => buildCacheOnlyDurableMessageProjectionPatch({
        renderable,
        updateData: payload.updateData,
        rawMessage: payload.rawMessage,
        messageSeq: payload.messageSeq,
    }),
    applyPatches: applySessionListRenderablePatches,
});

const cacheOnlySessionUpdateSeqByAddress = new Map<string, number>();

const cacheOnlySessionUpdateProjectionPatchCoalescer = createSessionListRenderableProjectionPatchCoalescer<CacheOnlySessionUpdateProjectionPatchPayload>({
    getConfig: () => ({
        enabled: socketSessionApplyTuning.sessionSocketApplyCoalescingEnabled,
        windowMs: socketSessionApplyTuning.activityUpdateDebounceMs,
        maxBatchSize: socketSessionApplyTuning.sessionSocketApplyCoalescingMaxBatchSize,
    }),
    buildPatch: ({ address, renderable, payload }) => {
        const key = sessionAddressKey(address);
        const previousSeq = cacheOnlySessionUpdateSeqByAddress.get(key) ?? 0;
        const patchUpdatedAt = finiteNumber(payload.updateCreatedAt);
        const currentUpdatedAt = finiteNumber(renderable.updatedAt) ?? 0;
        const patchSeq = finiteNumber(payload.patch.seq);
        const acceptsUnversionedFields = patchUpdatedAt === null
            || patchUpdatedAt > currentUpdatedAt
            || (patchUpdatedAt === currentUpdatedAt && (
                payload.updateSeq > previousSeq
                || (patchSeq !== null && patchSeq > renderable.seq)
            ));
        cacheOnlySessionUpdateSeqByAddress.set(key, Math.max(previousSeq, Math.trunc(payload.updateSeq)));
        let patch = payload.patch;
        if (!acceptsUnversionedFields) {
            patch = applySessionListRenderablePatch(renderable, patch, {
                preserveUnversionedFields: true,
                readableActivity: readCacheOnlyRenderablePatchReadableActivity(renderable.id),
            });
        }
        if (payload.patch.agentStateVersion === undefined) return patch;
        // Keep the producer's layout through coalescing: legacy frames omit it,
        // and must not inherit a newer recipient layout from the cached row.
        const requestProjection = reconcileSessionRequestProjection(renderable, {
            ...renderable, ...payload.patch, metadataLayoutVersion: payload.requestMetadataLayoutVersion,
        });
        return { ...patch,
            agentStateVersion: requestProjection.agentStateVersion,
            hasPendingPermissionRequests: requestProjection.hasPendingPermissionRequests,
            hasPendingUserActionRequests: requestProjection.hasPendingUserActionRequests,
            pendingRequestObservedAt: requestProjection.pendingRequestObservedAt,
        };
    },
    applyPatches: applySessionListRenderablePatches,
});

const activityRenderableProjectionPatchCoalescer = createSessionListRenderableProjectionPatchCoalescer<ActivityRenderableProjectionPatchPayload>({
    getConfig: () => ({
        enabled: socketSessionApplyTuning.sessionSocketApplyCoalescingEnabled,
        windowMs: socketSessionApplyTuning.sessionSocketApplyCoalescingWindowMs,
        maxBatchSize: socketSessionApplyTuning.sessionSocketApplyCoalescingMaxBatchSize,
    }),
    buildPatch: ({ payload }) => payload.patch,
    applyPatches: applySessionListRenderablePatches,
});

function getSocketMessageApplyConfig() {
    const settings = storage.getState().settings;
    return {
        enabled: settings.transcriptStreamingCoalesceEnabled === true,
        windowMs: normalizeNonnegativeInt(
            settings.transcriptStreamingCoalesceWindowMs,
            settingsDefaults.transcriptStreamingCoalesceWindowMs,
        ),
        maxBatchSize: normalizeNonnegativeInt(
            settings.transcriptStreamingCoalesceMaxBatchSize,
            settingsDefaults.transcriptStreamingCoalesceMaxBatchSize,
        ),
    };
}

function setSocketSessionApplyHandler(applySessions: ApplySessions): void {
    socketSessionApplyHandlers = { applySessions };
}

function normalizeSocketSession(session: SessionApplyCoalescerSession): Session {
    return { ...session };
}

function getSocketSessionApplyBase(sessionId: string): Session | undefined {
    const queued = socketSessionApplyCoalescer.getQueuedSession(sessionId);
    if (queued) return normalizeSocketSession(queued);
    return storage.getState().sessions[sessionId];
}

function enqueueSocketSessionApplyGuarded(
    applySessions: ApplySessions,
    sessions: SessionApplyCoalescerSession[],
    shouldContinue: () => boolean,
): void {
    setSocketSessionApplyHandler(applySessions);
    // Each update's own callback applies its sessions (it carries that update's context), so a
    // new callback per update still shares the frame flush instead of flushing what is queued.
    socketSessionApplyCoalescer.enqueue(sessions, { shouldContinue, apply: applySessions });
}

function countSessionRequests(session: Pick<Session, 'agentState' | 'pendingPermissionRequestCount' | 'pendingUserActionRequestCount'>): Readonly<{
    ids: readonly string[];
    pending: number;
}> {
    return {
        ids: Object.keys(session.agentState?.requests ?? {}),
        pending: (session.pendingPermissionRequestCount ?? 0) + (session.pendingUserActionRequestCount ?? 0),
    };
}

function isTurnEndOrNewRequest(previous: Session, next: Session): boolean {
    if (previous.thinking === true && next.thinking === false) return true;
    const before = countSessionRequests(previous);
    const after = countSessionRequests(next);
    if (after.pending > before.pending) return true;
    return after.ids.some((id) => !before.ids.includes(id));
}

function flushQueuedSocketSessionApplies(applySessions: ApplySessions, sessionIds: readonly string[]): void {
    setSocketSessionApplyHandler(applySessions);
    socketSessionApplyCoalescer.flushSessionIds(sessionIds);
}

/**
 * Queued updates are whole Sessions built before a read settled. Applied after it, they would put
 * back what the read replaced (unread, for example), so a completed read applies them first.
 */
export function applyQueuedSocketSessionUpdates(sessionIds: readonly string[]): void {
    socketSessionApplyCoalescer.flushSessionIds(sessionIds);
}

function applySessionsAfterFlushingQueued(applySessions: ApplySessions, sessions: SessionApplyCoalescerSession[]): void {
    flushQueuedSocketSessionApplies(applySessions, sessions.map((session) => session.id));
    applySessions(sessions);
}

function isTimestampOnlyActivityPatch(
    current: Pick<SessionListRenderableSession, 'active' | 'thinking' | 'presence'>,
    patch: ActivityRenderablePatch,
): boolean {
    return current.active === patch.active
        && current.thinking === patch.thinking
        && current.presence === patch.presence;
}

function getActivityRuntimeTimestamp(value: Pick<SessionListRenderableSession, 'activeAt' | 'thinkingAt'>): number {
    return Math.max(
        finiteNumber(value.activeAt) ?? 0,
        finiteNumber(value.thinkingAt) ?? 0,
    );
}

function isStaleTimestampOnlyActivityPatch(
    current: Pick<SessionListRenderableSession, 'activeAt' | 'thinkingAt'>,
    patch: ActivityRenderablePatch,
): boolean {
    return getActivityRuntimeTimestamp(patch) <= getActivityRuntimeTimestamp(current);
}

function shouldApplyActivityPatch(
    current: Pick<SessionListRenderableSession, 'id' | 'serverId' | 'active' | 'activeAt' | 'thinking' | 'thinkingAt' | 'presence' | 'updatedAt'>,
    patch: ActivityRenderablePatch,
): boolean {
    // Runtime heartbeats can trail a newer durable projection while still refreshing live work.
    if (isTimestampOnlyActivityPatch(current, patch)) {
        return !isStaleTimestampOnlyActivityPatch(current, patch);
    }
    // A newer stop is authoritative even when durable transcript activity advanced updatedAt.
    const isThinkingStop = patch.thinking === false
        && current.thinking === true
        && patch.active === current.active
        && patch.activeAt >= current.activeAt;
    if (isThinkingStop) return true;
    if (patch.active === false && patch.thinking === false) {
        return patch.activeAt >= current.activeAt;
    }
    // Equal timestamps cannot let a delayed working heartbeat undo a published stop.
    const isThinkingResurrection = patch.thinking === true && current.thinking !== true;
    if (isThinkingResurrection) return patch.activeAt > readSessionFullPublicationUpdatedAt(current);
    // `activeAt` alone orders attachment: each new host gets a later one, a close keeps it. The Home writes
    // its durable update after that time, so `updatedAt` would refuse every host that just came online.
    return current.active ? patch.activeAt >= current.activeAt : patch.activeAt > current.activeAt;
}

function shouldApplyActivityRenderablePatch(
    address: SessionAddress,
    patch: ActivityRenderablePatch,
): boolean {
    const materializedSession = storage.getState().sessions[address.sessionId];
    // A hydration may replace runtime facts after this row patch was queued. The
    // materialized owner must still agree before its row consumes the arrival.
    if (materializedSession?.serverId === address.serverId
        && !isTimestampOnlyActivityPatch(materializedSession, patch)) return false;
    const renderable = readSessionListRenderable(address);
    if (!renderable) return false;

    return shouldApplyActivityPatch(renderable, patch)
        && (!isTimestampOnlyActivityPatch(renderable, patch)
            || didSessionRuntimeObservationRecover(renderable, { ...renderable, ...patch }, Date.now()));
}

function createSocketMessageApplyCallbacks(
    applyMessages: (sessionId: string, messages: NormalizedMessage[]) => void,
    sourceServerId: string | null | undefined,
    markSessionMaterializedMaxSeq?: (sessionId: string, seq: number) => void,
): SessionMessageApplyCallbacks {
    const callbacks = { applyBatch: applyMessages,
        onBatchApplied: (sessionId, messages) => ingestWorkspaceMutationMessages(sessionId, messages, sourceServerId),
    } satisfies SessionMessageApplyCallbacks;
    if (!markSessionMaterializedMaxSeq) return callbacks;
    return { ...callbacks, onDurableBatchApplied: (sessionId, messages) => {
        let maxSeq: number | null = null;
        for (const message of messages) {
            const seq = message.seq;
            if (typeof seq !== 'number' || !Number.isFinite(seq)) continue;
            const normalized = Math.trunc(seq);
            maxSeq = maxSeq === null ? normalized : Math.max(maxSeq, normalized);
        }
        if (maxSeq !== null) markSessionMaterializedMaxSeq(sessionId, maxSeq);
    } };
}

const socketMessageApplyCoalescer = createSessionMessageApplyCoalescer({
    getConfig: getSocketMessageApplyConfig,
    applyBatch: () => { throw new Error('Socket message application requires its originating callbacks'); },
});

/**
 * The socket delivers a materialization as TWO bodies, in order: the committed `new-message`, then
 * the `pending-changed` that reports the queue empty
 * (`apps/server/sources/app/session/pending/acceptedPendingSettlementCoordinator.ts` emits them in
 * exactly that sequence from one settlement transaction).
 *
 * This client discards that order. Socket events are dispatched to `handleSocketUpdate` WITHOUT
 * awaiting the previous one (`sync/api/session/apiSocket.ts#installSocketEventHandlers`), the
 * `new-message` path always yields at least once (it awaits `readStoredSessionMessage`, plus the
 * decrypt for an e2ee session) and may then hand its message to the apply coalescer, while
 * `pending-changed` runs to completion synchronously. So the prune can retire the pending row
 * BEFORE the committed twin it is the receipt for has been applied.
 *
 * `sync/engine/sessions/sessionMessageMaterializationBarrier.ts` owns that question for every writer
 * that retires pending rows; this module owns the two halves it can see — which messages are in
 * flight, and how to apply the ones still queued in its coalescer.
 */
setReceivedSessionMessageApplier((sessionId) => socketMessageApplyCoalescer.flush(sessionId));

const SOCKET_RAW_MESSAGE_NORMALIZATION_STATE_MAX_SESSIONS = 500;
const SOCKET_RAW_MESSAGE_NORMALIZATION_STATE_KEY_SEPARATOR = '\u0000';
const socketRawMessageNormalizationStatesBySessionId = new Map<string, RawMessageNormalizationSequenceState>();

function getSocketRawMessageNormalizationStateKey(sessionId: string, sourceServerId?: string | null): string {
    const serverKey = typeof sourceServerId === 'string' && sourceServerId.length > 0 ? sourceServerId : 'default';
    return `${serverKey}${SOCKET_RAW_MESSAGE_NORMALIZATION_STATE_KEY_SEPARATOR}${sessionId}`;
}

function getSocketRawMessageNormalizationState(
    sessionId: string,
    sourceServerId?: string | null,
): RawMessageNormalizationSequenceState {
    const stateKey = getSocketRawMessageNormalizationStateKey(sessionId, sourceServerId);
    const existing = socketRawMessageNormalizationStatesBySessionId.get(stateKey);
    if (existing) return existing;

    if (socketRawMessageNormalizationStatesBySessionId.size >= SOCKET_RAW_MESSAGE_NORMALIZATION_STATE_MAX_SESSIONS) {
        const oldestKey = socketRawMessageNormalizationStatesBySessionId.keys().next().value;
        if (typeof oldestKey === 'string') {
            socketRawMessageNormalizationStatesBySessionId.delete(oldestKey);
        }
    }

    const next = createRawMessageNormalizationSequenceState();
    socketRawMessageNormalizationStatesBySessionId.set(stateKey, next);
    return next;
}

function dropSocketRawMessageNormalizationState(sessionId: string, sourceServerId?: string | null): void {
    if (typeof sourceServerId === 'string' && sourceServerId.length > 0) {
        socketRawMessageNormalizationStatesBySessionId.delete(getSocketRawMessageNormalizationStateKey(sessionId, sourceServerId));
    }
    const sessionKeySuffix = `${SOCKET_RAW_MESSAGE_NORMALIZATION_STATE_KEY_SEPARATOR}${sessionId}`;
    for (const stateKey of Array.from(socketRawMessageNormalizationStatesBySessionId.keys())) {
        if (stateKey === sessionId || stateKey.endsWith(sessionKeySuffix)) {
            socketRawMessageNormalizationStatesBySessionId.delete(stateKey);
        }
    }
}

function isSessionFullContentConsumerActiveForRealtime(sessionId: string, sourceServerId?: string | null): boolean {
    return resolveSessionLiveConsumption(sessionId, sourceServerId).isFullContentConsumer;
}

const transcriptStreamSegmentSocketQueueController = createTranscriptStreamSegmentSocketQueueController({
    assembler: socketTranscriptStreamSegmentAssembler,
    isSessionVisible: isSessionFullContentConsumerActiveForRealtime,
    messageCoalescer: socketMessageApplyCoalescer,
    createApplyCallbacks: entry => entry.applyMessages
        ? createSocketMessageApplyCallbacks(entry.applyMessages, entry.sourceServerId) : undefined,
    handleTranscriptStreamSegment: handleTranscriptStreamSegmentEphemeralUpdate,
    onDeferredRawDroppedHidden: (fields) => {
        syncPerformanceTelemetry.count('sync.socket.transcriptStreamSegment.deferredRaw.droppedHidden', fields);
    },
});

export function handleTranscriptStreamSegmentSocketUpdate(
    entry: Omit<TranscriptStreamSegmentSocketQueueEntry, 'rawMessageNormalizationState'>,
): Promise<void> {
    return transcriptStreamSegmentSocketQueueController.handle({ ...entry,
        // Allocated only for the segments the controller admits.
        get rawMessageNormalizationState() { return getSocketRawMessageNormalizationState(entry.update.sessionId, entry.sourceServerId); },
    });
}

/**
 * Canonical teardown for all socket-owned per-session queued/coalesced state.
 * Sync injects this into its common deletion owner so local retirement has the
 * same delete-wins fence as an eventual delete/share-revoke socket echo.
 */
export function dropSocketSessionWork(
    sessionId: string,
    sourceServerId?: string | null,
    retireActiveCarrier: boolean = true,
): void {
    const normalizedSessionId = String(sessionId ?? '').trim();
    if (!normalizedSessionId) return;

    // The apply coalescers and the transcript-stream queue are keyed by bare id, so
    // they hold the ACTIVE carrier's work whichever Home was addressed. Only the
    // deletion that retires that carrier may drop them; a same-id deletion on
    // another Home clears its own addresses below and leaves the carrier alone.
    if (retireActiveCarrier) {
        const sessionIds = [normalizedSessionId];
        socketTranscriptStreamSegmentAssembler.releaseTranscriptStreamSegmentAssemblyForSession(normalizedSessionId);
        socketSessionApplyCoalescer.dropSessionIds(sessionIds);
        socketMessageApplyCoalescer.dropSessionIds(sessionIds);
    }
    dropSocketRawMessageNormalizationState(normalizedSessionId, sourceServerId);
    const address = resolveSocketProjectionAddress(normalizedSessionId, sourceServerId);
    if (address) {
        sessionRuntimeObservations.forget(address);
        durableMessageProjectionPatchCoalescer.dropAddresses([address]);
        cacheOnlySessionUpdateProjectionPatchCoalescer.dropAddresses([address]);
        activityRenderableProjectionPatchCoalescer.dropAddresses([address]);
        cacheOnlySessionUpdateSeqByAddress.delete(sessionAddressKey(address));
    }
    if (retireActiveCarrier) {
        transcriptStreamSegmentSocketQueueController.drop(normalizedSessionId);
    }
}

function normalizeProjectionSeq(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(0, Math.trunc(value));
}

function readProjectedPendingCount(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(0, Math.trunc(value));
}

function finiteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value)
        ? value
        : null;
}

function readProjectionTimestamp(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.trunc(value)
        : fallback;
}

function finiteTimestamp(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function finiteNonNegativeInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.trunc(value))
        : undefined;
}

function normalizeShareAccessLevel(value: unknown): Session['accessLevel'] | undefined {
    return value === 'view' || value === 'edit' || value === 'admin' ? value : undefined;
}

function readShareSessionId(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const candidate = (body as { sessionId?: unknown; sid?: unknown }).sessionId ?? (body as { sid?: unknown }).sid;
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function readSocketSessionId(body: unknown): string | null {
    if (!body || typeof body !== 'object') return null;
    const candidate = (body as { id?: unknown; sid?: unknown }).id ?? (body as { sid?: unknown }).sid;
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function buildShareSessionPatch(
    session: Pick<Session, 'access' | 'accessLevel' | 'canApprovePermissions'>,
    body: unknown,
): Partial<Pick<Session, 'access' | 'accessLevel' | 'canApprovePermissions' | 'updatedAt'>> {
    if (!body || typeof body !== 'object') return {};
    const shareBody = body as { accessLevel?: unknown; canApprovePermissions?: unknown; updatedAt?: unknown; createdAt?: unknown };
    const accessLevel = normalizeShareAccessLevel(shareBody.accessLevel);
    const canApprovePermissions = typeof shareBody.canApprovePermissions === 'boolean'
        ? shareBody.canApprovePermissions
        : session.canApprovePermissions;
    const updatedAt = finiteTimestamp(shareBody.updatedAt) ?? finiteTimestamp(shareBody.createdAt);
    // Released direct-share rows are normalized without `sources`. Keep that
    // normalized projection current when a released share event supplies its
    // replacement fields. A sourced current projection remains authoritative,
    // and `null` remains the fail-closed marker for malformed current input.
    const legacyAccess = session.access !== null && session.access?.sources === undefined
        ? normalizeSessionAccessProjection({
            share: {
                accessLevel: accessLevel ?? session.accessLevel,
                canApprovePermissions,
            },
        }, { allowLegacy: true })
        : null;
    return {
        ...(legacyAccess ? { access: legacyAccess } : {}),
        ...(accessLevel === undefined ? {} : { accessLevel }),
        ...(typeof shareBody.canApprovePermissions === 'boolean'
            ? { canApprovePermissions: shareBody.canApprovePermissions }
            : {}),
        ...(updatedAt === undefined ? {} : { updatedAt }),
    };
}

function hasSelfSufficientSharePermission(body: unknown): boolean {
    return Boolean(
        body
        && typeof body === 'object'
        && typeof (body as { canApprovePermissions?: unknown }).canApprovePermissions === 'boolean',
    );
}

function requestTargetedSessionHydration(params: Readonly<{
    sessionId: string | null | undefined;
    sourceServerId?: string | null;
    reason: SocketSessionHydrationReason;
    heldProjectionDemand?: boolean;
    hydrateSessionById?: (sessionId: string, reason: SocketSessionHydrationReason) => void;
    invalidateSessions: () => void;
    refreshSessionRows?: (sessionIds: readonly string[]) => void;
}>): void {
    const sessionId = typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
        ? params.sessionId.trim()
        : null;
    if (!sessionId) {
        params.invalidateSessions();
        return;
    }
    if (!params.heldProjectionDemand && !isCacheOnlySessionHydrationAnchorActive(sessionId, params.sourceServerId)) {
        // A known Session without a content consumer is a row-level change: the canonical batch
        // row owner reads and places that row. Only a caller without that owner keeps the
        // conservative list refresh; an unknown Session (no id) stays structural above.
        if (params.refreshSessionRows) params.refreshSessionRows([sessionId]);
        else params.invalidateSessions();
        return;
    }
    if (params.hydrateSessionById) {
        params.hydrateSessionById(sessionId, params.reason);
        return;
    }
    params.invalidateSessions();
}

function isCacheOnlySessionHydrationAnchorActive(sessionId: string, sourceServerId?: string | null): boolean {
    if (isSessionFullContentConsumerActiveForRealtime(sessionId, sourceServerId)) return true;
    if (isSessionListRowVisible(sessionId, sourceServerId, 'session')) return true;
    const routeAnchor = getRouteAnchorSessionAddress();
    if (routeAnchor?.sessionId === sessionId && areServerProfileIdentifiersEquivalent(
        routeAnchor.serverId,
        resolveSocketProjectionServerId(sourceServerId),
    )) return true;
    if (typeof sourceServerId === 'string' && sourceServerId.trim().length > 0) return false;
    const visibilitySnapshot = getSessionSurfaceVisibilitySnapshot();
    return visibilitySnapshot.routeAnchorSessionId === sessionId
        || visibilitySnapshot.focusedSessionId === sessionId;
}

function requestVisibleCacheOnlySessionHydration(params: Readonly<{
    sessionId: string;
    sourceServerId?: string | null;
    hydrateSessionById?: (sessionId: string, reason: SocketSessionHydrationReason) => void;
    invalidateSessions: () => void;
}>): void {
    if (!isCacheOnlySessionHydrationAnchorActive(params.sessionId, params.sourceServerId)) return;
    requestTargetedSessionHydration({
        sessionId: params.sessionId,
        sourceServerId: params.sourceServerId,
        reason: 'socket-update-missing-session',
        hydrateSessionById: params.hydrateSessionById,
        invalidateSessions: params.invalidateSessions,
    });
}

function readCacheOnlyRenderablePatchReadableActivity(sessionId: string) {
    const sessionMessages = storage.getState().sessionMessages?.[sessionId];
    if (!sessionMessages) return undefined;
    return summarizeSessionListReadableActivityFromMessageRecords(
        sessionMessages.messageIdsOldestFirst,
        sessionMessages.messagesById,
        sessionMessages.renderableAggregate,
    );
}

function isTerminalProjectionStatus(value: unknown): boolean {
    return value === 'completed' || value === 'cancelled' || value === 'failed';
}

function shouldHydrateTurnsProjectionForSessionUpdate(params: Readonly<{
    updateBody: unknown;
    currentArchivedAt: number | null | undefined;
    fullContentConsumerActive: boolean;
    heldTurnsNeedRefresh: boolean;
}>): boolean {
    if (!params.updateBody || typeof params.updateBody !== 'object') return false;
    const update = params.updateBody as { archivedAt?: unknown; latestTurnStatus?: unknown; rollbackEligibleTurnStarts?: unknown };
    // Archive cancels historical waiting turns too. Refresh only on a genuine archive/unarchive
    // transition for the target Session, and only when full-content or waiting/question turns need it.
    if ((typeof update.archivedAt === 'number' || update.archivedAt === null)
        && update.archivedAt !== (params.currentArchivedAt ?? null)) {
        return params.fullContentConsumerActive || params.heldTurnsNeedRefresh;
    }
    if (!params.fullContentConsumerActive) return false;
    // Rollback projection updates carry committed end anchors, including for an older turn
    // while the latest turn is already running. Full-content consumers need that turn too.
    return isTerminalProjectionStatus(update.latestTurnStatus) || Array.isArray(update.rollbackEligibleTurnStarts);
}

function hasSafeCacheOnlySessionProjectionFields(updateBody: any): boolean {
    if (updateBody && typeof updateBody === 'object' && (
        Object.prototype.hasOwnProperty.call(updateBody, 'responsibleAccountId')
        || Object.prototype.hasOwnProperty.call(updateBody, 'responsibleAccount')
    )) {
        return false;
    }
    return (
        updateBody.viewer !== undefined
        || updateBody.currentStorageState !== undefined
        || typeof updateBody.lastViewedSessionSeq === 'number'
        || updateBody.remainingNativeRequestCountsV1 !== undefined
        || typeof updateBody.pendingPermissionRequestCount === 'number'
        || typeof updateBody.pendingUserActionRequestCount === 'number'
        || typeof updateBody.pendingRequestObservedAt === 'number'
        || updateBody.pendingRequestObservedAt === null
        || typeof updateBody.active === 'boolean'
        || typeof updateBody.activeAt === 'number'
        || typeof updateBody.thinking === 'boolean'
        || typeof updateBody.thinkingAt === 'number'
        || typeof updateBody.latestTurnId === 'string'
        || updateBody.latestTurnId === null
        || typeof updateBody.latestTurnStatus === 'string'
        || updateBody.latestTurnStatus === null
        || typeof updateBody.latestTurnStatusObservedAt === 'number'
        || updateBody.latestTurnStatusObservedAt === null
        || typeof updateBody.latestReadyEventSeq === 'number'
        || updateBody.latestReadyEventSeq === null
        || typeof updateBody.latestReadyEventAt === 'number'
        || updateBody.latestReadyEventAt === null
        || typeof updateBody.meaningfulActivityAt === 'number'
        || typeof updateBody.archivedAt === 'number'
        || updateBody.archivedAt === null
        || updateBody.lastRuntimeIssue === null
        || (updateBody.lastRuntimeIssue && typeof updateBody.lastRuntimeIssue === 'object')
        || hasSessionRuntimeActivityProjectionFields(updateBody)
    );
}

function buildCacheOnlySessionProjectionPatch(params: Readonly<{
    renderable: SessionListRenderableSession;
    updateBody: any;
    updateSeq: number;
    updateCreatedAt: number;
    onRuntimeActivityResyncRequired?: SessionRuntimeActivityResyncHandler;
}>): Partial<SessionListRenderableSession> {
    const { renderable, updateBody, updateSeq, updateCreatedAt } = params;
    const viewer = resolveSessionViewerProjectionUpdate(updateBody.viewer, renderable.viewer, updateBody.remainingNativeRequestCountsV1, updateBody);
    const nextSessionSeq = computeNextSessionSeqFromUpdate({
        currentSessionSeq: renderable.seq ?? 0,
        updateType: 'update-session',
        containerSeq: updateSeq,
        messageSeq: undefined,
    });
    const nextLastViewedSessionSeq =
        typeof updateBody.lastViewedSessionSeq === 'number'
            ? updateBody.lastViewedSessionSeq
            : renderable.lastViewedSessionSeq ?? null;
    const nextLatestTurnStatus =
        typeof updateBody.latestTurnStatus === 'string' || updateBody.latestTurnStatus === null
            ? updateBody.latestTurnStatus
            : renderable.latestTurnStatus;
    const nextLatestReadyEventSeq =
        typeof updateBody.latestReadyEventSeq === 'number' || updateBody.latestReadyEventSeq === null
            ? updateBody.latestReadyEventSeq
            : renderable.latestReadyEventSeq;
    const nextActive =
        typeof updateBody.active === 'boolean'
            ? updateBody.active
            : renderable.active;
    const nextActiveAt = readProjectionTimestamp(updateBody.activeAt, renderable.activeAt);
    const nextThinking =
        typeof updateBody.thinking === 'boolean'
            ? updateBody.thinking
            : updateBody.active === false
                ? false
                : renderable.thinking;
    const nextThinkingAt = readProjectionTimestamp(
        updateBody.thinkingAt,
        typeof updateBody.thinking === 'boolean' || updateBody.active === false
            ? nextActiveAt
            : renderable.thinkingAt,
    );
    const shouldRecomputeUnread =
        typeof updateBody.lastViewedSessionSeq === 'number'
        || typeof updateBody.latestReadyEventSeq === 'number'
        || isTerminalProjectionStatus(updateBody.latestTurnStatus);
    const documentAdmission = observeSessionListDocumentVersions(renderable[SESSION_LIST_DOCUMENT_ADMISSION], {
        metadataVersion: updateBody.metadataDocument === 'omitted' ? updateBody.metadataVersion : updateBody.metadata?.version,
        metadataLayoutVersion: updateBody.metadataLayoutVersion,
    });
    return {
        ...(documentAdmission ? { [SESSION_LIST_DOCUMENT_ADMISSION]: documentAdmission } : {}),
        viewer,
        currentStorageState: readExternalSessionStorageState(updateBody.currentStorageState) ?? renderable.currentStorageState,
        ...(updateBody.agentState && (typeof updateBody.pendingPermissionRequestCount === 'number'
            || typeof updateBody.pendingUserActionRequestCount === 'number')
            ? { agentStateVersion: updateBody.agentState.version } : {}),
        seq: nextSessionSeq,
        updatedAt: updateCreatedAt,
        meaningfulActivityAt:
            typeof updateBody.meaningfulActivityAt === 'number'
                ? updateBody.meaningfulActivityAt
                : renderable.meaningfulActivityAt,
        active: nextActive,
        activeAt: nextActiveAt,
        ...clearStoppedRuntimePresence(renderable, nextActive),
        thinking: nextThinking,
        thinkingAt: nextThinkingAt,
        archivedAt:
            typeof updateBody.archivedAt === 'number' || updateBody.archivedAt === null
                ? updateBody.archivedAt
                : renderable.archivedAt,
        lastViewedSessionSeq:
            typeof updateBody.lastViewedSessionSeq === 'number'
                ? updateBody.lastViewedSessionSeq
                : renderable.lastViewedSessionSeq,
        hasPendingPermissionRequests:
            typeof updateBody.pendingPermissionRequestCount === 'number'
                ? updateBody.pendingPermissionRequestCount > 0
                : renderable.hasPendingPermissionRequests,
        hasPendingUserActionRequests:
            typeof updateBody.pendingUserActionRequestCount === 'number'
                ? updateBody.pendingUserActionRequestCount > 0
                : renderable.hasPendingUserActionRequests,
        pendingRequestObservedAt:
            typeof updateBody.pendingRequestObservedAt === 'number' || updateBody.pendingRequestObservedAt === null
                ? updateBody.pendingRequestObservedAt
                : renderable.pendingRequestObservedAt,
        latestTurnId:
            typeof updateBody.latestTurnId === 'string' || updateBody.latestTurnId === null
                ? updateBody.latestTurnId
                : renderable.latestTurnId,
        latestTurnStatus:
            nextLatestTurnStatus,
        latestTurnStatusObservedAt:
            typeof updateBody.latestTurnStatusObservedAt === 'number' || updateBody.latestTurnStatusObservedAt === null
                ? updateBody.latestTurnStatusObservedAt
                : renderable.latestTurnStatusObservedAt,
        latestReadyEventSeq:
            nextLatestReadyEventSeq,
        latestReadyEventAt:
            typeof updateBody.latestReadyEventAt === 'number' || updateBody.latestReadyEventAt === null
                ? updateBody.latestReadyEventAt
                : renderable.latestReadyEventAt,
        lastRuntimeIssue:
            updateBody.lastRuntimeIssue === null
            || (updateBody.lastRuntimeIssue && typeof updateBody.lastRuntimeIssue === 'object')
                ? updateBody.lastRuntimeIssue
                : renderable.lastRuntimeIssue,
        ...buildSessionRuntimeActivityProjectionPatch(
            renderable,
            updateBody,
            params.onRuntimeActivityResyncRequired,
        ),
        hasUnreadMessages: deriveSessionListRenderableHasUnreadMessagesFromMetadataPatch({
            viewer,
            owner: renderable.owner,
            access: renderable.access,
            accessLevel: renderable.accessLevel,
            metadata: undefined,
            rowMetadata: renderable.metadata,
            nextSessionSeq,
            nextLastViewedSessionSeq,
            nextLatestTurnStatus,
            nextLatestReadyEventSeq,
            readableActivity: readCacheOnlyRenderablePatchReadableActivity(renderable.id),
            previousHasUnreadMessages: renderable.hasUnreadMessages,
            previousLastViewedSessionSeq: resolveLastViewedSessionSeq(renderable),
            recomputeUnread: shouldRecomputeUnread,
        }),
    };
}

function shouldDeferLeadingDurableMessageProjectionPatch(params: Readonly<{
    renderable: SessionListRenderableSession;
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>;
}>): boolean {
    return (params.renderable.hasUnreadMessages === true) === (params.patch.hasUnreadMessages === true);
}

function hasPatchField(
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>,
    key: keyof Omit<SessionListRenderableSession, 'id'>,
): boolean {
    return Object.prototype.hasOwnProperty.call(patch, key);
}

function patchBooleanFieldChanged(
    renderable: SessionListRenderableSession,
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>,
    key: keyof Omit<SessionListRenderableSession, 'id'>,
): boolean {
    if (!hasPatchField(patch, key)) return false;
    return (renderable[key] === true) !== (patch[key] === true);
}

function patchNullableFieldChanged(
    renderable: SessionListRenderableSession,
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>,
    key: keyof Omit<SessionListRenderableSession, 'id'>,
): boolean {
    if (!hasPatchField(patch, key)) return false;
    return (renderable[key] ?? null) !== (patch[key] ?? null);
}

function patchNumberFieldChanged(
    renderable: SessionListRenderableSession,
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>,
    key: keyof Omit<SessionListRenderableSession, 'id'>,
): boolean {
    if (!hasPatchField(patch, key)) return false;
    return renderable[key] !== patch[key];
}

function pruneUnchangedSessionRenderablePatch(
    renderable: SessionListRenderableSession,
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>,
): Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>> {
    const pruned: Partial<Omit<SessionListRenderableSession, 'id'>> = {};
    for (const key of Reflect.ownKeys(patch) as Array<keyof Omit<SessionListRenderableSession, 'id'>>) {
        const nextValue = patch[key];
        if (renderable[key] === nextValue) continue;
        pruned[key] = nextValue as never;
    }
    return pruned;
}

function shouldApplyCacheOnlySessionUpdateProjectionPatchImmediately(params: Readonly<{
    renderable: SessionListRenderableSession;
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>;
}>): boolean {
    const { renderable, patch } = params;
    return hasPatchField(patch, 'metadata')
        || hasPatchField(patch, 'metadataVersion')
        || patchBooleanFieldChanged(renderable, patch, 'active')
        || patchBooleanFieldChanged(renderable, patch, 'thinking')
        || patchNullableFieldChanged(renderable, patch, 'viewer')
        || patchNullableFieldChanged(renderable, patch, 'currentStorageState')
        || patchNullableFieldChanged(renderable, patch, 'archivedAt')
        || patchNullableFieldChanged(renderable, patch, 'lastRuntimeIssue')
        || patchNumberFieldChanged(renderable, patch, 'runtimeActivityActiveCount')
        || (hasPatchField(patch, 'runtimeActivityScheduledWake') && !sessionRuntimeScheduledWakesEqual(renderable.runtimeActivityScheduledWake, patch.runtimeActivityScheduledWake))
        || patchNullableFieldChanged(renderable, patch, 'runtimeActivityState')
        || patchNullableFieldChanged(renderable, patch, 'latestTurnStatus')
        || patchBooleanFieldChanged(renderable, patch, 'hasUnreadMessages')
        || patchBooleanFieldChanged(renderable, patch, 'hasPendingPermissionRequests')
        || patchBooleanFieldChanged(renderable, patch, 'hasPendingUserActionRequests');
}

function applyCacheOnlySessionUpdateProjectionPatch(params: Readonly<{
    address: SessionAddress;
    renderable: SessionListRenderableSession;
    patch: Readonly<Partial<Omit<SessionListRenderableSession, 'id'>>>;
    updateSeq: number;
    requestMetadataLayoutVersion: number | undefined;
    urgent?: boolean;
    shouldContinue?: () => boolean;
}>): void {
    const patch = pruneUnchangedSessionRenderablePatch(params.renderable, params.patch);
    if (Reflect.ownKeys(patch).length === 0) return;
    const forceImmediate = params.urgent || shouldApplyCacheOnlySessionUpdateProjectionPatchImmediately({
        renderable: params.renderable,
        patch,
    });
    cacheOnlySessionUpdateProjectionPatchCoalescer.enqueue(
        params.address,
        { patch, updateCreatedAt: params.patch.updatedAt, updateSeq: params.updateSeq, requestMetadataLayoutVersion: params.requestMetadataLayoutVersion },
        {
            shouldContinue: params.shouldContinue,
            deferLeadingPatch: !forceImmediate,
            forceImmediate,
        },
    );
}

function applyCacheOnlyDurableMessageProjectionPatch(params: Readonly<{
    address: SessionAddress;
    updateData: ApiUpdateContainer;
    rawMessage: SessionMessageObservationFactsV1 | SessionMessagePageRowV1 | undefined;
    messageSeq: number | null;
    shouldContinue?: () => boolean;
}>): boolean {
    if (storedSessionMessageAttentionImpactOrNull(params.rawMessage) === null) {
        return false;
    }
    const renderable = readSessionListRenderable(params.address);
    if (!renderable) return false;
    const leadingPatch = buildCacheOnlyDurableMessageProjectionPatch({
        renderable,
        updateData: params.updateData,
        rawMessage: params.rawMessage,
        messageSeq: params.messageSeq,
    });
    durableMessageProjectionPatchCoalescer.enqueue(
        params.address,
        {
            updateData: params.updateData,
            rawMessage: params.rawMessage,
            messageSeq: params.messageSeq,
        },
        {
            ...(params.shouldContinue ? { shouldContinue: params.shouldContinue } : {}),
            deferLeadingPatch: shouldDeferLeadingDurableMessageProjectionPatch({
                renderable,
                patch: leadingPatch,
            }),
        },
    );
    return true;
}

function shouldReportReadyProjectionAdvance(
    previous: Pick<Session, 'latestReadyEventSeq' | 'lastViewedSessionSeq'> | SessionListRenderableSession,
    nextReadySeq: unknown,
): number | null {
    const normalizedReadySeq = normalizeProjectionSeq(nextReadySeq);
    if (normalizedReadySeq === null) return null;
    const previousReadySeq = normalizeProjectionSeq(previous.latestReadyEventSeq);
    const previousViewedSeq = normalizeProjectionSeq(previous.lastViewedSessionSeq);
    if (previousReadySeq !== null && normalizedReadySeq <= previousReadySeq) return null;
    if (previousViewedSeq !== null && normalizedReadySeq <= previousViewedSeq) return null;
    return normalizedReadySeq;
}

/** A turn the person stopped is `cancelled`, so it is no failure. */
function isNewTurnFailure(
    previous: Pick<Session, 'latestTurnId' | 'latestTurnStatus'>,
    next: Pick<Session, 'latestTurnId' | 'latestTurnStatus'>,
): boolean {
    return next.latestTurnStatus === 'failed'
        && (previous.latestTurnStatus !== 'failed' || (previous.latestTurnId ?? null) !== (next.latestTurnId ?? null));
}

function shouldHydrateAgentStateForHiddenSession(params: Readonly<{
    session: Session;
    updateBody: any;
}>): boolean {
    if (params.updateBody.agentState == null) return false;
    if (params.session.agentState?.controlledByUser === true) return true;

    const nextPermissionCount = readProjectedPendingCount(params.updateBody.pendingPermissionRequestCount);
    const nextUserActionCount = readProjectedPendingCount(params.updateBody.pendingUserActionRequestCount);
    if (nextPermissionCount === null || nextUserActionCount === null) {
        return true;
    }

    const previousPermissionCount = readProjectedPendingCount(params.session.pendingPermissionRequestCount) ?? 0;
    const previousUserActionCount = readProjectedPendingCount(params.session.pendingUserActionRequestCount) ?? 0;

    return nextPermissionCount > previousPermissionCount || nextUserActionCount > previousUserActionCount;
}

export async function handleSocketUpdate(params: {
    update: unknown;
    encryption: Encryption | null;
    /** Opens Session content when it differs from the Account cipher; defaults to that cipher. */
    sessionContentReader?: SessionContentReader | null;
    /**
     * Needed to classify a Machine independently of the Home that sent this
     * update: the `new-machine` hint seeds Machine encryption, and its own
     * `kind` field must never be what decides whether a published key is
     * accepted.
     */
    credentials?: AuthCredentials | null;
    readAccountMode?: () => Promise<'plain' | 'e2ee'>;
    settingsSecretsKey?: Uint8Array | null;
    settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
    settingsScope?: AccountSettingsScope | null;
    getPendingSettings?: () => Partial<Settings>;
    sourceServerId?: string | null;
    shouldContinue?: () => boolean;
    onAccountChangeWake?: (wake: Extract<ApiUpdateContainer['body'], { t: 'account-change' | 'account-settings-changed' }>) => void;
    artifactDataKeys: ArtifactDataKeyCache;
    applySessions: ApplySessions;
    fetchSessions: () => void;
    hydrateSessionById?: (sessionId: string, reason: SocketSessionHydrationReason) => void;
    invalidateSessionHydration?: (sessionId: string) => void;
    resetSessionTranscriptState?: (sessionId: string) => void;
    hydrateSessionAgent?: (sessionId: string) => Promise<string | null>;
    applyMessages: (sessionId: string, messages: NormalizedMessage[]) => void;
    sessionReceivedMessages?: SessionReceivedMessages;
    onSessionVisible: (sessionId: string) => void;
    isSessionMessagesLoaded: (sessionId: string) => boolean;
    getSessionMaterializedMaxSeq: (sessionId: string) => number;
    markSessionMaterializedMaxSeq: (sessionId: string, seq: number) => void;
    markSessionKnownRemoteSeq?: (sessionId: string, seq: number) => void;
    markSessionTranscriptDeferred?: (sessionId: string, marker: DeferredTranscriptMarker) => void;
    markSessionTranscriptStale?: (sessionId: string, marker: DeferredTranscriptMarker) => void;
    markSessionStateHydrationDeferred?: (sessionId: string) => void;
    onReadyProjectionAdvance?: (sessionId: string, seq: number, localId?: string) => void;
    onTurnFailed?: (sessionId: string, cause: string | null) => void;
    onMessageGapDetected: (sessionId: string, info: { prevMaterializedMaxSeq: number; messageSeq: number | null }) => void;
    assumeUsers: (userIds: string[]) => Promise<void>;
    invalidateMachines: (machineId?: string) => void;
    invalidateSessions: () => void;
    /** Read and place known Session rows through the canonical batch row owner instead of re-reading the list. */
    refreshSessionRows?: (sessionIds: readonly string[], isStillNeeded?: () => boolean) => void;
    invalidateArtifacts: (artifactIds: readonly string[]) => void;
    invalidateFriends: () => void;
    invalidateFeed: () => void;
    invalidateAutomations: (options?: AutomationRefreshOptions) => void;
    invalidateAutomationsCoalesced?: (options?: AutomationRefreshOptions) => void;
    onTaskLifecycleEvent?: (sessionId: string, event: import('@/sync/engine/sessions/taskLifecycle').TaskLifecycleEvent) => void;
    /** Exact-target Pending refresh: the receipt for a Run-scoped `pending-changed` body. */
    refreshPendingForRecipient?: (sessionId: string, recipient: NonNullable<PendingMessage['recipient']>) => Promise<void>;
    log: { log: (message: string) => void };
}): Promise<void> {
    const {
        update,
        encryption,
        settingsScope,
        sourceServerId,
        shouldContinue = () => true,
        onAccountChangeWake,
        artifactDataKeys,
        applySessions,
        fetchSessions,
        hydrateSessionById,
        invalidateSessionHydration,
        resetSessionTranscriptState,
        applyMessages,
        sessionReceivedMessages,
        onSessionVisible,
        isSessionMessagesLoaded,
        getSessionMaterializedMaxSeq,
        markSessionMaterializedMaxSeq,
        markSessionKnownRemoteSeq,
        markSessionTranscriptDeferred,
        markSessionTranscriptStale,
        markSessionStateHydrationDeferred,
        onReadyProjectionAdvance,
        onTurnFailed,
        onMessageGapDetected,
        assumeUsers,
        invalidateMachines,
        invalidateSessions,
        refreshSessionRows,
        invalidateArtifacts,
        invalidateFriends,
        invalidateFeed,
        invalidateAutomations,
        invalidateAutomationsCoalesced,
        onTaskLifecycleEvent,
        refreshPendingForRecipient,
        log,
    } = params;

    const updateData = parseUpdateContainer(update);
    if (!updateData) return;
    if (!shouldContinue()) return;

    await handleUpdateContainer({
        updateData,
        encryption,
        sessionContentReader: params.sessionContentReader,
        credentials: params.credentials ?? null,
        getPendingSettings: params.getPendingSettings,
        readAccountMode: params.readAccountMode,
        settingsSecretsKey: params.settingsSecretsKey,
        settingsSecretsReadKeys: params.settingsSecretsReadKeys,
        settingsScope,
        sourceServerId,
        shouldContinue,
        onAccountChangeWake,
        artifactDataKeys,
        applySessions,
        fetchSessions,
        hydrateSessionById,
        invalidateSessionHydration,
        resetSessionTranscriptState,
        hydrateSessionAgent: params.hydrateSessionAgent,
        applyMessages,
        sessionReceivedMessages,
        onSessionVisible,
        isSessionMessagesLoaded,
        getSessionMaterializedMaxSeq,
        markSessionMaterializedMaxSeq,
        markSessionKnownRemoteSeq,
        markSessionTranscriptDeferred,
        markSessionTranscriptStale,
        markSessionStateHydrationDeferred,
        onReadyProjectionAdvance,
        onTurnFailed,
        onMessageGapDetected,
        assumeUsers,
        invalidateMachines,
        invalidateSessions,
        refreshSessionRows,
        invalidateArtifacts,
        invalidateFriends,
        invalidateFeed,
        invalidateAutomations,
        invalidateAutomationsCoalesced,
        onTaskLifecycleEvent,
        refreshPendingForRecipient,
        log,
    });
}

export async function handleUpdateContainer(params: {
    updateData: ApiUpdateContainer;
    onSessionListMessage?: SessionListLatestMessageUpdateConsumer;
    encryption: Encryption | null;
    /** Opens Session content when it differs from the Account cipher; defaults to that cipher. */
    sessionContentReader?: SessionContentReader | null;
    credentials?: AuthCredentials | null;
    readAccountMode?: () => Promise<'plain' | 'e2ee'>;
    settingsSecretsKey?: Uint8Array | null;
    settingsSecretsReadKeys?: ReadonlyArray<Uint8Array | null | undefined>;
    settingsScope?: AccountSettingsScope | null;
    getPendingSettings?: () => Partial<Settings>;
    sourceServerId?: string | null;
    shouldContinue?: () => boolean;
    onAccountChangeWake?: (wake: Extract<ApiUpdateContainer['body'], { t: 'account-change' | 'account-settings-changed' }>) => void;
    artifactDataKeys: ArtifactDataKeyCache;
    applySessions: ApplySessions;
    fetchSessions: () => void;
    hydrateSessionById?: (sessionId: string, reason: SocketSessionHydrationReason) => void;
    invalidateSessionHydration?: (sessionId: string) => void;
    resetSessionTranscriptState?: (sessionId: string) => void;
    hydrateSessionAgent?: (sessionId: string) => Promise<string | null>;
    applyMessages: (sessionId: string, messages: NormalizedMessage[]) => void;
    sessionReceivedMessages?: SessionReceivedMessages;
    onSessionVisible: (sessionId: string) => void;
    isSessionMessagesLoaded: (sessionId: string) => boolean;
    getSessionMaterializedMaxSeq: (sessionId: string) => number;
    markSessionMaterializedMaxSeq: (sessionId: string, seq: number) => void;
    markSessionKnownRemoteSeq?: (sessionId: string, seq: number) => void;
    markSessionTranscriptDeferred?: (sessionId: string, marker: DeferredTranscriptMarker) => void;
    markSessionTranscriptStale?: (sessionId: string, marker: DeferredTranscriptMarker) => void;
    markSessionStateHydrationDeferred?: (sessionId: string) => void;
    onReadyProjectionAdvance?: (sessionId: string, seq: number, localId?: string) => void;
    onTurnFailed?: (sessionId: string, cause: string | null) => void;
    onMessageGapDetected: (sessionId: string, info: { prevMaterializedMaxSeq: number; messageSeq: number | null }) => void;
    assumeUsers: (userIds: string[]) => Promise<void>;
    invalidateMachines: (machineId?: string) => void;
    invalidateSessions: () => void;
    /** Read and place known Session rows through the canonical batch row owner instead of re-reading the list. */
    /** A caller may say when a read that settled meanwhile already answered it. */
    refreshSessionRows?: (sessionIds: readonly string[], isStillNeeded?: () => boolean) => void;
    invalidateArtifacts: (artifactIds: readonly string[]) => void;
    invalidateFriends: () => void;
    invalidateFeed: () => void;
    invalidateAutomations: (options?: AutomationRefreshOptions) => void;
    invalidateAutomationsCoalesced?: (options?: AutomationRefreshOptions) => void;
    onTaskLifecycleEvent?: (sessionId: string, event: import('@/sync/engine/sessions/taskLifecycle').TaskLifecycleEvent) => void;
    refreshPendingForRecipient?: (sessionId: string, recipient: NonNullable<PendingMessage['recipient']>) => Promise<void>;
    log: { log: (message: string) => void };
}): Promise<void> {
    const sessionContentReader = params.sessionContentReader ?? params.encryption;
    const {
        updateData,
        onSessionListMessage,
        encryption,
        settingsScope,
        sourceServerId,
        shouldContinue = () => true,
        onAccountChangeWake,
        artifactDataKeys,
        applySessions,
        fetchSessions,
        hydrateSessionById,
        invalidateSessionHydration,
        resetSessionTranscriptState,
        applyMessages,
        sessionReceivedMessages,
        onSessionVisible,
        isSessionMessagesLoaded,
        getSessionMaterializedMaxSeq,
        markSessionMaterializedMaxSeq,
        markSessionKnownRemoteSeq,
        markSessionTranscriptDeferred,
        markSessionTranscriptStale,
        markSessionStateHydrationDeferred,
        onReadyProjectionAdvance,
        onTurnFailed,
        onMessageGapDetected,
        assumeUsers,
        invalidateMachines,
        invalidateSessions,
        refreshSessionRows,
        invalidateArtifacts,
        invalidateFriends,
        invalidateFeed,
        invalidateAutomations,
        invalidateAutomationsCoalesced,
        onTaskLifecycleEvent,
        refreshPendingForRecipient,
        log,
    } = params;

    if (!shouldContinue()) return;
    const projectionServerId = resolveSocketProjectionServerId(sourceServerId);
    let deletedWorkflowDefinitionIds: readonly string[] | undefined;
    const getProjectionAddress = (sessionId: string) => normalizeSessionAddress(projectionServerId, sessionId);
    const getSessionProjection = (sessionId: string) => {
        const address = getProjectionAddress(sessionId);
        return address ? readSessionListRenderable(address) : undefined;
    };
    const getSessionApplyBaseForSource = (sessionId: string) => {
        const session = getSocketSessionApplyBase(sessionId);
        return session && (!projectionServerId || areServerProfileIdentifiersEquivalent(
            session.serverId || getActiveServerSnapshot().serverId, projectionServerId,
        )) ? session : undefined;
    };
    const messageSessionId = updateData.body.t === 'new-message' || updateData.body.t === 'message-updated'
        ? updateData.body.sid : null;
    const messageHasFullContentConsumer = messageSessionId !== null
        && isSessionFullContentConsumerActiveForRealtime(messageSessionId, sourceServerId);
    const requiresContentCarrier = messageHasFullContentConsumer
        && 'delivery' in updateData.body && updateData.body.delivery !== 'hint'
        && Boolean(getSessionApplyBaseForSource(messageSessionId));
    const shouldContinueMessage = () => {
        if (!shouldContinue()) return false;
        if (!requiresContentCarrier || !messageSessionId) return true;
        const current = storage.getState().sessions[messageSessionId];
        return Boolean(current && (!projectionServerId || areServerProfileIdentifiersEquivalent(
            current.serverId ?? getActiveServerSnapshot().serverId, projectionServerId,
        )));
    };
    const isPlainSessionBlockedByClientRequirement = (
        sessionId: string,
        incomingMode?: 'e2ee' | 'plain',
    ): boolean => {
        const state = storage.getState();
        const requirement = resolveUiClientEncryptionRequirement({
            syncedSettings: state.settings,
            localSettings: state.settings,
        });
        if (requirement !== 'require_e2ee') return false;
        const session = getSocketSessionApplyBase(sessionId);
        const projection = getSessionProjection(sessionId);
        const mode = incomingMode
            ?? (session?.encryptionMode === 'plain' ? 'plain' : session ? 'e2ee' : undefined)
            ?? (projection?.encryptionMode === 'plain' ? 'plain' : projection ? 'e2ee' : undefined);
        return mode !== 'e2ee';
    };

    if (updateData.body.t === 'account-change' || updateData.body.t === 'account-settings-changed') {
        onAccountChangeWake?.(updateData.body);
        return;
    }

    if (updateData.body.t === 'new-message') {
        const { sid, message } = updateData.body;
        if (isPlainSessionBlockedByClientRequirement(sid)) return;
        if (!messageHasFullContentConsumer && refreshSessionRows) {
            const row = getSessionProjection(sid);
            if (row && shouldRefreshViewerAfterNewMessage(row, message)) {
                refreshSessionRows([sid], () => shouldRefreshViewerAfterNewMessage(getSessionProjection(sid), message));
            }
        }
        const getSessionMaterializedMaxSeqForGapDetection = (sessionId: string) =>
            Math.max(
                getSessionMaterializedMaxSeq(sessionId),
                socketMessageApplyCoalescer.getQueuedMaxSeq(sessionId),
            );

        const messageApplyCallbacks = createSocketMessageApplyCallbacks(applyMessages, sourceServerId, markSessionMaterializedMaxSeq);
        await trackSessionMessageMaterialization(updateData.body.sid, handleNewMessageSocketUpdate({
            updateData,
            serverId: sourceServerId,
            shouldContinue: shouldContinueMessage,
            getSessionEncryption: (sessionId) => sessionContentReader?.getSessionEncryption(sessionId) ?? null,
            getSession: getSessionApplyBaseForSource,
            hydrateSessionAgent: params.hydrateSessionAgent,
            getSessionProjection,
            applySessions: (sessions) => {
                if (!shouldContinueMessage()) return;
                enqueueSocketSessionApplyGuarded(applySessions, sessions, shouldContinueMessage);
            },
            fetchSessions: () => {
                if (!shouldContinue()) return;
                fetchSessions();
            },
            requestSessionShellRefresh: (sessionId) => {
                if (!shouldContinue()) return;
                requestTargetedSessionHydration({ sessionId, sourceServerId,
                    reason: 'socket-update-attention-unknown', hydrateSessionById, invalidateSessions: fetchSessions, refreshSessionRows });
            },
            applyCacheOnlySessionProjectionPatch: ({ sessionId, updateData, rawMessage, messageSeq }) => {
                if (!shouldContinue()) return false;
                const address = getProjectionAddress(sessionId);
                if (!address) return false;
                return applyCacheOnlyDurableMessageProjectionPatch({
                    address,
                    updateData,
                    rawMessage,
                    messageSeq,
                    shouldContinue,
                });
            },
            applyMessages: (sessionId, messages) => {
                if (!shouldContinueMessage()) return;
                applyMessages(sessionId, messages);
            },
            enqueueMessages: (sessionId, messages) => socketMessageApplyCoalescer.enqueue(sessionId, messages, {
                shouldContinue: shouldContinueMessage,
                callbacks: messageApplyCallbacks,
            }),
            onSessionListMessage,
            rawMessageNormalizationState: getSocketRawMessageNormalizationState(updateData.body.sid, sourceServerId),
            transcriptStreamSegmentAssembler: socketTranscriptStreamSegmentAssembler,
            isMutableToolCall: (sessionId, toolUseId) => storage.getState().isMutableToolCall(sessionId, toolUseId),
            invalidateScmStatus: (sessionId) => scmStatusSync.invalidateFromMutation(sessionId, sourceServerId),
            isSessionMessagesLoaded,
            isSessionActivelyViewed: (sessionId) => isSessionSurfaceVisible(sessionId, sourceServerId),
            isSessionFullContentConsumerActive: () => messageHasFullContentConsumer,
            getSessionMaterializedMaxSeq: getSessionMaterializedMaxSeqForGapDetection,
            markSessionMaterializedMaxSeq,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
            markSessionTranscriptStale,
            onTranscriptSkippedDurableMessage: ({ sessionId, rawMessage }) => {
                if (!shouldContinue()) return;
                void deliverHiddenSessionScmMutationSignal({
                    sessionId,
                    sessionEncryptionMode: getSessionApplyBaseForSource(sessionId)?.encryptionMode ?? getSessionProjection(sessionId)?.encryptionMode ?? 'e2ee',
                    serverId: sourceServerId,
                    rawMessage,
                    shouldContinue,
                    getSessionEncryption: (targetSessionId) => sessionContentReader?.getSessionEncryption(targetSessionId) ?? null,
                });
            },
            onMessageGapDetected,
            onTaskLifecycleEvent: onTaskLifecycleEvent
                ? (sessionId, event) => {
                    if (!shouldContinue()) return;
                    onTaskLifecycleEvent(sessionId, event);
                }
                : undefined,
        }));
    } else if (updateData.body.t === 'message-updated') {
        if (isPlainSessionBlockedByClientRequirement(updateData.body.sid)) return;
        const getSessionMaterializedMaxSeqForGapDetection = (sessionId: string) =>
            Math.max(
                getSessionMaterializedMaxSeq(sessionId),
                socketMessageApplyCoalescer.getQueuedMaxSeq(sessionId),
            );

        await trackSessionMessageMaterialization(updateData.body.sid, handleMessageUpdatedSocketUpdate({
            updateData,
            serverId: sourceServerId,
            shouldContinue: shouldContinueMessage,
            getSessionEncryption: (sessionId) => sessionContentReader?.getSessionEncryption(sessionId) ?? null,
            getSession: getSessionApplyBaseForSource,
            hydrateSessionAgent: params.hydrateSessionAgent,
            getSessionProjection,
            applySessions: (sessions) => {
                if (!shouldContinueMessage()) return;
                enqueueSocketSessionApplyGuarded(applySessions, sessions, shouldContinueMessage);
            },
            fetchSessions: () => {
                if (!shouldContinue()) return;
                fetchSessions();
            },
            requestSessionShellRefresh: (sessionId) => {
                if (!shouldContinue()) return;
                requestTargetedSessionHydration({ sessionId, sourceServerId,
                    reason: 'socket-update-attention-unknown', hydrateSessionById, invalidateSessions: fetchSessions, refreshSessionRows });
            },
            applyCacheOnlySessionProjectionPatch: ({ sessionId, updateData, rawMessage, messageSeq }) => {
                if (!shouldContinue()) return false;
                const address = getProjectionAddress(sessionId);
                if (!address) return false;
                return applyCacheOnlyDurableMessageProjectionPatch({
                    address,
                    updateData,
                    rawMessage,
                    messageSeq,
                    shouldContinue,
                });
            },
            applyMessages: (sessionId, messages) => {
                if (!shouldContinueMessage()) return;
                // A pushed row that still waits for its frame goes only here, where the update replaces it.
                // An update this page cannot apply (a bodyless notice, no consumer) leaves it in the queue.
                socketMessageApplyCoalescer.dropQueuedMessageIds(sessionId, messages.map(({ id }) => id));
                applyMessages(sessionId, messages);
            },
            sessionReceivedMessages,
            onNormalizedMessagesApplied: (sessionId, messages) => ingestWorkspaceMutationMessages(sessionId, messages, sourceServerId),
            onSessionListMessage,
            rawMessageNormalizationState: getSocketRawMessageNormalizationState(updateData.body.sid, sourceServerId),
            transcriptStreamSegmentAssembler: socketTranscriptStreamSegmentAssembler,
            isMutableToolCall: (sessionId, toolUseId) => storage.getState().isMutableToolCall(sessionId, toolUseId),
            invalidateScmStatus: (sessionId) => scmStatusSync.invalidateFromMutation(sessionId, sourceServerId),
            isSessionMessagesLoaded,
            isSessionActivelyViewed: (sessionId) => isSessionSurfaceVisible(sessionId, sourceServerId),
            isSessionFullContentConsumerActive: () => messageHasFullContentConsumer,
            getSessionMaterializedMaxSeq: getSessionMaterializedMaxSeqForGapDetection,
            markSessionMaterializedMaxSeq,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
            markSessionTranscriptStale,
            onTranscriptSkippedDurableMessage: ({ sessionId, rawMessage }) => {
                if (!shouldContinue()) return;
                void deliverHiddenSessionScmMutationSignal({
                    sessionId,
                    sessionEncryptionMode: getSessionApplyBaseForSource(sessionId)?.encryptionMode ?? getSessionProjection(sessionId)?.encryptionMode ?? 'e2ee',
                    serverId: sourceServerId,
                    rawMessage,
                    shouldContinue,
                    getSessionEncryption: (targetSessionId) => sessionContentReader?.getSessionEncryption(targetSessionId) ?? null,
                });
            },
            onMessageGapDetected,
            onTaskLifecycleEvent: onTaskLifecycleEvent
                ? (sessionId, event) => {
                    if (!shouldContinue()) return;
                    onTaskLifecycleEvent(sessionId, event);
                }
                : undefined,
        }));
    } else if (updateData.body.t === 'new-session') {
        if (isPlainSessionBlockedByClientRequirement(
            updateData.body.id,
            updateData.body.encryptionMode === 'plain' ? 'plain' : 'e2ee',
        )) return;
        log.log('🆕 New session update received');
        if (!shouldContinue()) return;
        const socketSessionId = readSocketSessionId(updateData.body);
        if (!socketSessionId || !isCacheOnlySessionHydrationAnchorActive(socketSessionId, sourceServerId)) {
            // Without a content consumer the new row is gathered and placed by the row owner.
            requestTargetedSessionHydration({
                sessionId: socketSessionId,
                sourceServerId,
                reason: 'socket-update-missing-session',
                invalidateSessions,
                refreshSessionRows,
            });
            return;
        }
        const wasSessionKnown = Boolean(socketSessionId && getSocketSessionApplyBase(socketSessionId));
        const nextSession = await buildNewSessionFromSocketUpdate({
            updateBody: updateData.body,
            updateSeq: updateData.seq,
            updateCreatedAt: updateData.createdAt,
            sourceServerId,
            encryption,
            shouldContinue,
        });
        if (!shouldContinue()) return;
        if (nextSession) {
            applySessionsAfterFlushingQueued(applySessions, [nextSession]);
            if (!wasSessionKnown && shouldContinue()) {
                hydrateSessionById?.(nextSession.id, 'socket-new-session-reconcile');
            }
            return;
        }
        requestTargetedSessionHydration({
            sessionId: socketSessionId,
            sourceServerId,
            reason: 'socket-update-missing-session',
            hydrateSessionById,
            invalidateSessions,
            refreshSessionRows,
        });
    } else if (updateData.body.t === 'delete-session') {
        log.log('🗑️ Delete session update received');
        handleDeleteSessionSocketUpdate({
            sessionId: updateData.body.sid,
            serverId: projectionServerId,
            authoritativeDeletion: true,
            accountScope: params.credentials ? homeAccountCredentialScope(projectionServerId, params.credentials.token) : undefined,
            dropSocketSessionWork: (sessionId, retireActiveCarrier) => dropSocketSessionWork(sessionId, projectionServerId, retireActiveCarrier),
            invalidateSessionHydration,
            resetSessionTranscriptState,
            deleteSession: (sessionId, serverId) => storage.getState().deleteSession(sessionId, serverId),
            removeSessionEncryption: (sessionId) => sessionContentReader?.removeSessionEncryption(sessionId),
            removeProjectManagerSession: (sessionId) => projectManager.removeSession(sessionId),
            clearScmStatusForSession: (sessionId, carrierServerId) => scmStatusSync.clearForSession(sessionId, carrierServerId),
            log,
        });
    } else if (updateData.body.t === 'pending-changed') {
        const sessionId = updateData.body.sid;
        const pendingPatch = buildPendingChangedSessionPatch(updateData.body);
        // The SESSION-LEVEL count is applied in ARRIVAL ORDER, before the barrier below can yield.
        // It is a whole-session write through `socketSessionApplyCoalescer` and the next body builds
        // on the queued session (`getSocketSessionApplyBase`), so deferring it would let a newer
        // `pending-changed` apply first and then be overwritten by this older, smaller count.
        // Only the ROW RETIREMENT has to wait for the messages it is the receipt for.
        const session = getSessionApplyBaseForSource(sessionId);
        const counts = updateData.body.remainingNativeRequestCountsV1;
        if (!session) {
            const address = getProjectionAddress(sessionId);
            const cachedRenderable = address ? readSessionListRenderable(address) : undefined;
            if (address && cachedRenderable) {
                const viewer = resolveSessionViewerProjectionUpdate(undefined, cachedRenderable.viewer, counts);
                applySessionListRenderablePatches([
                    {
                        address,
                        patch: viewer === cachedRenderable.viewer ? pendingPatch : { ...pendingPatch, viewer },
                    },
                ]);
                requestVisibleCacheOnlySessionHydration({
                    sessionId,
                    sourceServerId,
                    hydrateSessionById,
                    invalidateSessions,
                });
            } else if (shouldContinue()) {
                requestTargetedSessionHydration({
                    sessionId,
                    sourceServerId,
                    reason: 'socket-update-missing-session',
                    hydrateSessionById,
                    invalidateSessions,
                    refreshSessionRows,
                });
            }
        } else {
            enqueueSocketSessionApplyGuarded(applySessions, [{
                ...session,
                ...pendingPatch,
                viewer: resolveSessionViewerProjectionUpdate(undefined, session.viewer, counts),
            }], shouldContinue);
            // Publish the receipt frontier before yielding or starting its recipient refresh.
            flushQueuedSocketSessionApplies(applySessions, [sessionId]);
        }

        // `pendingCount` is the MAIN queue's count; a Run-scoped body carries the target it speaks
        // for, and that target's receipt is its own snapshot refresh (the store keeps Run rows out
        // of the main-count prune below).
        const pendingRecipient = readPendingChangedRecipient(updateData.body);
        if (pendingRecipient && refreshPendingForRecipient) {
            fireAndForget(refreshPendingForRecipient(sessionId, pendingRecipient), {
                tag: 'socket.pendingChanged.refreshPendingForRecipient',
                logError: false,
            });
        }

        if (pendingPatch.pendingCount === 0) {
            // An empty queue is the RECEIPT for messages this client may still be materializing.
            // Retiring the pending rows first publishes a transcript frame carrying neither the
            // pending row nor its committed twin. See the barrier's contract above.
            await settleReceivedSessionMessages(sessionId);
            if (!shouldContinue()) return;
            storage.getState().pruneServerPendingMessages(sessionId);
        }
    } else if (updateData.body.t === 'update-session') {
        const state = storage.getState();
        const session = getSessionApplyBaseForSource(updateData.body.id);
        const metadataOmitted = updateData.body.metadataDocument === 'omitted';
        const hasInlineMetadata = updateData.body.metadata != null;
        const metadataRowVisible = (metadataOmitted || hasInlineMetadata)
            && isSessionListRowVisible(updateData.body.id, sourceServerId);
        const projectionAddress = getProjectionAddress(updateData.body.id);
        const projection = session ?? (projectionAddress ? readSessionListRenderable(projectionAddress) : undefined);
        const observed = projection?.[SESSION_LIST_DOCUMENT_ADMISSION];
        const metadataObservationAdvances = metadataOmitted && compareSessionMetadataRevisions({
            incomingLayoutVersion: updateData.body.metadataLayoutVersion,
            incomingMetadataVersion: updateData.body.metadataVersion,
            storedLayoutVersion: observed?.observedMetadataLayoutVersion ?? projection?.metadataLayoutVersion,
            storedMetadataVersion: observed?.observedMetadataVersion ?? projection?.metadataVersion,
        }) > 0;
        if (metadataObservationAdvances) {
            markSessionStateHydrationDeferred?.(updateData.body.id);
            if (projection && (metadataRowVisible
                || isCacheOnlySessionHydrationAnchorActive(updateData.body.id, sourceServerId))) {
                hydrateSessionById?.(updateData.body.id, 'socket-update-owner-metadata');
            }
        }
        const runtimeActivitySessionId = typeof updateData.body.id === 'string' ? updateData.body.id : null;
        const onRuntimeActivityResyncRequired: SessionRuntimeActivityResyncHandler = () => {
            if (!shouldContinue()) return;
            requestTargetedSessionHydration({
                sessionId: runtimeActivitySessionId,
                sourceServerId,
                reason: 'socket-update-runtime-activity-conflict',
                hydrateSessionById,
                invalidateSessions,
                refreshSessionRows,
            });
        };
        const onResponsibilityResyncRequired = () => {
            if (!shouldContinue()) return;
            requestTargetedSessionHydration({
                sessionId: runtimeActivitySessionId,
                sourceServerId,
                reason: 'socket-update-responsibility-invalid',
                hydrateSessionById,
                invalidateSessions,
                refreshSessionRows,
            });
        };
        if (!session) {
            const address = getProjectionAddress(updateData.body.id);
            const cachedRenderable = address ? readSessionListRenderable(address) : undefined;
            if (!address || !cachedRenderable) {
                if (!shouldContinue()) return;
                requestTargetedSessionHydration({
                    sessionId: updateData.body.id,
                    sourceServerId,
                    reason: 'socket-update-missing-session',
                    hydrateSessionById,
                    invalidateSessions,
                    refreshSessionRows,
                });
                return;
            }

            if (isPlainSessionBlockedByClientRequirement(
                updateData.body.id,
                cachedRenderable.encryptionMode === 'plain' ? 'plain' : 'e2ee',
            )) {
                if (!hasSafeCacheOnlySessionProjectionFields(updateData.body)) return;
                const renderablePatch = buildCacheOnlySessionProjectionPatch({
                    renderable: cachedRenderable,
                    updateBody: updateData.body,
                    updateSeq: updateData.seq,
                    updateCreatedAt: updateData.createdAt,
                    onRuntimeActivityResyncRequired,
                });
                applyCacheOnlySessionUpdateProjectionPatch({
                    address,
                    renderable: cachedRenderable,
                    patch: renderablePatch,
                    requestMetadataLayoutVersion: updateData.body.metadataLayoutVersion,
                    updateSeq: updateData.seq,
                    shouldContinue,
                });
                return;
            }

            const hasStatePayload = Boolean(updateData.body.metadata || updateData.body.agentState);
            const contentDemanded = isCacheOnlySessionHydrationAnchorActive(updateData.body.id, sourceServerId);
            const sessionEncryption = sessionContentReader?.getSessionEncryption(updateData.body.id) ?? null;
            const shouldHydrateMetadata = hasInlineMetadata && (contentDemanded || (metadataRowVisible
                && (cachedRenderable.encryptionMode === 'plain' || sessionEncryption !== null)));
            if (!metadataOmitted && contentDemanded && hasStatePayload && sessionEncryption && updateData.body.metadata == null) {
                if (!shouldContinue()) return;
                requestTargetedSessionHydration({
                    sessionId: updateData.body.id,
                    sourceServerId,
                    reason: 'socket-update-unpatchable',
                    hydrateSessionById,
                    invalidateSessions,
                    refreshSessionRows,
                });
                return;
            }
            const renderablePatch = !hasStatePayload && hasSafeCacheOnlySessionProjectionFields(updateData.body)
                ? buildCacheOnlySessionProjectionPatch({
                    renderable: cachedRenderable,
                    updateBody: updateData.body,
                    updateSeq: updateData.seq,
                    updateCreatedAt: updateData.createdAt,
                    onRuntimeActivityResyncRequired,
                })
                : await buildUpdatedSessionListRenderablePatchFromSocketUpdate({
                    renderable: cachedRenderable,
                    updateBody: updateData.body,
                    updateSeq: updateData.seq,
                    updateCreatedAt: updateData.createdAt,
                    sessionEncryption,
                    onRuntimeActivityResyncRequired,
                    onResponsibilityResyncRequired,
                    hydrateState: {
                        metadata: shouldHydrateMetadata,
                        agentState: false,
                    },
                });
            const readySeq = shouldReportReadyProjectionAdvance(cachedRenderable, updateData.body.latestReadyEventSeq);
            if (!shouldContinue()) return;
            const requests = updateData.body.newAgentRequests?.length
                && updateData.seq > (cacheOnlySessionUpdateSeqByAddress.get(sessionAddressKey(address)) ?? 0)
                ? readNewAgentRequests(updateData.body, readSessionListRenderable(address))
                : undefined;
            applyCacheOnlySessionUpdateProjectionPatch({
                address,
                renderable: cachedRenderable,
                patch: renderablePatch,
                requestMetadataLayoutVersion: updateData.body.metadataLayoutVersion,
                updateSeq: updateData.seq,
                urgent: requests !== undefined,
                shouldContinue,
            });
            if (requests) announceAgentRequests(address, describeAgentRequests(requests, updateData.body.newAgentRequestCreatedAtById));
            if ((hasInlineMetadata && !shouldHydrateMetadata) || updateData.body.agentState != null) {
                markSessionStateHydrationDeferred?.(updateData.body.id);
            }
            // Undemanded encrypted metadata is re-read for this row alone by the row owner.
            if (hasInlineMetadata && !shouldHydrateMetadata) requestTargetedSessionHydration({
                sessionId: updateData.body.id,
                sourceServerId,
                reason: 'socket-update-missing-session',
                invalidateSessions,
                refreshSessionRows,
            });
            if (!metadataOmitted) requestVisibleCacheOnlySessionHydration({
                sessionId: updateData.body.id,
                sourceServerId,
                hydrateSessionById,
                invalidateSessions,
            });
            if (readySeq !== null) {
                onReadyProjectionAdvance?.(updateData.body.id, readySeq, updateData.body.latestReadyEventLocalId);
            }
            const nextRenderable = { ...cachedRenderable, ...renderablePatch };
            if (isNewTurnFailure(cachedRenderable, nextRenderable)) {
                onTurnFailed?.(updateData.body.id, nextRenderable.lastRuntimeIssue?.code ?? null);
            }
            return;
        }

        const fullContentConsumerActive = isSessionFullContentConsumerActiveForRealtime(updateData.body.id, sourceServerId);
        const sessionEncryptionMode: 'e2ee' | 'plain' = session.encryptionMode === 'plain' ? 'plain' : 'e2ee';
        const clientAllowsSessionContent = isUiSessionEncryptionModeAllowed({
            mode: sessionEncryptionMode,
            requirement: resolveUiClientEncryptionRequirement({
                syncedSettings: state.settings,
                localSettings: state.settings,
            }),
        });
        const sessionEncryption = sessionEncryptionMode === 'plain'
            ? null
            : sessionContentReader?.getSessionEncryption(updateData.body.id) ?? null;
        const shouldHydrateMetadata =
            clientAllowsSessionContent
            && hasInlineMetadata
            && (metadataRowVisible || isCacheOnlySessionHydrationAnchorActive(updateData.body.id, sourceServerId))
            && (
                sessionEncryptionMode === 'plain'
                || sessionEncryption != null
            );
        const shouldHydrateAgentState =
            clientAllowsSessionContent
            && updateData.body.agentState != null
            && (
                sessionEncryptionMode === 'plain'
                || sessionEncryption != null
            )
            && (
                fullContentConsumerActive
                // Visible metadata/awareness consumers need request identities and settlements,
                // even when the public counters stay zero. This does not consume a transcript.
                || isSessionListRowVisible(updateData.body.id, sourceServerId, 'session')
                || shouldHydrateAgentStateForHiddenSession({
                    session,
                    updateBody: updateData.body,
                })
            );
        const shouldHydrateSessionState = shouldHydrateMetadata || shouldHydrateAgentState;
        if (
            (updateData.body.metadata != null && !shouldHydrateMetadata)
            || (updateData.body.agentState != null && !shouldHydrateAgentState)
        ) {
            markSessionStateHydrationDeferred?.(updateData.body.id);
        }
        if (sessionEncryptionMode === 'e2ee' && shouldHydrateSessionState && !sessionEncryption) {
            console.error(`Session encryption not found for ${updateData.body.id} - this should never happen`);
            return;
        }

        const resolvedUpdate = shouldHydrateSessionState
            ? await buildUpdatedSessionFromSocketUpdate({
                session,
                getCurrentSession: () => getSessionApplyBaseForSource(session.id) ?? session,
                updateBody: updateData.body,
                updateSeq: updateData.seq,
                updateCreatedAt: updateData.createdAt,
                sessionEncryption,
                onRuntimeActivityResyncRequired,
                onResponsibilityResyncRequired,
                hydrateState: {
                    metadata: shouldHydrateMetadata,
                    agentState: shouldHydrateAgentState,
                },
            })
            : {
                nextSession: buildUpdatedSessionProjectionFromSocketUpdate({
                    session,
                    updateBody: updateData.body,
                    updateSeq: updateData.seq,
                    updateCreatedAt: updateData.createdAt,
                    onRuntimeActivityResyncRequired,
                    onResponsibilityResyncRequired,
                }),
            };
        if (!shouldContinue()) return;
        const currentSession = getSessionApplyBaseForSource(updateData.body.id) ?? session;
        const sourceRequestTuple = {
            ...resolvedUpdate.nextSession,
            metadataLayoutVersion: updateData.body.metadataLayoutVersion,
            agentStateVersion: updateData.body.agentState?.version ?? resolvedUpdate.nextSession.agentStateVersion,
        };
        const tupleApplyCurrentness = classifySessionTupleApplyCurrentness(currentSession, sourceRequestTuple);
        let nextSession = reconcileSessionLifecycleProjection(currentSession,
            reconcileSessionTupleProjection(currentSession, resolvedUpdate.nextSession));
        const currentViewer = resolveSessionViewerProjectionUpdate(updateData.body.viewer, currentSession.viewer,
            updateData.body.remainingNativeRequestCountsV1, updateData.body);
        if (nextSession.viewer !== currentViewer) nextSession = { ...nextSession, viewer: currentViewer };
        if (updateData.body.metadataDocument === 'omitted') {
            const admission = observeSessionListDocumentVersions(nextSession[SESSION_LIST_DOCUMENT_ADMISSION], {
                metadataVersion: updateData.body.metadataVersion, metadataLayoutVersion: updateData.body.metadataLayoutVersion,
            });
            if (admission) nextSession = { ...nextSession, [SESSION_LIST_DOCUMENT_ADMISSION]: admission };
        }
        if (shouldPreserveSessionRequestProjection(currentSession, sourceRequestTuple)) {
            nextSession = { ...nextSession,
                agentState: currentSession.agentState, agentStateVersion: currentSession.agentStateVersion,
                pendingPermissionRequestCount: currentSession.pendingPermissionRequestCount,
                pendingUserActionRequestCount: currentSession.pendingUserActionRequestCount,
                pendingRequestObservedAt: currentSession.pendingRequestObservedAt,
            };
        }
        const address = getProjectionAddress(currentSession.id);
        let currentRenderable = address ? readSessionListRenderable(address) : undefined;
        const previousRenderable = currentRenderable;
        const requests = updateData.body.newAgentRequests?.length && clientAllowsSessionContent
            && (!address || updateData.seq > (cacheOnlySessionUpdateSeqByAddress.get(sessionAddressKey(address)) ?? 0))
            && (!currentRenderable || readNewAgentRequests(updateData.body, currentRenderable))
            ? readNewAgentRequests(updateData.body, currentSession)
            : undefined;
        if ((!fullContentConsumerActive || (sessionEncryptionMode === 'e2ee' && !sessionEncryption))
            && updateData.body.agentState && address && currentRenderable
            && (typeof updateData.body.pendingPermissionRequestCount === 'number'
                || typeof updateData.body.pendingUserActionRequestCount === 'number')) {
            applyCacheOnlySessionUpdateProjectionPatch({ address, renderable: currentRenderable,
                patch: buildCacheOnlySessionProjectionPatch({ renderable: currentRenderable,
                    updateBody: updateData.body, updateSeq: updateData.seq, updateCreatedAt: updateData.createdAt,
                    onRuntimeActivityResyncRequired }),
                updateSeq: updateData.seq, shouldContinue,
                urgent: requests !== undefined,
                requestMetadataLayoutVersion: updateData.body.metadataLayoutVersion,
            });
        }
        currentRenderable = address ? readSessionListRenderable(address) : undefined;
        if (shouldPreserveSessionRequestProjection(currentRenderable, sourceRequestTuple)) {
            // Public counts can advance while hidden or unavailable detail is retained.
            nextSession = { ...nextSession,
                agentState: currentSession.agentState, agentStateVersion: currentSession.agentStateVersion,
                pendingPermissionRequestCount: currentSession.pendingPermissionRequestCount,
                pendingUserActionRequestCount: currentSession.pendingUserActionRequestCount,
                pendingRequestObservedAt: currentSession.pendingRequestObservedAt,
            };
        }
        const agentState = nextSession.agentState;
        const readySeq = shouldReportReadyProjectionAdvance(currentSession, nextSession.latestReadyEventSeq);
        enqueueSocketSessionApplyGuarded(applySessions, [nextSession], shouldContinue);
        if (readySeq !== null || requests || isTurnEndOrNewRequest(currentSession, nextSession)) {
            // The user acts on these at once: publish them, and everything queued before them,
            // without waiting for the streaming frame.
            socketApplyFrame.flushNow();
        }
        // An omitted owner envelope carried forward at the next revision is already current.
        const shouldRefreshLayout1OwnerMetadata =
            updateData.body.metadata != null
            && !('ownerMetadataCarried' in resolvedUpdate && resolvedUpdate.ownerMetadataCarried)
            && isCacheOnlySessionHydrationAnchorActive(updateData.body.id, sourceServerId)
            && isSessionAccessOwner(session.access, session.accessLevel)
            && (
                session.metadataLayoutVersion === 1
                || updateData.body.metadataLayoutVersion === 1
            );
        const shouldRefreshTurnsProjection =
            shouldHydrateTurnsProjectionForSessionUpdate({
                updateBody: updateData.body,
                currentArchivedAt: currentSession.archivedAt,
                fullContentConsumerActive,
                heldTurnsNeedRefresh: nextSession.sessionTurns?.turns.some(turn => turn.status === 'waiting') === true
                    || Object.values(nextSession.agentState?.requests ?? {}).some(request => {
                        const turnId = typeof request.turnId === 'string' ? request.turnId.trim() : '';
                        if (!turnId) return false;
                        if (nextSession.latestTurnId === turnId && nextSession.latestTurnStatus === 'cancelled') return false;
                        return !nextSession.sessionTurns?.turns.some(turn => turn.turnId === turnId && turn.status === 'cancelled');
                    }),
            });
        const shouldRefreshCurrentLayout1OwnerMetadata =
            shouldRefreshLayout1OwnerMetadata
            && tupleApplyCurrentness.metadataCurrent;
        if (shouldRefreshCurrentLayout1OwnerMetadata || shouldRefreshTurnsProjection) {
            requestTargetedSessionHydration({
                sessionId: updateData.body.id,
                sourceServerId,
                heldProjectionDemand: shouldRefreshTurnsProjection,
                reason: shouldRefreshCurrentLayout1OwnerMetadata
                    ? 'socket-update-owner-metadata'
                    : 'socket-update-turn-projection',
                hydrateSessionById,
                invalidateSessions,
                refreshSessionRows,
            });
        }
        if (readySeq !== null) {
            onReadyProjectionAdvance?.(updateData.body.id, readySeq, updateData.body.latestReadyEventLocalId);
        }
        if (isNewTurnFailure(currentSession, nextSession)) {
            onTurnFailed?.(updateData.body.id, nextSession.lastRuntimeIssue?.code ?? null);
        }
        if (requests) {
            announceAgentRequests(address, describeAgentRequests(requests, updateData.body.newAgentRequestCreatedAtById, shouldHydrateAgentState ? agentState : undefined));
        } else if (!updateData.body.newAgentRequests && shouldHydrateAgentState && tupleApplyCurrentness.agentStateCurrent
            && currentSession.agentState && (!previousRenderable || previousRenderable.agentStateVersion <= currentSession.agentStateVersion)) {
            announceAgentRequests(address, deriveNewAgentRequests(currentSession.agentState.requests, agentState?.requests));
        }

        // Agent state updates can be very frequent and are not a reliable proxy for SCM changes.
        // SCM refresh cadence is handled by screen-scoped intervals (session/files views) and
        // by explicit invalidations after SCM mutations.
        if (
            shouldHydrateSessionState
            && updateData.body.agentState
            && tupleApplyCurrentness.agentStateCurrent
        ) {
            // Check for new permission requests and notify voice assistant
            reportNewAgentRequestsFromSessionTransition(
                { id: updateData.body.id, serverId: sourceServerId ?? session.serverId, agentState: currentSession.agentState ?? null },
                { id: updateData.body.id, serverId: sourceServerId ?? session.serverId, agentState: agentState ?? null },
            );

            // Re-fetch messages when control returns to mobile (local -> remote mode switch)
            // This catches up on any messages that were exchanged while desktop had control
            const wasControlledByUser = currentSession.agentState?.controlledByUser;
            const isNowControlledByUser = agentState?.controlledByUser;
            if (didControlReturnToMobile(wasControlledByUser, isNowControlledByUser)) {
                writeSyncDebugLog(log, `🔄 Control returned to mobile for session ${updateData.body.id}, re-fetching messages`);
                if (!shouldContinue()) return;
                onSessionVisible(updateData.body.id);
            }
        }
    } else if (updateData.body.t === 'update-account') {
        if (!shouldContinue()) return;
        const accountUpdate = updateData.body;
        const currentProfile = storage.getState().profile;

        await handleUpdateAccountSocketUpdate({
            accountUpdate,
            updateCreatedAt: updateData.createdAt,
            updateSeq: updateData.seq,
            recordPushedAccountSettingsCursor: recordPushedSelfContainedAccountSettingsCursor,
            currentProfile,
            encryption,
            credentials: params.credentials,
            settingsSecretsKey: params.settingsSecretsKey,
            settingsSecretsReadKeys: params.settingsSecretsReadKeys,
            settingsScope,
            shouldContinue,
            applyProfile: (profile) => {
                if (!shouldContinue()) return;
                if (settingsScope) {
                    storage.getState().applyProfileForScope(settingsScope, profile);
                    return;
                }
                storage.getState().applyProfile(profile);
            },
            applySettings: (settings, version) => {
                if (!shouldContinue()) return;
                storage.getState().applySettings(settings, version, accountUpdate.remoteAlertPolicyStatus);
            },
            applySettingsForScope: (scope, settings, version) =>
                shouldContinue() ? storage.getState().applySettingsForScope(scope, settings, version, accountUpdate.remoteAlertPolicyStatus, params.getPendingSettings?.()) : undefined,
            getLocalSettings: () => storage.getState().settings,
            log,
        });
    } else if (updateData.body.t === 'new-machine') {
        log.log('🖥️ New machine update received');
        const machineUpdate = updateData.body;
        const machineId = machineUpdate.machineId;
        const existingMachine = storage.getState().machines[machineId];
        if (existingMachine && (machineUpdate.metadataVersion < existingMachine.metadataVersion
            || machineUpdate.daemonStateVersion < readObservedMachineDaemonStateVersion(existingMachine))) {
            invalidateMachines(machineId);
            return;
        }

        // Initialize machine encryption immediately when possible so the subsequent
        // update-machine event (emitted for backward compatibility) can be decrypted
        // without racing a full machines refresh.
        //
        // NOTE: When the dataEncryptionKey is null, we still initialize with null so
        // the machine has a fallback encryptor available (legacy path).
        const publishedDataEncryptionKey = machineUpdate.dataEncryptionKey;
        let viewerAccountId: string | null = null;
        try { if (params.credentials) viewerAccountId = parseToken(params.credentials.token); } catch { /* No owner fallback without a verified Account identity. */ }
        const previousContext = encryption?.getMachineEncryptionContext(machineId);
        const machineContext = encryption?.captureMachineEncryptionContext(machineId, readMachineEncryptionContextInput(machineUpdate, viewerAccountId));
        const isMachineCurrent = () => shouldContinue() && machineContext?.isCurrent() !== false;
        // Registration may be replayed while the census opens this same key or
        // after it has hydrated. Reuse the content-patch owner instead of
        // replacing its current content with a registration placeholder.
        if (existingMachine && machineContext && machineContext === previousContext) {
            const keyBasis = MachineKeyBasisStoredReadV1Schema.safeParse(machineUpdate.keyBasis);
            const updatedMachine = await buildUpdatedMachineFromSocketUpdate({
                existingMachine,
                machineUpdate: {
                    ...machineUpdate,
                    metadata: { version: machineUpdate.metadataVersion, value: machineUpdate.metadata },
                    daemonState: { version: machineUpdate.daemonStateVersion, value: machineUpdate.daemonState },
                },
                updateSeq: updateData.seq,
                updateCreatedAt: updateData.createdAt,
                ...(keyBasis.success ? { keyBasis: keyBasis.data } : {}),
                getMachineEncryption: (id) => encryption?.getMachineEncryption(id) ?? null,
            });
            if (!isMachineCurrent()) return;
            if (updatedMachine && storage.getState().machines[machineId] === existingMachine) {
                const access = AccessibleMachineAccessStoredReadV1Schema.safeParse(machineUpdate.access);
                storage.getState().applyMachines([{
                    ...updatedMachine,
                    ...(access.success ? { access: access.data, isShared: access.data.custodian.accountId !== viewerAccountId } : {}),
                }], false, { sourceServerId });
                if ((updatedMachine.storageMode === 'plain' && readMachineInventoryRowReadiness(updatedMachine) === 'available')
                    || encryption?.getMachineEncryption(machineId)) {
                    return;
                }
            }
            invalidateMachines(machineId);
            return;
        }
        let decryptedDataKey: Uint8Array | null = null;
        if (
            encryption
            && typeof publishedDataEncryptionKey === 'string'
            && !isPlainMachineDataKeyMarker(publishedDataEncryptionKey)
        ) {
            try {
                decryptedDataKey = await encryption.decryptEncryptionKey(publishedDataEncryptionKey, {
                    serverId: params.sourceServerId,
                    accountId: viewerAccountId ?? undefined,
                    dataKeyPurpose: 'machine',
                    shouldContinue: isMachineCurrent,
                });
            } catch (error) {
                // A cancelled opening publishes no locked placeholder for a key nobody
                // refused; the canonical refresh owns this Machine's row.
                if (isDataKeyOpeningCancelled(error)) {
                    invalidateMachines(machineId);
                    return;
                }
                // A present envelope is authoritative. The full Machine refresh
                // may recover it, but this socket hint must never fall back.
            }
        }
        // The hint seeds Machine encryption before the full refresh, so it runs
        // the same trusted classification that refresh does: a Home relabelling
        // a Runner `persistent` here must not slip a key it chose into the cache.
        const runnerTrust = params.credentials
            ? await resolveRunnerMachineContentKeyTrustV1({
                credentials: params.credentials,
                homeServerIdentityId: params.sourceServerId,
                machineId,
            })
            : null;
        let expectedAccountMode: 'plain' | 'e2ee' | undefined;
        if (machineUpdate.access === undefined) {
            try {
                expectedAccountMode = params.readAccountMode
                    ? await params.readAccountMode()
                    : machineUpdate.storageMode === 'plain' || machineUpdate.storageMode === 'e2ee'
                        ? machineUpdate.storageMode : undefined;
            } catch { /* Refuse the hint; the canonical refresh can recover unavailable Account facts. */ }
        }
        let keyResolution = (machineUpdate.access === undefined && expectedAccountMode === undefined)
            || (!runnerTrust && encryption && !isPlainMachineDataKeyMarker(publishedDataEncryptionKey))
            ? { status: 'unavailable' as const }
            : await resolvePublishedMachineDataEncryptionKeyV1({
            machine: {
                id: machineId,
                kind: machineUpdate.kind,
                // The `new-machine` body is a passthrough envelope: the installation
                // id is present only on Homes that publish it, and arrives untyped.
                installationId: typeof machineUpdate.installationId === 'string' ? machineUpdate.installationId : null,
                dataEncryptionKey: publishedDataEncryptionKey,
                runnerContentKeyBinding: machineUpdate.runnerContentKeyBinding,
                access: machineUpdate.access,
            },
            openedDataEncryptionKey: decryptedDataKey,
            viewerAccountId: viewerAccountId ?? undefined,
            ...(expectedAccountMode ? { expectedAccountMode } : {}),
            ...(runnerTrust ? { expectedRunnerBinding: runnerTrust.expectedRunnerBinding } : {}),
            ...(runnerTrust?.trustedMachineKind ? { trustedMachineKind: runnerTrust.trustedMachineKind } : {}),
        });
        if (!isMachineCurrent()) return;
        if (keyResolution.status === 'plain' && params.credentials) {
            try {
                admitMachineRowPlainMode({
                    access: machineUpdate.access,
                    viewerAccountId: viewerAccountId ?? undefined,
                    custody: readAccountE2eeCustody(params.credentials),
                });
            } catch {
                keyResolution = { status: 'unavailable' };
            }
        }
        if (encryption) {
            const machineKeys = new Map<string, Uint8Array | null>();
            const unavailableMachineIds = new Set<string>();
            if (keyResolution.status === 'legacy') machineKeys.set(machineId, null);
            if (keyResolution.status === 'e2ee') machineKeys.set(machineId, keyResolution.dataKey);
            if (keyResolution.status === 'unavailable' || keyResolution.status === 'plain') unavailableMachineIds.add(machineId);
            await encryption.initializeMachines(machineKeys, unavailableMachineIds, { isMachineCurrent });
        }
        if (!isMachineCurrent()) return;

        // Apply a placeholder immediately so UI state (e.g. onboarding) can react
        // even if machine-activity ephemerals arrive before a full machines refresh.
        const access = AccessibleMachineAccessStoredReadV1Schema.safeParse(machineUpdate.access);
        const keyBasis = MachineKeyBasisStoredReadV1Schema.safeParse(machineUpdate.keyBasis);
        storage.getState().applyMachines([{
            id: machineId,
            kind: machineUpdate.kind,
            seq: machineUpdate.seq,
            createdAt: machineUpdate.createdAt,
            updatedAt: machineUpdate.updatedAt,
            active: machineUpdate.active,
            activeAt: machineUpdate.activeAt,
            ...(machineUpdate.presenceProtocolVersion === 1 ? { presenceProtocolVersion: 1 as const } : {}),
            revokedAt: null,
            metadata: null,
            metadataVersion: machineUpdate.metadataVersion,
            daemonState: null,
            // The placeholder opens nothing; the published revision stays in `keyBasis`.
            daemonStateVersion: 0,
            dataEncryptionKey: typeof publishedDataEncryptionKey === 'string' ? publishedDataEncryptionKey : null,
            ...(access.success ? { access: access.data, isShared: access.data.custodian.accountId !== viewerAccountId } : {}),
            ...(keyBasis.success ? { keyBasis: keyBasis.data } : {}),
            storageMode: keyResolution.status === 'plain' ? 'plain' : 'e2ee',
            availability: keyResolution.status === 'unavailable'
                ? { kind: 'locked', reason: 'encryption_material_unavailable' }
                : { kind: 'available' },
        }], false, { sourceServerId });

        // Hydrate machine details + encryption keys via the existing machines sync pipeline.
        invalidateMachines(machineId);
    } else if (updateData.body.t === 'update-machine') {
        const machineUpdate = updateData.body;
        const machineId = machineUpdate.machineId; // Changed from .id to .machineId
        const machine = storage.getState().machines[machineId];

        const hintBasis = MachineKeyBasisStoredReadV1Schema.safeParse(machineUpdate.keyBasis);
        const metadataVersion = hintBasis.success ? hintBasis.data.metadataVersion : machineUpdate.metadata?.version;
        const daemonStateVersion = hintBasis.success ? hintBasis.data.daemonStateVersion : machineUpdate.daemonState?.version;
        if (machine && ('dataEncryptionKey' in machineUpdate || 'keyBasis' in machineUpdate || 'access' in machineUpdate)
            && ((metadataVersion !== undefined && metadataVersion < machine.metadataVersion)
            || (daemonStateVersion !== undefined && daemonStateVersion < readObservedMachineDaemonStateVersion(machine)))) {
            invalidateMachines(machineId);
            return;
        }

        if ('dataEncryptionKey' in machineUpdate || 'keyBasis' in machineUpdate || 'access' in machineUpdate) {
            let viewerAccountId: string | null = null;
            try { if (params.credentials) viewerAccountId = parseToken(params.credentials.token); } catch { /* No owner fallback without identity. */ }
            const published = { ...machine, ...machineUpdate };
            // Exact RPC reads can admit crypto before the fleet store hydrates.
            // Its presence shell must not retire an unchanged admitted context.
            const previous = encryption?.getMachineEncryptionContext(machineId)
                ?? (machine ? readMachineEncryptionContextInput(machine, viewerAccountId) : null);
            const input = readMachineEncryptionContextInput(machineUpdate, viewerAccountId, previous);
            const access = AccessibleMachineAccessStoredReadV1Schema.safeParse(published.access);
            encryption?.captureMachineEncryptionContext(machineId, input);
            if (!areMachineEncryptionContextInputsEqual(previous, input)
                || ('access' in machineUpdate && (!access.success || access.data.accessState !== 'ready'))) {
                if (machine) storage.getState().applyMachines([{
                    ...machine, metadata: null, daemonState: null,
                    availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
                }], false, { sourceServerId });
                invalidateMachines(machineId);
                return;
            }
        }

        const updatedMachine = await buildUpdatedMachineFromSocketUpdate({
            machineUpdate,
            updateSeq: updateData.seq,
            updateCreatedAt: updateData.createdAt,
            existingMachine: machine,
            ...(hintBasis.success ? { keyBasis: hintBasis.data } : {}),
            getMachineEncryption: (id) => encryption?.getMachineEncryption(id) ?? null,
        });
        if (!updatedMachine) {
            invalidateMachines(machineId);
            return;
        }
        if (!shouldContinue()) return;
        // A neighboring socket update or snapshot may have committed during decryption.
        if (storage.getState().machines[machineId] !== machine) {
            invalidateMachines(machineId);
            return;
        }

        // Update storage via applyMachines, which may rebuild the active-server session list index if
        // the machine update affects project-group headers (but should stay stable for activity-only changes).
        const access = AccessibleMachineAccessStoredReadV1Schema.safeParse(machineUpdate.access);
        storage.getState().applyMachines([{
            ...updatedMachine,
            ...(access.success ? { access: access.data } : {}),
        }], false, { sourceServerId });
        // Opened plaintext content needs no encryptor; only unresolved content
        // still needs the census recovery path after its socket patch applies.
        if (!(updatedMachine.storageMode === 'plain' && readMachineInventoryRowReadiness(updatedMachine) === 'available')
            && !encryption?.getMachineEncryption(machineId)) {
            invalidateMachines(machineId);
        }
    } else if (updateData.body.t === 'relationship-updated') {
        log.log('👥 Received relationship-updated update');
        const normalized = normalizeRelationshipUpdatedUpdateBody(updateData.body, {
            currentUserId: storage.getState().profile?.id ?? null,
        });
        if (!normalized) {
            invalidateFriends();
            invalidateFeed();
            return;
        }

        handleRelationshipUpdatedSocketUpdate({
            relationshipUpdate: normalized,
            applyRelationshipUpdate: (update) => storage.getState().applyRelationshipUpdate(update),
            invalidateFriends,
            invalidateFeed,
        });
    } else if (updateData.body.t === 'new-artifact') {
        log.log('📦 Received new-artifact update');
        const artifactUpdate = updateData.body;
        const artifactId = artifactUpdate.artifactId;

        await handleNewArtifactSocketUpdate({
            provenance: artifactUpdate.provenance,
            provenanceDataEncryptionKey: artifactUpdate.provenanceDataEncryptionKey,
            artifactId,
            dataEncryptionKey: artifactUpdate.dataEncryptionKey,
            ...(Object.hasOwn(artifactUpdate, 'kindHint') ? { kindHint: artifactUpdate.kindHint } : {}),
            header: artifactUpdate.header,
            headerVersion: artifactUpdate.headerVersion,
            body: artifactUpdate.body,
            bodyVersion: artifactUpdate.bodyVersion,
            seq: artifactUpdate.seq,
            createdAt: artifactUpdate.createdAt,
            updatedAt: artifactUpdate.updatedAt,
            encryption,
            artifactDataKeys,
            addArtifact: (artifact) => storage.getState().addArtifact(artifact),
            invalidateArtifactsSync: invalidateArtifacts,
            log,
        });
    } else if (updateData.body.t === 'update-artifact') {
        log.log('📦 Received update-artifact update');
        const artifactUpdate = updateData.body;
        const artifactId = artifactUpdate.artifactId;

        await handleUpdateArtifactSocketUpdate({
            provenance: artifactUpdate.provenance,
            provenanceDataEncryptionKey: artifactUpdate.provenanceDataEncryptionKey,
            encryption,
            artifactId,
            createdAt: updateData.createdAt,
            header: artifactUpdate.header,
            body: artifactUpdate.body,
            artifactDataKeys,
            getExistingArtifact: (id) => storage.getState().artifacts[id],
            updateArtifact: (artifact) => storage.getState().updateArtifact(artifact),
            invalidateArtifactsSync: invalidateArtifacts,
            log,
        });
    } else if (updateData.body.t === 'delete-artifact') {
        log.log('📦 Received delete-artifact update');
        const artifactUpdate = updateData.body;
        const artifactId = artifactUpdate.artifactId;
        const opened = storage.getState().artifacts[artifactId];
        if (opened?.sourceServerId && sourceServerId
            && areServerProfileIdentifiersEquivalent(opened.sourceServerId, sourceServerId)
            && opened.rawHeader?.kind === 'workflow-definition.v1') deletedWorkflowDefinitionIds = [artifactId];

        handleDeleteArtifactSocketUpdate({
            artifactId,
            deleteArtifact: (id) => storage.getState().deleteArtifact(id),
            artifactDataKeys,
        });
    } else if (updateData.body.t === 'new-feed-post') {
        log.log('📰 Received new-feed-post update');
        const feedUpdate = updateData.body;

        const parsedBody = FeedBodySchema.safeParse((feedUpdate as any).body);
        if (!parsedBody.success) {
            invalidateFeed();
            return;
        }

        await handleNewFeedPostUpdate({
            feedUpdate: {
                ...feedUpdate,
                body: parsedBody.data,
            },
            assumeUsers,
            getUsers: () => storage.getState().users,
            applyFeedItems: (items) => storage.getState().applyFeedItems(items),
            log,
        });
    } else if (updateData.body.t === 'kv-batch-update') {
        log.log('📝 Received kv-batch-update');
        const kvUpdate = updateData.body;

        await dispatchKvBatchUpdate({
            kvUpdate,
            credentials: params.credentials,
            cursor: updateData.seq,
            shouldContinue,
        });
    } else if (applyAutomationSocketUpdate({
        updateType: updateData.body.t,
        automationId: updateData.body.t === 'automation-run-updated' ? updateData.body.automationId : undefined,
        invalidateAutomations,
        invalidateAutomationsCoalesced,
    })) {
        // handled by automation domain
    } else if (
        updateData.body.t === 'session-shared' ||
        updateData.body.t === 'session-share-updated'
    ) {
        const sessionId = readShareSessionId(updateData.body);
        if (!sessionId) {
            invalidateSessions();
            return;
        }

        const hasPermissionProjection = hasSelfSufficientSharePermission(updateData.body);
        const session = getSocketSessionApplyBase(sessionId);
        if (session) {
            const patch = buildShareSessionPatch(session, updateData.body);
            enqueueSocketSessionApplyGuarded(applySessions, [{
                ...session,
                ...patch,
            }], shouldContinue);
            if (!hasPermissionProjection) {
                requestTargetedSessionHydration({
                    sessionId,
                    sourceServerId,
                    reason: 'share-visibility-change',
                    hydrateSessionById,
                    invalidateSessions,
                    refreshSessionRows,
                });
            }
            return;
        }

        const address = getProjectionAddress(sessionId);
        const renderable = address ? readSessionListRenderable(address) : undefined;
        if (address && renderable) {
            const patch = buildShareSessionPatch(renderable, updateData.body);
            applySessionListRenderablePatches([{
                address,
                patch,
            }]);
            if (!hasPermissionProjection) {
                requestTargetedSessionHydration({
                    sessionId,
                    sourceServerId,
                    reason: 'share-visibility-change',
                    hydrateSessionById,
                    invalidateSessions,
                    refreshSessionRows,
                });
            }
            return;
        }

        requestTargetedSessionHydration({
            sessionId,
            sourceServerId,
            reason: 'share-visibility-change',
            hydrateSessionById,
            invalidateSessions,
            refreshSessionRows,
        });
    } else if (updateData.body.t === 'session-share-revoked') {
        const sessionId = readShareSessionId(updateData.body);
        if (!sessionId) {
            invalidateSessions();
            return;
        }
        handleDeleteSessionSocketUpdate({
            sessionId,
            serverId: projectionServerId,
            accountScope: params.credentials ? homeAccountCredentialScope(projectionServerId, params.credentials.token) : undefined,
            dropSocketSessionWork: (targetSessionId, retireActiveCarrier) => dropSocketSessionWork(targetSessionId, projectionServerId, retireActiveCarrier),
            invalidateSessionHydration,
            resetSessionTranscriptState,
            deleteSession: (targetSessionId, targetServerId) => storage.getState().deleteSession(targetSessionId, targetServerId),
            removeSessionEncryption: (targetSessionId) => sessionContentReader?.removeSessionEncryption(targetSessionId),
            removeProjectManagerSession: (targetSessionId) => projectManager.removeSession(targetSessionId),
            clearScmStatusForSession: (targetSessionId, carrierServerId) => scmStatusSync.clearForSession(targetSessionId, carrierServerId),
            log,
        });
    } else if (
        updateData.body.t === 'public-share-created' ||
        updateData.body.t === 'public-share-updated' ||
        updateData.body.t === 'public-share-deleted'
    ) {
        const sessionId = updateData.body.sessionId;
        const publicLinkServerId = String(sourceServerId ?? '').trim();
        if (publicLinkServerId) {
            notifySessionPublicLinkInvalidated({ serverId: publicLinkServerId, sessionId });
        }
        invalidateSessions();
    }

    if (sourceServerId && shouldContinue() && (
        updateData.body.t === 'new-artifact'
        || updateData.body.t === 'update-artifact'
        || updateData.body.t === 'delete-artifact'
    )) {
        // Keep early/deletion observers immediate; feed-backed readers consume the planned page once.
        publishHomeAccountChange(sourceServerId, [updateData.body.artifactId], {
            source: 'socket', ...(onAccountChangeWake ? { changesCatchUp: true as const } : {}), changeKinds: ['artifact'],
            ...(deletedWorkflowDefinitionIds ? { deletedWorkflowDefinitionIds } : {}) });
    }
}

export function flushActivityUpdates(params: {
    updates: Map<string, ApiEphemeralActivityUpdate>;
    applySessions: ApplySessions;
    sourceServerId?: string | null;
    shouldContinue?: () => boolean;
    hydrateSessionById?: (sessionId: string, reason: SocketSessionHydrationReason) => void;
    observePresence?: boolean;
    recoveryCandidateSessionIds?: ReadonlySet<string>;
}): void {
    const { updates, applySessions, sourceServerId, shouldContinue = () => true, hydrateSessionById, observePresence = true, recoveryCandidateSessionIds } = params;
    if (!shouldContinue()) return;
    const projectionServerId = resolveSocketProjectionServerId(sourceServerId);

    const sessions: Session[] = [];
    const renderablePatches: Array<{
        address: SessionAddress;
        patch: ActivityRenderablePatch;
    }> = [];

    for (const [sessionId, update] of updates) {
        const address = normalizeSessionAddress(projectionServerId, sessionId);
        const previousObservation = address ? sessionRuntimeObservations.read(address) : undefined;
        if (address) sessionRuntimeObservations.observe(address, {
            active: update.active, activeAt: update.activeAt,
            ...(observePresence ? { thinking: update.thinking ?? false,
                presence: update.active ? 'online' as const : update.activeAt } : {}),
        });
        const recoveryCandidate = recoveryCandidateSessionIds?.has(sessionId) === true || didSessionRuntimeObservationRecover(
            previousObservation, address ? sessionRuntimeObservations.read(address) : undefined, Date.now());
        const session = storage.getState().sessions[sessionId];
        const sessionMatchesSource = session && (
            !session.serverId || !projectionServerId
            || areServerProfileIdentifiersEquivalent(session.serverId, projectionServerId)
        );
        if (sessionMatchesSource) {
            const runtimePresence = resolveSessionRuntimePresenceFields({
                thinking: update.thinking ?? session.thinking,
                thinkingAt: update.activeAt,
                latestTurnStatus: session.latestTurnStatus,
                latestTurnStatusObservedAt: session.latestTurnStatusObservedAt,
            });
            const nextThinking = runtimePresence.thinking;
            const patch: ActivityRenderablePatch = {
                active: update.active,
                activeAt: update.activeAt,
                thinking: nextThinking,
                thinkingAt: runtimePresence.thinkingAt,
                presence: update.active ? observePresence ? 'online' as const : session.presence : update.activeAt,
                updatedAt: update.activeAt,
            };
            // Observation has advanced above; unchanged runtime state is not content.
            if (shouldApplyActivityPatch(session, patch) && (!isTimestampOnlyActivityPatch(session, patch)
                || (recoveryCandidate && didSessionRuntimeObservationRecover(session, { ...session, ...patch }, Date.now())))) sessions.push({
                ...session,
                active: update.active,
                activeAt: update.activeAt,
                thinking: nextThinking,
                thinkingAt: runtimePresence.thinkingAt,
                presence: patch.presence,
            });
        }

        const renderable = address ? readSessionListRenderable(address) : undefined;
        if (address && renderable) {
            if (!sessionMatchesSource && isCacheOnlySessionHydrationAnchorActive(sessionId, sourceServerId)) {
                hydrateSessionById?.(sessionId, 'socket-update-missing-session');
            }
            const runtimePresence = resolveSessionRuntimePresenceFields({
                thinking: update.thinking ?? renderable.thinking,
                thinkingAt: update.activeAt,
                latestTurnStatus: renderable.latestTurnStatus,
                latestTurnStatusObservedAt: renderable.latestTurnStatusObservedAt,
            });
            const nextThinking = runtimePresence.thinking;
            const patch = {
                active: update.active,
                activeAt: update.activeAt,
                thinking: nextThinking,
                thinkingAt: runtimePresence.thinkingAt,
                presence: update.active ? observePresence ? 'online' as const : renderable.presence : update.activeAt,
                updatedAt: renderable.updatedAt,
            };
            const isTimestampOnlyPatch = isTimestampOnlyActivityPatch(renderable, patch);
            if (!shouldApplyActivityPatch(renderable, patch)) continue;
            if (isTimestampOnlyPatch
                && !(recoveryCandidate && didSessionRuntimeObservationRecover(renderable, { ...renderable, ...patch }, Date.now()))) continue;
            renderablePatches.push({
                address,
                patch,
            });
        }
    }

    if (sessions.length > 0 || renderablePatches.length > 0) {
        syncPerformanceTelemetry.count('sync.socket.sessions.activity.flush', {
            updates: updates.size,
            sessions: sessions.length,
            renderablePatches: renderablePatches.length,
        });
    }
    if (sessions.length > 0) {
        if (!shouldContinue()) return;
        applySessionsAfterFlushingQueued(applySessions, sessions);
    }
    if (renderablePatches.length > 0) {
        if (!shouldContinue()) return;
        for (const { address, patch } of renderablePatches) {
            activityRenderableProjectionPatchCoalescer.enqueue(
                address,
                { patch },
                {
                    shouldContinue: () => shouldContinue()
                        && shouldApplyActivityRenderablePatch(address, patch),
                    deferLeadingPatch: true,
                },
            );
        }
    }
}

export function flushMachineActivityUpdates(params: {
    updates: Map<string, MachineActivityUpdate>;
    sourceServerId?: string | null;
    shouldContinue?: () => boolean;
}): void {
    const { updates, sourceServerId, shouldContinue = () => true } = params;
    if (!shouldContinue()) return;
    storage.getState().applyMachineActivityUpdates([...updates.values()], { sourceServerId });
}

export function handleEphemeralSocketUpdate(params: {
    update: unknown;
    sourceServerId?: string | null;
    sourceAccountId?: string | null;
    shouldContinue?: () => boolean;
    addActivityUpdate: (update: ApiEphemeralActivityUpdate) => void;
    addMachineActivityUpdate: (update: MachineActivityUpdate) => void;
    getSessionEncryption: Encryption['getSessionEncryption'];
    getSession: (sessionId: string) => Session | undefined;
    applyMessages: (sessionId: string, messages: NormalizedMessage[]) => void;
    updateExternalSessionTranscript?: (update: ExternalSessionTranscriptUpdatedEphemeralUpdate) => Promise<void> | void;
    updateActionOperationSnapshot?: (update: ActionOperationRevisionEphemeralV1) => Promise<void> | void;
}): Promise<void> {
    const {
        update,
        sourceServerId = null,
        sourceAccountId = null,
        shouldContinue = () => true,
        addActivityUpdate,
        addMachineActivityUpdate,
        getSessionEncryption,
        getSession,
        applyMessages,
        updateExternalSessionTranscript,
        updateActionOperationSnapshot,
    } = params;

    const updateData = parseEphemeralUpdate(update);
    if (!updateData) return Promise.resolve();
    if (!shouldContinue()) return Promise.resolve();

    if (updateData.type === 'hosted-voice-conversation-changed') {
        const account = captureActiveServerAccountScopeLifetime();
        if (account && sourceServerId && account.scope.accountId === sourceAccountId
            && areServerProfileIdentifiersEquivalent(account.scope.serverId, sourceServerId)) {
            invalidateHostedVoiceBalance(account);
        }
        return Promise.resolve();
    }

    if (updateData.type === 'local-service-public-preview-changed') {
        if (sourceServerId && sourceAccountId) {
            notifyLocalServicePublicPreviewChange({ serverId: sourceServerId, accountId: sourceAccountId, change: updateData });
        }
        return Promise.resolve();
    }

    if (updateData.type === 'session-message-reply-pending-v1') {
        const scope = getActiveServerAccountScope();
        if (scope && (!sourceServerId || areServerProfileIdentifiersEquivalent(scope.serverId, sourceServerId)))
            publishSessionMessageReplyInvalidation(scope, updateData);
        return Promise.resolve();
    }

    // Personal facts arrive only from a committed mutation. Hydration and
    // reconnect snapshots cannot synthesize them or change Follow/read state.
    if (updateData.type === 'session-personal-event') {
        const address = normalizeSessionAddress(sourceServerId, updateData.sessionId);
        if (address) {
            if (updateData.event === 'ready') {
                notifyActivityReady(address, undefined, { sequenceDomain: 'session_transcript',
                    sequence: updateData.occurrence.messageSeq }, updateData.occurrence.localId);
            } else if (updateData.event === 'source_unavailable') {
                notifyActivitySessionUpdate({ address, event: updateData.event,
                    ...(updateData.stalledOccurrence ? { stalledOccurrence: updateData.stalledOccurrence } : {}) });
            } else if (updateData.event === 'failed' || updateData.event === 'cancelled') {
                notifyActivitySessionUpdate({ address, event: updateData.event, turnId: updateData.turnId });
            } else if (updateData.event === 'human_message' || updateData.event === 'message') {
                const committedSequence = updateData.message.sequenceDomain === 'session_transcript'
                    ? { sequenceDomain: 'session_transcript' as const, sequence: updateData.message.messageSeq }
                    : { sequenceDomain: 'discussion' as const, discussionId: updateData.message.discussionId, sequence: updateData.message.messageSeq };
                notifyActivitySessionUpdate(updateData.event === 'human_message'
                    ? { address, event: updateData.event, committedSequence, sourceAccountId: updateData.sourceAccountId }
                    : { address, event: updateData.event, committedSequence,
                        ...(updateData.followEvent ? { followEvent: updateData.followEvent } : {}) });
            } else {
                presentSessionPersonalEvent(address, updateData);
            }
        }
    // Process activity updates through smart debounce accumulator
    } else if (updateData.type === 'activity') {
        if (!shouldContinue()) return Promise.resolve();
        addActivityUpdate(updateData);
    } else if (updateData.type === 'machine-activity') {
        // Handle machine activity updates through batching accumulator
        if (!shouldContinue()) return Promise.resolve();
        addMachineActivityUpdate({ id: updateData.id, active: updateData.active, activeAt: updateData.activeAt });
    } else if (updateData.type === 'machine-work-summary-changed') {
        if (!shouldContinue()) return Promise.resolve();
        if (sourceServerId) publishMachineWorkSummaryChanged(sourceServerId, updateData.machineId);
    } else if (updateData.type === 'scm-diff-summary-result-updated') {
        if (!shouldContinue()) return Promise.resolve();
        notifyScmDiffSummaryResultActivity(sourceServerId, updateData);
    } else if (updateData.type === 'execution-run-updated' || updateData.type === EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1) {
        if (!shouldContinue()) return Promise.resolve();
        notifyExecutionRunActivityFromUpdate(sourceServerId, updateData);
    } else if (updateData.type === 'usage' || updateData.type === 'usage-sources-invalidated') {
        if (!shouldContinue() || !sourceServerId) return Promise.resolve();
        applyUsageSocketUpdate(updateData, sourceServerId, sourceAccountId);
    } else if (updateData.type === 'team-credential-usage-changed') {
        if (!shouldContinue() || !sourceServerId) return Promise.resolve();
        notifyTeamCredentialUsageChanged({ serverId: sourceServerId, ...updateData });
    } else if (updateData.type === 'external-session-transcript-invalidated') {
        if (!shouldContinue()) return Promise.resolve();
        return Promise.resolve(updateExternalSessionTranscript?.(updateData as ExternalSessionTranscriptUpdatedEphemeralUpdate));
    } else if (
        updateData.type === 'action-operation-snapshot'
        || updateData.type === 'action-operation-updated'
    ) {
        if (!shouldContinue()) return Promise.resolve();
        const normalized = normalizeActionOperationEphemeralIngress(updateData);
        return normalized
            ? Promise.resolve(updateActionOperationSnapshot?.(normalized))
            : Promise.resolve();
    } else if (updateData.type === 'transcript-stream-segment' || updateData.type === 'transcript-stream-segment-delta') {
        return handleTranscriptStreamSegmentSocketUpdate({
            update: updateData,
            sourceServerId,
            shouldContinue,
            getSessionEncryption,
            getSession,
            applyMessages,
        });
    }

    // daemon-status ephemeral updates are deprecated, machine status is handled via machine-activity
    return Promise.resolve();
}
