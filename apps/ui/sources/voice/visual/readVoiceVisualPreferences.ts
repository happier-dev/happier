import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveVoiceVisualPreferences, VOICE_VISUAL_DEFAULTS } from '@/sync/domains/settings/voiceSettings';
import { getStorage } from '@/sync/domains/state/storage';

/** A foreground preference must never leak across Homes while settings hydrate or switch. */
export function readVoiceVisualPreferences(scope: ServerAccountScope) {
    const { settings, settingsScope } = getStorage().getState();
    return resolveVoiceVisualPreferences(scope,
        areServerAccountScopesEqual(scope, settingsScope) ? settings.voice.visual : VOICE_VISUAL_DEFAULTS);
}
