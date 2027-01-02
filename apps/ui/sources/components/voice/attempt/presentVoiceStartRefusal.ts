import type { VoiceConversationStatus } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import type { Href } from 'expo-router';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { VoiceStartRefusal } from '@/components/voice/surface/resolveVoiceStartAdmission';
import { storage } from '@/sync/domains/state/storage';
import { t, tLoose } from '@/text';
import { resolveVoicePresentedProviderId } from '@/voice/settings/resolveVoiceProviderId';
import { translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';
import { resolveVoiceSettingsRecoveryTarget } from '@/voice/settings/voiceSettingsRouteFocus';

export function resolveVoiceStartRecoveryTarget(action: string | null, providerId: string | null): Href | null {
    if (action === null) return null;
    if (action === 'open_session') return '/new';
    if (action === 'open_setup') return SETTINGS_ROUTES.voice;
    return resolveVoiceSettingsRecoveryTarget(action, providerId);
}

export function presentVoiceStartRefusal(refusal: VoiceStartRefusal) {
    const { reasonKey, recoveryAction } = refusal;
    return {
        reason: translateVoiceReadiness(reasonKey),
        actionLabel: recoveryAction === 'open_session' ? t('commandPalette.commands.newSessionTitle')
            : recoveryAction === 'open_setup' ? t('voicePresence.setUp')
                : tLoose(`voice.readiness.actions.${recoveryAction}`),
    };
}

/** Refusals before an attempt have a settings destination and no live attempt recovery command. */
export function readVoiceStartRefusalRecovery(voice: VoiceConversationStatus) {
    const recovery = voice.presentation?.recovery;
    if (!recovery || recovery.action !== null) return null;
    const providerId = resolveVoicePresentedProviderId(voice, storage.getState().settings.voice);
    const target = resolveVoiceStartRecoveryTarget(voice.recoveryAction, providerId);
    return target ? { label: recovery.label, target } : null;
}
