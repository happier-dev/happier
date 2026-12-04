import { describe, expect, it } from 'vitest';

import { VoiceCaptureBusyError } from '@/voice/runtime/input/VoiceCaptureAdmissionController';

import type { VoiceDictationFailureReason } from './VoiceDictationController';
import {
    resolveVoiceDictationFailureTranslationKey,
    resolveVoiceDictationStartErrorTranslationKey,
} from './voiceDictationErrorCopy';

const EXPECTED_FAILURE_KEYS = {
    capture_failed: 'voiceAssistant.dictationErrors.captureFailed',
    provider_unavailable: 'voiceAssistant.dictationErrors.providerUnavailable',
    transcription_credentials_required: 'voiceAssistant.dictationErrors.transcriptionCredentialsRequired',
    transcription_machine_unavailable: 'voiceAssistant.dictationErrors.transcriptionMachineUnavailable',
    transcription_model_not_installed: 'voice.readiness.model_missing',
    transcription_transfer_failed: 'voiceAssistant.dictationErrors.transcriptionTransferFailed',
    transcription_failed: 'voiceAssistant.dictationErrors.transcriptionFailed',
    recorded_audio_size_unavailable: 'voiceAssistant.dictationErrors.recordedAudioSizeUnavailable',
    recorded_audio_limit_exceeded: 'voiceAssistant.dictationErrors.recordedAudioLimitExceeded',
    voice_balance_depleted: 'settingsVoice.pages.conversations.balanceDepleted',
    voice_lease_expired: 'errors.voiceSessionLimitExpired',
} as const satisfies Readonly<Record<VoiceDictationFailureReason, string>>;

describe('voiceDictationErrorCopy', () => {
    it('maps every stable Dictation failure reason to bounded recovery copy', () => {
        for (const [reason, key] of Object.entries(EXPECTED_FAILURE_KEYS)) {
            expect(resolveVoiceDictationFailureTranslationKey(
                reason as VoiceDictationFailureReason,
            )).toBe(key);
        }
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
