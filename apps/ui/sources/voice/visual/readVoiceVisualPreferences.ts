import { VOICE_VISUAL_DEFAULTS, type VoiceSettings } from '@happier-dev/protocol/voice/settings/voiceSettings';

import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';

/** A foreground preference must never leak across Homes while settings hydrate or switch. */
export function readVoiceVisualPreferences(scope: ServerAccountScope): VoiceSettings['visual'] {
    const { settings, settingsScope } = getStorage().getState();
    return areServerAccountScopesEqual(scope, settingsScope) ? settings.voice.visual : VOICE_VISUAL_DEFAULTS;
}
