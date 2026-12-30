import { readVoiceSpokenRepliesPreference } from '@happier-dev/protocol/voice/settings/voiceSettings';

import { voiceSettingsOwner, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';

export function readVoiceSpokenReplies(voice: VoiceSettings) {
    return readVoiceSpokenRepliesPreference(voice, voiceSettingsOwner);
}
