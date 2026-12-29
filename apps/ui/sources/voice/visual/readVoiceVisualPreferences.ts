import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveVoiceVisualPreferences, VOICE_VISUAL_DEFAULTS, type VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { getStorage } from '@/sync/domains/state/storage';

/** A foreground preference must never leak across Homes while settings hydrate or switch. */
export function readVoiceVisualPreferences(scope: ServerAccountScope): VoiceSettings['visual'] {
    const { settings, settingsScope, localSettings } = getStorage().getState();
    return resolveVoiceVisualPreferences(localSettings,
        areServerAccountScopesEqual(scope, settingsScope) ? settings.voice.visual : VOICE_VISUAL_DEFAULTS);
}
