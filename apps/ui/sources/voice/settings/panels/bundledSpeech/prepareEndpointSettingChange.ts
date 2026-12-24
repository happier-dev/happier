import type { SettingOwnerMutation } from '@/components/settings/catalog/settingDeclarations';
import type { Settings } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { readVoiceProviderSettingsConfig, writeVoiceProviderSettingsConfig } from '@/sync/domains/settings/voiceSettings';
import { resolveVoiceExecutionMachinePresentationFromState } from '@/voice/credentials/useExecutionMachinePresentation';
import type { VoiceProviderRegistryEntry } from '@/voice/registry/providerRegistry';
import { Modal } from '@/modal';
import { t } from '@/text';

import { readBundledSpeechSettingsDescriptorFromEntry } from './descriptor';
import { resolveSpeechEndpointPatch } from './endpointConsent';

/** Check the endpoint once, then apply only it to each current Account snapshot. */
export async function prepareSpeechEndpointSettingChange(input: Readonly<{
  entry: VoiceProviderRegistryEntry;
  settings: Settings;
  value: string;
  isCurrent(): boolean;
  signal?: AbortSignal;
}>): Promise<SettingOwnerMutation | null> {
  const descriptor = readBundledSpeechSettingsDescriptorFromEntry(input.entry.providerId, input.entry);
  const consent = descriptor?.endpointConsent;
  if (!descriptor || !consent) return null;
  const current = () => !input.signal?.aborted && input.isCurrent();
  const readConfig = (settings: Settings) => {
    const envelope = settings.voice.providers[descriptor.providerId];
    if (envelope && envelope.schemaVersion !== descriptor.schemaVersion) return null;
    return descriptor.parseConfig(envelope
      ? readVoiceProviderSettingsConfig(settings.voice, descriptor.providerId)
      : descriptor.defaultConfig);
  };
  const machineFor = (settings: Settings) => resolveVoiceExecutionMachinePresentationFromState({
    ...storage.getState(), settings,
  });
  if (!current()) return null;
  if (!readConfig(input.settings)) return null;
  const machine = machineFor(input.settings);
  const patch = resolveSpeechEndpointPatch({ value: input.value, machineId: machine.machineLabel ? machine.machineId : null });
  if (patch === 'machine_unavailable') {
    await Modal.alert(t('settingsVoice.local.voiceCredential.machineUnavailableTitle'),
      t('settingsVoice.local.voiceCredential.machineUnavailable'));
    return null;
  }
  if (patch === 'endpoint_invalid') {
    await Modal.alert(t('common.error'), t('settingsVoice.local.openAiCompatEndpoint.invalidBody'));
    return null;
  }
  return (settings) => {
    if (!current()) return null;
    if (patch.insecureLocalOriginConsent && machineFor(settings).machineId !== patch.insecureLocalConsentMachineId) return null;
    const latest = readConfig(settings);
    const next = latest && descriptor.parseConfig({ ...latest,
      [consent.baseUrlFieldId]: patch.baseUrl,
      [consent.originConsentFieldId]: patch.insecureLocalOriginConsent,
      [consent.machineConsentFieldId]: patch.insecureLocalConsentMachineId,
    });
    return next ? { voice: writeVoiceProviderSettingsConfig(settings.voice, descriptor.providerId, next) } : null;
  };
}
