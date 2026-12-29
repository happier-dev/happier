export * from '@happier-dev/protocol/voice/settings/voiceSettings';
import { createVoiceSettingsOwner, type VoiceSettings } from '@happier-dev/protocol/voice/settings/voiceSettings';
import { BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS } from '@/voice/registry/generatedBundledVoiceEntries';
import { resolveExternalVoiceProviderSettingsOwner } from '@/voice/settings/providerSettings';
import type { LocalSettings } from './localSettings';

/** This device decides what sharing starts with; the Account's earlier choice only fills in until it does. */
export function resolveVoiceVisualPreferences(
  local: Pick<LocalSettings, 'voiceSummonShare' | 'voiceDefaultAccess'>, account: VoiceSettings['visual'],
): VoiceSettings['visual'] {
  return {
    ...account,
    summonShare: local.voiceSummonShare ?? account.summonShare,
    defaultAccess: local.voiceDefaultAccess ?? account.defaultAccess,
  };
}

export const voiceSettingsOwner = createVoiceSettingsOwner({
  bundledContributions: BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS,
  resolveExternalProviderSettingsOwner: resolveExternalVoiceProviderSettingsOwner,
});
export const { CanonicalVoiceSettingsSchema, getCanonicalVoiceProviderSettingsOwner, isReservedVoiceSettingsRootKey, VoiceSettingsSchema, readVoiceProviderSettingsConfig, readLocalDirectVoiceSettings, readLocalConversationVoiceSettings, writeVoiceProviderSettingsConfig, writeLocalDirectVoiceSettings, writeLocalConversationVoiceSettings, readVoiceDiagnosticsSettings, writeVoiceDiagnosticsSettings, voiceSettingsDefaults, readVoiceSettingsInput, readVoiceExecutionMachineSettings, voiceSettingsParse, projectVoiceSettingsAnalytics } = voiceSettingsOwner;
