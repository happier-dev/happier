export * from '@happier-dev/protocol/voice/settings/providerSettings';
import { createExternalVoiceProviderSettingsOwner } from '@happier-dev/protocol/voice/settings/providerSettings';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';

let registry: ReturnType<typeof createDefaultVoiceProviderRegistry> | undefined;

export function resolveExternalVoiceProviderSettingsOwner(providerId: string) {
  registry ??= createDefaultVoiceProviderRegistry();
  return createExternalVoiceProviderSettingsOwner(providerId, registry.get(providerId)?.providerSettings);
}
