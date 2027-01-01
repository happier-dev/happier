import type { Settings } from '@/sync/domains/settings/settings';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useSettingsSelector } from '@/sync/store/hooks';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { t, tLoose } from '@/text';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import { resolveVoiceServiceTitle } from '@/voice/registry/voiceProviderPresentation';
import { resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();
const VOICE_SETTING_KEYS = ['voice'] as const;
const EMPTY_SETTING_KEYS = [] as const;
const selectVoiceSetting = (settings: Settings) => settings.voice;
const selectDisabledVoiceSetting = () => null;

function resolveHoldToTalkUnavailable(
  voice: VoiceSettings,
  localizePluginText: ReturnType<typeof useProjectedPluginLocalizedTextResolver>,
): string | null {
  const { providerId } = voice;
  if (providerId !== null && resolveVoiceAdapterSurfaceCapabilities(providerId, voice)?.holdToTalk === true) return null;
  const service = providerId ? voiceProviderRegistry.get(providerId) : null;
  return t('voicePresence.holdToTalkUnavailable', {
    service: service ? resolveVoiceServiceTitle(service, tLoose, localizePluginText) : t('voicePresence.title') });
}

/** Why holding to talk does nothing with the chosen service, or null when it works. The service's own adapter says it; no call need be running. */
export function useHoldToTalkUnavailable(voice: VoiceSettings): string | null {
  useVoiceProviderRegistryRevision(voiceProviderRegistry);
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  return resolveHoldToTalkUnavailable(voice, localizePluginText);
}

/** Same owner, skipping the `voice` settings subscription when the caller will not display an unavailable-hold hint. */
export function useHoldToTalkUnavailableFromSettings(enabled: boolean): string | null {
  const voice = useSettingsSelector(
    enabled ? selectVoiceSetting : selectDisabledVoiceSetting,
    enabled ? VOICE_SETTING_KEYS : EMPTY_SETTING_KEYS,
  );
  useVoiceProviderRegistryRevision(voiceProviderRegistry);
  const localizePluginText = useProjectedPluginLocalizedTextResolver();
  if (!enabled || !voice) return null;
  return resolveHoldToTalkUnavailable(voice, localizePluginText);
}
