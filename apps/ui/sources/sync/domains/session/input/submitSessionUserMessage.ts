import { isSessionRuntimeRunning } from '@/sync/domains/session/attention/runtimePresentation';
import { DEFAULT_SESSION_INACTIVE_RESUME_POLICY } from '@happier-dev/protocol/account/settings/accountSettings';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { normalizeParticipantRecipientRoutingIdentityV1, withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { withSessionUserMessageDeliveryIntentMeta } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import type { PendingMessageRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SPAWN_SESSION_ERROR_CODES, normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { projectPendingDeliveryFailureCauseV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { readSessionAutoResumeRefusalV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { core } from 'zod/mini';

import { getPendingQueueWakeResumeOptions } from '@/sync/domains/pending/pendingQueueWake';
import { classifyAgentSessionComposerNonSteerablePayload } from '@/agents/registry/registryUiBehavior';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
import {
    canDirectSubmitUserMessageNow,
    decideSessionMessageDelivery,
    isPendingQueueSubmitKnownUnsupported,
    type SessionMessageDeliveryDecision,
    type MessageSendMode,
} from '@/sync/domains/session/control/submitMode';

import type {
    DirectMessageSubmitResult,
    DirectMessageBypassReason,
    PendingMessageSubmitResult,
    SessionSubmitPort,
    SubmitPersistence,
    SubmitSessionUserMessageOptions,
    SubmitSessionUserMessageResult,
} from './types';
import { SESSION_INPUT_PENDING_QUEUE_SUPPORT_UNKNOWN_ERROR_CODE, SESSION_INPUT_TARGET_UPDATE_REQUIRED_ERROR_CODE } from './types';
import { SESSION_INPUT_ACCOUNT_SCOPE_RETIRED_ERROR_CODE } from './types';
import { recordSessionMessageDeliveryDecision } from './sessionMessageDeliveryTelemetry';
import { isSessionHeldByPersonStop } from '@/sync/domains/session/control/sessionStopHold';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListGuardState } from '@/sync/domains/session/listing/sessionListRenderable';
import {
    canSendUserMessageToSession,
    SESSION_MESSAGE_SEND_NOT_RESUMABLE_ERROR_CODE,
} from './sessionMessageSendEligibility';

type ResolvedSubmitDecision = Readonly<{
    decision: SessionMessageDeliveryDecision;
    opts: SubmitSessionUserMessageOptions;
    supportRefreshAttempted: boolean;
    supportRefreshSucceeded: boolean;
    supportRefreshErrorMessage?: string;
}>;

function isSubmitAccountLifetimeCurrent(opts: SubmitSessionUserMessageOptions): boolean {
    return opts.accountLifetime?.isCurrent() !== false;
}

/** Any message send resumes a stopped Session; the existing Resume admission decides and clears the hold. */
function isSendCrossingStopHold(opts: SubmitSessionUserMessageOptions): boolean {
    return isSessionHeldByPersonStop(opts.session);
}

async function blockPendingInputAfterWakeFailure(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
    localId: string | undefined,
    errorCode?: string,
    errorDetail?: unknown,
): Promise<void> {
    if (!localId || !isSubmitAccountLifetimeCurrent(opts) || opts.actionContext?.signal?.aborted) return;
    if (readSessionAutoResumeRefusalV1(errorDetail) === 'held_by_person') return;
    const scope = {
        ...(opts.serverId ? { serverId: opts.serverId } : {}),
        ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
    };
    try {
        if (isSendCrossingStopHold(opts)) {
            // A stopped Send keeps its place for another wake unless the shared
            // model was definitively refused. Retain that input with the Home's cause.
            const detail = normalizeSpawnSessionErrorDetail(errorDetail);
            if (detail && readSpawnSessionRefusalCode(detail) === teamCredentialRefusalCodeV1('access_removed')) {
                await port.discardPendingMessage(opts.sessionId, localId, {
                    ...scope, reason: 'resume_failed', errorDetail: projectPendingDeliveryFailureCauseV1(detail),
                });
            }
            return;
        }
        // Home alone decides whether this exact input is still unclaimed. A
        // late wake failure cannot overwrite delivery already owned by a runner.
        await port.blockPendingDelivery(opts.sessionId, localId,
            errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED ? 'runtime_config_blocked' : 'session_input_target_unavailable', scope);
    } catch {
        // Keep the original visible wake failure. Home retains custody when a
        // concurrent claim wins or the settlement request cannot be completed.
    }
}

function accountScopeRetiredResult(
    type: 'rejected' | 'send_failed' = 'rejected',
    persistence: SubmitPersistence = 'none',
    localId?: string,
): SubmitSessionUserMessageResult {
    return {
        type,
        persistence,
        ...(localId ? { localId } : {}),
        wake: { attempted: false, state: 'not_needed' },
        errorCode: SESSION_INPUT_ACCOUNT_SCOPE_RETIRED_ERROR_CODE,
        errorMessage: 'Session Account authority is unavailable',
    };
}

function getErrorMessage(error: unknown, fallback: string): string {
    return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

function getErrorCode(error: unknown): string | undefined {
    if (error instanceof HappyError && typeof error.code === 'string' && error.code.trim().length > 0) {
        return error.code;
    }
    if (!error || typeof error !== 'object' || Array.isArray(error)) {
        return undefined;
    }
    const record = error as Readonly<Record<string, unknown>>;
    const code = record.errorCode ?? record.code;
    return typeof code === 'string' && code.trim().length > 0 ? code : undefined;
}

function getSubmitSendFailure(error: unknown, fallback: string): Pick<SubmitSessionUserMessageResult, 'errorCode' | 'errorMessage' | 'details' | 'failureCause' | 'requestId'> {
    // Keep validation failures typed; the caller owns translated send-failure copy.
    if (error instanceof core.$ZodError) return { errorCode: 'invalid_parameters' };
    const errorCode = getErrorCode(error) ?? readServerUnreachableFetchCode(error);
    const { failureCause: carriedCause, requestId } = error instanceof HappyError ? error : {};
    const details = error instanceof HappyError || error instanceof AccountModeDowngradeUnverifiedError
        ? error.details : undefined;
    // An untyped answer keeps its HTTP status: a Home that is down behind its proxy reads differently from a refusal.
    const projectedCause = carriedCause || errorCode ? null : projectActionFailureCauseV1(error, 'session.message.send');
    const failureCause = carriedCause ?? (projectedCause?.httpStatus != null ? projectedCause : undefined);
    return {
        ...(errorCode ? { errorCode } : {}),
        errorMessage: getErrorMessage(error, fallback),
        ...(details !== undefined ? { details } : {}),
        ...(failureCause ? { failureCause } : {}),
        ...(requestId ? { requestId } : {}),
    };
}

function readLocalId(result: PendingMessageSubmitResult | DirectMessageSubmitResult): string | undefined {
    return result && typeof result === 'object' && typeof result.localId === 'string'
        ? result.localId
        : undefined;
}

type DirectSubmitPersistence = Extract<SubmitPersistence, 'pending' | 'transcript_committed' | 'provider_direct'>;

function readDirectSubmitPersistence(result: DirectMessageSubmitResult): DirectSubmitPersistence | undefined {
    if (!result || typeof result !== 'object') {
        return undefined;
    }
    switch (result.persistence) {
        case 'pending':
        case 'transcript_committed':
        case 'provider_direct':
            return result.persistence;
        default:
            return undefined;
    }
}

function hasTranscriptCommitEvidence(result: DirectMessageSubmitResult): boolean {
    return Boolean(
        result
            && typeof result === 'object'
            && typeof result.seq === 'number'
            && Number.isFinite(result.seq),
    );
}

function resolveDirectSubmitPersistence(
    result: DirectMessageSubmitResult,
    sawLocalPendingProjection: boolean,
): DirectSubmitPersistence {
    return readDirectSubmitPersistence(result)
        ?? (hasTranscriptCommitEvidence(result)
            ? 'transcript_committed'
            : sawLocalPendingProjection
                ? 'pending'
                : 'transcript_committed');
}

function resolveSubmitDecision(opts: SubmitSessionUserMessageOptions): SessionMessageDeliveryDecision {
    return decideSessionMessageDelivery({
        configuredMode: opts.configuredMode,
        busySteerSendPolicy: opts.busySteerSendPolicy,
        sessionInactiveResumePolicy: opts.sessionInactiveResumePolicy,
        explicitMode: opts.explicitMode,
        session: opts.session,
        nowMs: opts.nowMs,
        forceImmediate: opts.forceImmediate,
        providerNonSteerableReason: classifyAgentSessionComposerNonSteerablePayload({
            session: opts.session,
            agentTargetKey: opts.agentTargetKey ?? null,
            metaOverrides: opts.metaOverrides,
            currentRunnerProcessIdentity: opts.currentRunnerProcessIdentity ?? null,
        }),
        // G4 payload honesty: give the delivery decision the payload facts and the explicit
        // per-message user choices from the busy-send affordance.
        text: opts.text,
        nonSteerableSendPrompt: opts.nonSteerableSendPrompt,
        permissionModeApplyTiming: opts.permissionModeApplyTiming,
        applyConfigAndSteer: opts.applyConfigAndSteer,
        steerWithoutConfig: opts.steerWithoutConfig,
    });
}

function requestedPendingQueue(opts: SubmitSessionUserMessageOptions): boolean {
    const requestedMode = opts.explicitMode ?? opts.configuredMode;
    return requestedMode === 'server_pending' || requestedMode === 'interrupt';
}

function usesExistingDurablePendingMessage(opts: SubmitSessionUserMessageOptions): boolean {
    return opts.existingDurablePendingMessage === true
        && readPendingLocalId(opts.localId) !== null;
}

function isUnknownPendingQueueSupport(decision: SessionMessageDeliveryDecision): boolean {
    return decision.pendingSupportState === 'unknown_session'
        || decision.pendingSupportState === 'unknown_pending_version';
}

function shouldFailClosedForUnknownPendingSupport(
    opts: SubmitSessionUserMessageOptions,
    decision: SessionMessageDeliveryDecision,
): boolean {
    if (usesExistingDurablePendingMessage(opts)) {
        return false;
    }
    if (!isUnknownPendingQueueSupport(decision)) {
        return false;
    }

    if (
        decision.intent === 'explicit_immediate'
        && decision.mode === 'agent_queue'
        && canDirectSubmitUserMessageNow({ session: opts.session, nowMs: opts.nowMs })
    ) {
        return false;
    }

    return decision.mode === 'server_pending'
        || requestedPendingQueue(opts)
        || !canDirectSubmitUserMessageNow({ session: opts.session, nowMs: opts.nowMs });
}

function shouldRefreshUnknownPendingSupport(
    opts: SubmitSessionUserMessageOptions,
    decision: SessionMessageDeliveryDecision,
): boolean {
    return shouldFailClosedForUnknownPendingSupport(opts, decision);
}

function shouldRejectUnsupportedPendingQueue(
    opts: SubmitSessionUserMessageOptions,
    mode: MessageSendMode,
): boolean {
    if (usesExistingDurablePendingMessage(opts)) {
        return false;
    }
    if (!requestedPendingQueue(opts) || !isPendingQueueSubmitKnownUnsupported(opts.session)) {
        return false;
    }

    if (
        opts.forceImmediate === true
        && mode === 'agent_queue'
        && canDirectSubmitUserMessageNow({ session: opts.session, nowMs: opts.nowMs })
    ) {
        return false;
    }

    return true;
}

function rejectUnsupportedPendingQueue(): SubmitSessionUserMessageResult {
    return {
        type: 'rejected',
        persistence: 'none',
        wake: { attempted: false, state: 'not_needed' },
        errorCode: 'PENDING_QUEUE_UNSUPPORTED',
        errorMessage: 'The pending queue is unavailable for this session. Update the agent runtime or send this message immediately.',
    };
}

function shouldRejectUnsupportedRemoteVoiceTarget(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
): boolean {
    return opts.hostAdmissionOrigin === 'voice'
        && !usesExistingDurablePendingMessage(opts)
        && isPendingQueueSubmitKnownUnsupported(opts.session)
        && port.isSessionTargetRemoteToActiveServer(
            opts.sessionId,
            opts.accountLifetime?.scope.serverId ?? opts.serverId,
        );
}

function rejectUnsupportedRemoteVoiceTarget(): SubmitSessionUserMessageResult {
    return {
        type: 'rejected',
        persistence: 'none',
        wake: { attempted: false, state: 'not_needed' },
        errorCode: SESSION_INPUT_TARGET_UPDATE_REQUIRED_ERROR_CODE,
        errorMessage: 'The selected remote session requires an updated agent runtime before Voice can send a message.',
    };
}

function rejectUnknownPendingQueueSupport(errorMessage?: string): SubmitSessionUserMessageResult {
    return {
        type: 'rejected',
        persistence: 'none',
        wake: { attempted: false, state: 'not_needed' },
        errorCode: SESSION_INPUT_PENDING_QUEUE_SUPPORT_UNKNOWN_ERROR_CODE,
        errorMessage: errorMessage
            ? `The pending queue could not be confirmed for this session: ${errorMessage}`
            : 'The pending queue could not be confirmed for this session. Try again after the session refreshes or send this message immediately.',
    };
}

function rejectInactiveSessionNotResumable(): SubmitSessionUserMessageResult {
    return {
        type: 'rejected',
        persistence: 'none',
        wake: { attempted: false, state: 'not_needed' },
        errorCode: SESSION_MESSAGE_SEND_NOT_RESUMABLE_ERROR_CODE,
        errorMessage: 'This inactive session cannot be resumed, so the message was not queued.',
    };
}

function pendingInputWakeUnavailable(localId?: string): SubmitSessionUserMessageResult {
    const errorMessage = 'This inactive session cannot be resumed; the pending message remains queued.';
    return {
        type: 'wake_failed',
        persistence: 'pending',
        wake: { attempted: false, state: 'failed', errorMessage },
        errorCode: SESSION_MESSAGE_SEND_NOT_RESUMABLE_ERROR_CODE,
        errorMessage,
        localId,
    };
}

function shouldRejectInactiveNonResumablePendingWake(
    opts: SubmitSessionUserMessageOptions,
    decision: SessionMessageDeliveryDecision,
): boolean {
    // A person starts this Session later; whether the sender could is beside the point.
    if (decision.mode !== 'server_pending' || opts.homeKeepsMessage) return false;
    return !canSendUserMessageToSession(opts.session, {
        resumeCapabilityOptions: opts.resumeCapabilityOptions,
    });
}

async function resolveSubmitDecisionWithSupportRefresh(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
): Promise<ResolvedSubmitDecision> {
    const decision = resolveSubmitDecision(opts);
    if (!shouldRefreshUnknownPendingSupport(opts, decision) || !port.refreshSessionForSubmit) {
        return {
            decision,
            opts,
            supportRefreshAttempted: false,
            supportRefreshSucceeded: false,
        };
    }

    try {
        const refreshedSession = await port.refreshSessionForSubmit(opts.sessionId, {
            serverId: opts.serverId ?? null,
            ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
        });
        if (refreshedSession) {
            const refreshedOpts = {
                ...opts,
                session: refreshedSession,
            };
            return {
                decision: resolveSubmitDecision(refreshedOpts),
                opts: refreshedOpts,
                supportRefreshAttempted: true,
                supportRefreshSucceeded: true,
            };
        }

        return {
            decision,
            opts,
            supportRefreshAttempted: true,
            supportRefreshSucceeded: false,
        };
    } catch (error) {
        return {
            decision,
            opts,
            supportRefreshAttempted: true,
            supportRefreshSucceeded: false,
            supportRefreshErrorMessage: getErrorMessage(error, 'session refresh failed'),
        };
    }
}

function getDirectMessageBypassReason(
    opts: SubmitSessionUserMessageOptions,
    mode: MessageSendMode,
): DirectMessageBypassReason {
    if (mode === 'interrupt') {
        return 'interrupt';
    }
    if (opts.forceImmediate === true) {
        return 'force_immediate';
    }
    return 'selected_direct';
}

async function switchRemoteAfterPendingEnqueueIfNeeded(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
): Promise<void> {
    if (opts.requestRemoteControlAfterPendingEnqueue !== true || !port.switchSessionControlToRemote) {
        return;
    }

    try {
        await port.switchSessionControlToRemote(
            opts.sessionId,
            ...((opts.serverId || opts.accountLifetime) ? [{
                ...(opts.serverId ? { serverId: opts.serverId } : {}),
                ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
            }] as const : [] as const),
        );
    } catch {
        // Non-fatal: the message is already persisted in the pending queue.
    }
}

function requestedActionRequiresRuntimeActivation(
    action: PendingMessageRequestedActionV1,
    opts: SubmitSessionUserMessageOptions,
): boolean {
    return (action.kind === 'send_now' || action.kind === 'steer_now')
        && (!isSessionRuntimeRunning(opts.session) || isSendCrossingStopHold(opts));
}

function selectInactiveSessionResumePolicy(
    opts: SubmitSessionUserMessageOptions,
    decision: SessionMessageDeliveryDecision,
    requestedAction: PendingMessageRequestedActionV1,
): 'when_available' | 'online_only' | null {
    // `active` is the Session's running state. Live presence is a separate observation that a
    // fresh client lacks until the runtime next publishes, and its absence is not a stop: the
    // daemon answers "already running" to a resume of a running Session after a full round trip.
    if (
        opts.requestedAction === undefined
        && decision.intent === 'default'
        && requestedAction.kind === 'enqueue'
        && !isSessionRuntimeRunning(opts.session)
    ) {
        const policy = opts.sessionInactiveResumePolicy ?? DEFAULT_SESSION_INACTIVE_RESUME_POLICY;
        // Happier stopped it to free memory and promised that the next message wakes it, so the message
        // carries its start request even while the Machine is away.
        if (policy === 'online_only' && !isSendCrossingStopHold(opts)
            && readSessionListGuardState(readSessionOwnerMetadataView(opts.session)?.sessionGuardStateV1)?.kind === 'stopped') {
            return 'when_available';
        }
        return policy === 'when_available' || policy === 'online_only' ? policy : null;
    }
    return null;
}

async function shouldWakePendingInputFromUi(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
    machineId: string,
): Promise<boolean> {
    if (!isSubmitAccountLifetimeCurrent(opts)) return false;
    // Delegated daemon activation is automatic and refuses the hold; a send resumes directly.
    if (isSendCrossingStopHold(opts)) return true;
    if (!port.shouldDelegatePendingActivationToDaemon) return true;
    const delegated = await port.shouldDelegatePendingActivationToDaemon(opts.session, opts.serverId, machineId);
    if (!isSubmitAccountLifetimeCurrent(opts)) return false;
    return !delegated;
}

/** Home owns custody and wake for these receipts. The submit owner consumes both without another wake. */
export function projectHomeSessionInputReceipt(
    receipt: PendingMessageSubmitResult | DirectMessageSubmitResult,
    localId?: string,
): SubmitSessionUserMessageResult | null {
    if (receipt?.status === 'failed') {
        return {
            type: 'wake_failed',
            persistence: 'pending',
            localId: receipt.admissionResult.localId,
            wake: { attempted: true, state: 'failed' },
            errorCode: receipt.code,
            ...(receipt.errorDetail ? { errorDetail: receipt.errorDetail } : {}),
            wakeFailureReceipt: receipt,
        };
    }
    if ((receipt?.status === 'accepted' || receipt?.status === 'alreadyAccepted') && 'startFailure' in receipt && receipt.startFailure) {
        return {
            type: 'wake_failed',
            persistence: 'pending',
            localId: receipt.localId,
            wake: { attempted: true, state: 'failed' },
            errorDetail: receipt.startFailure,
        };
    }
    return receipt?.status === 'held' ? {
        type: 'wake_pending',
        persistence: 'pending',
        wake: { attempted: false, state: 'not_needed' },
        errorCode: receipt.code,
        localId: receipt.localId ?? localId,
    } : null;
}

async function directSend(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
    bypassPendingQueueReason: DirectMessageBypassReason,
): Promise<SubmitSessionUserMessageResult> {
    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult();
    let handoffLocalId: string | undefined;
    let sawLocalPendingProjection = false;
    let reportedOutboundHandoff = false;
    try {
        const sendOptions = {
            profileId: opts.profileId ?? undefined,
            localId: opts.localId ?? undefined,
            ...(opts.hostAdmissionOrigin ? { hostAdmissionOrigin: opts.hostAdmissionOrigin } : {}),
            ...(opts.allowedModels ? { allowedModels: opts.allowedModels } : {}),
            ...(opts.allowedPermissionModes ? { allowedPermissionModes: opts.allowedPermissionModes } : {}),
            ...(opts.inheritSessionExecutionOptions ? { inheritSessionExecutionOptions: true } : {}),
            bypassPendingQueueReason,
            ...(opts.serverId ? { serverId: opts.serverId } : {}),
            ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime, session: opts.session } : {}),
            onLocalPendingProjectionCreated: opts.onOutboundHandoff
                ? ({ localId }: { localId: string }) => {
                    sawLocalPendingProjection = true;
                    handoffLocalId = localId;
                    // An exact routed submit keeps Composer custody until the
                    // captured credential is still current after admission.
                    if (opts.accountLifetime) return;
                    reportedOutboundHandoff = true;
                    opts.onOutboundHandoff?.({
                        persistence: 'pending',
                        localId,
                    });
                }
                : undefined,
        };
        const sendResult = await port.sendMessage(
            opts.sessionId,
            opts.text,
            opts.displayText,
            opts.metaOverrides,
            sendOptions,
        );
        const localId = readLocalId(sendResult) ?? handoffLocalId ?? opts.localId ?? undefined;
        const persistence = resolveDirectSubmitPersistence(sendResult, sawLocalPendingProjection);
        const projectedReceipt = projectHomeSessionInputReceipt(sendResult, localId);
        if (!isSubmitAccountLifetimeCurrent(opts)) {
            // The transport result is the custody fact. Retirement after an ACK
            // must not reinterpret an accepted prompt as a failed send, while
            // the retired Composer owner remains fenced from clearing its draft.
            return projectedReceipt ?? {
                type: 'success',
                persistence,
                ...(sendResult?.providerAcceptancePending === true ? { providerAcceptancePending: true } : {}),
                wake: { attempted: false, state: 'not_needed' },
                localId,
            };
        }
        if (!reportedOutboundHandoff) {
            opts.onOutboundHandoff?.({
                persistence,
                ...(localId ? { localId } : {}),
            });
        }
        return projectedReceipt ?? {
            type: 'success',
            persistence,
            ...(sendResult?.providerAcceptancePending === true ? { providerAcceptancePending: true } : {}),
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    } catch (error) {
        // The caller-retained identity names the input a lost acknowledgement may still have committed.
        const failedLocalId = handoffLocalId ?? opts.localId ?? undefined;
        return {
            type: 'send_failed',
            persistence: 'none',
            wake: { attempted: false, state: 'not_needed' },
            ...(failedLocalId ? { localId: failedLocalId } : {}),
            ...getSubmitSendFailure(error, 'Failed to send message'),
        };
    }
}

async function enqueuePending(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
    decision?: SessionMessageDeliveryDecision,
): Promise<SubmitSessionUserMessageResult> {
    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult();
    const isExecutionRun = opts.recipient?.kind === 'execution_run';
    const requestedAction = opts.requestedAction ?? decision?.requestedAction ?? { v: 1, kind: 'enqueue' as const };
    const inactiveResumePolicy = !isExecutionRun && decision !== undefined
        ? selectInactiveSessionResumePolicy(opts, decision, requestedAction)
        : null;
    const wakeRequested = !isExecutionRun && (requestedActionRequiresRuntimeActivation(requestedAction, opts) || inactiveResumePolicy !== null);
    const wakeOpts = wakeRequested ? getPendingQueueWakeResumeOptions({
        sessionId: opts.sessionId,
        session: opts.session,
        resumeCapabilityOptions: opts.resumeCapabilityOptions,
        resumeTargetOverride: opts.resumeTargetOverride,
        permissionOverride: opts.permissionOverride,
    }) : null;

    // Home keeps a visitor's input and owns its start decision. Ordinary input stays in FIFO order.
    const resumeEnqueueAtHome = opts.homeKeepsMessage === true && !isExecutionRun && requestedAction.kind === 'enqueue';
    // "Never automatically" also holds while the Session still looks running: its runner may already be gone.
    const onlyQueues = !isExecutionRun && !resumeEnqueueAtHome && decision !== undefined && inactiveResumePolicy === null
        && (requestedAction.kind === 'enqueue' && (!isSessionRuntimeRunning(opts.session)
            || decision.intent === 'explicit_pending' || opts.requestedAction?.kind === 'enqueue')
            || opts.sessionInactiveResumePolicy === 'manual' && (requestedAction.kind === 'enqueue' || requestedAction.kind === 'steer_if_active'));

    // The exact Home can already see a stopped runner that this App still sees as active.
    const foregroundOnly = inactiveResumePolicy === 'online_only'
        || (!isExecutionRun && inactiveResumePolicy === null && decision?.intent === 'default'
            && (requestedAction.kind === 'enqueue' || requestedAction.kind === 'steer_if_active')
            && (opts.sessionInactiveResumePolicy ?? DEFAULT_SESSION_INACTIVE_RESUME_POLICY) === 'online_only');

    let enqueueResult: PendingMessageSubmitResult;
    let handoffLocalId: string | undefined;
    let wakeFromUiForWhenAvailable: boolean | null = null;
    try {
        wakeFromUiForWhenAvailable = inactiveResumePolicy === 'when_available' && wakeOpts
            ? await shouldWakePendingInputFromUi(port, opts, wakeOpts.machineId)
            : null;
        if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult();
        enqueueResult = await port.enqueuePendingMessage(
            opts.sessionId,
            opts.text,
            opts.displayText,
            decision ? withSessionUserMessageDeliveryIntentMeta(opts.metaOverrides, decision.intent) : opts.metaOverrides,
            {
                localId: opts.localId,
                ...(opts.serverId ? { serverId: opts.serverId } : {}),
                ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
                ...(opts.recipient ? { recipient: opts.recipient } : {}),
                ...(opts.hostAdmissionOrigin ? { hostAdmissionOrigin: opts.hostAdmissionOrigin } : {}),
                ...(opts.allowedModels ? { allowedModels: opts.allowedModels } : {}),
                ...(opts.allowedPermissionModes ? { allowedPermissionModes: opts.allowedPermissionModes } : {}),
                ...(opts.inheritSessionExecutionOptions ? { inheritSessionExecutionOptions: true } : {}),
                requestedAction,
                ...(resumeEnqueueAtHome || wakeFromUiForWhenAvailable === false ? { resumeWhenAvailable: true }
                    : onlyQueues || foregroundOnly ? { resumeWhenAvailable: false } : {}),
                ...(inactiveResumePolicy === 'when_available' ? { homeResume: 'when_available' as const }
                    : onlyQueues ? { homeResume: 'queue_only' as const }
                    : foregroundOnly ? { homeResume: 'while_reachable' as const } : {}),
                onLocalPendingProjectionCreated: opts.onOutboundHandoff
                    ? ({ localId }) => {
                        handoffLocalId = localId;
                    }
                    : undefined,
            },
        );
        if (!isSubmitAccountLifetimeCurrent(opts)) {
            return accountScopeRetiredResult('send_failed', enqueueResult?.cancelled ? 'none' : 'pending', readLocalId(enqueueResult) ?? handoffLocalId);
        }
    } catch (error) {
        return {
            type: 'send_failed',
            persistence: 'none',
            wake: { attempted: false, state: 'not_needed' },
            ...getSubmitSendFailure(error, 'Failed to enqueue message'),
        };
    }

    const localId = readLocalId(enqueueResult) ?? handoffLocalId;
    let handoffReported = false;
    const reportHandoffIfCurrent = (): boolean => {
        if (!isSubmitAccountLifetimeCurrent(opts)) return false;
        if (!handoffReported) {
            handoffReported = true;
            opts.onOutboundHandoff?.({
                persistence: 'pending',
                ...(localId ? { localId } : {}),
            });
        }
        return true;
    };
    if (enqueueResult && typeof enqueueResult === 'object' && enqueueResult.cancelled === true) {
        return {
            type: 'rejected',
            persistence: 'none',
            wake: { attempted: false, state: 'not_needed' },
            errorCode: 'PENDING_MESSAGE_CANCELLED',
            errorMessage: 'Pending message was cancelled before dispatch',
            localId,
        };
    }
    // Pending already owns this input. Runtime wake is a later lifecycle phase,
    // not a prerequisite for handing off the still-current Composer snapshot.
    if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
    const projectedReceipt = projectHomeSessionInputReceipt(enqueueResult, localId);
    if (projectedReceipt) return projectedReceipt;
    if (enqueueResult && typeof enqueueResult === 'object' && enqueueResult.accepted === false) {
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        return {
            type: 'wake_pending',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }
    if (isExecutionRun || (enqueueResult && typeof enqueueResult === 'object'
        && (enqueueResult.status !== undefined || enqueueResult.terminal === true))) {
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        return {
            type: 'success',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }
    if (!wakeOpts) {
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        const running = isSessionRuntimeRunning(opts.session);
        if (wakeRequested && !running && readSessionOwnerMetadataView(opts.session)) return pendingInputWakeUnavailable(localId);
        return {
            type: !wakeRequested && running && (requestedAction.kind === 'send_now' || requestedAction.kind === 'steer_now')
                ? 'success'
                : 'wake_pending',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }

    if (inactiveResumePolicy === 'online_only' && port.isMachineReachable?.(wakeOpts.machineId, {
        serverId: opts.serverId,
        accountLifetime: opts.accountLifetime,
    }) !== true) {
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        return {
            type: 'wake_pending',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }

    const shouldWakeFromUi = wakeFromUiForWhenAvailable
        ?? (inactiveResumePolicy === 'online_only'
            ? true
            : await shouldWakePendingInputFromUi(port, opts, wakeOpts.machineId));
    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
    if (!shouldWakeFromUi) {
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        return {
            type: 'success',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }

    const resumeOptions = {
        ...wakeOpts,
        ...(localId && isSendCrossingStopHold(opts)
            ? { executionAuthorization: { provenance: 'user_request' as const, requestId: localId } }
            : {}),
        ...(opts.serverId ? { serverId: opts.serverId } : {}),
        ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
        ...(opts.actionContext ? { actionContext: opts.actionContext } : {}),
    };

    try {
        const acknowledged = enqueueResult?.accepted === true ? enqueueResult.pendingActivationAuthorization : undefined;
        const activation = acknowledged?.requestId === localId ? acknowledged : undefined;
        const currentSession = !activation && port.refreshSessionForSubmit ? await port.refreshSessionForSubmit(opts.sessionId, {
            ...(opts.serverId ? { serverId: opts.serverId } : {}),
            ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
        }) : undefined;
        if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
        const wakeResult = await port.ensureSessionRuntimeForPendingInput({
            ...resumeOptions,
            ...(activation ? { pendingActivationAuthorization: activation }
                : currentSession ? { pendingActivationAuthorization: currentSession.pendingActivationAuthorization ?? undefined } : {}),
        });
        if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
        if (wakeResult.type === 'pending') {
            await switchRemoteAfterPendingEnqueueIfNeeded(port, opts);
            if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
            return { type: 'wake_pending', persistence: 'pending', wake: { attempted: false, state: 'pending' }, localId };
        }
        if (wakeResult.type === 'error') {
            await blockPendingInputAfterWakeFailure(port, opts, localId, wakeResult.errorCode, wakeResult.errorDetail);
            await switchRemoteAfterPendingEnqueueIfNeeded(port, opts);
            if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
            return {
                type: 'wake_failed',
                persistence: 'pending',
                wake: {
                    attempted: true,
                    state: 'failed',
                    errorMessage: wakeResult.errorMessage,
                },
                errorCode: wakeResult.rpcErrorCode ?? wakeResult.errorCode,
                errorMessage: wakeResult.errorMessage,
                ...(wakeResult.errorDetail ? { errorDetail: wakeResult.errorDetail } : {}),
                ...(isSendCrossingStopHold(opts) ? { stopHoldResumeFailed: true as const } : {}),
                localId,
            };
        }
    } catch (error) {
        if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
        const errorMessage = getErrorMessage(error, 'Failed to resume session');
        await blockPendingInputAfterWakeFailure(port, opts, localId);
        await switchRemoteAfterPendingEnqueueIfNeeded(port, opts);
        if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
        return {
            type: 'wake_failed',
            persistence: 'pending',
            wake: {
                attempted: true,
                state: 'failed',
                errorMessage,
            },
            errorMessage,
            ...(isSendCrossingStopHold(opts) ? { stopHoldResumeFailed: true as const } : {}),
            localId,
        };
    }

    await switchRemoteAfterPendingEnqueueIfNeeded(port, opts);
    if (!reportHandoffIfCurrent()) return accountScopeRetiredResult('send_failed', 'pending', localId);
    return {
        type: 'success',
        persistence: 'pending',
        wake: { attempted: true, state: 'started' },
        localId,
    };
}

export async function submitSessionUserMessage(
    port: SessionSubmitPort,
    opts: SubmitSessionUserMessageOptions,
): Promise<SubmitSessionUserMessageResult> {
    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult();
    const startedAtMs = Date.now();
    if (opts.requestedAction?.kind === 'reset_start') {
        if (opts.recipient?.kind === 'execution_run' || opts.explicitMode === 'interrupt'
            || opts.applyConfigAndSteer === true || opts.steerWithoutConfig === true) {
            return {
                type: 'rejected',
                persistence: 'none',
                wake: { attempted: false, state: 'not_needed' },
                errorCode: 'session_input_idempotency_conflict',
                errorMessage: 'Reset input cannot target a Run or interrupt the current turn',
            };
        }
        // Reset is a Pending action, never a direct-send compatibility fallback.
        // Its receipt is inert: activating a runtime belongs to a later input action.
        if (!usesExistingDurablePendingMessage(opts)) return enqueuePending(port, opts);
        opts = { ...opts, configuredMode: 'server_pending', explicitMode: 'server_pending', forceImmediate: false };
    }
    if (opts.recipient) {
        try {
            const recipient = normalizeParticipantRecipientRoutingIdentityV1(opts.recipient);
            opts = { ...opts, recipient };
            if (recipient.kind === 'execution_run') {
                // The caller selects intent from the exact Run projection; parent
                // activity, direct-send compatibility and wake policy are unrelated.
                if (usesExistingDurablePendingMessage(opts)) {
                    const localId = opts.localId!;
                    if (!port.updatePendingRequestedAction) throw new Error('Pending action mutation is unavailable');
                    await port.updatePendingRequestedAction(
                        opts.sessionId,
                        localId,
                        opts.requestedAction ?? { v: 1, kind: 'enqueue' },
                        ...((opts.serverId || opts.accountLifetime) ? [{
                            ...(opts.serverId ? { serverId: opts.serverId } : {}),
                            ...(opts.accountLifetime ? { accountLifetime: opts.accountLifetime } : {}),
                        }] as const : [] as const),
                    );
                    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult('send_failed', 'pending', opts.localId ?? undefined);
                    return { type: 'success', persistence: 'pending', wake: { attempted: false, state: 'not_needed' }, localId };
                }
                return await enqueuePending(port, opts);
            }
            opts = { ...opts, metaOverrides: withParticipantRecipientV1(opts.metaOverrides ?? {}, recipient) };
        } catch (error) {
            return {
                type: 'send_failed',
                persistence: usesExistingDurablePendingMessage(opts) ? 'pending' : 'none',
                wake: { attempted: false, state: 'not_needed' },
                ...getSubmitSendFailure(error, 'Failed to submit participant input'),
            };
        }
    }
    const resolved = await resolveSubmitDecisionWithSupportRefresh(port, opts);
    if (!isSubmitAccountLifetimeCurrent(opts)) return accountScopeRetiredResult();
    const decision = resolved.decision;
    const effectiveOpts = resolved.opts;
    const mode = decision.mode;
    recordSessionMessageDeliveryDecision({
        sessionId: effectiveOpts.sessionId,
        session: effectiveOpts.session,
        selectedMode: mode,
        decisionReason: decision.reason,
        configuredMode: effectiveOpts.configuredMode,
        busySteerSendPolicy: effectiveOpts.busySteerSendPolicy,
        explicitMode: effectiveOpts.explicitMode,
        forceImmediate: effectiveOpts.forceImmediate,
        callerSurface: effectiveOpts.callerSurface,
        localId: effectiveOpts.localId,
        nowMs: effectiveOpts.nowMs,
        startedAtMs,
        supportRefreshAttempted: resolved.supportRefreshAttempted,
        supportRefreshSucceeded: resolved.supportRefreshSucceeded,
    });

    if (shouldRejectUnsupportedRemoteVoiceTarget(port, effectiveOpts)) {
        return rejectUnsupportedRemoteVoiceTarget();
    }

    if (shouldRejectUnsupportedPendingQueue(effectiveOpts, mode)) {
        return rejectUnsupportedPendingQueue();
    }

    if (shouldFailClosedForUnknownPendingSupport(effectiveOpts, decision)) {
        return rejectUnknownPendingQueueSupport(resolved.supportRefreshErrorMessage);
    }

    if (!usesExistingDurablePendingMessage(effectiveOpts) && shouldRejectInactiveNonResumablePendingWake(effectiveOpts, decision)) {
        return rejectInactiveSessionNotResumable();
    }

    if (usesExistingDurablePendingMessage(effectiveOpts)) {
        const localId = effectiveOpts.localId!;
        const requestedAction = effectiveOpts.requestedAction ?? decision.requestedAction ?? { v: 1, kind: 'enqueue' as const };
        const wakeRequested = requestedActionRequiresRuntimeActivation(requestedAction, effectiveOpts);
        const wakesAtHome = !effectiveOpts.recipient && effectiveOpts.session.runtimePlacement?.kind === 'home';
        const wakeOpts = wakeRequested && !wakesAtHome ? getPendingQueueWakeResumeOptions({
            sessionId: effectiveOpts.sessionId,
            session: effectiveOpts.session,
            resumeCapabilityOptions: effectiveOpts.resumeCapabilityOptions,
            resumeTargetOverride: effectiveOpts.resumeTargetOverride,
            permissionOverride: effectiveOpts.permissionOverride,
        }) : null;
        const wakesFromUi = wakeOpts !== null && await shouldWakePendingInputFromUi(port, effectiveOpts, wakeOpts.machineId);
        if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
        // The owner pressed this message, so the press asks for the start itself. The computer's automatic start may be
        // refused, or never asked for; asked for beside this one, its refusal would block the message for good.
        const ownerStarts = wakeOpts !== null && !wakesFromUi && port.canOwnerStartSession?.(effectiveOpts.session, wakeOpts.machineId, {
            serverId: effectiveOpts.serverId,
            accountLifetime: effectiveOpts.accountLifetime,
        }) === true;
        try {
            if (!port.updatePendingRequestedAction) {
                throw new Error('Pending action mutation is unavailable');
            }
            await port.updatePendingRequestedAction(
                effectiveOpts.sessionId,
                localId,
                requestedAction,
                ...((ownerStarts || effectiveOpts.serverId || effectiveOpts.accountLifetime) ? [{
                    ...(ownerStarts ? { resumeWhenAvailable: false } : {}),
                    ...(effectiveOpts.serverId ? { serverId: effectiveOpts.serverId } : {}),
                    ...(effectiveOpts.accountLifetime ? { accountLifetime: effectiveOpts.accountLifetime } : {}),
                    ...(effectiveOpts.actionContext ? { actionContext: effectiveOpts.actionContext } : {}),
                }] as const : [] as const),
            );
            if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
        } catch (error) {
            const failure = getSubmitSendFailure(error, 'Failed to update pending action');
            return {
                type: 'wake_failed',
                persistence: 'pending',
                wake: { attempted: true, state: 'failed', errorMessage: failure.errorMessage },
                ...failure,
                localId,
            };
        }
        if (!wakeOpts) {
            if (wakeRequested && !wakesAtHome && !isSessionRuntimeRunning(effectiveOpts.session)) return pendingInputWakeUnavailable(localId);
        } else if (wakesFromUi || ownerStarts) {
            try {
                const wakeResult = await port.ensureSessionRuntimeForPendingInput({
                    ...wakeOpts,
                    executionAuthorization: {
                        provenance: 'user_request',
                        requestId: localId,
                    },
                    ...(effectiveOpts.serverId ? { serverId: effectiveOpts.serverId } : {}),
                    ...(effectiveOpts.accountLifetime ? { accountLifetime: effectiveOpts.accountLifetime } : {}),
                });
                if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
                if (wakeResult.type === 'pending') return {
                    type: 'wake_pending', persistence: 'pending', wake: { attempted: false, state: 'pending' }, localId,
                };
                if (wakeResult.type === 'error') {
                    await blockPendingInputAfterWakeFailure(port, effectiveOpts, localId, wakeResult.errorCode, wakeResult.errorDetail);
                    if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
                    return {
                        type: 'wake_failed',
                        persistence: 'pending',
                        wake: { attempted: true, state: 'failed', errorMessage: wakeResult.errorMessage },
                        errorCode: wakeResult.rpcErrorCode ?? wakeResult.errorCode,
                        errorMessage: wakeResult.errorMessage,
                        ...(wakeResult.errorDetail ? { errorDetail: wakeResult.errorDetail } : {}),
                        localId,
                    };
                }
            } catch (error) {
                if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
                const errorMessage = getErrorMessage(error, 'Failed to resume session');
                await blockPendingInputAfterWakeFailure(port, effectiveOpts, localId);
                if (!isSubmitAccountLifetimeCurrent(effectiveOpts)) return accountScopeRetiredResult('send_failed', 'pending', localId);
                return {
                    type: 'wake_failed',
                    persistence: 'pending',
                    wake: { attempted: true, state: 'failed', errorMessage },
                    errorMessage,
                    localId,
                };
            }
        }
        return {
            type: 'success',
            persistence: 'pending',
            wake: { attempted: false, state: 'not_needed' },
            localId,
        };
    }

    if (mode === 'server_pending' || mode === 'interrupt') {
        return enqueuePending(port, effectiveOpts, decision);
    }

    return directSend(
        port,
        effectiveOpts,
        decision.directBypassReason ?? getDirectMessageBypassReason(effectiveOpts, mode),
    );
}
