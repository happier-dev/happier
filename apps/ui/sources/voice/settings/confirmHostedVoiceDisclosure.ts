import { resolveVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';

import { Modal } from '@/modal';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { t } from '@/text';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';

import { localizeVoiceDisclosure, projectVoiceProcessingDisclosures } from './projectVoiceProcessingDisclosures';

function modeOf(voice: VoiceSettings, registry: VoiceProviderRegistry) {
  return voice.providerId === null
    ? null
    : resolveVoiceConversationsMode(voice, registry);
}

/**
 * Happier Voice runs conversations through processors outside Happier's end-to-end encryption, so choosing it
 * names that first (owner ruling Q2, voice plan 2026-12-02). The text is the Happier Voice declaration's own
 * disclosure, read through the disclosure owner for the settings this choice would produce. Staying on Happier
 * Voice, or choosing anything else, has nothing to name (null), and applies at once.
 */
export function hostedVoiceDisclosureFor(
  current: VoiceSettings,
  next: VoiceSettings,
  registry: VoiceProviderRegistry,
): string | null {
  if (modeOf(next, registry) !== 'hosted' || modeOf(current, registry) === 'hosted') return null;
  const disclosure = projectVoiceProcessingDisclosures(next, registry).find(
    (entry) => entry.roles.includes('conversation'),
  )?.disclosure;
  return disclosure ? localizeVoiceDisclosure(disclosure) : null;
}

export function confirmHostedVoiceDisclosure(disclosure: string): Promise<boolean> {
  return Modal.confirm(t('settingsVoice.pages.conversations.hostedModeTitle'), disclosure, {
    confirmText: t('common.continue'),
  });
}
