import { buildQualifiedPluginContributionKey, createPluginContributionIdentity } from '../../plugins/contributionIdentity.js';
import type { VoiceProviderContribution, VoiceProviderSettingField } from '../../plugins/contributions/voiceProviders.js';

export const HAPPIER_HOSTED_VOICE_IDENTITY = createPluginContributionIdentity({
  pluginId: 'happier.voice.builtin',
  localId: 'hosted-realtime-bridge',
});
export const HAPPIER_HOSTED_VOICE_PROVIDER_ID = buildQualifiedPluginContributionKey(HAPPIER_HOSTED_VOICE_IDENTITY);

/** Shared configuration for the OpenAI-compatible realtime engine. */
export const OPENAI_REALTIME_VOICE_ENGINE_FIELDS: readonly VoiceProviderSettingField[] = [
  {
    id: 'model',
    title: { key: 'bundledPlugins.shared.model', fallback: 'Model' },
    schema: {
      type: 'object',
      oneOf: [{
        type: 'object',
        properties: {
          kind: { const: 'pinned' },
          id: { type: 'string', minLength: 1, maxLength: 128 },
        },
        required: ['kind', 'id'],
        additionalProperties: false,
      }, {
        type: 'object',
        properties: {
          kind: { const: 'moving_alias' },
          id: { const: 'gpt-realtime' },
        },
        required: ['kind', 'id'],
        additionalProperties: false,
      }],
    },
    default: { kind: 'pinned', id: 'gpt-realtime-2.1' },
    presentation: { control: 'json' },
  }, {
    id: 'voice',
    title: { key: 'bundledPlugins.shared.voice', fallback: 'Voice' },
    schema: { type: 'string', minLength: 1, maxLength: 128 },
    default: 'marin',
    presentation: { control: 'text' },
  }, {
    id: 'instructions',
    title: { key: 'bundledPlugins.shared.instructions', fallback: 'Instructions' },
    schema: { type: 'string', maxLength: 10_000 },
    default: '',
    presentation: { control: 'textarea' },
  }, {
    id: 'turnDetection',
    title: { key: 'bundledPlugins.shared.turnDetection', fallback: 'Turn detection' },
    schema: { type: 'string', enum: ['server_vad', 'semantic_vad', 'manual'] },
    default: 'server_vad',
    presentation: {
      control: 'select',
      options: [
        { value: 'server_vad', title: { key: 'bundledPlugins.shared.serverVoiceActivityDetection', fallback: 'Server voice activity detection' } },
        { value: 'semantic_vad', title: { key: 'bundledPlugins.shared.semanticVoiceActivityDetection', fallback: 'Semantic voice activity detection' } },
        { value: 'manual', title: { key: 'bundledPlugins.shared.manual', fallback: 'Manual' } },
      ],
    },
  }, {
    id: 'inputTranscriptionModel',
    title: { key: 'bundledPlugins.shared.inputTranscriptionModel', fallback: 'Input transcription model' },
    schema: { type: 'string', maxLength: 128 },
    default: '',
    presentation: { control: 'text' },
  },
];

export const HAPPIER_HOSTED_VOICE_SELECTION = Object.freeze({
  id: 'happier',
  modeId: 'happier',
  order: 10,
  titleKey: 'settingsVoice.mode.happier',
  subtitleKey: 'settingsVoice.mode.happierSubtitle',
});

// This built-in declaration also ships in sandboxed browser guests. Manifest
// admission can compile JSON Schemas, but importing these source facts cannot.
const declaration: Extract<VoiceProviderContribution, { kind: 'conversation' }> = {
  id: HAPPIER_HOSTED_VOICE_IDENTITY.localId,
  kind: 'conversation',
  title: { key: HAPPIER_HOSTED_VOICE_SELECTION.titleKey, fallback: 'Happier Voice' },
  mark: { kind: 'icon', name: 'mic' },
  roles: ['conversation_stt', 'conversation_tts', 'realtime_conversation', 'turn_control'],
  platforms: ['web', 'ios', 'android'],
  capabilities: { turn: { cancelResponse: true, bargeIn: true, clearInput: true, holdToTalk: true, textReplies: true } },
  client: { artifactId: 'voice-runtime-web', exportName: 'activate' },
  settings: {
    schemaVersion: 1,
    fields: [...OPENAI_REALTIME_VOICE_ENGINE_FIELDS],
    privacyDisclosure: 'Happier Voice sends audio and conversation content to the Happier voice bridge and its speech and model providers. Those providers can process the content outside Happier’s end-to-end encryption. Enabled Voice context, tool definitions, and tool results may also be shared with these processors.',
    // The privacy path names where audio goes from these facts; without them it reads as staying on the device.
    privacyFacts: {
      audioDestination: { key: 'settingsVoice.pages.dictation.hostedTitle', fallback: 'Happier Voice' },
      processor: { key: 'settingsVoice.pages.dictation.hostedTitle', fallback: 'Happier Voice' },
      retention: { key: 'settingsVoice.pages.privacy.servicePolicy', fallback: 'Follows your service account settings and terms.' },
    },
  },
};

export const HAPPIER_HOSTED_VOICE_CONTRIBUTION = Object.freeze({
  ...HAPPIER_HOSTED_VOICE_IDENTITY,
  providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
  declaration,
});
