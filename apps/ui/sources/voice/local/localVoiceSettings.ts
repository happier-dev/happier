import { getDefaultModelPackId, getModelPackCatalogEntry, resolveSttModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import {
  VoiceLocalSttSchema,
  type VoiceLocalSttSettings,
} from '@/sync/domains/settings/voiceLocalSttSettings';
import {
  VoiceLocalTtsSchema,
  type VoiceLocalTtsSettings,
} from '@/sync/domains/settings/voiceLocalTtsSettings';
import {
  DEFAULT_ADAPTIVE_INTERRUPTION_IGNORED_PHRASES,
  type AdaptiveInterruptionConfig,
} from '@/voice/runtime/input/resolveBackchannelDecision';
import {
  readLocalConversationVoiceSettings,
  readVoiceProviderSettingsConfig,
  voiceSettingsParse,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { resolveVoiceProviderIdFromSettings } from '@/voice/settings/resolveVoiceProviderId';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';

export function resolveLocalVoiceAdapterSettings(settings: any): {
  adapterId: 'local_conversation';
  config: ReturnType<typeof readLocalConversationVoiceSettings>;
} {
  return resolveLocalVoiceAdapterSettingsFromVoice(voiceSettingsParse(settings?.voice));
}

/** Already-normalized Voice inputs retain provider-owned config validation without repeating root migration. */
export function resolveLocalVoiceAdapterSettingsFromVoice(voice: VoiceSettings) {
  const config = readLocalConversationVoiceSettings(voice);
  return {
    adapterId: 'local_conversation' as const,
    config: voice.spokenReplies === undefined ? config
      : { ...config, tts: { ...config.tts, autoSpeakReplies: voice.spokenReplies !== 'off' } },
  };
}

export function resolveLocalVoiceSttRequestedPackId(assetId: string | null): string | null {
  return normalizeNonEmptyString(assetId) ?? getDefaultModelPackId('stt_sherpa');
}

export function resolveLocalVoiceDaemonSttPackId(assetId: string | null, language: string | null): string | null {
  return resolveSttModelPackId(resolveLocalVoiceSttRequestedPackId(assetId), language, false);
}

/** The chosen speech model, by its name, and the language it was asked for and can't recognise. */
export type UnrecognisedSpeechLanguage = Readonly<{ model: string; language: string }>;

export function resolveLocalVoiceDaemonSpeechModels(
  voice: VoiceSettings,
  roles: Readonly<{ recognition: boolean; synthesis: boolean; capturePurpose?: 'conversation' | 'dictation'; platformOs?: string }>,
) {
  const { config } = resolveLocalVoiceAdapterSettingsFromVoice(voice);
  const stt = parseLocalVoiceSttSettings(config.stt);
  const tts = parseLocalVoiceTtsSettings(config.tts);
  const requireStt = roles.recognition && stt.provider === 'local_neural'
    && resolveLocalNeuralExecutionPolicy({ requestedExecution: stt.localNeural.execution, platformOs: roles.platformOs }).preferredExecution === 'daemon';
  const requireTts = roles.synthesis && tts.provider === 'local_neural'
    && resolveLocalNeuralExecutionPolicy({ requestedExecution: tts.localNeural.execution, platformOs: roles.platformOs }).preferredExecution === 'daemon';
  const { assetId } = stt.localNeural;
  const language = roles.capturePurpose === 'dictation' ? voice.dictation.language : stt.localNeural.language;
  const selectedSttPackId = requireStt
    ? resolveLocalVoiceDaemonSttPackId(assetId, language)
    : assetId;
  const sttLanguageUnavailable = requireStt && selectedSttPackId === null;
  const requestedPackId = sttLanguageUnavailable ? resolveLocalVoiceSttRequestedPackId(assetId) : null;
  const requestedPack = requestedPackId ? getModelPackCatalogEntry(requestedPackId) : null;
  const unrecognisedSpeechLanguage: UnrecognisedSpeechLanguage | null = requestedPack && language
    ? { model: requestedPack.displayName, language } : null;
  return {
    selectedSttPackId, selectedTtsPackId: tts.localNeural.assetId, requireStt, requireTts,
    sttLanguageUnavailable, unrecognisedSpeechLanguage,
  };
}

export function readLocalConversationSettingsFromAccountSettings(settings: any) {
  return readLocalConversationVoiceSettings(voiceSettingsParse(settings?.voice));
}

export function isLocalVoiceProviderSelected(settings: any): boolean {
  const providerId = resolveVoiceProviderIdFromSettings(voiceSettingsParse(settings?.voice));
  return providerId === 'local_direct' || providerId === 'local_conversation';
}

export function parseLocalVoiceSttSettings(value: unknown): VoiceLocalSttSettings {
  return VoiceLocalSttSchema.parse(value ?? {});
}

export function parseLocalVoiceTtsSettings(value: unknown): VoiceLocalTtsSettings {
  return VoiceLocalTtsSchema.parse(value ?? {});
}

/** Effective playback options; nullable stored values remain unchanged. */
export function resolveLocalNeuralTtsOptions(localNeural: VoiceLocalTtsSettings['localNeural']): Readonly<{
  assetSetId: string | null;
  execution: VoiceLocalTtsSettings['localNeural']['execution'];
  model: string;
  speed: number;
  voiceId: string | null;
}> {
  return {
    assetSetId: typeof localNeural?.assetId === 'string' ? normalizeNonEmptyString(localNeural.assetId) : null,
    execution: localNeural?.execution ?? 'auto',
    model: typeof localNeural?.model === 'string' ? normalizeNonEmptyString(localNeural.model) ?? 'kokoro' : 'kokoro',
    speed: typeof localNeural?.speed === 'number' && Number.isFinite(localNeural.speed) ? localNeural.speed : 1,
    voiceId: typeof localNeural?.voiceId === 'string' ? normalizeNonEmptyString(localNeural.voiceId) : null,
  };
}

export function resolveLocalSttProvider(settings: any): VoiceLocalSttSettings['provider'] {
  const { config } = resolveLocalVoiceAdapterSettings(settings);
  return parseLocalVoiceSttSettings(config?.stt).provider;
}

/** Recognition is an STT fact. Reply language never supplies a recognition default. */
export function resolveLocalVoiceRecognitionLanguage(
  settings: unknown,
  capturePurpose: 'dictation' | 'conversation' = 'conversation',
): string | null {
  const voice = voiceSettingsParse(settings && typeof settings === 'object' && 'voice' in settings ? settings.voice : undefined);
  // Null explicitly requests this engine's default, not the conversation's language.
  if (capturePurpose === 'dictation') return normalizeNonEmptyString(voice.dictation.language);
  const { config } = resolveLocalVoiceAdapterSettingsFromVoice(voice);
  const stt = parseLocalVoiceSttSettings(config?.stt);
  const language = stt.provider === 'device' || stt.provider === 'local_neural'
    ? stt.localNeural.language
    : readVoiceProviderSettingsConfig(voice, stt.provider)?.language;
  return typeof language === 'string' ? normalizeNonEmptyString(language) : null;
}

export function isHandsFreeDeviceSttEnabled(settings: any): boolean {
  const { config } = resolveLocalVoiceAdapterSettings(settings);
  return config.stt.provider === 'device' && config.handsFree.enabled === true;
}

export function isVoiceBargeInEnabled(settings: any): boolean {
  const { config } = resolveLocalVoiceAdapterSettings(settings);
  return config?.tts?.bargeInEnabled === true;
}

export function resolveAdaptiveInterruptionConfig(): AdaptiveInterruptionConfig {
  // This is runtime policy, not a persisted setting. The local settings schema
  // intentionally has no adaptiveInterruption leaf or UI writer; keeping the
  // canonical defaults here avoids pretending an unknown, parsed-away field is
  // configurable.
  return {
    ignoredPhrases: DEFAULT_ADAPTIVE_INTERRUPTION_IGNORED_PHRASES,
  };
}

export function resolveLocalConversationControlSessionId(settings: any, sessionId: string): string {
  const { config } = resolveLocalVoiceAdapterSettings(settings);
  if (config.conversationMode === 'agent') {
    return VOICE_AGENT_GLOBAL_SESSION_ID;
  }
  return sessionId;
}
