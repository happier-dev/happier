import type { HomeSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { Socket } from "socket.io";
import type { SessionSystemRecordInvalidationV1 } from '@happier-dev/protocol/sessions/board/changeHint';
import type { EphemeralUpdate, SessionPersonalEventEphemeralV1, UpdateContainer } from "@happier-dev/protocol/updates";
import type { LinkedProvider } from "@/app/auth/providers/linkedProviders";
import type { MachineKeyBasisV1 } from "@happier-dev/protocol/machines/machineContentKeyTransitionV1";
import type { DevcontainerChildProjectionV1 } from "@happier-dev/protocol/machines/managed/devcontainerV1";
import type { MachineKind } from '@happier-dev/protocol/machines/machineKind';
import type { ManagedMachineRefV1, ManagedMachineInputRuntimeV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { AutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import type { ActionAutomationIndexChangeV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';
import type { AutomationRunStateChangedHostEventV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import type { ExternalSessionTranscriptInvalidationV1 } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import type { ExecutionRunSessionUpdateState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { PendingActivationAuthorizationV1, PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { ParticipantExecutionRunRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type { PrimaryTurnStatusV1, SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import type { SessionMessageAttentionImpact } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import type { SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { ActionOperationRevisionEphemeralV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { SessionDraftSocketUpdateV1 } from '@happier-dev/protocol/drafts/sessionDrafts';
import type { SessionDraftSocketUpdateV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { SessionTranscriptObservationProvenanceV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import type { SessionFollowReceiverWakeV1 } from '@happier-dev/protocol/sessions/follow/changes';
import type { PendingActivationRequestedEphemeralV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SessionMessageReplyPendingHintV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { UsageSourcesInvalidationV1 } from '@happier-dev/protocol/usage/usageSources';
import type { ExecutionRunMachineActivityEphemeralV1 } from '@happier-dev/protocol/execution/runs/activityV1';
import type { ScmDiffSummaryResultUpdateEphemeral } from '@happier-dev/protocol/scm/diffSummaryResult';
import type { PluginWebhookHeartbeatReceiptHintV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

// === CONNECTION TYPES ===

export interface SessionScopedConnection {
    connectionType: 'session-scoped';
    socket: Socket;
    userId: string;
    sessionId: string;
    /** Present when this socket's admission is bound to one exact Machine AccessKey. */
    machineId?: string;
}

export interface UserScopedConnection {
    connectionType: 'user-scoped';
    socket: Socket;
    userId: string;
}

export interface MachineScopedConnection {
    connectionType: 'machine-scoped';
    socket: Socket;
    userId: string;
    machineId: string;
}

export type ClientConnection = SessionScopedConnection | UserScopedConnection | MachineScopedConnection;

// === RECIPIENT FILTER TYPES ===

export type RecipientFilter =
    | { type: 'all-interested-in-session'; sessionId: string }
    | { type: 'user-scoped-only' }
    // Note: despite the name, this intentionally includes the user's `user-scoped:*` room as well as their per-account
    // machine room. This avoids relying on the global `user:*` room for machine-daemon connections.
    | { type: 'machine-scoped-only'; machineId: string }
    // Machine daemon only (excludes user-scoped connections). Use this for daemon-only wakeups/hints that would otherwise
    // duplicate in user-scoped channels.
    | { type: 'machine-only'; machineId: string }
    // All machine daemons for the user, excluding user/session scoped sockets.
    | { type: 'user-machine-scoped-only' }
    // User and Machine sockets that depend on the legacy Account profile push.
    | { type: 'legacy-account-profile' }
    | { type: 'all-user-authenticated-connections' }
    // Content-free AccountChange wake. Only V3 stored-content sockets can consume
    // the pluginDomain arm of the canonical change feed.
    // `exceptMachineSocket`: that Machine's own socket already receives the write as `update-machine`.
    | { type: 'account-stored-content-v3'; exceptSessionCurrentView?: string; exceptMachineSocket?: string };

// === UPDATE EVENT TYPES (Persistent) ===

export type UpdateEvent = {
    type: 'new-message';
    sessionId: string;
    message: {
        id: string;
        seq: number;
        content: any;
        localId: string | null;
        sidechainId?: string | null;
        deliveryResolution?: SessionMessageDeliveryResolutionV1;
        attentionImpact?: SessionMessageAttentionImpact;
        createdAt: number;
        updatedAt: number;
        sourceCreatedAt?: number;
        sourceUpdatedAt?: number;
        transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1;
    }
} | {
    type: 'message-updated';
    sessionId: string;
    message: {
        id: string;
        seq: number;
        content: any;
        localId: string | null;
        sidechainId?: string | null;
        deliveryResolution?: SessionMessageDeliveryResolutionV1;
        attentionImpact?: SessionMessageAttentionImpact;
        createdAt: number;
        updatedAt: number;
        sourceCreatedAt?: number;
        sourceUpdatedAt?: number;
        transcriptObservationProvenance?: SessionTranscriptObservationProvenanceV1;
    }
} | {
    type: 'new-session';
    sessionId: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    agentState: string | null;
    agentStateVersion: number;
    dataEncryptionKey: string | null;
    encryptionMode: "e2ee" | "plain";
    active: boolean;
    activeAt: number;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-session';
    sessionId: string;
    projectKey?: string | null;
    metadata?: {
        value: string | null;
        version: number;
    } | null | undefined;
    agentState?: {
        value: string | null;
        version: number;
    } | null | undefined;
    active?: boolean | undefined;
    activeAt?: number | undefined;
    lastViewedSessionSeq?: number | undefined;
    pendingPermissionRequestCount?: number | undefined;
    pendingUserActionRequestCount?: number | undefined;
    pendingRequestObservedAt?: number | null | undefined;
    latestReadyEventSeq?: number | null | undefined;
    latestReadyEventAt?: number | null | undefined;
    latestReadyEventLocalId?: string | undefined;
    latestTurnId?: string | null | undefined;
    latestTurnStatus?: PrimaryTurnStatusV1 | null | undefined;
    latestTurnStatusObservedAt?: number | null | undefined;
    lifecycleStateReason?: HomeSessionLifecycleReason;
    lastRuntimeIssue?: SessionRuntimeIssueV1 | null | undefined;
    rollbackEligibleTurnStarts?: readonly number[] | undefined;
    archivedAt?: number | null | undefined;
} | {
    type: 'pending-changed';
    sessionId: string;
    pendingVersion: number;
    pendingCount: number;
    pendingBlockedCount?: number;
    pendingDeliveringInputAt?: number | null;
    pendingFromOthersCount?: number;
    recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1;
    pendingExecutionRunIds?: string[];
    changedByAccountId?: string;
    meaningfulActivityAt?: number;
    pendingActivationAuthorization?: PendingActivationAuthorizationV1 | null;
    pendingActivationFailureDetails?: PendingActivationFailureDetailsV1 | null;
} | {
    type: 'automation-upsert';
    actionIndex?: ActionAutomationIndexChangeV1;
    automationId: string;
    version: number;
    enabled: boolean;
    updatedAt: number;
} | {
    type: 'automation-delete';
    automationId: string;
    deletedAt: number;
} | {
    type: 'automation-run-updated';
    runId: string;
    automationId: string;
    state: AutomationRunStateV3;
    scheduledAt: number;
    startedAt?: number | null;
    finishedAt?: number | null;
    updatedAt: number;
    machineId?: string | null;
    attempt?: number;
} | {
    type: 'automation-run-state-changed';
    runId: string;
    automationId: string;
    runCause: AutomationRunCause;
    previousState: AutomationRunStateV3 | null;
    currentState: AutomationRunStateV3;
    transitionedAt: number;
    claimedByMachineId: string | null;
    transitionCause?: AutomationRunStateChangedHostEventV1['transitionCause'];
} | {
    type: 'automation-assignment-updated';
    machineId: string;
    automationId: string;
    enabled: boolean;
    updatedAt: number;
} | {
    /** Content-free invalidation: query the authoritative Automation projection. */
    type: 'automation-source-status-updated';
} | {
    /** Content-free invalidation: catch up the canonical AccountChange feed. */
    type: 'account-change';
    changeKinds?: readonly string[];
    entityIds?: readonly string[];
    artifactKinds?: readonly string[];
    sessionSystemRecords?: readonly SessionSystemRecordInvalidationV1[];
} | {
    type: 'update-account';
    userId: string;
    settings?: {
        value: string | null;
        version: number;
    } | null | undefined;
    linkedProviders?: LinkedProvider[] | undefined;
} | {
    type: 'account-settings-changed';
    settingsVersion: number;
} | {
    type: 'new-machine';
    managedMachineRef: ManagedMachineRefV1 | null;
    managedInputRuntime?: ManagedMachineInputRuntimeV1 | null;
    rentalWakeOwnerAccountId?: string | null;
    devcontainerChild?: DevcontainerChildProjectionV1 | null;
    keyBasis?: MachineKeyBasisV1;
    kind?: MachineKind;
    machineId: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    daemonState: string | null;
    daemonStateVersion: number;
    dataEncryptionKey: string | null;
    installationId?: string | null;
    installationPublicKey?: string | null;
    installationMlDsa65PublicKey?: string;
    contentPublicKeyFingerprint?: string | null;
    replacedByMachineId?: string | null;
    replacedAt?: number | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
    active: boolean;
    activeAt: number;
    revokedAt?: number | null;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-machine';
    managedMachineRef?: ManagedMachineRefV1 | null;
    managedInputRuntime?: ManagedMachineInputRuntimeV1 | null;
    rentalWakeOwnerAccountId?: string | null;
    devcontainerChild?: DevcontainerChildProjectionV1 | null;
    keyBasis?: MachineKeyBasisV1;
    machineId: string;
    dataEncryptionKey?: string | null;
    metadata?: {
        value: string;
        version: number;
    };
    daemonState?: {
        value: string | null;
        version: number;
    };
    activeAt?: number;
    active?: boolean;
    revokedAt?: number | null;
    replacedByMachineId?: string | null;
    replacedAt?: number | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
} | {
    type: 'new-artifact';
    artifactId: string;
    seq: number;
    header: string;
    headerVersion: number;
    body: string;
    bodyVersion: number;
    dataEncryptionKey: string | null;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-artifact';
    artifactId: string;
    header?: {
        value: string;
        version: number;
    };
    body?: {
        value: string;
        version: number;
    };
} | {
    type: 'delete-artifact';
    artifactId: string;
} | {
    type: 'delete-session';
    sessionId: string;
} | {
    type: 'relationship-updated';
    uid: string;
    status: 'none' | 'requested' | 'pending' | 'friend' | 'rejected';
    timestamp: number;
} | {
    type: 'new-feed-post';
    id: string;
    body: any;
    cursor: string;
    createdAt: number;
} | {
    type: 'kv-batch-update';
    changes: Array<{
        key: string;
        value: string | null; // null indicates deletion
        version: number; // -1 for deleted keys
    }>;
} | {
    type: 'session-shared';
    sessionId: string;
    shareId: string;
    sharedBy: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        username: string | null;
        avatar: any | null;
    };
    accessLevel: 'view' | 'edit' | 'admin';
    canApprovePermissions: boolean;
    createdAt: number;
} | {
    type: 'session-share-updated';
    sessionId: string;
    shareId: string;
    accessLevel: 'view' | 'edit' | 'admin';
    canApprovePermissions: boolean;
    updatedAt: number;
} | {
    type: 'session-share-revoked';
    sessionId: string;
    shareId: string;
} | {
    type: 'public-share-created';
    sessionId: string;
    publicShareId: string;
    token: string;
    expiresAt: number | null;
    maxUses: number | null;
    isConsentRequired: boolean;
    createdAt: number;
} | {
    type: 'public-share-updated';
    sessionId: string;
    publicShareId: string;
    expiresAt: number | null;
    maxUses: number | null;
    isConsentRequired: boolean;
    updatedAt: number;
} | {
    type: 'public-share-deleted';
    sessionId: string;
};

// === EPHEMERAL EVENT TYPES (Transient) ===

export type EphemeralEvent = Extract<EphemeralUpdate, { type: 'local-service-public-preview-changed' | 'hosted-voice-conversation-changed' }> | ScmDiffSummaryResultUpdateEphemeral | SessionPersonalEventEphemeralV1 | PendingActivationRequestedEphemeralV1 | SessionFollowReceiverWakeV1 | SessionMessageReplyPendingHintV1 | UsageSourcesInvalidationV1 | ExecutionRunMachineActivityEphemeralV1 | {
    type: 'activity';
    id: string;
    active: boolean;
    activeAt: number;
    thinking?: boolean;
} | ({
    type: 'session-draft-updated';
} & SessionDraftSocketUpdateV1) | ({
    // The V2 epoch carries its own strict hint shape, so a released V1 client
    // subscribed to `session-draft-updated` never observes a V2-only address.
    type: 'session-draft-v2-updated';
} & SessionDraftSocketUpdateV2) | {
    type: 'execution-run-updated';
    sessionId: string;
    run: ExecutionRunSessionUpdateState;
} | {
    type: 'transcript-stream-segment';
    sessionId: string;
    message: {
        localId: string;
        sidechainId?: string | null;
        content: SessionStoredMessageContent;
        /** Live-stream tick this full snapshot corresponds to (delta-chaining checkpoint anchor). */
        tick?: number;
        createdAt: number;
        updatedAt: number;
    };
} | {
    type: 'transcript-stream-segment-delta';
    sessionId: string;
    message: {
        localId: string;
        sidechainId?: string | null;
        content: SessionStoredMessageContent;
        /** Per-segment live emission sequence (1-based, includes snapshot emissions). */
        tick: number;
        /** Accumulated text length (UTF-16 code units) BEFORE applying this delta. */
        baseLength: number;
        createdAt: number;
        updatedAt: number;
    };
} | ExternalSessionTranscriptInvalidationV1 | {
    type: 'machine-activity';
    id: string;
    active: boolean;
    activeAt: number;
    reconnected?: true;
} | {
    type: 'machine-work-summary-changed';
    machineId: string;
} | Extract<EphemeralUpdate, { type: 'usage' }> | {
    /**
     * Content-free invalidation: a new immutable usage fact was recorded for this
     * Team credential resource. Readers re-query the authorized usage projection.
     */
    type: 'team-credential-usage-changed';
    resourceId: string;
    teamId?: string;
} | ActionOperationRevisionEphemeralV1 | (PluginWebhookHeartbeatReceiptHintV1 & { type: 'health-check-heartbeat-received' }) | {
    type: 'machine-status';
    machineId: string;
    online: boolean;
    timestamp: number;
};

// === EVENT PAYLOAD TYPES ===

export interface UpdatePayload {
    connectedAccountSignIns?: UpdateContainer['connectedAccountSignIns'];
    discussionSettingsChangedIds?: UpdateContainer['discussionSettingsChangedIds'];
    discussionAppend?: UpdateContainer['discussionAppend'];
    teamSharedResourcesAffect?: UpdateContainer['teamSharedResourcesAffect'];
    teamIds?: UpdateContainer['teamIds'];
    deploymentSavedCheckEnvironmentIds?: UpdateContainer['deploymentSavedCheckEnvironmentIds'];
    managedMachineChanges?: UpdateContainer['managedMachineChanges'];
    id: string;
    seq: number;
    body: {
        t: UpdateEvent['type'];
        [key: string]: any;
    };
    createdAt: number;
}

export interface EphemeralPayload {
    type: EphemeralEvent['type'];
    [key: string]: any;
}
