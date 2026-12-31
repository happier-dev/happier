import type { ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { PermissionModeOverrideForSpawn } from '@/sync/domains/permissions/permissionModeOverride';
import type {
    BusySteerSendPolicy,
    MessageSendMode,
    SessionMessageDirectBypassReason,
    NonSteerableSendPrompt,
} from '@/sync/domains/session/control/submitMode';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import type { ResumeSessionOptions, PendingInputRuntimeEnsureResult } from '@/sync/ops/sessions';
import type { SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingActivationAuthorizationV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { PendingDeliveryBlockedReason } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { PendingDeliveryFailureCauseV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import type {
    PendingMessageRequestedActionV1} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type {
    ParticipantRecipientV1} from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type {
    ProviderBoundModelRef} from '@happier-dev/protocol/providers/selection/v1';
import type {
    SessionPermissionMode} from '@happier-dev/protocol/sessions/metadata/permission-modes';
import type {
    SessionInactiveResumePolicy} from '@happier-dev/protocol/account/settings/accountSettings';
import type {
    SessionInputAdmissionRejectionCodeV1} from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import type {
    SpawnSessionErrorDetail,
} from '@happier-dev/protocol/spawnSession';

export const SESSION_INPUT_TARGET_UPDATE_REQUIRED_ERROR_CODE =
    'session_input_target_update_required' satisfies SessionInputAdmissionRejectionCodeV1;
export const SESSION_INPUT_ACCOUNT_SCOPE_RETIRED_ERROR_CODE = 'session_account_scope_retired';
export const SESSION_INPUT_PENDING_QUEUE_SUPPORT_UNKNOWN_ERROR_CODE = 'PENDING_QUEUE_SUPPORT_UNKNOWN';

export type SubmitResultType =
    | 'success'
    | 'wake_pending'
    | 'wake_failed'
    | 'send_failed'
    | 'rejected';

export type SubmitPersistence =
    | 'pending'
    | 'transcript_committed'
    | 'provider_direct'
    | 'none';

export type SubmitWakeState =
    | 'not_needed'
    | 'pending'
    | 'started'
    | 'already_active'
    | 'failed';

type SessionMessageWakeFailureReceipt = Extract<SessionMessageSendResultV1, { code: 'resume_failed' }>;

export type SubmitSessionUserMessageResult = Readonly<{
    type: SubmitResultType;
    persistence: SubmitPersistence;
    providerAcceptancePending?: boolean;
    /** Home accepted the exact input and separately reported a wake refusal. */
    wakeFailureReceipt?: SessionMessageWakeFailureReceipt;
    wake: Readonly<{
        attempted: boolean;
        state: SubmitWakeState;
        errorMessage?: string;
    }>;
    errorCode?: string;
    errorMessage?: string;
    failureCause?: ActionFailureCauseV1;
    requestId?: string;
    details?: unknown;
    errorDetail?: SpawnSessionErrorDetail;
    /** A send could not resume a stopped Session: the row stays queued behind the hold. */
    stopHoldResumeFailed?: true;
    localId?: string;
}>;

export type SubmitSessionOutboundHandoff = Readonly<{
    persistence: Extract<SubmitPersistence, 'pending' | 'transcript_committed' | 'provider_direct'>;
    localId?: string;
}>;

export type SessionSubmitWakeTargetOverride = Readonly<{
    machineId?: string | null;
    directory?: string | null;
}>;

export type SessionMessageCallerSurface =
    | 'session_composer'
    | 'session_attachment_composer'
    | 'session_attachment_review_comment_composer'
    | 'session_review_comment_composer'
    | 'plan_output_adopt'
    | 'scm_conflict_resolution'
    | 'review_findings_apply'
    | 'review_comments_delegate'
    | 'participant_composer'
    | 'message_option'
    | 'voice_turn'
    | 'subagent_command'
    | 'pending_message_steer_now'
    | 'pending_message_send_now'
    | 'sync_submit_message';

/**
 * Trusted in-process admission selector. This never crosses Action/plugin JSON
 * or a server wire shape; the canonical Message record builder consumes it.
 */
export type SessionMessageHostAdmissionOrigin = 'voice' | 'file_review_note'
    | Readonly<{ kind: 'action'; admission: ReturnType<typeof import('@happier-dev/protocol/sessions/messages/sessionInputAdmission').buildTrustedHostSessionInputAdmissionV1> }>;

export type SubmitSessionUserMessageOptions = Readonly<{
    sessionId: string;
    recipient?: ParticipantRecipientV1;
    session: Session;
    text: string;
    displayText?: string;
    metaOverrides?: Record<string, unknown>;
    /** The presented Session's existing Project defaults observation. */
    workStartProjectDefaults?: Readonly<{
        scope: ServerAccountScope | null;
        context: ManagedSessionDefaultsContext | null;
    }>;
    configuredMode: MessageSendMode;
    busySteerSendPolicy?: BusySteerSendPolicy;
    /** How ordinary input may resume an inactive/offline runtime. */
    sessionInactiveResumePolicy?: SessionInactiveResumePolicy;
    explicitMode?: MessageSendMode;
    /** An Embed's visitor writes while nobody can answer: Home keeps the message until a person starts the chat. */
    homeKeepsMessage?: true;
    forceImmediate?: boolean;
    /** Action explicitly selected for an already-durable row. */
    requestedAction?: PendingMessageRequestedActionV1;
    profileId?: string | null;
    localId?: string | null;
    existingDurablePendingMessage?: boolean;
    resumeCapabilityOptions: ResumeCapabilityOptions;
    resumeTargetOverride?: SessionSubmitWakeTargetOverride | null;
    permissionOverride?: PermissionModeOverrideForSpawn | null;
    serverId?: string | null;
    /** Exact local picture sources for an immediate ordinary Home Action. */
    homePictureSubmission?: import('@/sync/api/homeSessionInputPictures').HomeSessionPictureSubmission;
    /** Exact route credential lifetime; authoritative for every asynchronous admission effect. */
    accountLifetime?: ServerAccountScopeLifetime;
    /** Original in-process Action custody; never persisted with pending input. */
    actionContext?: ActionExecutorContext;
    requestRemoteControlAfterPendingEnqueue?: boolean;
    onOutboundHandoff?: (handoff: SubmitSessionOutboundHandoff) => void;
    callerSurface?: SessionMessageCallerSurface | null;
    hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin;
    /**
     * The models this sender may run (an embed's grant, a narrowing presentation): a message on
     * Automatic or a refused model runs on the first allowed one. `null`/absent: any model.
     */
    allowedModels?: readonly ProviderBoundModelRef[] | null;
    allowedPermissionModes?: readonly SessionPermissionMode[] | null;
    inheritSessionExecutionOptions?: boolean;
    nowMs?: number;
    agentTargetKey?: string | null;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    /** `sessionNonSteerableSendPrompt` setting; `off` restores legacy silent steering (G4). */
    nonSteerableSendPrompt?: NonSteerableSendPrompt;
    /** `sessionPermissionModeApplyTiming` setting; `next_prompt` skips the mode-change steer gate. */
    permissionModeApplyTiming?: 'current_turn' | 'next_prompt';
    /**
     * G4 explicit user choice ("Apply setting & steer now"): let the mode-change payload take the
     * steer path because the backend owns the delta in-turn. Only honored when the session
     * publishes `inFlightConfigApplySupported` (fail-closed); never honored for special commands.
     */
    applyConfigAndSteer?: boolean;
    /**
     * G4 explicit user choice ("Steer now without applying"): the TEXT steers the running turn
     * while the setting stays desired-state and applies on the next message. The caller is
     * responsible for sending the message with the published current mode so no delta rides it.
     */
    steerWithoutConfig?: boolean;
}>;

type SessionMessageSubmitReceipt = Extract<SessionMessageSendResultV1, { status: 'accepted' | 'alreadyAccepted' | 'replied' | 'held' }>
    | SessionMessageWakeFailureReceipt;

export type PendingMessageSubmitResult = Readonly<{
    localId?: string;
    accepted?: boolean;
    /** The exact row was durably cancelled while its enqueue operation was in flight. */
    cancelled?: true;
    terminal?: true;
    pendingActivationAuthorization?: PendingActivationAuthorizationV1;
}> & (Readonly<{ status?: undefined }> | SessionMessageSubmitReceipt) | void;

export type DirectMessageSubmitResult = Readonly<{
    localId?: string;
    seq?: number;
    persistence?: Extract<SubmitPersistence, 'pending' | 'transcript_committed' | 'provider_direct'>;
    providerAcceptancePending?: boolean;
}> & (Readonly<{ status?: undefined }> | SessionMessageSubmitReceipt) | void;

export type DirectMessageLocalPendingProjection = Readonly<{
    localId: string;
}>;

export type DirectMessageBypassReason = SessionMessageDirectBypassReason;

/** What the sender chose for a Session that isn't running: start it whenever the Machine is back, only while it can be reached, or not at all. */
export type HomeResumeIntent = 'when_available' | 'while_reachable' | 'queue_only';

export interface SessionSubmitPort {
    discardPendingMessage(
        sessionId: string,
        localId: string,
        options: Readonly<{
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
            reason: 'resume_failed';
            errorDetail: PendingDeliveryFailureCauseV1;
        }>,
    ): Promise<void>;
    blockPendingDelivery(
        sessionId: string,
        localId: string,
        reason: PendingDeliveryBlockedReason,
        options?: Readonly<{
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
        }>,
    ): Promise<void>;
    enqueuePendingMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        metaOverrides?: Record<string, unknown>,
        options?: Readonly<{
            localId?: string | null;
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
            recipient?: ParticipantRecipientV1;
            hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin;
            onLocalPendingProjectionCreated?: (event: DirectMessageLocalPendingProjection) => void;
            requestedAction: PendingMessageRequestedActionV1;
            /** `false`: the sender starts Sessions themselves, so Home asks for no start either. */
            resumeWhenAvailable?: boolean;
            /** Activation intent for the Action transport if it holds input in Home, from the sender's own setting. */
            homeResume?: HomeResumeIntent;
            allowedModels?: readonly ProviderBoundModelRef[] | null;
            allowedPermissionModes?: readonly SessionPermissionMode[] | null;
            inheritSessionExecutionOptions?: boolean;
        }>,
    ): Promise<PendingMessageSubmitResult>;
    sendMessage(
        sessionId: string,
        text: string,
        displayText?: string,
        metaOverrides?: Record<string, unknown>,
        options?: Readonly<{
            profileId?: string | null;
            localId?: string | null;
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
            session?: Session;
            hostAdmissionOrigin?: SessionMessageHostAdmissionOrigin;
            bypassPendingQueueReason?: DirectMessageBypassReason;
            onLocalPendingProjectionCreated?: (event: DirectMessageLocalPendingProjection) => void;
            allowedModels?: readonly ProviderBoundModelRef[] | null;
            allowedPermissionModes?: readonly SessionPermissionMode[] | null;
            inheritSessionExecutionOptions?: boolean;
        }>,
    ): Promise<DirectMessageSubmitResult>;
    ensureSessionRuntimeForPendingInput(options: ResumeSessionOptions): Promise<PendingInputRuntimeEnsureResult>;
    shouldDelegatePendingActivationToDaemon?(
        session: Session,
        serverId?: string | null,
        machineId?: string | null,
    ): Promise<boolean>;
    /** Current reachability of the exact resume target; used only for a user-present one-shot attempt. */
    isMachineReachable?(machineId: string, options?: Readonly<{
        serverId?: string | null;
        accountLifetime?: ServerAccountScopeLifetime;
    }>): boolean;
    /** The person owns this Session and can ask its computer for the start themselves, now. */
    canOwnerStartSession?(session: Session, machineId: string, options?: Readonly<{
        serverId?: string | null;
        accountLifetime?: ServerAccountScopeLifetime;
    }>): boolean;
    refreshSessionForSubmit?(
        sessionId: string,
        options?: Readonly<{
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
        }>,
    ): Promise<Session | null | undefined>;
    abortSession?(sessionId: string): Promise<void>;
    updatePendingRequestedAction?(
        sessionId: string,
        localId: string,
        requestedAction: PendingMessageRequestedActionV1,
        options?: Readonly<{
            resumeWhenAvailable?: boolean;
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
        }>,
    ): Promise<void> | void;
    switchSessionControlToRemote?(
        sessionId: string,
        options?: Readonly<{
            serverId?: string | null;
            accountLifetime?: ServerAccountScopeLifetime;
        }>,
    ): Promise<void>;
    /**
     * Source-owned routing fact for the current active server. Host admission
     * uses it only to prevent an incompatible remote target from taking the
     * active-socket direct fallback.
     */
    isSessionTargetRemoteToActiveServer(sessionId: string, serverId?: string | null): boolean;
}
