import { VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED, VOICE_CONVERSATION_CANNOT_CONTINUE } from '@/voice/persistence/voiceConversationScopeMetadata';
import { CODEX_REALTIME_RETRY_UNAVAILABLE, CODEX_REALTIME_SHARED_ACCOUNT_UNAVAILABLE } from '@happier-dev/protocol/voice/realtime/agentSession';
import { isHostedVoiceStartFailure } from '@/voice/minutes/hostedVoiceStartCopy';
import { isMicrophoneUnavailableError, isPermissionDeniedMicrophoneError } from '@/utils/platform/microphonePermissions';
import type { MicSessionFailure } from '@/voice/runtime/mic/MicSession';
import { readVoiceProviderCredentialRemediationCode } from '@happier-dev/protocol/voice/providerOperations';
import { isHostedVoiceConversationStopCause } from '@happier-dev/protocol/voice/hostedVoice';
import { readSessionInputHeldCauseV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS, readConnectedServiceUxDiagnosticFromError, type ConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { readSafeVoiceRuntimeFailureCode, readSafeVoiceRuntimeFailureFacts } from '@/voice/runtime/voiceRuntimeFailureCode';
import { readSafeVoiceProviderFailureMessage } from './voiceMachineErrorCopy';
import { createProviderErrorV1, ProviderErrorCodeV1Schema, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { isVoiceTextTurnRejectedBeforeEffectError } from '@/voice/session/types';
import { ExecutionRunTurnStreamEventErrorSchema } from '@happier-dev/protocol/execution/runs/streaming';
import { CONNECTED_SERVICE_BINDING_UNSUPPORTED } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';

import { VoiceMachineFailure } from './VoiceMachineFailure';
import type {
    VoiceMachineError,
    VoiceMachineErrorPhase,
    VoiceMachineErrorKind,
    VoiceMachineErrorPresentation,
    VoiceMachineRecoveryAction,
    VoiceMachineRetryPolicy,
} from './voiceConversationRuntimeTypes';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { isVoiceHomeUnreachableFailure } from '@/voice/runtime/voiceHomeUnreachableFailure';
import { isAbortError } from '@/sync/http/abortError';

export type { VoiceMachineError, VoiceMachineErrorKind };

const durableFailureKinds = new Set<VoiceMachineErrorKind>([
    'mic_permission_denied', 'mic_unavailable', 'mic_permission_revoked', 'mic_ended', 'mic_plateau',
    'speech_recognition_unavailable', 'audio_context_suspended', 'turn_aborted', 'provider_auth_invalid',
    'provider_setup_required', 'authentication_required', 'unsupported_runtime', 'update_required', 'feature_unavailable',
]);

const missingSpeechModelReasons = new Set<string>([
    'daemon_voice_inference_model_not_installed', 'daemon_streaming_stt_model_not_installed',
    'daemon_streaming_stt_pack_missing', 'local_neural_pack_missing', 'stt_model_not_installed', 'voice_missing',
    'voice_inference_tts_voice_unavailable',
]);

export function isVoiceSpeechModelMissing(reason: string | null | undefined): boolean {
    return !!reason && missingSpeechModelReasons.has(reason);
}

/** Positive, typed refusals and local failures already explain the end of the call. */
function retainsVoiceFailureDuringMachineOutage(
    error: Pick<VoiceMachineError, 'kind' | 'reason' | 'providerError' | 'uxDiagnostic'>,
    cause: unknown,
    facts: VoiceMachineError['failureCause'],
): boolean {
    const nested = cause instanceof Error ? cause.cause : undefined;
    const code = (facts && 'errorCode' in facts ? facts.errorCode : null)
        ?? readSafeVoiceRuntimeFailureCode(cause) ?? readSafeVoiceRuntimeFailureCode(nested) ?? error.reason;
    return durableFailureKinds.has(error.kind)
        || error.reason === SERVER_UNREACHABLE_ERROR_CODE
        || isVoiceHomeUnreachableFailure(cause)
        || isVoiceHomeUnreachableFailure(nested)
        // Start already names the computer that is away, and offers Retry or another computer.
        || error.reason === 'VOICE_AGENT_TARGET_MACHINE_OFFLINE'
        || error.reason === 'usage_limit' || error.reason === 'too_many_sessions' || error.reason === 'rate_limited'
        || isHostedVoiceConversationStopCause(error.reason)
        || error.uxDiagnostic !== undefined
        || code === RPC_ERROR_CODES.METHOD_NOT_FOUND || code === RPC_ERROR_CODES.FORBIDDEN || code === RPC_ERROR_CODES.MACHINE_REACH_DENIED
        || code === 'model_not_installed' || code === 'runtime_unavailable' || code === 'provider_unavailable'
        || error.reason === 'stt_language_unavailable'
        || isVoiceSpeechModelMissing(code) || isVoiceSpeechModelMissing(error.reason)
        || error.providerError?.action === 'choose_model'
        || error.providerError?.action === 'load_model'
        || error.providerError?.action === 'enable_on_machine'
        || error.providerError?.action === 'review_account_grant'
        || error.providerError?.action === 'review_machine_grant'
        || error.providerError?.action === 'add_secret'
        || error.providerError?.action === 'replace_secret'
        || error.providerError?.code === 'provider_endpoint_rate_limited';
}

/**
 * Single source of truth for lifecycle, retry, recovery, and presentation
 * semantics for every machine error kind. Callers provide only identity and a
 * safe reason; they cannot override one field and create a competing policy.
 */
type VoiceMachineErrorPolicy = Readonly<{
    phase: VoiceMachineErrorPhase;
    retryPolicy: VoiceMachineRetryPolicy;
    recoveryAction: VoiceMachineRecoveryAction;
    presentation: VoiceMachineErrorPresentation;
}>;

const POLICY_BY_KIND: Readonly<Record<VoiceMachineErrorKind, VoiceMachineErrorPolicy>> = {
    mic_permission_denied: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'open_settings', presentation: 'permission_required' },
    // No microphone to open: nothing was denied, so it fails with its own sentence and a retry.
    mic_unavailable: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'retry', presentation: 'error' },
    speech_recognition_unavailable: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'select_speech_engine', presentation: 'error' },
    mic_permission_revoked: { phase: 'active_session', retryPolicy: 'user_action', recoveryAction: 'open_settings_then_reconnect', presentation: 'error' },
    mic_ended: { phase: 'active_session', retryPolicy: 'immediate_once', recoveryAction: 'reconnect', presentation: 'notice' },
    mic_plateau: { phase: 'active_session', retryPolicy: 'immediate_once', recoveryAction: 'reconnect', presentation: 'notice' },
    transport_disconnect: { phase: 'active_session', retryPolicy: 'backoff', recoveryAction: 'reconnect', presentation: 'notice' },
    provider_error: { phase: 'runtime', retryPolicy: 'user_action', recoveryAction: 'retry', presentation: 'notice' },
    provider_auth_invalid: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'review_credentials', presentation: 'error' },
    provider_setup_required: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'open_settings', presentation: 'error' },
    execution_machine_unavailable: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'select_execution_machine', presentation: 'error' },
    audio_context_suspended: { phase: 'active_session', retryPolicy: 'immediate_once', recoveryAction: 'reconnect', presentation: 'notice' },
    stt_timeout: { phase: 'turn', retryPolicy: 'user_action', recoveryAction: 'retry', presentation: 'notice' },
    tts_failed: { phase: 'turn', retryPolicy: 'user_action', recoveryAction: 'retry', presentation: 'notice' },
    turn_aborted: { phase: 'turn', retryPolicy: 'never', recoveryAction: 'none', presentation: 'interrupted' },
    authentication_required: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'connect_agent', presentation: 'error' },
    session_unavailable: { phase: 'preflight', retryPolicy: 'never', recoveryAction: 'none', presentation: 'error' },
    unsupported_runtime: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'install_agent_runtime', presentation: 'error' },
    update_required: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'update_agent_runtime', presentation: 'error' },
    feature_unavailable: { phase: 'preflight', retryPolicy: 'never', recoveryAction: 'none', presentation: 'error' },
    // The only preflight refusal that used to project as a `notice`. A notice is
    // recoverable, and a recoverable failure reads as a graceful `disconnected`
    // end, which the surface renders as plain `idle` — so a Start the host
    // refused before any request showed the user nothing at all while its own
    // policy demands a `user_action` retry. It is visible like every other
    // preflight refusal; the retry affordance is what distinguishes it from a
    // credential or setup fault.
    service_temporarily_unavailable: { phase: 'preflight', retryPolicy: 'user_action', recoveryAction: 'retry', presentation: 'error' },
};

const VOICE_MACHINE_ERROR_KINDS = Object.keys(POLICY_BY_KIND) as ReadonlyArray<VoiceMachineErrorKind>;

export function isVoiceMachineErrorKind(value: unknown): value is VoiceMachineErrorKind {
    return typeof value === 'string' && (VOICE_MACHINE_ERROR_KINDS as ReadonlyArray<string>).includes(value);
}

/** Shared typed-refusal and retained reason classification for Local Voice and unknown-error ingress. */
export function resolveVoiceMachineErrorKind(reason: string, preferredKind?: VoiceMachineErrorKind): VoiceMachineErrorKind {
    if (reason === 'audio_user_gesture_required' || reason === CODEX_REALTIME_RETRY_UNAVAILABLE) return 'service_temporarily_unavailable';
    if (reason === CODEX_REALTIME_SHARED_ACCOUNT_UNAVAILABLE) return 'feature_unavailable';
    if (reason === 'agent_signed_out') return 'authentication_required';
    if (readSessionInputHeldCauseV1(reason) !== null || reason === 'VOICE_AGENT_TARGET_SESSION_INACTIVE'
        || reason === 'scoped_session_encryption_unavailable'
        || reason === 'session_encryption_not_found'
        || reason === 'session_access_forbidden') return 'session_unavailable';
    if (reason === CONNECTED_SERVICE_BINDING_UNSUPPORTED
        || reason === 'provider_setup_required' || reason === 'realtime_byo_not_configured' || reason === 'realtime_agent_update_required'
        || reason === 'voice_provider_agent_unavailable'
        || reason === 'voice_session_config_rejected'
        || reason === 'voice_webrtc_unavailable'
        || reason === VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED
        || reason === VOICE_CONVERSATION_CANNOT_CONTINUE
        || reason === 'execution_run_protocol_unsupported'
        || reason === 'codex_tool_restriction_unsupported_model'
        || reason === 'VOICE_AGENT_SELECTION_UNAVAILABLE'
        || reason === 'voice_agent_selection_unavailable') return 'provider_setup_required';
    if (readVoiceProviderCredentialRemediationCode({ code: reason })) return 'provider_auth_invalid';
    if (reason === 'VOICE_AGENT_TARGET_MACHINE_UNOBSERVED') return 'service_temporarily_unavailable';
    if (reason === 'VOICE_AGENT_START_OUTCOME_UNKNOWN' || reason === 'upstream_error' || isHostedVoiceStartFailure(reason)) return 'service_temporarily_unavailable';
    if (reason === 'VOICE_AGENT_TARGET_MACHINE_OFFLINE'
        || reason === 'VOICE_CONVERSATION_TARGET_MISSING'
        || reason === 'VOICE_AGENT_TARGET_MACHINE_KEY_UNAVAILABLE'
        || reason === 'MACHINE_ENCRYPTION_UNAVAILABLE'
        || reason === 'daemon_streaming_stt_machine_unreachable') return 'execution_machine_unavailable';
    if (preferredKind) return preferredKind;
    if (isVoiceMachineErrorKind(reason)) return reason;
    if (reason.includes('permission_denied')) return 'mic_permission_denied';
    return 'provider_error';
}

/**
 * Canonical factory for {@link VoiceMachineError} values.
 *
 * Callers supply identity and a safe reason only; policy fields cannot be
 * overridden outside this owner.
 */
export function createVoiceMachineError(params: Readonly<{
    kind: VoiceMachineErrorKind;
    reason: string;
    uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
    cause?: unknown;
}>): VoiceMachineError {
    const facts = readSafeVoiceRuntimeFailureFacts(params.cause);
    const runAuthorityUnavailable = facts.failureCause && 'errorCode' in facts.failureCause
        && facts.failureCause.errorCode === 'execution_run_authority_unavailable';
    const kind = runAuthorityUnavailable ? 'service_temporarily_unavailable' : params.kind;
    const policy = POLICY_BY_KIND[kind];
    const uxDiagnostic = params.uxDiagnostic;
    const cause = isVoiceTextTurnRejectedBeforeEffectError(params.cause) ? params.cause.cause : params.cause;
    const providerErrorResult = ProviderErrorV1Schema.safeParse(
        cause && typeof cause === 'object' && 'providerError' in cause ? cause.providerError : undefined,
    );
    // Voice itself found the computer offline: no model source refused anything.
    const providerCode = ProviderErrorCodeV1Schema.safeParse(cause instanceof VoiceMachineFailure && cause.code === 'machine_offline'
        ? null : readSafeVoiceRuntimeFailureCode(params.cause));
    const providerError = runAuthorityUnavailable ? null : providerErrorResult.success ? providerErrorResult.data
        : providerCode.success ? createProviderErrorV1(providerCode.data) : null;
    const unsupportedBinding = params.reason === CONNECTED_SERVICE_BINDING_UNSUPPORTED;
    const providerMessage = unsupportedBinding && cause instanceof Error && cause.message !== params.reason
        ? redactVoicePathLikeString(redactBugReportSensitiveText(cause.message))
        : readSafeVoiceProviderFailureMessage(params.reason, params.cause);
    const quota = params.reason === 'usage_limit' && cause && typeof cause === 'object'
        ? ExecutionRunTurnStreamEventErrorSchema.safeParse({ t: 'error', error: params.reason,
            usageLimitRecovery: 'usageLimitRecovery' in cause ? cause.usageLimitRecovery : undefined,
            usageLimitResetAtMs: 'usageLimitResetAtMs' in cause ? cause.usageLimitResetAtMs : undefined,
        }) : null;
    const reason = runAuthorityUnavailable ? 'machine_offline' : providerError?.code ?? uxDiagnostic?.code ?? params.reason;
    const preserveDuringMachineOutage = runAuthorityUnavailable || retainsVoiceFailureDuringMachineOutage(
        { kind, reason, providerError: providerError ?? undefined, uxDiagnostic }, cause, facts.failureCause);
    const hostedVoiceStopped = isHostedVoiceConversationStopCause(params.reason);
    return {
        kind,
        reason,
        ...facts,
        ...(preserveDuringMachineOutage ? { preserveDuringMachineOutage: true } : {}),
        ...(providerMessage ? { providerMessage } : {}),
        ...(quota?.success && (quota.data.usageLimitRecovery !== undefined || quota.data.usageLimitResetAtMs !== undefined)
            ? { usageLimit: { usageLimitRecovery: quota.data.usageLimitRecovery,
                usageLimitResetAtMs: quota.data.usageLimitResetAtMs } } : {}),
        ...policy,
        ...(reason === 'stt_language_unavailable' || isVoiceSpeechModelMissing(reason) || (kind === 'tts_failed' && reason === 'model_not_installed')
            ? { recoveryAction: 'select_speech_engine' as const, retryPolicy: 'never' as const } : {}),
        ...(unsupportedBinding
            ? { recoveryAction: 'none' as const, retryPolicy: 'never' as const } : {}),
        // These failures open Voice provider settings on every platform.
        ...(params.reason === 'voice_provider_agent_unavailable' || params.reason === 'voice_session_config_rejected'
            || params.reason === 'voice_webrtc_unavailable'
            ? { recoveryAction: 'review_credentials' as const } : {}),
        // Voice setup lets the person switch services while the native Run owns any automatic recovery.
        ...(params.kind === 'provider_error' && params.reason === 'usage_limit'
            ? { recoveryAction: 'review_credentials' as const, presentation: 'error' as const, retryPolicy: 'never' as const } : {}),
        ...(hostedVoiceStopped ? {
            presentation: 'error' as const,
            // Only a new call helps here, and the person can start it at once.
            ...(params.reason === 'voice_session_cap_reached' || params.reason === 'voice_lease_expired' || params.reason === 'voice_context_limit'
                ? { recoveryAction: 'retry' as const, retryPolicy: 'user_action' as const }
                : { recoveryAction: 'none' as const, retryPolicy: 'never' as const }),
        } : {}),
        ...(params.reason === 'empty_transcript'
            || (params.kind === 'transport_disconnect' && params.reason === 'voice_capture_recovered')
            ? { recoveryAction: 'none' as const, retryPolicy: 'never' as const } : {}),
        // The call is still open: the person simply asks again.
        ...(params.reason === 'observation_unavailable' || params.reason === 'voice_response_incomplete'
            ? { presentation: 'notice' as const, recoveryAction: 'none' as const, retryPolicy: 'never' as const } : {}),
        ...(providerError ? {
            providerError,
            retryPolicy: providerError.retryable ? 'user_action' as const : 'never' as const,
            recoveryAction: providerError.action === 'retry' ? 'retry' as const : 'open_settings' as const,
            presentation: 'error' as const,
        } : {}),
        // Connected Services owns retryability; its refusal stays visible until dismissed.
        ...(uxDiagnostic ? {
            uxDiagnostic,
            retryPolicy: uxDiagnostic.retryable ? 'user_action' as const : 'never' as const,
            recoveryAction: uxDiagnostic.suggestedActions.includes(CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.reconnectProfile)
                ? 'connect_agent' as const
                : uxDiagnostic.retryable && uxDiagnostic.suggestedActions.includes(CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.retry)
                    ? 'retry' as const : 'none' as const,
            presentation: 'error' as const,
        } : {}),
        // Only a notice ends gracefully. A blocked microphone stays on screen ("Microphone blocked"
        // with Allow, lab ST): projected as a graceful disconnect it was drawn as plain rest.
        recoverable: !providerError && !uxDiagnostic && params.reason !== 'usage_limit'
            && !hostedVoiceStopped && (policy.presentation === 'notice' || params.reason === 'observation_unavailable'),
    };
}

function readErrorReason(error: unknown, fallback: string): string {
    if (typeof error === 'string' && error.trim().length > 0) {
        return error;
    }
    if (error instanceof Error && error.message.trim().length > 0) {
        return error.message;
    }
    const candidate = error as { reason?: unknown; message?: unknown } | null;
    if (candidate && typeof candidate.reason === 'string' && candidate.reason.trim().length > 0) {
        return candidate.reason;
    }
    if (candidate && typeof candidate.message === 'string' && candidate.message.trim().length > 0) {
        return candidate.message;
    }
    return fallback;
}

/** A cancellation, or a voice turn that was aborted (its turn_aborted message). */
function isAbortedVoiceError(error: unknown): boolean {
    const candidate = error as { name?: unknown; message?: unknown } | null;
    if (isAbortError(error)) {
        return true;
    }
    const message = typeof candidate?.message === 'string'
        ? candidate.message
        : typeof error === 'string'
            ? error
            : '';
    return message.includes('turn_aborted');
}

/** Map a mic-session failure straight onto a machine error (mic kinds are a taxonomy subset). */
export function classifyMicSessionFailure(failure: MicSessionFailure): VoiceMachineError {
    return createVoiceMachineError({ kind: failure.kind, reason: failure.reason });
}

/** Classify a realtime transport/provider error (permission denial vs generic provider fault). */
export function classifyRealtimeProviderFailure(error: unknown): VoiceMachineError {
    return classifyVoiceMachineError(error, { reason: isPermissionDeniedMicrophoneError(error)
        ? 'realtime_mic_permission_denied' : 'realtime_provider_error' });
}

/**
 * Generic classifier for an unknown error at any voice boundary. Resolves the
 * most specific known kind (abort, permission denial) and otherwise falls back
 * to `provider_error`.
 */
export function classifyVoiceMachineError(
    error: unknown,
    fallback: Readonly<{ kind?: VoiceMachineErrorKind; reason?: string }> = {},
): VoiceMachineError {
    const uxDiagnostic = readConnectedServiceUxDiagnosticFromError(error);
    if (uxDiagnostic) return createVoiceMachineError({ kind: 'provider_error', reason: uxDiagnostic.code, uxDiagnostic, cause: error });
    if (isAbortedVoiceError(error)) {
        return createVoiceMachineError({
            kind: 'turn_aborted',
            reason: readErrorReason(error, 'turn_aborted'),
        });
    }
    if (isMicrophoneUnavailableError(error)) {
        return createVoiceMachineError({ kind: 'mic_unavailable', reason: 'mic_unavailable' });
    }
    if (isPermissionDeniedMicrophoneError(error)) {
        return createVoiceMachineError({
            kind: 'mic_permission_denied',
            reason: readErrorReason(error, 'mic_permission_denied'),
        });
    }
    // Typed authentication/setup refusals need their existing preflight remedy;
    // retrying cannot supply a sign-in or a missing client capability.
    const code = readSafeVoiceRuntimeFailureCode(error);
    const kind = resolveVoiceMachineErrorKind(code ?? '', error instanceof VoiceMachineFailure ? error.kind : fallback.kind);
    return createVoiceMachineError({
        kind,
        // A specific owner code survives a generic pre-effect wrapper. A family
        // code keeps its more specific existing reason (for example missing text segmentation).
        reason: code && code !== kind ? code : readErrorReason(error, fallback.reason ?? kind),
        cause: error,
    });
}
