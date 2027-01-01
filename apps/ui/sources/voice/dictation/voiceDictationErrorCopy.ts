import type { VoiceDictationFailure, VoiceDictationFailureReason } from './VoiceDictationController';
import { t } from '@/text';
import { HOSTED_VOICE_START_COPY, isHostedVoiceStartFailure } from '@/voice/minutes/hostedVoiceStartCopy';
import { HOSTED_VOICE_STOP_COPY } from '@/voice/minutes/hostedVoiceStopCopy';
import { presentUnrecognisedSpeechLanguage } from '@/voice/settings/panels/voiceProviderReadinessPresentation';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { VOICE_MACHINE_ERROR_REASON_TRANSLATION_KEYS, VOICE_MACHINE_ERROR_TRANSLATION_KEYS } from '@/voice/runtime/machine/voiceMachineErrorCopy';

const FAILURE_TRANSLATION_KEYS = {
    ...HOSTED_VOICE_START_COPY,
    too_many_sessions: VOICE_MACHINE_ERROR_REASON_TRANSLATION_KEYS.too_many_sessions,
    ...HOSTED_VOICE_STOP_COPY,
    [SERVER_UNREACHABLE_ERROR_CODE]: VOICE_MACHINE_ERROR_REASON_TRANSLATION_KEYS[SERVER_UNREACHABLE_ERROR_CODE],
    capture_failed: 'voiceAssistant.dictationErrors.captureFailed',
    speech_recognition_unavailable: VOICE_MACHINE_ERROR_TRANSLATION_KEYS.speech_recognition_unavailable,
    mic_ended: VOICE_MACHINE_ERROR_TRANSLATION_KEYS.mic_ended,
    mic_permission_revoked: VOICE_MACHINE_ERROR_TRANSLATION_KEYS.mic_permission_denied,
    provider_unavailable: 'voiceAssistant.dictationErrors.providerUnavailable',
    model_incompatible: 'voice.readiness.model_incompatible',
    stt_language_unavailable: VOICE_MACHINE_ERROR_REASON_TRANSLATION_KEYS.stt_language_unavailable,
    runtime_unavailable: 'voice.readiness.model_incompatible',
    transcription_credentials_required: 'voiceAssistant.dictationErrors.transcriptionCredentialsRequired',
    speech_endpoint_unreachable: 'voiceAssistant.dictationErrors.speechEndpointUnreachable',
    transcription_machine_unavailable: 'voiceAssistant.dictationErrors.transcriptionMachineUnavailable',
    transcription_model_not_installed: 'voice.readiness.model_missing',
    transcription_transfer_failed: 'voiceAssistant.dictationErrors.transcriptionTransferFailed',
    transcription_failed: 'voiceAssistant.dictationErrors.transcriptionFailed',
    recorded_audio_size_unavailable: 'voiceAssistant.dictationErrors.recordedAudioSizeUnavailable',
    recorded_audio_limit_exceeded: 'voiceAssistant.dictationErrors.recordedAudioLimitExceeded',
} as const satisfies Readonly<Record<VoiceDictationFailureReason, string>>;

export type VoiceDictationErrorTranslationKey =
    (typeof FAILURE_TRANSLATION_KEYS)[VoiceDictationFailureReason]
    | 'voiceAssistant.dictationErrors.microphoneOwnedByVoice'
    | 'voiceAssistant.dictationErrors.microphoneOwnedByDictation';

/** Failures whose fix is in Dictation's setup (its copy says to review it): their recovery offers Set up. */
const SETUP_FAILURES: ReadonlySet<VoiceDictationFailureReason> = new Set<VoiceDictationFailureReason>([
    'provider_unavailable',
    'model_incompatible',
    'stt_language_unavailable',
    'runtime_unavailable',
    'transcription_credentials_required',
    'transcription_machine_unavailable',
    'transcription_model_not_installed',
    'transcription_failed',
]);

export function voiceDictationFailureNeedsSetup(reason: VoiceDictationFailureReason): boolean {
    return SETUP_FAILURES.has(reason);
}

export function resolveVoiceDictationFailureTranslationKey(
    reason: VoiceDictationFailureReason,
): VoiceDictationErrorTranslationKey {
    return FAILURE_TRANSLATION_KEYS[reason];
}

/** What the person reads for a failure: a refused language is named with the model that can't recognise it. */
export function presentVoiceDictationFailure(
    failure: Pick<VoiceDictationFailure, 'reason' | 'unrecognisedSpeechLanguage'>,
): string {
    return failure.unrecognisedSpeechLanguage
        ? presentUnrecognisedSpeechLanguage(failure.unrecognisedSpeechLanguage)
        : t(resolveVoiceDictationFailureTranslationKey(failure.reason));
}

export function resolveVoiceDictationStartErrorTranslationKey(
    error: unknown,
): VoiceDictationErrorTranslationKey | null {
    const code = error && typeof error === 'object' && 'code' in error
        ? (error as Readonly<{ code?: unknown }>).code
        : null;
    if (isHostedVoiceStartFailure(code)) return HOSTED_VOICE_START_COPY[code];
    switch (code) {
        case SERVER_UNREACHABLE_ERROR_CODE:
            return FAILURE_TRANSLATION_KEYS[code];
        case 'voice_capture_busy_conversation':
            return 'voiceAssistant.dictationErrors.microphoneOwnedByVoice';
        case 'voice_capture_busy_dictation':
            return 'voiceAssistant.dictationErrors.microphoneOwnedByDictation';
        default:
            return null;
    }
}
