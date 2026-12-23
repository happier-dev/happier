import type { VoiceSpokenReplies } from '@happier-dev/protocol/voice/settings/voiceSettings';

import { readLocalConversationVoiceSettings, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';

/**
 * When Voice speaks its reply. Until a person chooses, Local keeps the on/off choice it already
 * stored for its own speech; every other service answers the way the turn arrived.
 */
export function readVoiceSpokenReplies(voice: VoiceSettings): VoiceSpokenReplies {
    if (voice.spokenReplies) return voice.spokenReplies;
    return voice.providerId === 'local_conversation' && !readLocalConversationVoiceSettings(voice).tts.autoSpeakReplies
        ? 'off' : 'automatic';
}
