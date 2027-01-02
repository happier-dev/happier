import type { SessionTurnHelpersOutV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import type { SessionRuntimeScheduledWake } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { HomeSessionLifecycleReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { TranscriptAccountActorMetadata } from "@happier-dev/session-core/messages";
import type { AdmittedRawRecord } from "@happier-dev/session-core/raw";
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { z } from "zod/mini";
import type { PermissionMode, ModelMode } from "@/sync/domains/permissions/permissionTypes";
import type {
    PendingDeliveryBlockedReason} from "@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason";
import type { PreDispatchInputRejectionCodeV1, SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import type {
    PendingActivationAuthorizationV1, PendingActivationFailureDetailsV1} from "@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1";
import type {
    PrimaryTurnStatusV1,
    SessionRuntimeIssueV1} from "@happier-dev/protocol/sessions/control/runtimeIssueV1";
import type {
    ScmBackendId} from "@happier-dev/protocol/scm";
import type { ScmWorktreeMergeStatus } from '@happier-dev/protocol/scm/worktrees';
import type { ScmRepositoryIdentificationFailureV1 } from '@happier-dev/protocol/scm/workingSnapshot';
import type {
    ScmHostingProviderRef,
    ScmPullRequestStatusProjection} from "@happier-dev/protocol/scm/pullRequests";
import type {
    SessionAccessAccountSummaryV1} from "@happier-dev/protocol/sessions/access/sessionAccessPrincipalV1";
import type {
    SessionMessageRole} from "@happier-dev/protocol/sessions/messages/sessionMessageRole";
import type {
    SessionManagerV1,
    SessionManagedSessionsV1} from "@happier-dev/protocol/sessions/follow/sessionManagerV1";
import type {
    SessionTurnsProjectionV1} from "@happier-dev/protocol/sessions/turns/sessionTurnV1";
import type {
    SessionContextUsageSnapshotV1} from "@happier-dev/protocol/usage/contextUsage";
import type {
    SessionViewerProjectionV1,
} from "@happier-dev/protocol/sessions/personal/viewer";
import type { SessionMessageAcceptedDeliveryFactsV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import type { Metadata, AgentState } from "@happier-dev/session-core/state";
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { SESSION_OWNER_METADATA_PROJECTION, type SessionOwnerMetadataProjection } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { SESSION_LIST_DOCUMENT_ADMISSION, type SessionListDocumentAdmission } from '@/sync/domains/session/sessionDocumentAdmission';
import type { ScmOperationState as ProtocolScmOperationState } from '@happier-dev/protocol/scm';
import type { SessionWorkDisplayV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';

export interface Session {
    /** Local custody fact from the exact encrypted Session reader. */
    historicalContentReadOnly?: true,
    [SESSION_OWNER_METADATA_PROJECTION]?: SessionOwnerMetadataProjection | null,
    [SESSION_LIST_DOCUMENT_ADMISSION]?: SessionListDocumentAdmission,
    /** Ephemeral row display only; never a full work-state or mutation-readiness witness. */
    workDisplay?: SessionWorkDisplayV1 | null,
    id: string,
    ownerAccountId?: string,
    serverId?: string,
    /** Accepted non-content Project relationship published by the Session owner. */
    projectKey?: string | null,
    botPausedAt?: number | null,
    seq: number,
    /**
     * Session content encryption mode. Missing means legacy/unknown and should be treated as `e2ee`.
     */
    encryptionMode?: 'e2ee' | 'plain',
    runtimePlacement?: V2SessionRecord['runtimePlacement'],
    replacementContinuation?: V2SessionRecord['replacementContinuation'],
    createdAt: number,
    updatedAt: number,
    meaningfulActivityAt?: number | null,
    active: boolean,
    activeAt: number,
    /**
     * Global server-side archive marker. Archived sessions should be hidden from the main list by default.
     * Optional for mixed-version safety with older servers.
     */
    archivedAt?: number | null,
    /**
     * Server-side pending queue (V2) summary fields.
     * Optional for mixed-version safety with older servers.
     */
    pendingVersion?: number,
    pendingCount?: number,
    pendingBlockedCount?: number,
    pendingDeliveringInputAt?: number | null,
    /** The owner's own Session only: queued messages by other Accounts. Absent on Homes that don't count them. */
    pendingFromOthersCount?: number,
    pendingActivationAuthorization?: PendingActivationAuthorizationV1 | null,
    pendingActivationFailureDetails?: PendingActivationFailureDetailsV1 | null,
    lastViewedSessionSeq?: number | null,
    unreadSince?: number | null,
    /** Absent only for supported Homes predating private viewer projection. */
    viewer?: SessionViewerProjectionV1,
    pendingPermissionRequestCount?: number,
    pendingUserActionRequestCount?: number,
    pendingRequestObservedAt?: number | null,
    /** The Session this one reports to (ORC R-03). Ids only; membership grants nothing. */
    manager?: SessionManagerV1 | null,
    origin?: import('@happier-dev/protocol/sessions/awareness/projectionV1').SessionAwarenessOriginV1,
    workDepth?: number,
    /** Owner-only Home-accepted provider route; authoritative even while the Session is stopped. */
    acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentV1 | null,
    /** Direct `manager` children, counted by the server (awareness `reports`). */
    managedSessions?: SessionManagedSessionsV1 | null,
    /** Viewer-private Follow census projection; absent is unknown. */
    receivedRuleCount?: number,
    latestTurnId?: string | null,
    latestTurnAuthorityInput?: import('@happier-dev/protocol/sessions/turns/sessionTurnV1').SessionTurnAuthorityInputV1,
    latestTurnStatus?: PrimaryTurnStatusV1 | null,
    latestTurnHelpersOut?: SessionTurnHelpersOutV1 | null,
    latestTurnStatusObservedAt?: number | null,
    lifecycleStateReason?: HomeSessionLifecycleReason,
    rollbackEligibleTurnStarts?: readonly number[] | null,
    sessionTurns?: SessionTurnsProjectionV1 | null,
    latestReadyEventSeq?: number | null,
    latestReadyEventAt?: number | null,
    lastRuntimeIssue?: SessionRuntimeIssueV1 | null,
    runtimeActivityActiveCount?: number | null,
    runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
    runtimeActivityState?: 'active' | 'idle' | 'unknown' | null,
    runtimeActivityObservedAt?: number | null,
    runtimeActivityRevision?: number | null,
    /**
     * Server-readable transcript authority. Missing on older servers; linked sessions
     * with no value must fail closed as legacy-unknown rather than infer persistence.
     */
    currentStorageState?: 'machine_only' | 'server_partial' | 'snapshot_complete' | 'hosted' | 'legacy_external_unknown',
    cloudCopyLeftAt?: number,
    cloudCopyLeavesAt?: number,
    acceptedThroughServerSeq?: number | null,
    materializedThroughSourceAt?: number | null,
    publishedThroughServerSeq?: number | null,
    /** Server-owned sharing admission. Missing on older servers and fails closed for snapshots. */
    transcriptShareable?: boolean,
    /**
     * The one human Account currently responsible for this Session.
     *
     * `undefined` means this server did not project responsibility and must never
     * be rendered as "No one"; `null` is a supporting server stating the Session
     * is unassigned.
     */
    responsibleAccountId?: string | null,
    /**
     * Safe current summary for `responsibleAccountId`, projected at read/mutation
     * time. `null` when unassigned; omitted exactly when the id is omitted. It
     * lets the section render the named assignee without loading candidates.
     */
    responsibleAccount?: SessionAccessAccountSummaryV1 | null,
    /**
     * Safe audience-existence signal projected by the server's current-recipient
     * owner: true when the current authorized human audience contains another
     * Account besides this viewer. Presence-independent; never a roster and
     * never authorization. Omitted means the producer did not project it, which
     * preserves the last known value instead of asserting solo.
     */
    hasOtherNamedCollaborator?: boolean,
    metadataLayoutVersion?: number,
    /** Home names the Session's Machine only to a guest it is shared with; null once Home was read and named none. */
    computerMachineBinding?: V2SessionRecord['computerMachineBinding'] | null,
    /** Producer-owned memory-only route projection; never changes the Session access role. */
    metadataProjection?: 'sessionOnly' | 'displayOnly',
    /** The admitted work-end cutoff on a Session shell built from the list. */
    previousOwnWorkEndedAtMs?: number,
    metadata: Metadata | null,
    /**
     * Ephemeral safe shared title retained for an authorized layout-v1 recipient while the
     * encrypted metadata is locked. It is a string-only projection; owner metadata and other
     * encrypted fields must never be copied here, and it is cleared on access/Home changes.
     */
    lockedDisplayTitle?: string | null,
    /**
     * Owner-only layout-v1 metadata after the account-scoped envelope has been
     * opened. The wire ciphertext is consumed at the session read boundary.
     */
    /**
     * Ephemeral owner compatibility projection. It is derived from the strict
     * shared and owner envelopes and is never serialized as shared metadata.
     */
    ownerMetadataView?: Metadata | null,
    /** Memory-only bounded input produced with the Session metadata tuple. */
    composerOptionsInput?: ComposerOptionsInputV1 | null,
    metadataVersion: number,
    agentState: AgentState | null,
    agentStateVersion: number,
    thinking: boolean,
    thinkingAt: number,
    /** Device-observed runtime presence. Durable Session `active` state never manufactures it. */
    presence?: "online" | number,
    optimisticThinkingAt?: number | null; // Local-only timestamp used for immediate "processing" UI feedback after submit
    optimisticThinkingLocalId?: string | null; // The submitted message whose settlement can end the local feedback.
    resumingAt?: number | null; // Local-only: set at resume initiation; cleared by post-attach activity, definitive failure, or a bounded post-acceptance fallback.
    lastTurnCompletedAt?: number | null; // Local-only explicit terminal lifecycle timestamp used for completion surfaces
    draft?: string | null; // Local draft message, not synced to server
    permissionMode?: PermissionMode | null; // Local permission mode, not synced to server
    permissionModeUpdatedAt?: number | null; // Local timestamp to coordinate inferred (from last message) vs user-selected mode, not synced to server
    modelMode?: ModelMode | null; // Local model mode, not synced to server
    modelModeUpdatedAt?: number | null; // Local timestamp used to arbitrate model overrides across devices, not synced to server
    // IMPORTANT: latestUsage is extracted from reducerState.latestUsage after message processing.
    // We store it directly on Session to ensure it's available immediately on load.
    // Do NOT store reducerState itself on Session - it's mutable and should only exist in SessionMessages.
    latestUsage?: {
        inputTokens: number;
        outputTokens: number;
        cacheCreation: number;
        cacheRead: number;
        contextSize: number;
        contextWindowTokens?: number;
        contextSnapshot: SessionContextUsageSnapshotV1;
        contextSnapshotStale: boolean;
        timestamp: number;
    } | null;
    // Sharing-related fields
    access?: import('@/sync/engine/sessions/normalizeSessionAccessProjection').NormalizedSessionAccessProjection | null;
    /**
     * Settled outcome of this viewer's Session data-key hydration. Derived by the canonical
     * encryption owner, never persisted as a second availability store, and the only field a
     * consumer should read to decide whether Session content is showable.
     */
    encryptedContentAvailability?: import('@/sync/domains/session/encryptedContentAvailability').SessionContentAvailability | null;
    owner?: string; // User ID of the session owner (for shared sessions)
    accessLevel?: 'view' | 'edit' | 'admin'; // Access level for shared sessions
    canApprovePermissions?: boolean; // Whether the current user can approve permission prompts for this shared session
}

export type PendingDeliveryStatus = 'server_queued' | 'server_delivering' | 'external_handoff' | 'blocked';

export type { PendingDeliveryBlockedReason };

export type PendingNativeAnswerContent = import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionUserActionResponseRpcParamsV1;

export interface PendingMessage extends TranscriptAccountActorMetadata {
    /** Home-recorded author, including rows without a byline projection. */
    authorAccountId?: string | null;
    /** Home-projected Follow original, separate from person-authored encrypted content. */
    admittedReactionWake?: import('@happier-dev/protocol/sessions/messages/sessionReactionWakeV1').SessionReactionWakeMetaV1;
    pendingHostFollowInput?: import('@happier-dev/protocol/sessions/follow/sessionFollowInputV1').SessionFollowInputV1;
    recipient?: Extract<import('@happier-dev/protocol/messages/structured/participantMessageV1').ParticipantRecipientRoutingIdentityV1, { kind: 'execution_run' }>;
    id: string;
    localId: string | null;
    createdAt: number;
    updatedAt: number;
    source?: 'local_outbound' | 'server_pending';
    deliveryStatus?: 'queued' | 'accepted';
    /**
     * Local display of a first message while a new Session's launch owns it. A failed launch can
     * open its retained New Session draft. On a committed Session, `sendState: 'failed'` offers a
     * retry of the original Message identity after rejection or an unconfirmed outcome.
     */
    pendingLaunch?: Readonly<{ state: 'starting' }> | (Readonly<{
        /** The originating send can recover its first message after its surface closes. */
        sourceKey?: string;
        /** The failed Home first turn owns these exact occurrences in the Session draft. */
        homePictures?: Readonly<{ draftIds: readonly string[]; uploadIds?: readonly string[] }>;
    }> & (Readonly<{ state: 'unresolved' }>
        | Readonly<{ state: 'failed'; message: string; draftId: string | null;
            /** The producer's refusal, including its recovery remedy; never inferred from display copy. */
            failure?: Extract<import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1').SessionSpawnNewResultV1, { type: 'error' }> }>));
    /** The captured author of a local display row that has no durable outbox operation. */
    localAuthorScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope;
    /** Durable-outbox authority for local outbound rows; never inferred from the active server. */
    pendingOutboxScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope;
    /** Durable local outbox operation; `cancel` must never be presented or retried as a send. */
    pendingOutboxOperation?: 'enqueue' | 'cancel';
    sendState?: 'unconfirmed' | 'failed';
    /** The Home's admission refusal for this failed local outbox send. */
    sendFailureCode?: SessionInputAdmissionRejectionCodeV1;
    pendingDeliveryStatus?: PendingDeliveryStatus;
    /** Server-owned reply-custody eligibility; never inferred from message content. */
    pendingRecovery?: import('@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1').PendingDeliveryRecoveryV1;
    /** The Home says an Embed's visitor or a limited token sent this through the Account: its owner didn't write it. */
    pendingSentWithLimitedAccess?: true;
    /** Current server read diagnostic, never a delivery block or activation grant. */
    pendingActivationHoldReason?: import('@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1').PendingActivationHoldReasonV1;
    /** Exact server-projected original input for this Account's held check-in. */
    pendingAutonomousExchangeRoot?: import('@happier-dev/protocol/sessions/messages/autonomousExchangeV1').AutonomousExchangeRootV1;
    /** Descriptive detail for a delivering row; never an outcome or settlement authority. */
    pendingDeliveryDetail?: import('@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1').PendingDeliveryDetailV1;
    pendingDeliveryStatusRaw?: string;
    /** This device could not settle the external delivery with its Home. */
    pendingExternalHandoffUnconfirmed?: true;
    pendingDeliveryBlockedReason?: PendingDeliveryBlockedReason;
    pendingDeliveryDisposition?: 'rejected_before_effect';
    pendingDeliveryBlockedReasonRaw?: string;
    /** Typed runtime refusal for this input's current blocked delivery. */
    pendingDeliveryRuntimeIssue?: SessionRuntimeIssueV1;
    /** Server-owned action intent for this durable Pending row. */
    pendingRequestedAction?: import('@happier-dev/protocol/sessions/pending/pendingRequestedActionV1').PendingRequestedActionV1;
    /** A kept answer or handover, when this device can open the row. */
    pendingNativeAnswer?: PendingNativeAnswerContent | import('@happier-dev/protocol/sessions/permissions/respondRpcParamsV1').SessionUserActionHandoverRpcParamsV1;
    /** Corrupt non-null action data is visible and never treated as ordinary enqueue. */
    pendingRequestedActionMalformed?: boolean;
    /** Protocol-owned role for eligibility decisions; null means an older/unknown row. */
    messageRole?: 'user' | 'non_user' | null;
    text: string;
    displayText?: string;
    /** The encrypted row is retained while its Session reader is being hydrated. */
    pendingDecryption?: { kind: 'loading' };
    pendingDecryptFailure?: { kind: 'decrypt_failed' };
    rawRecord: any;
}

export interface DiscardedPendingMessage extends PendingMessage {
    discardedAt: number;
    discardedReason: 'switch_to_local' | 'manual' | 'dismissed_uncertain' | 'resent_as_new' | 'resume_failed'
        | import('@happier-dev/protocol/sessions/pending/pendingRequestedActionV1').PendingNativeAnswerRefusalV1 | PreDispatchInputRejectionCodeV1;
    pendingFailure?: import('@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1').PendingDeliveryFailureV1;
}

export interface DecryptedMessage {
    id: string,
    seq: number | null,
    localId: string | null,
    messageRole?: SessionMessageRole | null,
    acceptedDelivery?: SessionMessageAcceptedDeliveryFactsV1,
    content: any,
    admittedRawRecord?: AdmittedRawRecord,
    createdAt: number,
}

//
// Machine states
//

export const MachineMetadataSchema = StoredMachinePublishedMetadataV1Schema;

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>;

export const MachineLockedReasonSchema = z.enum([
    MACHINE_OWNER_SHARE_REQUIRED,
    'encryption_material_unavailable',
    'decryption_failed',
    'content_unreadable',
    'recipient_key_pending',
    'recipient_access_refused',
    'recipient_encryption_incompatible',
    'content_unpublished',
    'custodian_only',
    'daemon_upgrade_required',
]);

export type MachineLockedReason = z.infer<typeof MachineLockedReasonSchema>;

export type MachineAvailability =
    | Readonly<{ kind: 'available' }>
    | Readonly<{
        kind: 'locked';
        reason: MachineLockedReason;
    }>;

export interface Machine {
    id: string;
    /** Undefined on an unhydrated placeholder; null is Home's ordinary Machine projection. */
    managedMachineRef?: import('@happier-dev/protocol/machines/managed/managedMachineV1').ManagedMachineRefV1 | null;
    /** Home's admitted App Environment and placement, present only in a hydrated Machine row. */
    deploymentApp?: import('@happier-dev/protocol/machines/enrollmentV1').DeploymentAppMachineAssociationV1 | null;
    /** Home's native qualification and owner-enabled wake presentation; absence makes no claim. */
    managedInputRuntime?: import('@happier-dev/protocol/machines/managed/managedMachineV1').ManagedMachineInputRuntimeV1 | null;
    rentalWakeOwnerAccountId?: string | null;
    access?: import('@happier-dev/protocol/machines/machineAccessV1').AccessibleMachineAccessV1;
    /** Inventory scope derived from the authenticated requester and projected custodian. */
    isShared?: boolean;
    kind?: import('@happier-dev/protocol/machines/machineKind').MachineKind;
    seq: number;
    createdAt: number;
    updatedAt: number;
    active: boolean;
    activeAt: number;  // Changed from lastActiveAt to activeAt for consistency
    /** In-memory presence answer; omitted from wire and warm display persistence. */
    activity?: import('@/sync/domains/machines/machineActivity').MachineActivityState;
    /** Home-owned transition-only presence; absent on legacy Homes. */
    presenceProtocolVersion?: 1;
    presenceTransitions?: import('@happier-dev/protocol/machines/machinePresenceTransitionsV1').MachinePresenceTransitionsV1 | null;
    revokedAt?: number | null;
    replacedByMachineId?: string | null;
    replacedAt?: number | string | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
    /** The Home observed that this Machine's sign-in ended and it needs pairing again. */
    pairingRequired?: true;
    /** Home-projected access class; absent means the Home does not project it, never that the Machine is Restricted. */
    accessClass?: import('@happier-dev/protocol/machines/machineAccessV1').MachineAccessClassV1;
    installationId?: string | null;
    /** The key this computer signs with, in base64url; null until the updated computer registered it. Never an Account key. */
    installationMlDsa65PublicKey?: string | null;
    contentPublicKeyFingerprint?: string | null;
    operationProtocolCapabilities?: import('@happier-dev/protocol/machines/operationProtocolCapabilitiesV1').MachineOperationProtocolCapabilitiesV1 | null;
    operationProtocolCapabilitiesRevision?: number | null;
    metadata: MachineMetadata | null;
    metadataVersion: number;
    daemonState: any | null;  // Dynamic daemon state (runtime info)
    daemonStateVersion: number;
    /** Account change covered by this opened socket publication. Never persisted. */
    daemonStatePushCursor?: number;
    storageMode?: 'plain' | 'e2ee';
    /** Identity from the revoked census. Exact presentation can still open the historical content. */
    historicalContentOmitted?: true;
    /** The active roster reported the revision without opening its offline body. */
    offlineDaemonStateOmitted?: true;
    /** Published owner envelope identity; shared callers may receive another opening envelope. */
    keyBasis?: import('@happier-dev/protocol/machines/machineContentKeyTransitionV1').MachineKeyBasisV1;
    dataEncryptionKey?: string | null;
    /**
     * Persisted rows that this client cannot read remain visible and carry an
     * explicit locked state instead of looking like ordinary empty Machines.
     */
    availability?: MachineAvailability;
}

//
// Source Control Status
//

export interface ScmStatus {
    isComplete?: boolean;
    branch: string | null;
    isDirty: boolean;
    /**
     * How many files changed, untracked included: the length of `selectScmChangedFiles`, so every
     * surface that shows a change count shows this one.
     */
    changedFileCount: number;
    includedCount: number;
    lastUpdatedAt: number;
    // Line change statistics - separated by included vs pending
    includedLinesAdded: number;
    includedLinesRemoved: number;
    pendingLinesAdded: number;
    pendingLinesRemoved: number;
    // Computed totals
    linesAdded: number;      // includedLinesAdded + pendingLinesAdded
    linesRemoved: number;    // includedLinesRemoved + pendingLinesRemoved
    linesChanged: number;    // Total lines that were modified (added + removed)
    // Branch tracking information (from porcelain v2)
    upstreamBranch?: string | null; // Name of upstream branch
    aheadCount?: number; // Commits ahead of upstream
    behindCount?: number; // Commits behind upstream
    stashCount?: number; // Number of stash entries
}

export type ScmEntryKind =
    | 'modified'
    | 'added'
    | 'deleted'
    | 'renamed'
    | 'copied'
    | 'untracked'
    | 'conflicted';

export interface ScmPathStats {
    isComplete?: boolean;
    includedAdded: number;
    includedRemoved: number;
    pendingAdded: number;
    pendingRemoved: number;
    isBinary: boolean;
}

export interface ScmCommitSelectionPatch {
    path: string;
    patch: string;
}

export interface ScmCapabilities {
    capabilityScope?: 'local-backend';
    readStatus: boolean;
    readDiffFile: boolean;
    readBlame?: boolean;
    readDiffCommit: boolean;
    readLog: boolean;
    writeInclude: boolean;
    writeExclude: boolean;
    writeCommit: boolean;
    writeCommitUndoLast?: boolean;
    writeCommitPathSelection?: boolean;
    writeCommitLineSelection?: boolean;
    writeBackout: boolean;
    writeDiscard?: boolean;
    writeRemoteFetch: boolean;
    writeRemotePull: boolean;
    writeRemotePush: boolean;
    writeRemotePublish?: boolean;
    readBranches?: boolean;
    writeBranchCreate?: boolean;
    writeBranchCheckout?: boolean;
    writeBranchMerge?: boolean;
    writeBranchRebase?: boolean;
    writeBranchOperationControl?: boolean;
    writeRemoteAdd?: boolean;
    writeRemoteSetUrl?: boolean;
    writeRemoteRemove?: boolean;
    readHostingProvider?: boolean;
    readPullRequestStatus?: boolean;
    writePullRequestCreate?: boolean;
    /** The daemon can create a Draft pull request (older daemons would open a regular one). */
    writePullRequestDraftCreate?: boolean;
    /** The backend can skip the commit being replayed (rebase / cherry-pick). */
    writeBranchOperationSkip?: boolean;
    /** Pull accepts an explicit dirty-tree policy and a rebase/merge choice (`dirtyPolicy`, `reconcile`). */
    writeRemotePolicies?: boolean;
    /** Push accepts an explicit force-with-lease with the expected remote object ID. */
    writeRemoteForceWithLease?: boolean;
    /** The daemon can put the working tree's changes aside (`scm.stash.create`). */
    writeStashCreate?: boolean;
    writePullRequestCheckout?: boolean;
    writePullRequestPrepareWorktree?: boolean;
    writePullRequestRunStacked?: boolean;
    defaultBranchPushPolicy?: 'allow' | 'requires-feature-branch' | 'deny';
    writeRepositoryInit?: boolean;
    readHostingRepositoryPublishTargets?: boolean;
    writeHostingRepositoryPublish?: boolean;
    writeRepositoryRemoveIndexLock?: boolean;
    readStash?: boolean;
    writeStash?: boolean;
    worktreeCreate: boolean;
    changeSetModel?: 'index' | 'working-copy';
    supportedDiffAreas?: Array<'included' | 'pending' | 'both'>;
    operationLabels?: {
        commit?: string;
        include?: string;
        exclude?: string;
        backout?: string;
        fetch?: string;
        pull?: string;
        push?: string;
    };
}

export interface ScmRemoteInfo {
    name: string;
    fetchUrl?: string;
    pushUrl?: string;
}

export type ScmOperationState = ProtocolScmOperationState;

export interface ScmWorkingEntry {
    path: string;
    previousPath: string | null;
    kind: ScmEntryKind;
    includeStatus: string;
    pendingStatus: string;
    hasIncludedDelta: boolean;
    hasPendingDelta: boolean;
    stats: ScmPathStats;
}

export interface ScmWorkingSnapshot {
    projectKey: string;
    fetchedAt: number;
    repo: {
        isRepo: boolean;
        rootPath: string | null;
        backendId?: ScmBackendId | null;
        mode?: '.git' | '.sl' | null;
        defaultBranch?: string | null;
        defaultRef?: string | null;
        worktrees?: Array<{
            id?: string;
            path: string;
            branch: string | null;
            isCurrent: boolean;
            isMain?: boolean;
            isPrunable?: boolean;
            changeCount?: number;
            lastActivityAt?: number;
            mergedByPatchId?: boolean;
            mergeStatus?: ScmWorktreeMergeStatus;
        }>;
        remotes?: ScmRemoteInfo[];
    };
    capabilities?: ScmCapabilities;
    branch: {
        head: string | null;
        headOid?: string;
        upstream: string | null;
        upstreamOid?: string;
        upstreamTarget?: { remote: string; branch: string };
        ahead: number;
        behind: number;
        detached: boolean;
    };
    stashCount?: number;
    operationState?: ScmOperationState | null;
    hostingProvider?: ScmHostingProviderRef | null;
    repositoryIdentificationFailures?: readonly ScmRepositoryIdentificationFailureV1[];
    pullRequestStatus?: ScmPullRequestStatusProjection | null;
    hasConflicts: boolean;
    entries: ScmWorkingEntry[];
    /** This read delivered one page; totals and summary still describe the whole working copy. */
    entriesPage?: Readonly<{ totalFiles: number; nextCursor: number | null }>;
    /**
     * A poorer delivery level: `entries` was not sent, so it says nothing about which files changed.
     * 'summary' carries `summary` (the shared counts); 'facts' measured no working copy at all.
     */
    detail?: 'summary' | 'facts';
    /** Content revision of a full changed-file list; offered back so an unchanged re-read sends no list. */
    listRevision?: string;
    summary?: Readonly<{ changedFiles: number; includedAdded: number; includedRemoved: number; pendingAdded: number; pendingRemoved: number }>;
    totals: {
        isComplete?: boolean;
        includedFiles: number;
        pendingFiles: number;
        untrackedFiles: number;
        includedAdded: number;
        includedRemoved: number;
        pendingAdded: number;
        pendingRemoved: number;
    };
}
