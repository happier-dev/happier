import type { VoiceSayActionResult } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { toSpeechText } from '@happier-dev/protocol/voice/speechText';
import { stopSharedVoiceSay } from '@/voice/backends/tts/localVoiceSayStore';
import { readSafeVoiceRuntimeFailureCode } from '@/voice/runtime/voiceRuntimeFailureCode';
import type { VoiceReadAloudAdmission } from '@/voice/backends/tts/voiceReadAloudAdmission';
import type { VoiceReadAloudSource } from '@/voice/backends/tts/localVoiceTtsProviderControllers';

/** The Action port adapts the incumbent output owner; it owns no speech state. */
export async function executeVoiceSpeechAction(
    actionId: 'ui.voice_global.say.start' | 'ui.voice_global.say.stop',
    input: Readonly<{ text?: string }>,
    signal?: AbortSignal,
    source?: VoiceReadAloudSource,
    readAloud?: VoiceReadAloudAdmission,
): Promise<VoiceSayActionResult> {
    if (actionId === 'ui.voice_global.say.stop') {
        stopSharedVoiceSay();
        return { status: 'completed' };
    }
    const text = toSpeechText(input.text ?? '').trim();
    if (!text) return { status: 'completed' };
    try {
        const { localVoiceTtsController } = await import('@/voice/backends/tts/localVoiceTtsController');
        return await localVoiceTtsController.say({ text, signal, source, readAloud, onSpeaking: () => {} });
    } catch (error) {
        return { status: 'unavailable', code: readSafeVoiceRuntimeFailureCode(error) ?? 'tts_failed' };
    }
}
