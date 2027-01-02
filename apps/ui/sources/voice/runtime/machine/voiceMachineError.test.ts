import { describe, expect, expectTypeOf, it } from 'vitest';
import { createRpcCallError } from '@/sync/runtime/rpcErrors';
import { createVoiceTextTurnRejectedBeforeEffectError } from '@/voice/session/types';
import { resolveVoiceMachineErrorTranslationKey } from './voiceMachineErrorCopy';

import {
    classifyMicSessionFailure,
    classifyRealtimeProviderFailure,
    classifyVoiceMachineError,
    createVoiceMachineError,
    isVoiceMachineErrorKind,
    resolveVoiceMachineErrorKind,
} from './voiceMachineError';

describe('createVoiceMachineError', () => {
    it.each(['voice_balance_depleted', 'voice_daily_cap_reached'])('keeps hosted stop %s visible without a retry', reason => {
        expect(classifyVoiceMachineError(Object.assign(new Error(reason), { code: reason }))).toMatchObject({
            reason, presentation: 'error', retryPolicy: 'never', recoveryAction: 'none', recoverable: false,
        });
    });
    it.each(['voice_session_cap_reached', 'voice_lease_expired', 'voice_context_limit'])('offers a deliberate restart after hosted stop %s', reason => {
        expect(classifyVoiceMachineError(Object.assign(new Error(reason), { code: reason }))).toMatchObject({
            reason, presentation: 'error', retryPolicy: 'user_action', recoveryAction: 'retry', recoverable: false,
        });
    });
    it.each(['voice_provider_token_limit', 'voice_provider_dollar_limit'])('presents %s as a call usage limit', reason => {
        const error = createVoiceMachineError({ kind: 'provider_error', reason });
        expect(error).toMatchObject({
            reason, presentation: 'error', retryPolicy: 'never', recoveryAction: 'none', recoverable: false,
        });
        expect(resolveVoiceMachineErrorTranslationKey(error.kind, error.reason)).toBe('session.usageLimitRecovery.banner.title');
    });
    it.each([
        ['voice_tts_provider_payment_required', 'settingsVoice.local.machineErrors.hosted_out_of_credit'],
        ['voice_tts_provider_unauthorized', 'voice.readiness.hosted_voice_unconfigured'],
        ['voice_tts_provider_configuration_invalid', 'voice.readiness.hosted_voice_unconfigured'],
    ])('says what the Home has to repair after %s, without a retry', (reason, key) => {
        const error = classifyVoiceMachineError(Object.assign(new Error(reason), { code: reason }));
        expect(error).toMatchObject({
            reason, presentation: 'error', retryPolicy: 'never', recoveryAction: 'none', recoverable: false,
        });
        expect(resolveVoiceMachineErrorTranslationKey(error.kind, error.reason)).toBe(key);
    });
    it.each(['voice_connection_failed', 'send_failed'])('retains unreachable transport in a generic %s outcome', reason => {
        const error = createVoiceMachineError({ kind: 'provider_error', reason, cause: new TypeError('Failed to fetch') });
        expect(error).toMatchObject({
            reason,
            failureCause: { phase: 'voice.runtime', errorClass: 'TypeError', errorCode: 'server_unreachable', httpStatus: null },
            recoveryAction: 'retry',
            retryPolicy: 'user_action',
        });
    });

    it('keeps an unknown provider TypeError on the generic copy and existing Retry', () => {
        const error = createVoiceMachineError({
            kind: 'provider_error', reason: 'voice_connection_failed', cause: new TypeError('Unexpected provider result'),
        });
        expect(error).toMatchObject({
            reason: 'voice_connection_failed', failureCause: { errorCode: null }, recoveryAction: 'retry',
        });
        expect(resolveVoiceMachineErrorTranslationKey(error.kind, error.reason)).toBe('settingsVoice.local.machineErrors.provider_error');
    });

    it('presents the native model-policy startup refusal with its reason and settings repair', () => {
        const failure = classifyVoiceMachineError(createRpcCallError({
            error: 'Codex cannot enforce the requested native tool policy for this configuration.',
            errorCode: 'codex_tool_restriction_unsupported_model',
        }), { kind: 'provider_error' });
        expect(failure).toMatchObject({ kind: 'provider_setup_required',
            reason: 'codex_tool_restriction_unsupported_model',
            providerMessage: 'Codex cannot enforce the requested native tool policy for this configuration.',
            recoveryAction: 'open_settings', presentation: 'error', recoverable: false });
    });
    it.each(['held_by_person', 'held_by_manager'])('classifies a Send held by any Stop (%s) as a Session refusal', reason => {
        expect(resolveVoiceMachineErrorKind(reason)).toBe('session_unavailable');
    });
    it('retains an archived target as a Session refusal with no futile provider retry', () => {
            const code = 'VOICE_AGENT_TARGET_SESSION_INACTIVE';
            const failure = classifyVoiceMachineError(createVoiceTextTurnRejectedBeforeEffectError(
                Object.assign(new Error('Private transport text'), { code }), 'provider_unavailable_before_acceptance',
            ), { kind: 'provider_error' });
            expect(failure).toMatchObject({ kind: 'session_unavailable', reason: code,
                retryPolicy: 'never', recoveryAction: 'none', presentation: 'error' });
            expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason))
                .toBe('settingsVoice.local.machineErrors.target_session_inactive');
    });
    it('uses the Provider owner remedy when a model refusal arrives as a code without its optional envelope', () => {
        const failure = classifyVoiceMachineError(Object.assign(new Error('Private provider text'), { code: 'provider_model_not_found' }));
        expect(failure).toMatchObject({ reason: 'provider_model_not_found', retryPolicy: 'never',
            recoveryAction: 'open_settings', presentation: 'error',
            providerError: { code: 'provider_model_not_found', action: 'choose_model', retryable: false } });
    });
    it('presents a directory-preflight Machine content refusal with the Machine remedy', () => {
        const refusal = createRpcCallError({ error: 'private Machine content details', errorCode: 'MACHINE_ENCRYPTION_UNAVAILABLE' });
        const failure = classifyVoiceMachineError(refusal, { kind: 'provider_error' });
        expect(failure).toMatchObject({ kind: 'execution_machine_unavailable',
            reason: 'MACHINE_ENCRYPTION_UNAVAILABLE', presentation: 'error' });
        expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason))
            .toBe('voice.readiness.execution_machine_missing');
    });
    it.each(['VOICE_AGENT_STARTUP_INSTRUCTIONS_UNSUPPORTED', 'execution_run_protocol_unsupported'])(
        'keeps the backend refusal %s actionable through first-Send rejection', code => {
            const refusal = createRpcCallError({ error: 'private backend details', errorCode: code });
            const rejected = createVoiceTextTurnRejectedBeforeEffectError(refusal, 'provider_unavailable_before_acceptance');
            const failure = classifyVoiceMachineError(rejected, { kind: 'provider_error' });
            expect(failure).toMatchObject({
                kind: 'provider_setup_required', reason: code, phase: 'preflight',
                recoveryAction: 'open_settings', presentation: 'error',
            });
            expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason))
                .toBe('settingsVoice.local.machineErrors.agent_selection_unavailable');
        },
    );
    it('says an earlier conversation cannot continue instead of calling its Agent unavailable', () => {
        const failure = classifyVoiceMachineError(Object.assign(new Error('private details'), {
            code: 'VOICE_CONVERSATION_CANNOT_CONTINUE',
        }), { kind: 'provider_error' });
        expect(failure).toMatchObject({ kind: 'provider_setup_required', recoveryAction: 'open_settings', presentation: 'error' });
        expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason))
            .toBe('settingsVoice.local.machineErrors.conversation_cannot_continue');
    });
    it('keeps an unavailable Agent selection actionable without a provider Retry', () => {
        expect(classifyVoiceMachineError(Object.assign(new Error('voice_agent_selection_unavailable'), {
            code: 'VOICE_AGENT_SELECTION_UNAVAILABLE',
        }), { kind: 'provider_error' })).toMatchObject({ kind: 'provider_setup_required',
            reason: 'VOICE_AGENT_SELECTION_UNAVAILABLE', recoveryAction: 'open_settings', presentation: 'error' });
    });
    it.each(['VOICE_AGENT_TARGET_MACHINE_OFFLINE', 'VOICE_AGENT_TARGET_MACHINE_KEY_UNAVAILABLE', 'daemon_streaming_stt_machine_unreachable'])(
        'keeps the unavailable Machine remedy for %s instead of a generic provider retry', (reason) => {
            expect(resolveVoiceMachineErrorKind(reason, 'provider_error')).toBe('execution_machine_unavailable');
        },
    );
    it('surfaces an unknown daemon Start acknowledgement as a recoverable service outage', () => {
        const failure = classifyVoiceMachineError(Object.assign(new Error('private acknowledgement detail'), {
            code: 'VOICE_AGENT_START_OUTCOME_UNKNOWN',
        }), { kind: 'provider_error' });
        expect(failure).toMatchObject({
            kind: 'service_temporarily_unavailable',
            reason: 'VOICE_AGENT_START_OUTCOME_UNKNOWN',
            recoveryAction: 'retry',
            presentation: 'error',
        });
        expect(resolveVoiceMachineErrorKind('VOICE_AGENT_START_OUTCOME_UNKNOWN', 'provider_error'))
            .toBe('service_temporarily_unavailable');
    });
    it('projects an installed-client setup refusal through the existing visible setup policy', () => {
        const error = Object.assign(new Error('voice_text_segmentation_unavailable'), { code: 'provider_setup_required' });
        expect(classifyVoiceMachineError(error)).toMatchObject({
            kind: 'provider_setup_required', reason: 'voice_text_segmentation_unavailable',
            phase: 'preflight', presentation: 'error', recoverable: false,
        });
    });
    it('mints complete structured policy for a preflight microphone denial', () => {
        expect(createVoiceMachineError({ kind: 'mic_permission_denied', reason: 'denied' })).toEqual({
            kind: 'mic_permission_denied',
            reason: 'denied',
            preserveDuringMachineOutage: true,
            phase: 'preflight',
            retryPolicy: 'user_action',
            recoveryAction: 'open_settings',
            presentation: 'permission_required',
            // A blocked microphone stays on screen as "Microphone blocked" with Allow (lab ST): a
            // recoverable failure projects as a graceful disconnect, which the presence draws as rest.
            recoverable: false,
        });
    });

    it('fails a missing microphone visibly with a retry, never as a permission question', () => {
        expect(createVoiceMachineError({ kind: 'mic_unavailable', reason: 'mic_unavailable' })).toEqual({
            kind: 'mic_unavailable',
            reason: 'mic_unavailable',
            preserveDuringMachineOutage: true,
            phase: 'preflight',
            retryPolicy: 'user_action',
            recoveryAction: 'retry',
            presentation: 'error',
            recoverable: false,
        });
        expect(classifyVoiceMachineError(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })))
            .toMatchObject({ kind: 'mic_unavailable', presentation: 'error' });
        expect(classifyVoiceMachineError(new Error('mic_unavailable'))).toMatchObject({ kind: 'mic_unavailable' });
        expect(classifyRealtimeProviderFailure(Object.assign(new Error('no device'), { name: 'NotFoundError' })))
            .toMatchObject({ kind: 'mic_unavailable' });
    });

    it('mints complete structured policy for active-session microphone revocation', () => {
        expect(createVoiceMachineError({ kind: 'mic_permission_revoked', reason: 'revoked' })).toEqual({
            kind: 'mic_permission_revoked',
            reason: 'revoked',
            preserveDuringMachineOutage: true,
            phase: 'active_session',
            retryPolicy: 'user_action',
            recoveryAction: 'open_settings_then_reconnect',
            presentation: 'error',
            recoverable: false,
        });
    });

    it('projects temporary service unavailability as a retryable preflight failure', () => {
        expect(classifyVoiceMachineError(Object.assign(new Error('voice_execution_machine_unavailable'), {
            code: 'VOICE_AGENT_TARGET_MACHINE_UNOBSERVED',
        }))).toMatchObject({ kind: 'service_temporarily_unavailable', phase: 'preflight',
            recoveryAction: 'retry', presentation: 'error', recoverable: false });
        expect(createVoiceMachineError({
            kind: 'service_temporarily_unavailable',
            reason: 'connected_service_credential_refresh_unavailable',
        })).toEqual({
            kind: 'service_temporarily_unavailable',
            reason: 'connected_service_credential_refresh_unavailable',
            phase: 'preflight',
            retryPolicy: 'user_action',
            recoveryAction: 'retry',
            // Visible like every other preflight refusal: a recoverable notice
            // projects as a graceful disconnect and renders as plain idle, so a
            // Start the host refused would tell the user nothing while this same
            // policy demands a user retry.
            presentation: 'error',
            recoverable: false,
        });
    });

    it('projects an unavailable execution machine to its existing settings recovery', () => {
        expect(createVoiceMachineError({
            kind: 'execution_machine_unavailable',
            reason: 'machine_unavailable',
        })).toEqual({
            kind: 'execution_machine_unavailable',
            reason: 'machine_unavailable',
            phase: 'preflight',
            retryPolicy: 'user_action',
            recoveryAction: 'select_execution_machine',
            presentation: 'error',
            recoverable: false,
        });
    });

    it.each([
        ['provider_setup_required', 'user_action', 'open_settings'],
        ['authentication_required', 'user_action', 'connect_agent'],
        ['session_unavailable', 'never', 'none'],
        ['unsupported_runtime', 'user_action', 'install_agent_runtime'],
        ['update_required', 'user_action', 'update_agent_runtime'],
        ['feature_unavailable', 'never', 'none'],
    ] as const)('keeps %s recovery truthful without collapsing it to retry', (kind, retryPolicy, recoveryAction) => {
        expect(createVoiceMachineError({ kind, reason: kind })).toMatchObject({
            kind,
            phase: 'preflight',
            retryPolicy,
            recoveryAction,
            presentation: 'error',
        });
    });

    it.each([
        'session_unavailable',
        'feature_unavailable',
    ] as const)('keeps the hard %s error non-recoverable until external state changes', (kind) => {
        expect(createVoiceMachineError({ kind, reason: kind })).toMatchObject({
            kind,
            retryPolicy: 'never',
            recoveryAction: 'none',
            recoverable: false,
        });
    });

    it('derives all policy fields from kind and does not accept caller overrides', () => {
        expectTypeOf<Parameters<typeof createVoiceMachineError>[0]>()
            .not.toHaveProperty('recoverable');
        expect(createVoiceMachineError({ kind: 'provider_error', reason: 'x' })).toEqual({
            kind: 'provider_error',
            reason: 'x',
            phase: 'runtime',
            retryPolicy: 'user_action',
            recoveryAction: 'retry',
            presentation: 'notice',
            recoverable: true,
        });
    });
});

describe('isVoiceMachineErrorKind', () => {
    it('accepts known kinds and rejects others', () => {
        expect(isVoiceMachineErrorKind('mic_plateau')).toBe(true);
        expect(isVoiceMachineErrorKind('tts_failed')).toBe(true);
        expect(isVoiceMachineErrorKind('execution_machine_unavailable')).toBe(true);
        expect(isVoiceMachineErrorKind('not_a_kind')).toBe(false);
        expect(isVoiceMachineErrorKind(42)).toBe(false);
    });
});

describe('classifyMicSessionFailure', () => {
    it('maps the mic failure kind straight onto a machine error', () => {
        expect(classifyMicSessionFailure({ kind: 'mic_ended', reason: 'device_lost' })).toEqual({
            kind: 'mic_ended',
            reason: 'device_lost',
            preserveDuringMachineOutage: true,
            phase: 'active_session',
            retryPolicy: 'immediate_once',
            recoveryAction: 'reconnect',
            presentation: 'notice',
            recoverable: true,
        });
    });

    it('uses only the canonical retry vocabulary for every error kind', () => {
        const kinds = [
            'mic_permission_denied',
            'mic_permission_revoked',
            'mic_ended',
            'mic_plateau',
            'transport_disconnect',
            'provider_error',
            'provider_auth_invalid',
            'provider_setup_required',
            'execution_machine_unavailable',
            'audio_context_suspended',
            'stt_timeout',
            'tts_failed',
            'turn_aborted',
            'authentication_required',
            'session_unavailable',
            'unsupported_runtime',
            'update_required',
            'feature_unavailable',
            'service_temporarily_unavailable',
            'mic_unavailable',
        ] as const;
        expect(kinds.map((kind) => createVoiceMachineError({ kind, reason: kind }).retryPolicy))
            .toEqual([
                'user_action',
                'user_action',
                'immediate_once',
                'immediate_once',
                'backoff',
                'user_action',
                'user_action',
                'user_action',
                'user_action',
                'immediate_once',
                'user_action',
                'user_action',
                'never',
                'user_action',
                'never',
                'user_action',
                'user_action',
                'never',
                'user_action',
                'user_action',
            ]);
    });
});

describe('classifyRealtimeProviderFailure', () => {
    it.each([
        ['agent_signed_out', 'authentication_required', 'connect_agent'],
        ['credential_unavailable', 'provider_auth_invalid', 'review_credentials'],
        ['credential_access_review_required', 'provider_auth_invalid', 'review_credentials'],
        ['plugin_voice_credential_access_unavailable', 'provider_auth_invalid', 'review_credentials'],
        ['realtime_agent_update_required', 'provider_setup_required', 'open_settings'],
        ['update_required', 'update_required', 'update_agent_runtime'],
    ])('shares the canonical recovery for %s', (code, kind, recoveryAction) => {
        expect(classifyRealtimeProviderFailure(Object.assign(new Error('private provider detail'), { code })))
            .toMatchObject({ kind, recoveryAction });
        expect(resolveVoiceMachineErrorKind(code)).toBe(kind);
    });

    it('classifies permission errors as actionable preflight permission denial', () => {
        const error = Object.assign(new Error('permission_denied'), { name: 'NotAllowedError' });
        expect(classifyRealtimeProviderFailure(error)).toMatchObject({
            kind: 'mic_permission_denied',
            phase: 'preflight',
            retryPolicy: 'user_action',
            recoveryAction: 'open_settings',
            presentation: 'permission_required',
        });
    });

    it('falls back to a recoverable provider error otherwise', () => {
        expect(classifyRealtimeProviderFailure(new Error('socket reset'))).toMatchObject({
            kind: 'provider_error',
            reason: 'socket reset',
            recoverable: true,
        });
    });
});

describe('classifyVoiceMachineError', () => {
    it('maps a typed signed-out Agent refusal to authentication recovery', () => {
        expect(classifyVoiceMachineError({ code: 'agent_signed_out' }, {
            kind: 'provider_error', reason: 'agent_signed_out',
        })).toMatchObject({
            kind: 'authentication_required', reason: 'agent_signed_out',
            recoveryAction: 'connect_agent', presentation: 'error', recoverable: false,
        });
    });

    it('maps abort errors to turn_aborted', () => {
        const aborted = Object.assign(new Error('turn_aborted'), { name: 'AbortError' });
        expect(classifyVoiceMachineError(aborted)).toMatchObject({ kind: 'turn_aborted' });
    });

    it('maps permission errors to mic_permission_denied', () => {
        expect(classifyVoiceMachineError({ name: 'NotAllowedError' })).toMatchObject({
            kind: 'mic_permission_denied',
            phase: 'preflight',
            retryPolicy: 'user_action',
        });
    });

    it('uses the provided fallback kind for unknown errors', () => {
        expect(classifyVoiceMachineError(new Error('boom'), { kind: 'stt_timeout' })).toMatchObject({
            kind: 'stt_timeout',
            reason: 'boom',
        });
    });

    it('defaults unknown errors to a provider error', () => {
        expect(classifyVoiceMachineError(undefined)).toMatchObject({ kind: 'provider_error' });
    });
});
