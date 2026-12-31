import { describe, expect, it } from 'vitest';

import { VoiceCaptureBusyError } from '@/voice/runtime/input/VoiceCaptureAdmissionController';
import { VOICE_MACHINE_ERROR_TRANSLATION_KEYS } from '@/voice/runtime/machine/voiceMachineErrorCopy';

import type { VoiceDictationFailureReason } from './VoiceDictationController';
import {
    resolveVoiceDictationFailureTranslationKey,
    resolveVoiceDictationStartErrorTranslationKey,
    voiceDictationFailureNeedsSetup,
} from './voiceDictationErrorCopy';

const EXPECTED_FAILURE_KEYS = {
    server_unreachable: 'settingsPlugins.targetSelection.unreachableThisHome',
    capture_failed: 'voiceAssistant.dictationErrors.captureFailed',
    speech_recognition_unavailable: VOICE_MACHINE_ERROR_TRANSLATION_KEYS.speech_recognition_unavailable,
    mic_ended: 'settingsVoice.local.machineErrors.mic_ended',
    mic_permission_revoked: 'settingsVoice.local.machineErrors.mic_permission_denied',
    provider_unavailable: 'voiceAssistant.dictationErrors.providerUnavailable',
    plan_config_unavailable: 'errors.hostedVoicePlanUnavailable',
    voice_bridge_unavailable: 'errors.hostedVoiceBridgeUnavailable',
    misconfigured: 'voice.readiness.hosted_voice_unconfigured',
    too_many_sessions: 'settingsVoice.local.machineErrors.voice_in_use',
    model_incompatible: 'voice.readiness.model_incompatible',
    stt_language_unavailable: 'voice.readiness.language_unavailable',
    runtime_unavailable: 'voice.readiness.model_incompatible',
    transcription_credentials_required: 'voiceAssistant.dictationErrors.transcriptionCredentialsRequired',
    speech_endpoint_unreachable: 'voiceAssistant.dictationErrors.speechEndpointUnreachable',
    transcription_machine_unavailable: 'voiceAssistant.dictationErrors.transcriptionMachineUnavailable',
    transcription_model_not_installed: 'voice.readiness.model_missing',
    transcription_transfer_failed: 'voiceAssistant.dictationErrors.transcriptionTransferFailed',
    transcription_failed: 'voiceAssistant.dictationErrors.transcriptionFailed',
    recorded_audio_size_unavailable: 'voiceAssistant.dictationErrors.recordedAudioSizeUnavailable',
    recorded_audio_limit_exceeded: 'voiceAssistant.dictationErrors.recordedAudioLimitExceeded',
    voice_no_allowance: 'settingsVoice.pages.minutes.noMinutesYourPlan',
    voice_balance_depleted: 'settingsVoice.pages.conversations.balanceDepleted',
    voice_session_cap_reached: 'errors.voiceSessionLimitExpired',
    voice_daily_cap_reached: 'settingsVoice.pages.minutes.dailyCapReached',
    voice_global_cap_reached: 'errors.voiceServiceUnavailable',
    voice_lease_expired: 'settingsVoice.pages.minutes.leaseExpired',
} as const satisfies Readonly<Record<VoiceDictationFailureReason, string>>;

describe('voiceDictationErrorCopy', () => {
    it('maps every stable Dictation failure reason to bounded recovery copy', () => {
        for (const [reason, key] of Object.entries(EXPECTED_FAILURE_KEYS)) {
            expect(resolveVoiceDictationFailureTranslationKey(
                reason as VoiceDictationFailureReason,
            )).toBe(key);
        }
    });

    it('offers setup for the unsupported speech language refusal', () => {
        expect(voiceDictationFailureNeedsSetup('stt_language_unavailable')).toBe(true);
    });

    it('maps typed microphone ownership without exposing unrelated raw errors', () => {
        expect(resolveVoiceDictationStartErrorTranslationKey(
            new VoiceCaptureBusyError('conversation'),
        )).toBe('voiceAssistant.dictationErrors.microphoneOwnedByVoice');
        expect(resolveVoiceDictationStartErrorTranslationKey(
            new VoiceCaptureBusyError('dictation'),
        )).toBe('voiceAssistant.dictationErrors.microphoneOwnedByDictation');
        expect(resolveVoiceDictationStartErrorTranslationKey(
            new Error('provider_secret_raw_error'),
        )).toBeNull();
    });
});
