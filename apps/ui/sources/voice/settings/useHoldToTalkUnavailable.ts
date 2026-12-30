import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { t, tLoose } from '@/text';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import { resolveVoiceServiceTitle } from '@/voice/registry/voiceProviderPresentation';
import { resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

/** Why holding to talk does nothing with the chosen service, or null when it works. The service's own adapter says it; no call need be running. */
export function useHoldToTalkUnavailable(voice: VoiceSettings): string | null {
  useVoiceProviderRegistryRevision(voiceProviderRegistry);
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  const { providerId } = voice;
  if (providerId !== null && resolveVoiceAdapterSurfaceCapabilities(providerId, voice)?.holdToTalk === true) return null;
  const service = providerId ? voiceProviderRegistry.get(providerId) : null;
  return t('voicePresence.holdToTalkUnavailable', {
    service: service ? resolveVoiceServiceTitle(service, tLoose, localizePluginText) : t('voicePresence.title') });
}
