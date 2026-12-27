import {
  createOpenAiCompatSttVoiceSettingsSpec,
  createOpenAiCompatTtsVoiceSettingsSpec,
} from './settings.js';

export const OPENAI_COMPAT_STT_PRESENTATION = Object.freeze({
  providerId: 'happier.voice.openai-compat/stt',
  settingsSectionId: 'voice.stt.openai_compat',
  settingsSpec: createOpenAiCompatSttVoiceSettingsSpec(),
  createSettingsSpec: createOpenAiCompatSttVoiceSettingsSpec,
});

export const OPENAI_COMPAT_TTS_PRESENTATION = Object.freeze({
  providerId: 'happier.voice.openai-compat/tts',
  settingsSectionId: 'voice.tts.openai_compat',
  settingsSpec: createOpenAiCompatTtsVoiceSettingsSpec(),
  createSettingsSpec: createOpenAiCompatTtsVoiceSettingsSpec,
});

export const VOICE_PROVIDER_PRESENTATIONS = Object.freeze([OPENAI_COMPAT_STT_PRESENTATION, OPENAI_COMPAT_TTS_PRESENTATION]);
