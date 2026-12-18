import { describe, expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/hostedConversation';

import {
  readLocalConversationVoiceSettings,
  voiceSettingsDefaults,
  voiceSettingsParse,
  writeLocalConversationVoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { OPENAI_REALTIME_DEFAULT_SETTINGS } from '../../../../../packages/plugins/openai/src/protocol/voice/settings';
import { XAI_REALTIME_DEFAULT_SETTINGS } from '../../../../../packages/plugins/xai/src/protocol/voice/settings';
import { tLoose } from '@/text';
import { projectVoiceProcessingDisclosures } from './projectVoiceProcessingDisclosures';
import { createVoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { PLUGIN_MANIFEST as authoredOpenaiManifest } from '../../../../../packages/plugins/openai/src/manifest';
import { projectBundledVoiceManifestContributions } from '@/voice/registry/bundledVoiceManifestProjection';
import { VoiceProviderContributionSchema, VoiceProviderSettingsPresentationFieldSchema, VoiceProviderSettingsSchema } from '../../../../../packages/protocol/src/plugins/contributions/voiceProviders';

const openaiManifest = PluginManifestV2Schema.parse(authoredOpenaiManifest);

/**
 * Resolves a projected disclosure exactly the way the Privacy view does, so the
 * assertions below read the copy a user actually sees rather than a key.
 */
function disclosureText(
  disclosure: string | Readonly<{ key: string; fallback: string }> | null | undefined,
): string {
  if (disclosure == null) return '';
  if (typeof disclosure === 'string') return disclosure;
  const translated = tLoose(disclosure.key);
  return translated === disclosure.key ? disclosure.fallback : translated;
}

describe('projectVoiceProcessingDisclosures', () => {
  it('includes selected local speech models instead of omitting their processing facts', () => {
    const config = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = writeLocalConversationVoiceSettings({ ...voiceSettingsDefaults, providerId: 'local_conversation' }, {
      ...config, stt: { ...config.stt, provider: 'local_neural' }, tts: { ...config.tts, provider: 'local_neural' },
    });
    const entries = projectVoiceProcessingDisclosures(voice).filter((entry) => entry.providerIds.includes('local_neural'));
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.facts?.audioDestination && entry.facts.processor && entry.facts.retention)).toBe(true);
  });
  it('admits complete privacy facts and explicit numeric stepper presentation at the contribution boundary', () => {
    const facts = { audioDestination: 'Endpoint', processor: 'Operator', retention: 'Account policy' };
    expect(VoiceProviderSettingsSchema.parse({ schemaVersion: 1, fields: [], privacyFacts: facts }).privacyFacts).toEqual(facts);
    expect(VoiceProviderSettingsSchema.safeParse({ schemaVersion: 1, fields: [], privacyFacts: { processor: 'Operator' } }).success).toBe(false);
    const field = { kind: 'number', path: 'messages', numericControl: 'stepper', step: 1, min: 0, max: 50, unitKey: 'messages' };
    expect(VoiceProviderSettingsPresentationFieldSchema.safeParse(field).success).toBe(true);
    expect(VoiceProviderSettingsPresentationFieldSchema.safeParse({ ...field, step: undefined }).success).toBe(false);
  });
  it('projects plugin-declared compact facts without inferring a vendor policy from its id', () => {
    const declaration = projectBundledVoiceManifestContributions(openaiManifest)[0]!.declaration;
    const registry = createVoiceProviderRegistry({
      bundledContributions: projectBundledVoiceManifestContributions(openaiManifest),
      bundledPresentations: [{ providerId: 'happier.voice.openai/realtime-openai', settingsSectionId: 'openai' }],
    });
    const entries = projectVoiceProcessingDisclosures(voiceSettingsParse({
      providerId: 'happier.voice.openai/realtime-openai',
    }), registry);
    expect(entries[0]?.facts).toEqual(declaration.settings?.privacyFacts);
    expect(entries[0]?.facts?.audioDestination).toBeDefined();
    expect(entries[0]?.facts?.processor).toBeDefined();
    expect(entries[0]?.facts?.retention).toBeDefined();
    const factsOnly = createVoiceProviderRegistry({
      bundledContributions: projectBundledVoiceManifestContributions({
        ...openaiManifest,
        contributes: { ...openaiManifest.contributes, voiceProviders: [{
          ...declaration,
          settings: VoiceProviderSettingsSchema.parse({ ...declaration.settings, privacyDisclosure: undefined }),
        }] },
      }),
      bundledPresentations: [{ providerId: 'happier.voice.openai/realtime-openai', settingsSectionId: 'openai' }],
    });
    expect(projectVoiceProcessingDisclosures(voiceSettingsParse({ providerId: 'happier.voice.openai/realtime-openai' }), factsOnly)[0]?.facts).toEqual(declaration.settings?.privacyFacts);
  });
  it('projects the selected conversation and explicit Dictation providers from their registries', () => {
    const voice = voiceSettingsParse({
      ...voiceSettingsDefaults,
      providerId: 'happier.voice.elevenlabs/realtime-elevenlabs',
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit',
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'happier.voice.google/gemini-stt',
        },
      },
    });

    const disclosures = projectVoiceProcessingDisclosures(voice);

    expect(disclosures.map((entry) => entry.providerIds)).toEqual([
      ['happier.voice.elevenlabs/realtime-elevenlabs'],
      ['happier.voice.google/gemini-stt'],
    ]);
  });

  it('discloses audio, context and tools for both OpenAI conversation modes', () => {
    const providerId = 'happier.voice.openai/realtime-openai';
    const disclosures = projectVoiceProcessingDisclosures(voiceSettingsParse({
      providerId,
      providers: { [providerId]: { schemaVersion: 1, config: OPENAI_REALTIME_DEFAULT_SETTINGS } },
    }));
    const text = disclosureText(disclosures.find(entry => entry.providerIds.includes(providerId))?.disclosure);
    expect(text).toMatch(/audio and conversation content/iu);
    expect(text).toMatch(/directly to OpenAI over WebRTC/iu);
    expect(text).toMatch(/custom endpoint sends audio and conversation content directly to the selected Provider connection/iu);
    expect(text).toMatch(/context, tool definitions, and tool results/iu);
  });

  it('discloses the hosted bridge and its processors for Happier Voice', () => {
    const disclosures = projectVoiceProcessingDisclosures(voiceSettingsParse({ providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID }));
    const text = disclosureText(disclosures.find(entry => entry.providerIds.includes(HAPPIER_HOSTED_VOICE_PROVIDER_ID))?.disclosure);
    expect(text).toMatch(/voice bridge and its speech and model providers/iu);
    expect(text).toMatch(/end-to-end encryption/iu);
    expect(text).toMatch(/context, tool definitions, and tool results/iu);
  });

  it('projects the complete Grok processing boundary from the privacy owner', () => {
    const providerId = 'happier.voice.xai/realtime-grok';
    const disclosures = projectVoiceProcessingDisclosures(voiceSettingsParse({
      providerId,
      providers: {
        [providerId]: { schemaVersion: 1, config: XAI_REALTIME_DEFAULT_SETTINGS },
      },
    }));

    const disclosure = disclosures.find((entry) => entry.providerIds.includes(providerId));
    const text = typeof disclosure?.disclosure === 'string'
      ? disclosure.disclosure
      : disclosure?.disclosure?.fallback;
    expect(text).toMatch(/audio/iu);
    expect(text).toMatch(/context/iu);
    expect(text).toMatch(/client-tool definitions/iu);
    expect(text).toMatch(/delegated results/iu);
    expect(text).toMatch(/server and relay do not carry live audio/iu);
    expect(text).toMatch(/may retain/iu);
    expect(text).toMatch(/context-sharing controls are separate/iu);
  });

  it('merges one provider selected for the same role by Dictation and Local Voice', () => {
    const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = voiceSettingsParse({
      ...writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
        ...local,
        stt: { ...local.stt, provider: 'happier.voice.google/gemini-stt' },
        tts: { ...local.tts, provider: 'happier.voice.google/google-cloud-tts' },
      }),
      providerId: 'local_conversation',
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'same_as_local',
      },
    });

    const disclosures = projectVoiceProcessingDisclosures(voice);

    // Gemini STT is selected twice (Dictation and Local Voice) but discloses once;
    // Google Cloud TTS is a distinct role and keeps its own disclosure.
    expect(disclosures.map((entry) => [entry.providerIds, entry.roles])).toEqual([
      [['happier.voice.google/gemini-stt'], ['stt']],
      [['happier.voice.google/google-cloud-tts'], ['tts']],
    ]);
  });

  it('tells an STT-only Google selection only that audio leaves for transcription', () => {
    const voice = voiceSettingsParse({
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit',
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'happier.voice.google/gemini-stt',
        },
      },
    });

    const google = projectVoiceProcessingDisclosures(voice)
      .filter((entry) => entry.providerIds.includes('happier.voice.google/gemini-stt'));

    expect(google.map((entry) => entry.roles)).toEqual([['stt']]);
    const text = disclosureText(google[0]?.disclosure);
    expect(text).toMatch(/transcription/iu);
    expect(text).toMatch(/audio/iu);
    // No speech synthesis happens for an STT-only selection, so the disclosure
    // must not claim reply text is transmitted to a synthesis service.
    expect(text).not.toMatch(/text-to-speech/iu);
    expect(text).not.toMatch(/text sent for speech/iu);
  });

  it('tells a TTS-only Google selection only that reply text leaves for speech', () => {
    const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = voiceSettingsParse({
      ...writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
        ...local,
        stt: { ...local.stt, provider: 'device' },
        tts: { ...local.tts, provider: 'happier.voice.google/google-cloud-tts' },
      }),
      providerId: 'local_conversation',
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'same_as_local',
      },
    });

    const google = projectVoiceProcessingDisclosures(voice)
      .filter((entry) => entry.providerIds.includes('happier.voice.google/google-cloud-tts'));

    expect(google.map((entry) => entry.roles)).toEqual([['tts']]);
    const text = disclosureText(google[0]?.disclosure);
    expect(text).toMatch(/text-to-speech/iu);
    // No microphone audio reaches Google for a TTS-only selection.
    expect(text).not.toMatch(/audio/iu);
    expect(text).not.toMatch(/transcription/iu);
  });

  it('carries the plugin-declared fallback prose so an unresolvable key never becomes the disclosure', () => {
    const providerId = 'fixture.voice/transcription';
    const privacyDisclosure = {
      key: 'fixture.voice.transcription.privacy.unregistered',
      fallback: 'Fixture transcription audio stays within the declared speech processing boundary.',
    };
    const declaration = VoiceProviderContributionSchema.parse({
      id: 'transcription', title: 'Transcription fixture', kind: 'speech',
      roles: ['dictation_stt'], platforms: ['web'],
      settings: { schemaVersion: 2, fields: [{
        id: 'model', title: 'Model', default: 'fixture-model',
        schema: { type: 'string', minLength: 1, maxLength: 128 }, presentation: { control: 'text' },
      }], privacyDisclosure },
    });
    const registry = createVoiceProviderRegistry({
      bundledContributions: [{ pluginId: 'fixture.voice', providerId, declaration }],
      bundledPresentations: [{ providerId, settingsSectionId: 'fixture-transcription',
        createSettingsSpec: () => ({ titleKey: 'fixture.transcription', subtitleKey: '', detailKey: '',
          iconName: 'mic', fields: [{ fieldId: 'model', titleKey: 'fixture.model', subtitleKey: '' }], test: null }),
      }],
    });
    const voice = voiceSettingsParse({
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit',
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: providerId,
        },
      },
    });

    const [projected] = projectVoiceProcessingDisclosures(voice, registry)
      .filter((entry) => entry.providerIds.includes(providerId));
    const disclosure = projected?.disclosure;

    // Externally installed voice plugins register no translations with the host
    // bundle, so their declared fallback prose is the only thing between the user
    // and a raw i18n key rendered as their privacy statement. The conversation role
    // already forwards the declaration verbatim; the speech roles must not collapse
    // it to the key.
    expect(tLoose(privacyDisclosure.key)).toBe(privacyDisclosure.key);
    expect(disclosure).toEqual(privacyDisclosure);
    expect(disclosureText(disclosure)).toBe(privacyDisclosure.fallback);
  });

  it('projects only the selected OpenAI-compatible Dictation STT role', () => {
    const voice = voiceSettingsParse({
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit',
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'happier.voice.openai-compat/stt',
        },
      },
    });

    const disclosures = projectVoiceProcessingDisclosures(voice);
    const openAiCompat = disclosures.filter((entry) => entry.providerIds.includes('happier.voice.openai-compat/stt'));

    expect(openAiCompat).toEqual([expect.objectContaining({
      roles: ['stt'],
      titleKey: 'settingsVoice.local.openaiCompatStt.provider.title',
      disclosure: {
        key: 'settingsVoice.realtimeProviders.speechProcessing.openAiCompatStt',
        fallback: expect.stringContaining('Audio for transcription is sent'),
      },
    })]);
    expect(openAiCompat.some((entry) => entry.roles.includes('tts'))).toBe(false);
    const text = disclosureText(openAiCompat[0]?.disclosure);
    expect(text).toMatch(/audio for transcription/iu);
    expect(text).not.toMatch(/speech synthesis/iu);
  });

  it('keeps selected device STT and TTS processing disclosures role-specific', () => {
    const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = voiceSettingsParse({
      ...writeLocalConversationVoiceSettings(voiceSettingsDefaults, {
        ...local,
        stt: { ...local.stt, provider: 'device' },
        tts: { ...local.tts, provider: 'device' },
      }),
      providerId: 'local_conversation',
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'same_as_local',
      },
    });

    const device = projectVoiceProcessingDisclosures(voice)
      .filter((entry) => entry.providerIds.includes('device'));

    expect(device).toEqual([
      expect.objectContaining({
        roles: ['stt'],
        titleKey: 'settingsVoice.local.deviceStt',
        disclosure: {
          key: 'settingsVoice.realtimeProviders.speechProcessing.deviceStt',
          fallback: 'settingsVoice.realtimeProviders.speechProcessing.deviceStt',
        },
      }),
      expect.objectContaining({
        roles: ['tts'],
        titleKey: 'settingsVoice.local.deviceTts',
        disclosure: {
          key: 'settingsVoice.realtimeProviders.speechProcessing.deviceTts',
          fallback: 'settingsVoice.realtimeProviders.speechProcessing.deviceTts',
        },
      }),
    ]);
  });
});
