import { describe, it, expect } from 'vitest';
import { CODEX_REALTIME_RETRY_UNAVAILABLE } from '@happier-dev/protocol/voice/realtime/agentSession';
import { hasTranslation, tLoose } from '@/text/i18n';
import { createSessionInputFailureError, getSessionInputFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { createSessionEncryptionUnavailableError } from '@/sync/encryption/sessionEncryptionUnavailableError';

import type { VoiceMachineErrorKind } from './voiceConversationRuntimeTypes';
import { classifyVoiceMachineError } from './voiceMachineError';
import { readSafeVoiceProviderFailureMessage, resolveVoiceMachineErrorTranslationKey } from './voiceMachineErrorCopy';

const expectedTranslationKeys = {
    mic_permission_denied: 'settingsVoice.local.machineErrors.mic_permission_denied',
    mic_permission_revoked: 'settingsVoice.local.machineErrors.mic_permission_denied',
    mic_ended: 'settingsVoice.local.machineErrors.mic_ended',
    mic_plateau: 'settingsVoice.local.machineErrors.mic_plateau',
    transport_disconnect: 'settingsVoice.local.machineErrors.transport_disconnect',
    provider_error: 'settingsVoice.local.machineErrors.provider_error',
    provider_auth_invalid: 'settingsVoice.local.machineErrors.provider_auth_invalid',
    provider_setup_required: 'voice.readiness.settings_missing_required_setting',
    execution_machine_unavailable: 'voice.readiness.execution_machine_missing',
    audio_context_suspended: 'settingsVoice.local.machineErrors.audio_context_suspended',
    stt_timeout: 'settingsVoice.local.machineErrors.stt_timeout',
    tts_failed: 'settingsVoice.local.machineErrors.tts_failed',
    turn_aborted: 'settingsVoice.local.machineErrors.turn_aborted',
    authentication_required: 'settingsVoice.local.machineErrors.authentication_required',
    session_unavailable: 'settingsVoice.local.machineErrors.session_unavailable',
    unsupported_runtime: 'settingsVoice.local.machineErrors.unsupported_runtime',
    update_required: 'settingsVoice.local.machineErrors.update_required',
    feature_unavailable: 'settingsVoice.local.machineErrors.feature_unavailable',
    service_temporarily_unavailable: 'errors.voiceServiceUnavailable',
    mic_unavailable: 'settingsVoice.local.machineErrors.mic_unavailable',
    speech_recognition_unavailable: 'settingsVoice.local.machineErrors.speech_recognition_unavailable',
} as const satisfies Readonly<Record<VoiceMachineErrorKind, string>>;

describe('voiceMachineErrorCopy', () => {
    it('shows the Session steer-access refusal for a blocked Voice send', () => {
        const error = createSessionInputFailureError('session_access_forbidden');
        const failure = classifyVoiceMachineError(error);
        const sessionCopy = getSessionInputFailureLabelKey(error);
        expect(sessionCopy).not.toBeNull();
        expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason)).toBe(sessionCopy);
        expect(resolveVoiceMachineErrorTranslationKey('provider_error', failure.reason)).toBe(sessionCopy);
        expect(failure).toMatchObject({ reason: 'session_access_forbidden', recoveryAction: 'none' });
    });

    it.each(['scoped_session_encryption_unavailable', 'session_encryption_not_found'] as const)(
        'presents the Session encryption refusal with its own reason and recovery (%s)', code => {
        const failure = classifyVoiceMachineError(createSessionEncryptionUnavailableError('PRIVATE_SESSION_ID', code));
        expect(failure).toMatchObject({ kind: 'session_unavailable', reason: code, recoveryAction: 'none' });
        const key = resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason);
        expect(key).toBe('session.sharing.failedToDecrypt');
        expect(hasTranslation(key)).toBe(true);
        expect(JSON.stringify(failure)).not.toContain('PRIVATE_SESSION_ID');
    });
    it.each([
        ['daemon_voice_inference_model_not_installed', 'voice.readiness.model_missing'],
        ['daemon_voice_inference_machine_unreachable', 'settingsProviders.errors.machineUnavailableDescription'],
        ['machine_offline', 'settingsProviders.errors.machineOfflineTitle'],
        ['provider_response_invalid', 'settingsVoice.local.machineErrors.provider_response_invalid'],
        ['voice_response_incomplete', 'settingsVoice.local.machineErrors.voice_response_incomplete'],
        ['plugin_voice_provider_operation_failed', 'settingsVoice.local.machineErrors.provider_response_invalid'],
        ['SOURCE_RUNTIME_RELOAD_REQUIRED', 'session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED'],
        ['RPC_OUTCOME_UNKNOWN', 'errors.scmOutcomeUnknown'],
        ['VOICE_CONVERSATION_SPAWN_PENDING', 'errors.scmOutcomeUnknown'],
    ] as const)('explains the retained provider failure %s through real translated recovery copy', (reason, expectedKey) => {
        const key = resolveVoiceMachineErrorTranslationKey('provider_error', reason);
        expect(key).toBe(expectedKey);
        expect(hasTranslation(key)).toBe(true);
        expect(tLoose(key)).not.toBe(key);
        expect(tLoose(key)).not.toBe(tLoose('settingsVoice.local.machineErrors.provider_error'));
    });

    it('does not admit arbitrary transport prose as a provider reason', () => {
        const privateFailure = new Error('PRIVATE_TRANSPORT_BODY');
        expect(readSafeVoiceProviderFailureMessage('provider_error', privateFailure)).toBeUndefined();
        expect(readSafeVoiceProviderFailureMessage('unknown_failure', privateFailure)).toBeUndefined();
        expect(readSafeVoiceProviderFailureMessage('acp_turn_failed', new Error('acp_turn_failed'))).toBeUndefined();
    });
    it.each(['voice_agent_selection_unavailable', 'VOICE_AGENT_SELECTION_UNAVAILABLE'])(
        'explains the unavailable Session Agent with the existing setup recovery (%s)', reason => {
        expect(resolveVoiceMachineErrorTranslationKey('provider_setup_required', reason))
            .toBe('settingsVoice.local.machineErrors.agent_selection_unavailable');
    });
    it('maps every machine error kind onto one canonical translation key', () => {
        for (const [kind, key] of Object.entries(expectedTranslationKeys)) {
            expect(resolveVoiceMachineErrorTranslationKey(kind as VoiceMachineErrorKind)).toBe(key);
        }
    });

    it('says that Voice is in use elsewhere when the Home refuses a second conversation', () => {
        expect(resolveVoiceMachineErrorTranslationKey('provider_error', 'rate_limited')).toBe('settingsAccount.nativePassword.rateLimited');
        expect(resolveVoiceMachineErrorTranslationKey('transport_disconnect', 'daemon_speech_relay_disconnected'))
            .toBe('settingsVoice.local.machineErrors.speech_connection_lost');
        expect(resolveVoiceMachineErrorTranslationKey('provider_error', 'too_many_sessions'))
            .toBe('settingsVoice.local.machineErrors.voice_in_use');
        expect(resolveVoiceMachineErrorTranslationKey('provider_error', 'voice_agent_realtime_busy'))
            .toBe('settingsVoice.local.machineErrors.voice_in_use');
    });

    it('gives a retry blocked by the previous Codex call its own reason', () => {
        const failure = classifyVoiceMachineError(Object.assign(
            new Error(CODEX_REALTIME_RETRY_UNAVAILABLE), { code: CODEX_REALTIME_RETRY_UNAVAILABLE },
        ));
        expect(failure).toMatchObject({
            kind: 'service_temporarily_unavailable',
            reason: CODEX_REALTIME_RETRY_UNAVAILABLE,
        });
        expect(resolveVoiceMachineErrorTranslationKey(failure.kind, failure.reason))
            .toBe('settingsVoice.local.machineErrors.previous_session_stop_failed');
    });

    it('gives the previous-session Stop failure its own sentence and keeps other reasons on the kind copy', () => {
        expect(resolveVoiceMachineErrorTranslationKey(
            'service_temporarily_unavailable',
            'voice_previous_session_stop_failed',
        )).toBe('settingsVoice.local.machineErrors.previous_session_stop_failed');
        expect(resolveVoiceMachineErrorTranslationKey(
            'service_temporarily_unavailable',
            'socket hang up',
        )).toBe('errors.voiceServiceUnavailable');
        expect(resolveVoiceMachineErrorTranslationKey('provider_error', 'voice_previous_session_stop_failed'))
            .toBe('settingsVoice.local.machineErrors.provider_error');
    });
});
