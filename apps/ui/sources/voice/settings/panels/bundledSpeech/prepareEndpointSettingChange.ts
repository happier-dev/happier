import type { SettingOwnerMutation } from '@/components/settings/catalog/settingDeclarations';
import type { Settings } from '@/sync/domains/settings/settings';
import { readVoiceProviderSettingsConfig, writeVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import type { VoiceProviderRegistryEntry } from '@/voice/registry/providerRegistry';
import { Modal } from '@/modal';
import { t } from '@/text';

import { readBundledSpeechSettingsDescriptorFromEntry } from './descriptor';
import { normalizeSpeechEndpointAddress } from './speechEndpointAddress';

/** Check the endpoint once, then apply only it to each current Account snapshot. */
export async function prepareSpeechEndpointSettingChange(input: Readonly<{
  entry: VoiceProviderRegistryEntry;
  settings: Settings;
  value: string;
  isCurrent(): boolean;
  signal?: AbortSignal;
}>): Promise<SettingOwnerMutation | null> {
  const descriptor = readBundledSpeechSettingsDescriptorFromEntry(input.entry.providerId, input.entry);
  const endpointFieldId = descriptor?.endpointFieldId;
  if (!descriptor || !endpointFieldId) return null;
  const current = () => !input.signal?.aborted && input.isCurrent();
  const readConfig = (settings: Settings) => {
    const envelope = settings.voice.providers[descriptor.providerId];
    if (envelope && envelope.schemaVersion !== descriptor.schemaVersion) return null;
    return descriptor.parseConfig(envelope
      ? readVoiceProviderSettingsConfig(settings.voice, descriptor.providerId)
      : descriptor.defaultConfig);
  };
  if (!current()) return null;
  if (!readConfig(input.settings)) return null;
  const address = normalizeSpeechEndpointAddress(input.value);
  if (address === null) {
    await Modal.alert(t('common.error'), t('settingsVoice.local.openAiCompatEndpoint.invalidBody'));
    return null;
  }
  return (settings) => {
    if (!current()) return null;
    const latest = readConfig(settings);
    const next = latest && descriptor.parseConfig({ ...latest, [endpointFieldId]: address });
    return next ? { voice: writeVoiceProviderSettingsConfig(settings.voice, descriptor.providerId, next) } : null;
  };
}
