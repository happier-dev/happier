import {
  readLocalConversationVoiceSettings,
  type VoiceSettings,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { resolveVoiceDictationSttSource } from '@happier-dev/protocol/voice/settings/providerSelection';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import type { VoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import {
  resolveVoiceSttCapturePlan,
  type VoiceSttCapturePlan,
} from '@/voice/runtime/input/resolveVoiceSttCapturePlan';

/**
 * Builds the per-attempt settings snapshot consumed by the existing canonical
 * capture and recorded-audio STT owners. This does not mutate account settings
 * or make Dictation a second speech runtime.
 */
const registry = createDefaultVoiceProviderRegistry();

type DictationSettingsInput = Readonly<{ voice?: unknown }>;

export function projectVoiceDictationRuntimeSettings<T extends DictationSettingsInput>(
  settings: T,
  providerRegistry: VoiceProviderRegistry = registry,
) {
  const voice = voiceSettingsParse(settings?.voice);
  const dictation = voice.dictation;
  const source = resolveVoiceDictationSttSource(voice, providerRegistry);
  if (source === 'hosted') return { source, settings: { ...settings, voice } };
  const local = readLocalConversationVoiceSettings(voice);
  const selectedStt = source === 'local'
    ? local.stt
    : dictation.stt;
  const runtimeConfig = {
    ...local,
    stt: selectedStt,
  };
  const runtimeVoice = writeLocalConversationVoiceSettings({ ...voice, providerId: 'local_conversation' }, runtimeConfig);
  return {
    source,
    settings: { ...settings, voice: runtimeVoice },
  };
}

export function createVoiceDictationRuntimeSettingsSnapshot<T extends DictationSettingsInput>(settings: T) {
  return projectVoiceDictationRuntimeSettings(settings).settings;
}

export function refreshVoiceDictationRetryPack<T extends Readonly<{ voice: VoiceSettings }>>(
  retained: T,
  settings: DictationSettingsInput,
): T {
  const { plan, runtimeSettings } = resolveVoiceDictationSttCapturePlan(settings);
  if (plan.provider !== 'recorded_audio') return retained;
  const previous = readLocalConversationVoiceSettings(retained.voice);
  const current = readLocalConversationVoiceSettings(runtimeSettings.voice).stt;
  if (previous.stt.provider !== 'local_neural' || current.provider !== 'local_neural') return retained;
  const { assetId } = current.localNeural;
  const { language } = runtimeSettings.voice.dictation;
  if (assetId === previous.stt.localNeural.assetId && language === retained.voice.dictation.language) return retained;
  return {
    ...retained,
    voice: writeLocalConversationVoiceSettings(
      { ...retained.voice, dictation: { ...retained.voice.dictation, language } },
      { ...previous, stt: { ...previous.stt, localNeural: { ...previous.stt.localNeural, assetId } } },
    ),
  };
}

export function resolveVoiceDictationSttCapturePlan<T extends DictationSettingsInput>(settings: T): Readonly<{
  plan: VoiceSttCapturePlan | { provider: 'hosted'; localNeuralExecution?: never };
  runtimeSettings: T & { voice: VoiceSettings };
}> {
  const { source, settings: runtimeSettings } = projectVoiceDictationRuntimeSettings(settings);
  if (source === 'hosted') return { plan: { provider: 'hosted' }, runtimeSettings };
  const plan = resolveVoiceSttCapturePlan(runtimeSettings);
  return {
    // Dictation is one bounded utterance. Daemon local-neural execution uses
    // the retained single-shot upload/transcribe path after local recording;
    // the binary live-speech tunnel belongs to continuous conversation
    // capture and is not a prerequisite for Dictation.
    plan: plan.localNeuralExecution === 'daemon'
      ? { provider: 'recorded_audio' }
      : plan,
    runtimeSettings,
  };
}
