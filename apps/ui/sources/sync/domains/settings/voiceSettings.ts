export * from '@happier-dev/protocol/voice/settings/voiceSettings';
import {
  createVoiceSettingsOwner, VOICE_DEFAULT_ACCESS_CHOICES, VOICE_OBSERVATION_MODE_CHOICES, VOICE_SUMMON_SHARE_CHOICES, type VoiceSettings,
} from '@happier-dev/protocol/voice/settings/voiceSettings';
import { BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS } from '@/voice/registry/generatedBundledVoiceEntries';
import { resolveExternalVoiceProviderSettingsOwner } from '@/voice/settings/providerSettings';
import { z } from 'zod/mini';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

const VoiceVisualDeviceChoicesSchema = z.partial(z.object({
  summonShare: z.enum(VOICE_SUMMON_SHARE_CHOICES),
  defaultAccess: z.enum(VOICE_DEFAULT_ACCESS_CHOICES),
  pointOnScreenEnabled: z.boolean(),
}));
type VoiceVisualDeviceChoices = z.infer<typeof VoiceVisualDeviceChoicesSchema>;

const voiceVisualDeviceChoices = createPersistentUiState('voice-visual-choices-v1',
  value => z.catch(VoiceVisualDeviceChoicesSchema, {}).parse(value));

function projectVoiceVisualPreferences(account: VoiceSettings['visual'], device: VoiceVisualDeviceChoices | undefined) {
  return {
    ...account,
    observationMode: account.observationMode === 'turn_snapshot' ? 'auto' : account.observationMode,
    summonShare: device?.summonShare ?? account.summonShare,
    defaultAccess: device?.defaultAccess ?? account.defaultAccess,
    pointOnScreenEnabled: device?.pointOnScreenEnabled ?? false,
  };
}

export function resolveVoiceVisualPreferences(scope: ServerAccountScope | null, account: VoiceSettings['visual']) {
  return projectVoiceVisualPreferences(account, scope ? voiceVisualDeviceChoices.read(serverAccountScopeKeySuffix(scope)) : undefined);
}

export function useVoiceVisualPreferences(scope: ServerAccountScope | null, account: VoiceSettings['visual']) {
  return projectVoiceVisualPreferences(account,
    usePersistentUiStateValue(voiceVisualDeviceChoices, scope ? serverAccountScopeKeySuffix(scope) : null));
}

export function writeVoiceVisualDeviceChoice(scope: ServerAccountScope, field: keyof VoiceVisualDeviceChoices, value: unknown): boolean {
  const key = serverAccountScopeKeySuffix(scope);
  try {
    const choices = voiceVisualDeviceChoices.readStrict(key);
    voiceVisualDeviceChoices.setStrict(key, VoiceVisualDeviceChoicesSchema.parse({ ...choices, [field]: value }));
    return true;
  } catch (error) {
    if (!(error instanceof UiStatePersistenceError)) throw error;
    return false;
  }
}

export const VOICE_EFFECTIVE_OBSERVATION_MODE_CHOICES = VOICE_OBSERVATION_MODE_CHOICES.filter(choice => choice !== 'turn_snapshot');

export const voiceSettingsOwner = createVoiceSettingsOwner({
  bundledContributions: BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS,
  resolveExternalProviderSettingsOwner: resolveExternalVoiceProviderSettingsOwner,
});
export const { CanonicalVoiceSettingsSchema, getCanonicalVoiceProviderSettingsOwner, isReservedVoiceSettingsRootKey, VoiceSettingsSchema, readVoiceProviderSettingsConfig, readLocalDirectVoiceSettings, readLocalConversationVoiceSettings, writeVoiceProviderSettingsConfig, writeLocalDirectVoiceSettings, writeLocalConversationVoiceSettings, readVoiceDiagnosticsSettings, writeVoiceDiagnosticsSettings, voiceSettingsDefaults, readVoiceSettingsInput, readVoiceExecutionMachineSettings, voiceSettingsParse, projectVoiceSettingsAnalytics } = voiceSettingsOwner;
