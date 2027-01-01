import type { RemainingNativeRequestCountsV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import type { SessionRuntimeScheduledWake } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { HomeSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { ExternalSessionStorageStateV1Schema } from '@happier-dev/protocol/sessions/external/operationV1';
import type { SessionSystemRecordInvalidationV1 } from '@happier-dev/protocol/sessions/board/changeHint';
import { projectAccountNameToLegacyFieldsV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { type SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { AccountProfile } from "@/types";
import { projectPublicImageRef } from "@/storage/blob/files";
import { type UpdatePayload, type EphemeralPayload, type EphemeralEvent } from "./eventPayloadTypes";
import type { SessionNewAgentRequestV1 } from '@happier-dev/protocol/sessions/userActionRequiredOccurrenceV1';
import { MachineKindFromLegacyProjectionSchema, type MachineKind } from '@happier-dev/protocol/machines/machineKind';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT, type SessionMessageAttentionImpact } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { parseSessionRuntimeActivityProjectionFields } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { type PendingActivationAuthorizationV1, type PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { type ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { type ParticipantExecutionRunRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { validateSessionMetadataRecipientProjectionWithAdmittedOwnerV1, type SessionMetadataRecipientProjectionV1, type SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { type PrimaryTurnStatusV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { type SessionMessageDeliveryResolutionV1, type SessionMessageNotDeliveredV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { type SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { type SessionTranscriptObservationProvenanceV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { issueSessionMessageActionReference } from "@/app/session/sessionMessageActionLookup";
import { applySessionTranscriptPublicationCeiling } from "@/app/session/sessionTranscriptPublicationPolicy";
import { projectSessionInputAdmissionReceipt } from "@/app/session/messages/sessionInputAdmission";
import { projectSessionFollowWakeBatchDelivery } from "@/app/session/follow/projectSessionFollowWakeBatchDelivery";
import { serializeMachineKeyBasis, serializeMachinePresence, serializeManagedMachineRef, serializeManagedInputRuntime, serializeMachineSigningKey, type MachineSerializationRow } from "@/app/machines/machineSerialization";
import type { MachineKeyBasisV1 } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import type { ManagedMachineRefV1, ManagedMachineInputRuntimeV1 } from "@happier-dev/protocol/machines/managed/managedMachineV1";
import type { DevcontainerChildProjectionV1 } from "@happier-dev/protocol/machines/managed/devcontainerV1";
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { ChangeKind } from '@happier-dev/protocol/changes';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { resolveAccountRemoteAlertPolicyCurrentness } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';

type UpdateMessagePayloadInput = Readonly<{
    id: string;
    seq: number;
    currentStorageState?: unknown;
    acceptedThroughServerSeq?: unknown;
    materializationPublicationId?: unknown;
    materializedThroughSourceAt?: unknown;
    publishedThroughServerSeq?: unknown;
    messageRole?: SessionMessageRole | null;
    content: any;
    localId: string | null;
    sidechainId?: string | null;
    deliveryResolution?: SessionMessageDeliveryResolutionV1 | null;
    reactionWithdrawn?: true;
    notDelivered?: SessionMessageNotDeliveredV1;
    /** Says that a separately stored tool output exists, so a connected App can offer it. */
    toolOutputAvailability?: SessionMessageV1['toolOutputAvailability'];
    acceptedTurnKind?: string | null;
    acceptedTurnId?: string | null;
    turnStartWitnessId?: string | null;
    createdAt: Date;
    updatedAt: Date;
    sourceCreatedAt?: Date | null;
    sourceUpdatedAt?: Date | null;
    transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1 | null;
    /**
     * Sanitized authenticated Account actor, already evaluated by the server
     * projector. Absent means an unmigrated producer; `null` is an explicit
     * retraction.
     */
    accountActor?: SessionMessageAccountActorV1 | null;
    /** Trusted database receipt, validated before authenticated wire publication. */
    inputAdmissionReceipt?: unknown;
}>;

type UpdateMessagePayloadOptions = Readonly<{
    attentionImpact?: SessionMessageAttentionImpact;
}>;

type SerializedUpdateMessage = SessionMessageV1 & { localId: string | null; updatedAt: number };

function serializeUpdateMessage(sessionId: string, message: UpdateMessagePayloadInput, options?: UpdateMessagePayloadOptions): SerializedUpdateMessage {
    const serialized: Record<string, unknown> = {
        id: message.id,
        seq: message.seq,
        content: message.content,
        localId: message.localId,
    };
    if (typeof message.messageRole === "string") serialized.messageRole = message.messageRole;
    if (typeof message.sidechainId === "string" && message.sidechainId) serialized.sidechainId = message.sidechainId;
    if (message.deliveryResolution) serialized.deliveryResolution = message.deliveryResolution;
    if (message.reactionWithdrawn === true) serialized.reactionWithdrawn = true;
    if (message.notDelivered) serialized.notDelivered = message.notDelivered;
    if (message.toolOutputAvailability) serialized.toolOutputAvailability = message.toolOutputAvailability;
    if (message.localId !== null) {
        const followDelivery = projectSessionFollowWakeBatchDelivery(message);
        if (followDelivery.followDeliveryProjection !== undefined) {
            serialized.followDeliveryProjection = followDelivery.followDeliveryProjection;
        }
    }
    if (options?.attentionImpact) serialized.attentionImpact = options.attentionImpact;
    serialized.createdAt = message.createdAt.getTime();
    serialized.updatedAt = message.updatedAt.getTime();
    const messageActionReference = issueSessionMessageActionReference({
        sessionId, messageId: message.id, updatedAt: message.updatedAt,
    });
    if (messageActionReference) serialized.messageActionReference = messageActionReference;
    if (message.sourceCreatedAt) serialized.sourceCreatedAt = message.sourceCreatedAt.getTime();
    if (message.sourceUpdatedAt) serialized.sourceUpdatedAt = message.sourceUpdatedAt.getTime();
    if (message.transcriptObservationProvenance) {
        serialized.transcriptObservationProvenance = message.transcriptObservationProvenance;
    }
    // Explicit object-or-null from a current producer; omitted only when the
    // publisher predates the projection. Deliberately whitelisted rather
    // than spread, so private source-row fields cannot reach the wire.
    if ("accountActor" in message) serialized.accountActor = message.accountActor ?? null;
    if (message.inputAdmissionReceipt !== null && message.inputAdmissionReceipt !== undefined) {
        const projectedReceipt = projectSessionInputAdmissionReceipt(message.inputAdmissionReceipt);
        if (projectedReceipt.inputAdmissionReceipt !== undefined) {
            serialized.inputAdmissionReceipt = projectedReceipt.inputAdmissionReceipt;
        }
    }
    return serialized as SerializedUpdateMessage;
}

/**
 * A producer's append relayed with a full revision: the stored content `content` appends to
 * `base`. Server-internal; the delivery projection turns it into a `delta` body for consumers that
 * apply appends and strips it for everyone else.
 */
export type MessageUpdateAppend = Readonly<{
    content: PrismaJson.SessionMessageContent;
    base: Readonly<{ updatedAt: number; length: number }>;
}>;

type FullMessageUpdatePayload<T extends 'new-message' | 'message-updated'> = Omit<UpdatePayload, 'body'> & {
    body: { t: T; delivery: 'full'; sid: string; id: string; message: SerializedUpdateMessage; append?: MessageUpdateAppend };
};

function normalizeSessionEncryptionMode(value: string | null | undefined): "e2ee" | "plain" {
    return value === "plain" ? "plain" : "e2ee";
}

export function buildNewSessionUpdate(session: {
    id: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    metadataLayoutVersion?: number;
    ownerMetadata?: string | null;
    agentState: string | null;
    agentStateVersion: number;
    /**
     * The creating owner's own envelope, already Base64-projected by the
     * canonical `(Session, Account)` tuple projector. This builder never reads a
     * Session column for key material, so it cannot resurrect the owner/share
     * branch the tuple replaced.
     */
    dataEncryptionKey: string | null;
    encryptionMode: string | null;
    active: boolean;
    lastActiveAt: Date;
    createdAt: Date;
    updatedAt: Date;
    meaningfulActivityAt?: Date | null;
    /** The persisted storage state (`hosted` by default; `machine_only` for an external-session import). */
    currentStorageState?: string | null;
}, updateSeq: number, updateId: string, metadataProjection?: Readonly<{
    metadata: string;
    metadataVersion: number;
    metadataLayoutVersion?: number;
    ownerMetadata?: SessionOwnerMetadataEnvelopeV1;
    agentState: string | null;
    agentStateVersion: number;
}>, viewer?: SessionViewerProjectionV1, ownerRecordAssociationKey?: string | null): UpdatePayload {
    const projected = metadataProjection ?? session;
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-session',
            id: session.id,
            ...(ownerRecordAssociationKey == null ? {} : { recordAssociationKey: ownerRecordAssociationKey }),
            // Compatibility: some clients use `sid` for sessionId.
            sid: session.id,
            ...(viewer ? { viewer } : {}),
            seq: applySessionTranscriptPublicationCeiling(session.seq, session),
            metadata: projected.metadata,
            metadataVersion: projected.metadataVersion,
            ...(typeof projected.metadataLayoutVersion === "number"
                ? { metadataLayoutVersion: projected.metadataLayoutVersion }
                : {}),
            ...(
                "ownerMetadata" in projected
                && projected.ownerMetadata !== undefined
                ? { ownerMetadata: projected.ownerMetadata }
                : {}),
            agentState: projected.agentState,
            agentStateVersion: projected.agentStateVersion,
            dataEncryptionKey: session.dataEncryptionKey,
            encryptionMode: normalizeSessionEncryptionMode(session.encryptionMode),
            active: session.active,
            activeAt: session.lastActiveAt.getTime(),
            createdAt: session.createdAt.getTime(),
            updatedAt: session.updatedAt.getTime(),
            meaningfulActivityAt: (session.meaningfulActivityAt ?? session.createdAt).getTime(),
            // Clients decide which transcript reader may run from the storage state; without it a
            // fresh import reads as a legacy linked session until the next list refresh.
            ...(ExternalSessionStorageStateV1Schema.safeParse(session.currentStorageState).success
                ? { currentStorageState: session.currentStorageState }
                : {}),
        },
        createdAt: Date.now()
    };
}

export function buildNewMessageUpdate(
    message: UpdateMessagePayloadInput,
    sessionId: string,
    updateSeq: number,
    updateId: string,
    options?: UpdateMessagePayloadOptions,
): FullMessageUpdatePayload<'new-message'> {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-message',
            delivery: 'full',
            sid: sessionId,
            // Compatibility: some clients use `id` for sessionId.
            id: sessionId,
            message: serializeUpdateMessage(sessionId, message, options),
        },
        createdAt: Date.now()
    };
}

export function buildMessageUpdatedUpdate(
    message: UpdateMessagePayloadInput,
    sessionId: string,
    updateSeq: number,
    updateId: string,
    options?: UpdateMessagePayloadOptions & Readonly<{ append?: MessageUpdateAppend }>,
): FullMessageUpdatePayload<'message-updated'> {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'message-updated',
            delivery: 'full',
            sid: sessionId,
            // Compatibility: some clients use `id` for sessionId.
            id: sessionId,
            message: serializeUpdateMessage(sessionId, message, options),
            ...(options?.append ? { append: options.append } : {}),
        },
        createdAt: Date.now()
    };
}

export function buildPendingResolvedMessageUpdate(
    message: UpdateMessagePayloadInput,
    sessionId: string,
    updateSeq: number,
    updateId: string,
    eventKind: "new-message" | "message-updated" = "new-message",
): UpdatePayload {
    const buildMessageUpdate = eventKind === "message-updated"
        ? buildMessageUpdatedUpdate
        : buildNewMessageUpdate;
    return buildMessageUpdate(
        message,
        sessionId,
        updateSeq,
        updateId,
        { attentionImpact: SESSION_MESSAGE_USER_ATTENTION_IMPACT },
    );
}

export function buildUpdateSessionUpdate(
    sessionId: string,
    updateSeq: number,
    updateId: string,
    metadata?: { value: string | null; version: number },
    agentState?: { value: string | null; version: number },
    projection?: {
        viewer?: SessionViewerProjectionV1;
        remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1;
        active?: boolean;
        activeAt?: number;
        lastViewedSessionSeq?: number;
        pendingPermissionRequestCount?: number;
        pendingUserActionRequestCount?: number;
        newAgentRequests?: readonly SessionNewAgentRequestV1[];
        newAgentRequestCreatedAtById?: Readonly<Record<string, number>>;
        pendingRequestObservedAt?: number | null;
        latestReadyEventSeq?: number | null;
        latestReadyEventAt?: number | null;
        latestReadyEventLocalId?: string;
        latestTurnId?: string | null;
        latestTurnAuthorityInput?: import('@happier-dev/protocol/sessions/turns/sessionTurnV1').SessionTurnAuthorityInputV1;
        latestTurnStatus?: PrimaryTurnStatusV1 | null;
        latestTurnStatusObservedAt?: number | null;
        lifecycleStateReason?: HomeSessionLifecycleReason;
        lastRuntimeIssue?: SessionRuntimeIssueV1 | null;
        rollbackEligibleTurnStarts?: readonly number[];
        runtimeActivityState?: 'active' | 'idle' | 'unknown';
        runtimeActivityActiveCount?: number;
        runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
        runtimeActivityObservedAt?: number | null;
        runtimeActivityRevision?: number;
        meaningfulActivityAt?: number;
        currentStorageState?: "machine_only";
        cloudCopyLeftAt?: number;
        archivedAt?: number | null;
    },
): UpdatePayload {
    const runtimeActivity = parseSessionRuntimeActivityProjectionFields(projection);
    if (runtimeActivity.kind === "invalid") {
        throw new Error("Invalid Runtime Activity projection");
    }
    const body: Record<string, unknown> = { t: 'update-session' };
    if (projection?.viewer) body.viewer = projection.viewer;
    if (projection?.remainingNativeRequestCountsV1) body.remainingNativeRequestCountsV1 = projection.remainingNativeRequestCountsV1;
    body.id = sessionId;
    // Compatibility: some clients use `sid` for sessionId.
    body.sid = sessionId;
    body.metadata = metadata;
    body.agentState = agentState;
    if (projection) {
        if (projection.currentStorageState) body.currentStorageState = projection.currentStorageState;
        if (typeof projection.cloudCopyLeftAt === "number") body.cloudCopyLeftAt = projection.cloudCopyLeftAt;
        if ("active" in projection) body.active = projection.active;
        if (typeof projection.activeAt === "number") body.activeAt = projection.activeAt;
        if (typeof projection.lastViewedSessionSeq === 'number') body.lastViewedSessionSeq = projection.lastViewedSessionSeq;
        if (typeof projection.pendingPermissionRequestCount === 'number') {
            body.pendingPermissionRequestCount = projection.pendingPermissionRequestCount;
        }
        if (typeof projection.pendingUserActionRequestCount === 'number') {
            body.pendingUserActionRequestCount = projection.pendingUserActionRequestCount;
        }
        if (agentState && projection.newAgentRequests?.length) {
            body.newAgentRequests = projection.newAgentRequests;
            if (projection.newAgentRequestCreatedAtById) body.newAgentRequestCreatedAtById = projection.newAgentRequestCreatedAtById;
        }
        if (typeof projection.pendingRequestObservedAt === 'number' || projection.pendingRequestObservedAt === null) {
            body.pendingRequestObservedAt = projection.pendingRequestObservedAt;
        }
        if (typeof projection.latestReadyEventSeq === 'number' || projection.latestReadyEventSeq === null) {
            body.latestReadyEventSeq = projection.latestReadyEventSeq;
        }
        if (typeof projection.latestReadyEventAt === 'number' || projection.latestReadyEventAt === null) {
            body.latestReadyEventAt = projection.latestReadyEventAt;
        }
        if (projection.latestReadyEventLocalId) body.latestReadyEventLocalId = projection.latestReadyEventLocalId;
        if ('latestTurnId' in projection) body.latestTurnId = projection.latestTurnId ?? null;
        if (projection.latestTurnAuthorityInput) body.latestTurnAuthorityInput = projection.latestTurnAuthorityInput;
        if ('latestTurnStatus' in projection) body.latestTurnStatus = projection.latestTurnStatus ?? null;
        if ('latestTurnStatusObservedAt' in projection) {
            body.latestTurnStatusObservedAt = projection.latestTurnStatusObservedAt ?? null;
        }
        if (projection.lifecycleStateReason) body.lifecycleStateReason = projection.lifecycleStateReason;
        if ('lastRuntimeIssue' in projection) body.lastRuntimeIssue = projection.lastRuntimeIssue ?? null;
        if (Array.isArray(projection.rollbackEligibleTurnStarts)) {
            body.rollbackEligibleTurnStarts = projection.rollbackEligibleTurnStarts;
        }
        if (runtimeActivity.kind === "valid") {
            body.runtimeActivityState = runtimeActivity.projection.state;
            body.runtimeActivityActiveCount = runtimeActivity.projection.activeCount;
            body.runtimeActivityScheduledWake = runtimeActivity.projection.scheduledWake;
            body.runtimeActivityObservedAt = runtimeActivity.projection.observedAt;
            body.runtimeActivityRevision = runtimeActivity.projection.revision;
        }
        if (typeof projection.meaningfulActivityAt === "number" && Number.isFinite(projection.meaningfulActivityAt)) {
            body.meaningfulActivityAt = projection.meaningfulActivityAt;
        }
        if (typeof projection.archivedAt === 'number' || projection.archivedAt === null) {
            body.archivedAt = projection.archivedAt;
        }
    }
    return {
        id: updateId,
        seq: updateSeq,
        body: body as UpdatePayload['body'],
        createdAt: Date.now()
    };
}

/**
 * Publishes the existing update-session event from the strict layout-v1
 * recipient projection admitted by the canonical recipient projector.
 */
export function buildSessionMetadataRecipientUpdate(
    sessionId: string,
    updateSeq: number,
    updateId: string,
    projection: SessionMetadataRecipientProjectionV1,
    runtimeProjection?: Parameters<typeof buildUpdateSessionUpdate>[5],
    /** Unchanged private parts are left out; shared metadata is always sent. */
    changed?: Readonly<{ ownerMetadata: boolean; agentState: boolean }>,
): UpdatePayload {
    const parsed = validateSessionMetadataRecipientProjectionWithAdmittedOwnerV1(projection);
    if (!parsed.success) throw parsed.error;
    const recipientProjection = parsed.data;
    const agentState =
        changed?.agentState !== false
        && "agentState" in recipientProjection
        && "agentStateVersion" in recipientProjection
        && (
            typeof recipientProjection.agentState === "string"
            || recipientProjection.agentState === null
        )
        && typeof recipientProjection.agentStateVersion === "number"
            ? {
                value: recipientProjection.agentState,
                version: recipientProjection.agentStateVersion,
            }
            : undefined;
    const ownerMetadata =
        changed?.ownerMetadata !== false
        && "ownerMetadata" in recipientProjection
            ? {
                ownerMetadata: {
                    value: recipientProjection.ownerMetadata,
                },
            }
            : {};

    const payload = buildUpdateSessionUpdate(
        sessionId,
        updateSeq,
        updateId,
        {
            value: recipientProjection.metadata,
            version: recipientProjection.metadataVersion,
        },
        agentState,
        runtimeProjection,
    );
    const recipientBody: UpdatePayload["body"] = {
        ...payload.body,
        metadataLayoutVersion: recipientProjection.metadataLayoutVersion,
        ...ownerMetadata,
        ...(recipientProjection.projectKey !== undefined ? { projectKey: recipientProjection.projectKey } : {}),
        ...(recipientProjection.botPausedAt !== undefined ? { botPausedAt: recipientProjection.botPausedAt } : {}),
    };
    if (agentState === undefined) delete recipientBody.agentState;
    return {
        ...payload,
        body: recipientBody,
    };
}

export function buildPendingChangedUpdate(
    data: {
        sessionId: string;
        pendingVersion: number;
        remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1;
        pendingCount: number;
        pendingBlockedCount?: number;
        pendingDeliveringInputAt?: number | null;
        recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1;
        /** Queued Session messages by other Accounts; owner recipient only. */
        pendingFromOthersCount?: number;
        /** The owner's queued Execution Run targets (the feed hint's projection); owner recipient only. */
        pendingExecutionRunIds?: readonly string[];
        hasPendingResetStartDemand?: boolean;
        changedByAccountId?: string;
        meaningfulActivityAt?: Date | number;
        pendingActivationRequestId?: string;
        pendingActivationAuthorization?: PendingActivationAuthorizationV1 | null;
        pendingActivationFailureDetails?: PendingActivationFailureDetailsV1 | null;
        managedWakeTargetV1?: ManagedWakeTargetV1;
    },
    updateSeq: number,
    updateId: string,
): UpdatePayload {
    const meaningfulActivityAt = data.meaningfulActivityAt instanceof Date
        ? data.meaningfulActivityAt.getTime()
        : data.meaningfulActivityAt;
    const body: Record<string, unknown> = {
        t: "pending-changed",
        // Compatibility: some clients use `sid` or `sessionId`.
        sid: data.sessionId,
        sessionId: data.sessionId,
        pendingVersion: data.pendingVersion,
        pendingCount: data.pendingCount,
    };
    if (typeof data.pendingBlockedCount === "number") body.pendingBlockedCount = data.pendingBlockedCount;
    if (data.pendingDeliveringInputAt !== undefined) body.pendingDeliveringInputAt = data.pendingDeliveringInputAt;
    if (typeof data.pendingFromOthersCount === "number") body.pendingFromOthersCount = data.pendingFromOthersCount;
    if (data.recipient) body.recipient = data.recipient;
    if (data.remainingNativeRequestCountsV1) body.remainingNativeRequestCountsV1 = data.remainingNativeRequestCountsV1;
    if (data.pendingExecutionRunIds?.length) body.pendingExecutionRunIds = [...data.pendingExecutionRunIds];
    if (typeof data.hasPendingResetStartDemand === "boolean") body.hasPendingResetStartDemand = data.hasPendingResetStartDemand;
    if (typeof data.changedByAccountId === "string") body.changedByAccountId = data.changedByAccountId;
    if (typeof data.pendingActivationRequestId === "string") body.pendingActivationRequestId = data.pendingActivationRequestId;
    if (data.pendingActivationAuthorization !== undefined) {
        body.pendingActivationAuthorization = data.pendingActivationAuthorization;
    }
    if (data.pendingActivationFailureDetails !== undefined) body.pendingActivationFailureDetails = data.pendingActivationFailureDetails;
    if (data.managedWakeTargetV1) body.managedWakeTargetV1 = data.managedWakeTargetV1;
    if (typeof meaningfulActivityAt === "number" && Number.isFinite(meaningfulActivityAt)) {
        body.meaningfulActivityAt = meaningfulActivityAt;
    }
    return {
        id: updateId,
        seq: updateSeq,
        body: body as UpdatePayload['body'],
        createdAt: Date.now(),
    };
}

export function buildDeleteSessionUpdate(sessionId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'delete-session',
            sid: sessionId,
            // Compatibility: some clients use `id` for sessionId.
            id: sessionId
        },
        createdAt: Date.now()
    };
}

export function buildUpdateAccountUpdate(userId: string, profile: Partial<AccountProfile> & {
    remoteAlertPolicyStatus?: ReturnType<typeof resolveAccountRemoteAlertPolicyCurrentness>['status'];
}, updateSeq: number, updateId: string, encryptionCurrentness?: AccountEncryptionCurrentnessResponse | null): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-account',
            id: userId,
            ...profile,
            ...(encryptionCurrentness !== undefined ? { encryptionCurrentness } : {}),
            ...(profile.name !== undefined ? projectAccountNameToLegacyFieldsV1(profile.name) : {}),
            ...(profile.avatar !== undefined ? { avatar: projectPublicImageRef(profile.avatar) } : {}),
        },
        createdAt: Date.now()
    };
}

/**
 * Content-free post-commit hint to read the canonical AccountChange feed.
 * The cursor remains the sole durable ordering authority. Optional committed
 * kinds, entity ids and record addresses select readers without exposing changed
 * content or other domain hint payloads.
 * Producers without allocation metadata retain the coarse wake.
 */
export function buildAccountChangeWakeUpdate(
    changeCursor: number, updateId: string,
    changes?: Readonly<{ changeKinds: readonly ChangeKind[]; entityIds: readonly string[];
        artifactKinds?: readonly string[];
        discussionSettingsChangedIds?: readonly string[];
        connectedAccountSignIns?: UpdatePayload['connectedAccountSignIns'];
        discussionAppend?: UpdatePayload['discussionAppend'];
        teamSharedResourcesAffect?: false;
        teamIds?: UpdatePayload['teamIds'];
        deploymentSavedCheckEnvironmentIds?: UpdatePayload['deploymentSavedCheckEnvironmentIds'];
        managedMachineChanges?: UpdatePayload['managedMachineChanges'];
        sessionSystemRecords?: readonly SessionSystemRecordInvalidationV1[];
        /** Every change's row facts are pushed to this Session's audience. */
        rowFactsPushedSessionId?: string }>,
): UpdatePayload {
    const body: Record<string, unknown> = { t: 'account-change' };
    if (changes) {
        body.changeKinds = [...changes.changeKinds];
        body.entityIds = [...changes.entityIds];
        if (changes.artifactKinds !== undefined) body.artifactKinds = [...changes.artifactKinds];
        if (changes.sessionSystemRecords !== undefined) body.sessionSystemRecords = [...changes.sessionSystemRecords];
        if (changes.rowFactsPushedSessionId !== undefined) body.rowFactsPushedSessionId = changes.rowFactsPushedSessionId;
    }
    const payload: Record<string, unknown> = { id: updateId, seq: changeCursor };
    if (changes) {
        if (changes.discussionSettingsChangedIds) payload.discussionSettingsChangedIds = [...changes.discussionSettingsChangedIds];
        if (changes.connectedAccountSignIns) payload.connectedAccountSignIns = changes.connectedAccountSignIns;
        if (changes.discussionAppend) payload.discussionAppend = changes.discussionAppend;
        if (changes.teamIds) payload.teamIds = changes.teamIds;
        if (changes.deploymentSavedCheckEnvironmentIds) {
            payload.deploymentSavedCheckEnvironmentIds = changes.deploymentSavedCheckEnvironmentIds;
        }
        if (changes.teamSharedResourcesAffect === false) payload.teamSharedResourcesAffect = false;
        if (changes.managedMachineChanges !== undefined) payload.managedMachineChanges = changes.managedMachineChanges;
    }
    payload.body = body;
    payload.createdAt = Date.now();
    return payload as unknown as UpdatePayload;
}

export function buildAccountSettingsChangedUpdate(settingsVersion: number, updateSeq: number, updateId: string,
    remoteAlertPolicyStatus?: ReturnType<typeof resolveAccountRemoteAlertPolicyCurrentness>['status']): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'account-settings-changed',
            settingsVersion,
            ...(remoteAlertPolicyStatus === undefined ? {} : { remoteAlertPolicyStatus }),
        },
        createdAt: Date.now(),
    };
}

export function buildNewMachineUpdate(machine: {
    id: string;
    managedResource: MachineSerializationRow['managedResource'];
    managedWakeAvailability?: MachineSerializationRow['managedWakeAvailability'];
    devcontainerChild?: DevcontainerChildProjectionV1 | null;
    kind?: MachineKind;
    seq: number;
    metadata: string;
    metadataVersion: number;
    daemonState: string | null;
    daemonStateVersion: number;
    dataEncryptionKey: Uint8Array | null;
    installationId?: string | null;
    installationPublicKey?: Uint8Array | null;
    installationMlDsa65PublicKey?: Uint8Array | null;
    contentPublicKeyFingerprint?: string | null;
    replacedByMachineId?: string | null;
    replacedAt?: Date | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
    active: boolean;
    lastActiveAt: Date;
    revokedAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-machine',
            managedMachineRef: serializeManagedMachineRef(machine),
            managedInputRuntime: serializeManagedInputRuntime(machine),
            devcontainerChild: machine.devcontainerChild ?? null,
            kind: MachineKindFromLegacyProjectionSchema.parse(machine.kind),
            machineId: machine.id,
            seq: machine.seq,
            metadata: machine.metadata,
            metadataVersion: machine.metadataVersion,
            daemonState: machine.daemonState,
            daemonStateVersion: machine.daemonStateVersion,
            dataEncryptionKey: machine.dataEncryptionKey ? Buffer.from(machine.dataEncryptionKey).toString('base64') : null,
            keyBasis: serializeMachineKeyBasis(machine),
            installationId: machine.installationId ?? null,
            installationPublicKey: machine.installationPublicKey ? Buffer.from(machine.installationPublicKey).toString('base64') : null,
            ...serializeMachineSigningKey(machine),
            contentPublicKeyFingerprint: machine.contentPublicKeyFingerprint ?? null,
            replacedByMachineId: machine.replacedByMachineId ?? null,
            replacedAt: machine.replacedAt ? machine.replacedAt.getTime() : null,
            replacementReason: machine.replacementReason ?? null,
            replacementSource: machine.replacementSource ?? null,
            replacementActorUserId: machine.replacementActorUserId ?? null,
            ...serializeMachinePresence(machine),
            revokedAt: machine.revokedAt ? machine.revokedAt.getTime() : null,
            createdAt: machine.createdAt.getTime(),
            updatedAt: machine.updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildUpdateMachineUpdate(
    machineId: string,
    updateSeq: number,
    updateId: string,
    metadata?: { value: string; version: number },
    daemonState?: { value: string | null; version: number },
    extra?: {
        managedMachineRef?: ManagedMachineRefV1 | null;
        managedInputRuntime?: ManagedMachineInputRuntimeV1 | null;
        rentalWakeOwnerAccountId?: string | null;
        devcontainerChild?: DevcontainerChildProjectionV1 | null;
        dataEncryptionKey?: string | null;
        keyBasis?: MachineKeyBasisV1;
        active?: boolean;
        activeAt?: number;
        revokedAt?: number | null;
        replacedByMachineId?: string | null;
        replacedAt?: number | null;
        replacementReason?: string | null;
        replacementSource?: string | null;
        replacementActorUserId?: string | null;
    },
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-machine',
            machineId,
            metadata,
            daemonState,
            ...(extra ?? {}),
        },
        createdAt: Date.now()
    };
}

/** An omitted `thinking` leaves the receiver's thinking state untouched (a pure liveness heartbeat). */
export function buildSessionActivityEphemeral(sessionId: string, active: boolean, activeAt: number, thinking?: boolean): EphemeralPayload {
    if (thinking === undefined) {
        return { type: 'activity', id: sessionId, active, activeAt };
    }
    return { type: 'activity', id: sessionId, active, activeAt, thinking };
}

export function buildMachineActivityEphemeral(machineId: string, active: boolean, activeAt: number): EphemeralPayload {
    return {
        type: 'machine-activity',
        id: machineId,
        active,
        activeAt
    };
}

export function buildUsageEphemeral(
    sessionId: Extract<EphemeralEvent, { type: 'usage' }>['id'],
    key: string,
    tokens: Record<string, number>,
    cost: Record<string, number>,
    providerSource?: Readonly<{ providerConnectionId: string; machineId?: string }>,
    accountingChange?: Extract<EphemeralEvent, { type: 'usage' }>['accountingChange'],
    accountingChangeRecorded?: true,
): Extract<EphemeralEvent, { type: 'usage' }> {
    return {
        type: 'usage',
        id: sessionId,
        key,
        tokens,
        cost,
        ...(providerSource ? { providerConnectionId: providerSource.providerConnectionId,
            ...(providerSource.machineId ? { machineId: providerSource.machineId } : {}) } : {}),
        ...(accountingChange ? { accountingChange } : {}),
        ...(accountingChangeRecorded ? { accountingChangeRecorded } : {}),
        timestamp: Date.now()
    };
}

export function buildTeamCredentialUsageChangedEphemeral(resourceId: string, teamId: string | null): EphemeralPayload {
    return { type: 'team-credential-usage-changed', resourceId, ...(teamId === null ? {} : { teamId }) };
}

export function buildMachineStatusEphemeral(machineId: string, online: boolean): EphemeralPayload {
    return {
        type: 'machine-status',
        machineId,
        online,
        timestamp: Date.now()
    };
}

export { buildNewArtifactUpdate, buildUpdateArtifactUpdate } from './artifactEventPayloadBuilders';

export function buildDeleteArtifactUpdate(artifactId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'delete-artifact',
            artifactId
        },
        createdAt: Date.now()
    };
}

export function buildRelationshipUpdatedEvent(
    data: {
        uid: string;
        status: 'none' | 'requested' | 'pending' | 'friend' | 'rejected';
        timestamp: number;
    },
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'relationship-updated',
            ...data
        },
        createdAt: Date.now()
    };
}

export function buildNewFeedPostUpdate(feedItem: {
    id: string;
    body: any;
    cursor: string;
    createdAt: number;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-feed-post',
            id: feedItem.id,
            body: feedItem.body,
            cursor: feedItem.cursor,
            createdAt: feedItem.createdAt
        },
        createdAt: Date.now()
    };
}

export function buildKVBatchUpdateUpdate(
    changes: Array<{ key: string; value: string | null; version: number }>,
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'kv-batch-update',
            changes
        },
        createdAt: Date.now()
    };
}

export function buildSessionSharedUpdate(share: {
    id: string;
    sessionId: string;
    sharedByUser: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        username: string | null;
        avatar: any | null;
    };
    accessLevel: 'view' | 'edit' | 'admin';
    canApprovePermissions: boolean;
    createdAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'session-shared',
            sessionId: share.sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: share.sessionId,
            shareId: share.id,
            sharedBy: share.sharedByUser,
            accessLevel: share.accessLevel,
            canApprovePermissions: share.canApprovePermissions,
            createdAt: share.createdAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildSessionShareUpdatedUpdate(
    shareId: string,
    sessionId: string,
    accessLevel: 'view' | 'edit' | 'admin',
    canApprovePermissions: boolean,
    updatedAt: Date,
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'session-share-updated',
            sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: sessionId,
            shareId,
            accessLevel,
            canApprovePermissions,
            updatedAt: updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildSessionShareRevokedUpdate(
    shareId: string,
    sessionId: string,
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'session-share-revoked',
            sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: sessionId,
            shareId
        },
        createdAt: Date.now()
    };
}

export function buildPublicShareCreatedUpdate(publicShare: {
    id: string;
    sessionId: string;
    token: string;
    expiresAt: Date | null;
    maxUses: number | null;
    isConsentRequired: boolean;
    createdAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'public-share-created',
            sessionId: publicShare.sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: publicShare.sessionId,
            publicShareId: publicShare.id,
            token: publicShare.token,
            expiresAt: publicShare.expiresAt?.getTime() ?? null,
            maxUses: publicShare.maxUses,
            isConsentRequired: publicShare.isConsentRequired,
            createdAt: publicShare.createdAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildPublicShareUpdatedUpdate(publicShare: {
    id: string;
    sessionId: string;
    expiresAt: Date | null;
    maxUses: number | null;
    isConsentRequired: boolean;
    updatedAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'public-share-updated',
            sessionId: publicShare.sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: publicShare.sessionId,
            publicShareId: publicShare.id,
            expiresAt: publicShare.expiresAt?.getTime() ?? null,
            maxUses: publicShare.maxUses,
            isConsentRequired: publicShare.isConsentRequired,
            updatedAt: publicShare.updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildPublicShareDeletedUpdate(
    sessionId: string,
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'public-share-deleted',
            sessionId,
            // Compatibility: some clients use `sid` for sessionId.
            sid: sessionId
        },
        createdAt: Date.now()
    };
}
