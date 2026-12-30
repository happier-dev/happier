import releasedVoiceDefault from '@/sync/engine/settings/releasedVoiceDefault.v0.2.28.fixture.json';
import { describe, expect, it } from 'vitest';

import {
  VoiceProviderIdSchema,
  VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS,
  readLocalConversationVoiceSettings,
  writeLocalConversationVoiceSettings,
  readLocalDirectVoiceSettings,
  readVoiceProviderSettingsConfig,
  voiceSettingsDefaults,
  voiceSettingsParse,
} from './voiceSettings';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/hostedConversation';
import { capturedPredecessorVoice } from './voiceSettings.predecessorVectors';
import { DEFAULT_ELEVENLABS_VOICE_ID } from '../../../../../../packages/plugins/elevenlabs/src/protocol/voice/index';
import { settingsParse } from './settings';
import { normalizeVoiceSettingsLocalDelta } from './voiceSettingsPersistence';
import { resolveVoiceTurnStreamReadConfig } from '@/voice/agent/resolveVoiceTurnStreamReadConfig';
import { getDefaultModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

describe('voiceSettings', () => {
  it('round-trips a Local Voice connected account or pool without changing absent defaults', () => {
    const connectedServices = { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
    } };
    const parsed = settingsParse({ voice: { providers: { local_conversation: { schemaVersion: 1,
      config: { agent: { connectedServices } } } } } });
    expect(readLocalConversationVoiceSettings(parsed.voice).agent).toHaveProperty('connectedServices', connectedServices);
    expect(readLocalConversationVoiceSettings(settingsParse({}).voice).agent).not.toHaveProperty('connectedServices');
  });
  it('drops future Local Voice binding fields on stored read so unrelated settings remain writable', () => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const binding = { source: 'connected', selection: 'group', groupId: 'voice-pool' };
    const parsed = settingsParse({ voice: { providers: { local_conversation: { schemaVersion: 1,
      config: { agent: { connectedServices: { v: 2, future: true,
        bindingsByServiceId: { [serviceId]: { ...binding, future: true } } } } } } } } });
    const config = readLocalConversationVoiceSettings(parsed.voice);
    expect(config.agent.connectedServices).toEqual({ v: 2, bindingsByServiceId: { [serviceId]: binding } });
    expect(() => writeLocalConversationVoiceSettings(parsed.voice, { ...config, networkTimeoutMs: 20_000 })).not.toThrow();
  });
  it('preserves configured Voice retention, replay, segmentation and stream preferences without local ceilings', () => {
    const agent = { idleTtlSeconds: 28_800, bootstrapTimeoutMs: 600_000,
      replay: { strategy: 'recent_messages' as const, recentMessagesCount: 150 } };
    const streaming = { ttsChunkChars: 4_000, turnReadPollIntervalMs: 1_000,
      turnReadMaxEvents: 512, turnStreamTimeoutMs: 7_200_000 };
    const parsed = voiceSettingsParse({ providers: { local_conversation: { schemaVersion: 1,
      config: { agent: { ...agent, maxWarmRoots: 12 }, streaming, networkTimeoutMs: 500 } } } });
    const config = readLocalConversationVoiceSettings(parsed);
    expect(config.agent).toMatchObject(agent);
    expect(config.agent).not.toHaveProperty('maxWarmRoots');
    expect(config.streaming).toMatchObject(streaming);
    expect(config.networkTimeoutMs).toBe(500);
    // Blocking stream reads retired the polling delay (e7ce1707cea).
    expect(resolveVoiceTurnStreamReadConfig(config)).toEqual({
      maxEvents: 256,
    });
  });

  it('preserves the selected transcript and snippet counts without a separate disclosure-count cap', () => {
    const parsed = voiceSettingsParse({ privacy: { recentMessagesCount: 80 },
      ui: { updates: { snippetsMaxMessages: 20 } } });
    expect(parsed.privacy.recentMessagesCount).toBe(80);
    expect(parsed.ui.updates.snippetsMaxMessages).toBe(20);
  });

  it.each(['local_conversation', 'local_direct'] as const)('preserves a configured speech-request timeout beyond sixty seconds (%s)', (providerId) => {
    const parsed = voiceSettingsParse({
      providers: { [providerId]: { schemaVersion: 1, config: { networkTimeoutMs: 120_000 } } },
    });
    const config = providerId === 'local_conversation'
      ? readLocalConversationVoiceSettings(parsed)
      : readLocalDirectVoiceSettings(parsed);
    expect(config.networkTimeoutMs).toBe(120_000);
  });
  it('loads stored Account settings while dropping the never-shipped automatic machine key', () => {
    const parsed = settingsParse({
      voiceSettingsV1: {
        ...voiceSettingsDefaults,
        assistantLanguage: 'fr',
        executionMachine: { mode: 'fixed', machineId: 'chosen-machine', autoMachineId: 'stray-machine' },
      },
    });
    expect(parsed.voice.assistantLanguage).toBe('fr');
    expect(parsed.voice.executionMachine).toEqual({ mode: 'fixed', machineId: 'chosen-machine' });
  });
  it('defaults fresh Local Voice to device speech and preserves explicit endpoint selections', () => {
    const config = readLocalConversationVoiceSettings(voiceSettingsParse({}));
    expect(config.stt.provider).toBe('device');
    expect(config.tts.provider).toBe('device');
    const selected = readLocalConversationVoiceSettings(voiceSettingsParse({
      providers: { local_conversation: { schemaVersion: 1, config: {
        stt: { provider: 'happier.voice.openai-compat/stt' },
        tts: { provider: 'happier.voice.openai-compat/tts' },
      } } },
    }));
    expect(selected.stt.provider).toBe('happier.voice.openai-compat/stt');
    expect(selected.tts.provider).toBe('happier.voice.openai-compat/tts');
  });
  const elevenLabsProviderId = 'happier.voice.elevenlabs/realtime-elevenlabs';

  it.each(['off', 'on_demand', 'automatic'] as const)(
    'preserves the independent current UI context privacy mode %s',
    (currentUiContextMode) => {
      expect(voiceSettingsParse({
        privacy: { currentUiContextMode },
      }).privacy.currentUiContextMode).toBe(currentUiContextMode);
    },
  );

  it('shares which Session is open by default, and never more than asked for after an unknown choice', () => {
    expect(voiceSettingsParse({}).privacy.currentUiContextMode).toBe('automatic');
    expect(voiceSettingsParse({
      privacy: { currentUiContextMode: 'always' },
    }).privacy.currentUiContextMode).toBe('on_demand');
  });

  it('drops never-released conversation selections and envelopes at settings ingress', () => {
    const parsed = voiceSettingsParse({
      providerId: 'realtime_codex',
      providers: {
        realtime_codex: {
          schemaVersion: 2,
          config: { globalConnectedServices: null },
        },
      },
    });

    expect(parsed.providerId).toBeNull();
    expect(parsed.providers['happier.agent.codex/realtime-codex']).toEqual(
      voiceSettingsDefaults.providers['happier.agent.codex/realtime-codex'],
    );
    expect(parsed.providers).not.toHaveProperty('realtime_codex');
  });

  it('keeps a canonical provider envelope while dropping a never-released lookalike', () => {
    const parsed = voiceSettingsParse({
      providers: {
        realtime_codex: {
          schemaVersion: 2,
          config: { globalConnectedServices: null },
        },
        'happier.agent.codex/realtime-codex': {
          schemaVersion: 2,
          config: { globalConnectedServices: 'all' },
        },
      },
    });

    expect(parsed.providers['happier.agent.codex/realtime-codex']).toEqual({
      schemaVersion: 2,
      config: { globalConnectedServices: 'all' },
    });
    expect(parsed.providers).not.toHaveProperty('realtime_codex');
  });

  it('keeps an explicit canonical root speech envelope when contracting a colliding nested copy', () => {
    const speechProviderId = 'happier.voice.google/gemini-stt';
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      providers: {
        [speechProviderId]: {
          schemaVersion: 2,
          config: { model: 'default-root', language: '' },
        },
        local_conversation: {
          schemaVersion: 1,
          config: {
            stt: {
              provider: speechProviderId,
              providers: {
                [speechProviderId]: {
                  schemaVersion: 2,
                  config: { model: 'selected-nested', language: 'de' },
                },
              },
            },
          },
        },
      },
    });

    expect(parsed.providers[speechProviderId]).toEqual({
      schemaVersion: 2,
      config: { model: 'default-root', language: '' },
    });
    expect(readLocalConversationVoiceSettings(parsed).stt).not.toHaveProperty('providers');
  });

  it('does not recover an invalid explicit root speech envelope from a valid nested copy', () => {
    const speechProviderId = 'happier.voice.google/gemini-stt';
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      providers: {
        [speechProviderId]: {
          schemaVersion: 2,
          config: { model: null, language: '' },
        },
        local_direct: {
          schemaVersion: 1,
          config: {
            stt: {
              provider: speechProviderId,
              providers: {
                [speechProviderId]: {
                  schemaVersion: 2,
                  config: { model: 'nested-must-not-recover', language: 'de' },
                },
              },
            },
          },
        },
      },
    });

    expect(readVoiceProviderSettingsConfig(parsed, speechProviderId)).toBeNull();
    expect(readLocalDirectVoiceSettings(parsed).stt).not.toHaveProperty('providers');
  });

  it('does not promote an unshipped nested speech envelope into canonical root settings', () => {
    const speechProviderId = 'happier.voice.google/gemini-stt';
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      providers: {
        local_direct: {
          schemaVersion: 1,
          config: {
            stt: {
              provider: speechProviderId,
              providers: {
                [speechProviderId]: {
                  schemaVersion: 2,
                  config: { model: 'dev-only-nested', language: 'de' },
                },
              },
            },
          },
        },
      },
    });

    expect(readVoiceProviderSettingsConfig(parsed, speechProviderId)).toEqual({
      model: 'gemini-2.5-flash',
      language: '',
    });
  });

  it('imports released OpenAI-compatible role settings without inferring current-only authority', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          stt: {
            provider: 'openai_compat',
            openaiCompat: {
              baseUrl: 'http://localhost:8101/v1',
              insecureLocalOriginConsent: 'http://localhost:8101',
              insecureLocalConsentMachineId: 'machine-a',
              apiKey: null,
              model: 'legacy-whisper',
            },
          },
          tts: {
            provider: 'openai_compat',
          },
        },
        local_conversation: {
          tts: {
            provider: 'openai_compat',
            openaiCompat: {
              baseUrl: 'http://localhost:8102/v1',
              insecureLocalOriginConsent: 'http://localhost:8102',
              insecureLocalConsentMachineId: 'machine-b',
              apiKey: null,
              model: 'legacy-tts',
              voice: 'legacy-voice',
              format: 'wav',
            },
          },
        },
      },
    });

    expect(parsed.providers['happier.voice.openai-compat/stt']).toEqual({
      schemaVersion: 2,
      config: expect.objectContaining({
        baseUrl: 'http://localhost:8101/v1',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'legacy-whisper',
        language: '',
      }),
    });
    expect(parsed.providers['happier.voice.openai-compat/tts']).toEqual({
      schemaVersion: 2,
      config: expect.objectContaining({
        baseUrl: 'http://localhost:8102/v1',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'legacy-tts',
        voiceName: 'legacy-voice',
        format: 'wav',
      }),
    });
    expect(parsed.providers['happier.voice.openai-compat/stt']?.config).not.toHaveProperty('apiKey');
    expect(parsed.providers['happier.voice.openai-compat/tts']?.config).not.toHaveProperty('apiKey');
    const local = readLocalDirectVoiceSettings(parsed);
    expect(local.stt.provider).toBe('happier.voice.openai-compat/stt');
    expect(local.tts.provider).toBe('happier.voice.openai-compat/tts');
    expect(local.stt).not.toHaveProperty('openaiCompat');
    expect(local.tts).not.toHaveProperty('openaiCompat');
  });

  it('does not treat current-only speech fields as a released OpenAI-compatible configuration carrier', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          stt: {
            provider: 'openai_compat',
            baseUrl: 'http://current-only-stt.test/v1',
            insecureLocalOriginConsent: 'http://current-only-stt.test',
            insecureLocalConsentMachineId: 'machine-stt',
            language: 'de',
            model: 'current-only-whisper',
          },
          tts: {
            provider: 'openai_compat',
            baseUrl: 'http://current-only-tts.test/v1',
            insecureLocalOriginConsent: 'http://current-only-tts.test',
            insecureLocalConsentMachineId: 'machine-tts',
            model: 'current-only-tts',
            voice: 'current-only-voice',
            format: 'wav',
            maxInputCharacters: 123,
          },
        },
      },
    });

    expect(readVoiceProviderSettingsConfig(parsed, 'happier.voice.openai-compat/stt')).toEqual({
      baseUrl: '',
      insecureLocalOriginConsent: '',
      insecureLocalConsentMachineId: '',
      language: '',
      model: 'whisper-1',
    });
    expect(readVoiceProviderSettingsConfig(parsed, 'happier.voice.openai-compat/tts')).toEqual({
      baseUrl: '',
      insecureLocalOriginConsent: '',
      insecureLocalConsentMachineId: '',
      format: 'mp3',
      maxInputCharacters: 4096,
      model: 'tts-1',
      voiceName: 'alloy',
    });
  });

  it('stores credential references in the Voice settings owner', () => {
    const parsed = voiceSettingsParse({
      credentialBindings: [{
        contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
        credentialSlotId: 'api_key',
        credentialSource: { kind: 'savedSecret' },
        credentialBindings: { account: { api_key: 'saved-openai' } },
      }],
    });

    expect(parsed.credentialBindings).toEqual([{
      contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
      credentialSlotId: 'api_key',
      credentialSource: { kind: 'savedSecret' },
      credentialBindings: { account: { api_key: 'saved-openai' } },
    }]);
    const bindings = Array.from({ length: 80 }, (_, index) => ({
      contribution: { pluginId: `happier.voice.provider${index}`, localId: 'realtime' },
      credentialSlotId: 'api_key',
      credentialSource: { kind: 'savedSecret' as const },
      credentialBindings: { account: { api_key: `saved-provider-${index}` } },
    }));
    expect(voiceSettingsParse({ credentialBindings: bindings }).credentialBindings).toEqual(bindings);
    expect(voiceSettingsParse({
      credentialBindings: [
        {
          contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
          credentialSlotId: 'api_key', credentialSource: { kind: 'savedSecret' }, credentialBindings: {},
        },
        {
          contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
          credentialSlotId: 'api_key', credentialSource: { kind: 'savedSecret' }, credentialBindings: {},
        },
      ],
    }).credentialBindings).toEqual([]);
  });

  it('defaults to an explicitly unconfigured provider with canonical provider envelopes', () => {
    expect(voiceSettingsDefaults.providerId).toBe(null);
    expect(voiceSettingsDefaults.dictation).toEqual({
      sttBinding: 'explicit',
      language: null,
      stt: {
        provider: 'device',
        localNeural: expect.any(Object),
      },
    });
    expect(voiceSettingsDefaults.providers).toEqual(expect.objectContaining({
      [elevenLabsProviderId]: expect.objectContaining({ schemaVersion: 2 }),
      local_direct: expect.objectContaining({ schemaVersion: 1 }),
      local_conversation: expect.objectContaining({ schemaVersion: 1 }),
    }));
    expect(voiceSettingsDefaults.executionMachine).toEqual({
      mode: 'auto',
      machineId: null,
    });
    expect(voiceSettingsDefaults.welcome).toEqual({
      enabled: false,
      mode: 'immediate',
      templateId: null,
    });
    expect('adapters' in voiceSettingsDefaults).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(voiceSettingsDefaults, 'adapters')).toBe(false);
    expect(JSON.stringify(voiceSettingsDefaults)).not.toContain('"adapters"');
    expect(readLocalDirectVoiceSettings(voiceSettingsDefaults).stt).not.toHaveProperty('openaiCompat');
    expect(readLocalDirectVoiceSettings(voiceSettingsDefaults).tts).not.toHaveProperty('openaiCompat');
    expect(voiceSettingsDefaults.dictation.stt).not.toHaveProperty('openaiCompat');
  });

  it('persists the current qualified Dictation selection independently from provider configuration', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      providers: {
        local_conversation: {
          schemaVersion: 1,
          config: { stt: { provider: 'local_neural' } },
        },
      },
      dictation: {
        sttBinding: 'explicit',
        language: 'de-CH',
        stt: {
          provider: 'happier.voice.openai-compat/stt',
        },
      },
    });

    expect(parsed.dictation).toMatchObject({
      sttBinding: 'explicit',
      language: 'de-CH',
      stt: {
        provider: 'happier.voice.openai-compat/stt',
      },
    });
    expect(parsed.dictation.stt).not.toHaveProperty('openaiCompat');
    expect(parsed.dictation.stt).not.toHaveProperty('openaiCompat');
  });

  it.each([
    { label: 'overlong', language: 'x'.repeat(65) },
    { label: 'non-string', language: { malformed: true } },
  ])('preserves an explicit qualified Dictation provider when its $label language sibling is malformed', ({ language }) => {
    const provider = 'acme.voice/private-stt';
    const parsed = voiceSettingsParse({
      dictation: {
        sttBinding: 'explicit',
        language,
        stt: { provider },
      },
    });

    expect(parsed.dictation).toMatchObject({
      sttBinding: 'explicit',
      language: null,
      stt: { provider },
    });
    expect(parsed.dictation.stt.provider).not.toBe('device');
  });

  it('rejects only a malformed Dictation STT sibling while preserving valid binding and language fields', () => {
    const parsed = voiceSettingsParse({
      dictation: {
        sttBinding: 'same_as_local',
        language: 'de-CH',
        stt: { provider: '' },
      },
    });

    expect(parsed.dictation).toMatchObject({
      sttBinding: 'same_as_local',
      language: 'de-CH',
      stt: voiceSettingsDefaults.dictation.stt,
    });
  });

  it('opens setup for the hosted selection saved by default in 0.2.28', () => {
    expect(voiceSettingsParse(releasedVoiceDefault).providerId).toBeNull();
    expect(voiceSettingsParse({ ...releasedVoiceDefault, providerId: 'off' }).providerId).toBeNull();
  });

  it('reopens a saved 0.3 Happier Voice selection alongside retained 0.2 settings', () => {
    const current = voiceSettingsParse({
      ...releasedVoiceDefault,
      providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID,
    });
    expect(current.providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    expect(voiceSettingsParse(JSON.parse(JSON.stringify(current))).providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
  });

  it('keeps the released ElevenLabs selection without a Hosted adapter or with own billing', () => {
    expect(voiceSettingsParse({ providerId: 'realtime_elevenlabs' }).providerId).toBe(elevenLabsProviderId);

    const customized = voiceSettingsParse({
      providerId: 'realtime_elevenlabs',
      adapters: {
        realtime_elevenlabs: {
          billingMode: 'byo',
          tts: { voiceId: 'EST9Ui6982FZPSi7gCHi' },
          byo: { agentId: 'agent-123', apiKey: null },
        },
      },
    });
    expect(customized.providerId).toBe(elevenLabsProviderId);
    expect(readVoiceProviderSettingsConfig(customized, elevenLabsProviderId)).toMatchObject({
      tts: { voiceId: 'hpp4J3VqNfWAUOO0d1Us' },
    });
  });

  it.each([
    ['happier', null],
    ['byo', elevenLabsProviderId],
  ])('reads a 0.2 choice paid as %s once, and keeps the own ElevenLabs key and Agent', (billingMode, providerId) => {
    const voice = structuredClone(capturedPredecessorVoice('e2ee')) as { adapters: { realtime_elevenlabs: Record<string, unknown> } };
    voice.adapters.realtime_elevenlabs.billingMode = billingMode;

    const account = settingsParse({ voice });
    // The stored 0.2 value stays until the next save, and the saved form is read again.
    for (const read of [voiceSettingsParse(voice), account.voice, voiceSettingsParse(account.voiceSettingsV1), voiceSettingsParse(account.voice)]) {
      expect(read.providerId).toBe(providerId);
    }
    expect(readVoiceProviderSettingsConfig(account.voice, elevenLabsProviderId)).toMatchObject({ billingMode: 'byo', agentId: 'agent-real' });
    expect(voiceSettingsParse({ ...account.voice, providerId: elevenLabsProviderId }).providerId).toBe(elevenLabsProviderId);
  });

  it('leaves another 0.2 selection alone when only the unused ElevenLabs block says Happier', () => {
    const voice = structuredClone(capturedPredecessorVoice('plain')) as { adapters: { realtime_elevenlabs: Record<string, unknown> } };
    voice.adapters.realtime_elevenlabs.billingMode = 'happier';
    expect(voiceSettingsParse({ ...voice, providerId: 'local_conversation' }).providerId).toBe('local_conversation');
    expect(voiceSettingsParse({ ...voice, providerId: 'off' }).providerId).toBeNull();
  });

  it.each(['another-voice', 'hpp4J3VqNfWAUOO0d1Us'])('keeps voice %s when a 0.2 Hosted selection needs setup', (voiceId) => {
    const parsed = voiceSettingsParse({ providerId: 'realtime_elevenlabs', ui: {}, privacy: {},
      adapters: { realtime_elevenlabs: { tts: { voiceId } }, local_direct: {}, local_conversation: {} } });
    expect(parsed.providerId).toBeNull();
    expect(readVoiceProviderSettingsConfig(parsed, elevenLabsProviderId)).toMatchObject({ tts: { voiceId } });
  });

  it.each([
    { schemaVersion: 2, providerId: elevenLabsProviderId, billingMode: 'happier' },
    { schemaVersion: 3, providerId: elevenLabsProviderId, billingMode: 'happier' },
    { schemaVersion: 3, providerId: 'local_conversation', billingMode: 'byo' },
  ])('keeps ElevenLabs v$schemaVersion ($billingMode) and the selected service when editing spoken replies', ({
    schemaVersion, providerId, billingMode,
  }) => {
    const envelope = { schemaVersion, config: {
      billingMode, agentId: 'saved-agent', tts: { voiceId: 'EST9Ui6982FZPSi7gCHi' }, future: { choice: true },
    } };
    const current = settingsParse({ voiceSettingsV1: { providerId, providers: { [elevenLabsProviderId]: envelope } } });
    const delta = normalizeVoiceSettingsLocalDelta({ voice: { ...current.voice, spokenReplies: 'off' as const } }, current);
    const reopened = settingsParse(JSON.parse(JSON.stringify({ ...current, ...delta })));

    expect(reopened.voice.spokenReplies).toBe('off');
    expect(reopened.voice.providerId).toBe(providerId);
    expect(reopened.voice.providers[elevenLabsProviderId]).toEqual(envelope);
  });

  it('does not expose legacy adapters on canonical parse results while preserving legacy boundary migration', () => {
    const canonical = voiceSettingsParse({ providerId: 'realtime_elevenlabs' });

    expect('adapters' in canonical).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(canonical, 'adapters')).toBe(false);
    expect(voiceSettingsParse(canonical).providerId).toBe(elevenLabsProviderId);

    const migrated = voiceSettingsParse({
      providerId: 'local_conversation',
      adapters: {
        local_conversation: {
          conversationMode: 'agent',
          networkTimeoutMs: 31_000,
        },
      },
    });
    expect(readLocalConversationVoiceSettings(migrated)).toMatchObject({
      conversationMode: 'agent',
      networkTimeoutMs: 31_000,
    });
    expect('adapters' in migrated).toBe(false);
  });

  it('migrates language, welcome, and execution-machine ownership exactly once', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      assistantLanguage: 'en',
      adapters: {
        realtime_elevenlabs: {
          assistantLanguage: 'fr',
          welcome: { enabled: true, mode: 'on_first_turn', templateId: 'eleven' },
        },
        local_conversation: {
          agent: {
            machineTargetMode: 'fixed',
            machineTargetId: 'machine-1',
            autoTargetMachineId: 'machine-old',
            welcome: { enabled: true, mode: 'immediate', templateId: 'local' },
          },
        },
      },
    });

    expect(parsed.assistantLanguage).toBe('en');
    expect(parsed.welcome).toEqual({ enabled: true, mode: 'immediate', templateId: 'local' });
    expect(parsed.executionMachine).toEqual({
      mode: 'fixed',
      machineId: 'machine-1',
    });
    expect(JSON.stringify(parsed)).not.toContain('machineTargetMode');
    expect(JSON.stringify(parsed.providers[elevenLabsProviderId].config)).not.toContain('assistantLanguage');
  });

  it('migrates the legacy assistant language only when the canonical root field is absent', () => {
    const migrated = voiceSettingsParse({
      adapters: {
        realtime_elevenlabs: { assistantLanguage: 'fr' },
      },
    });
    expect(migrated.providers[elevenLabsProviderId]).toMatchObject({
      schemaVersion: 2,
      config: expect.any(Object),
    });
    expect(migrated.assistantLanguage).toBe('fr');

    expect(voiceSettingsParse({
      assistantLanguage: null,
      adapters: {
        realtime_elevenlabs: { assistantLanguage: 'fr' },
      },
    }).assistantLanguage).toBe(null);
  });

  it('preserves valid unknown provider envelopes without selecting or interpreting them', () => {
    const providerId = 'acme.voice/future-vendor';
    const unknown = {
      schemaVersion: 7,
      config: { nested: ['value', 3, true, null], future: { flag: 'kept' } },
    };
    const parsed = voiceSettingsParse({
      providerId,
      providers: { [providerId]: unknown },
    });

    expect(parsed.providerId).toBe(providerId);
    expect(parsed.providers[providerId]).toEqual(unknown);
    expect(JSON.parse(JSON.stringify(parsed)).providers[providerId]).toEqual(unknown);
  });

  it('reclaims an inert legacy bundled-provider envelope after the same owner is restored', () => {
    const parsed = voiceSettingsParse({
      providerId: 'realtime_elevenlabs',
      providers: {
        realtime_elevenlabs: {
          schemaVersion: 1,
          config: {
            assistantLanguage: 'fr',
            billingMode: 'byo',
            welcome: { enabled: true, mode: 'on_first_turn', templateId: 'restored' },
          },
        },
      },
    });

    expect(parsed.assistantLanguage).toBe('fr');
    expect(parsed.welcome).toEqual({ enabled: true, mode: 'on_first_turn', templateId: 'restored' });
    expect(parsed.providers[elevenLabsProviderId].config).toMatchObject({ billingMode: 'byo' });
    expect(parsed.providers[elevenLabsProviderId].config).not.toHaveProperty('assistantLanguage');
    expect(parsed.providers[elevenLabsProviderId].config).not.toHaveProperty('welcome');
  });

  it('keeps a legacy credential envelope migration-only until the credential store confirms import', () => {
    const legacySecret = { _isSecretValue: true as const, value: 'xi_legacy' };
    const parsed = voiceSettingsParse({
      providerId: 'realtime_elevenlabs',
      providers: {
        realtime_elevenlabs: {
          schemaVersion: 1,
          config: {
            assistantLanguage: 'fr',
            billingMode: 'byo',
            welcome: { enabled: true, mode: 'on_first_turn', templateId: 'legacy' },
            byo: { agentId: 'agent_1', apiKey: legacySecret },
          },
        },
      },
    });

    expect(parsed.assistantLanguage).toBe('fr');
    expect(parsed.welcome).toEqual({ enabled: true, mode: 'on_first_turn', templateId: 'legacy' });
    expect(parsed.providers[elevenLabsProviderId]).toEqual({
      schemaVersion: 1,
      config: expect.objectContaining({ byo: { agentId: 'agent_1', apiKey: legacySecret } }),
    });
  });

  it('does not discard an unselected legacy provider welcome while its credential still needs import', () => {
    const parsed = voiceSettingsParse({
      providerId: null,
      providers: {
        realtime_elevenlabs: {
          schemaVersion: 1,
          config: {
            billingMode: 'byo',
            welcome: { enabled: true, mode: 'on_first_turn', templateId: 'later' },
            byo: {
              agentId: 'agent_1',
              apiKey: { _isSecretValue: true, value: 'xi_legacy' },
            },
          },
        },
      },
    });

    expect(parsed.welcome).toEqual({ enabled: false, mode: 'immediate', templateId: null });
    expect(parsed.providers[elevenLabsProviderId].config).toMatchObject({
      welcome: { enabled: true, mode: 'on_first_turn', templateId: 'later' },
    });
  });

  it('preserves malformed known-provider config as inert instead of replacing it with runnable defaults', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      providers: {
        local_conversation: {
          schemaVersion: 1,
          config: { conversationMode: 'not-a-real-mode', futureField: true },
        },
      },
    });

    expect(parsed.providers.local_conversation).toEqual({
      schemaVersion: 1,
      config: { conversationMode: 'not-a-real-mode', futureField: true },
    });
  });

  it('migrates missing legacy providers without overwriting canonical provider envelopes', () => {
    const providerId = 'acme.voice/future-vendor';
    const parsed = voiceSettingsParse({
      providers: {
        [providerId]: { schemaVersion: 4, config: { preserved: true } },
      },
      adapters: {
        local_direct: { networkTimeoutMs: 32_000 },
      },
    });

    expect(parsed.providers[providerId]).toEqual({ schemaVersion: 4, config: { preserved: true } });
    expect(parsed.providers.local_direct.config).toHaveProperty('networkTimeoutMs', 32_000);
  });

  it('opens setup for a legacy provider block with an omitted mode and unknown customization', () => {
    const parsed = voiceSettingsParse({
      providerId: 'realtime_elevenlabs',
      ui: {},
      privacy: {},
      adapters: {
        realtime_elevenlabs: { futureCustomization: true },
        local_direct: {},
        local_conversation: {},
      },
    });

    // A 0.2 block without a stored mode was paid by Happier.
    expect(parsed.providerId).toBeNull();
  });

  it('does not migrate an inactive realtime welcome preference onto local-direct voice', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        realtime_elevenlabs: {
          welcome: { enabled: true, mode: 'on_first_turn', templateId: 'realtime-only' },
        },
        local_direct: {},
      },
    });

    expect(parsed.welcome).toEqual({ enabled: false, mode: 'immediate', templateId: null });
  });

  it('rejects prototype-reserved provider identifiers at the open settings boundary', () => {
    expect(VoiceProviderIdSchema.safeParse('constructor').success).toBe(false);
    expect(VoiceProviderIdSchema.safeParse('prototype').success).toBe(false);
  });

  it('preserves a canonical external provider selection and envelope', () => {
    const providerId = 'acme.synthetic-voice/conversation';
    const parsed = voiceSettingsParse({
      providerId,
      providers: { [providerId]: { schemaVersion: 1, config: { mode: 'default' } } },
    });
    expect(parsed.providerId).toBe(providerId);
    expect(parsed.providers[providerId]).toEqual({ schemaVersion: 1, config: { mode: 'default' } });
  });

  it('copies unknown provider JSON so callers cannot mutate parsed settings through the input object', () => {
    const providerId = 'acme.voice/future-vendor';
    const config = { nested: { value: 'before' } };
    const parsed = voiceSettingsParse({
      providers: { [providerId]: { schemaVersion: 7, config } },
    });

    config.nested.value = 'after';

    expect(parsed.providers[providerId]).toEqual({
      schemaVersion: 7,
      config: { nested: { value: 'before' } },
    });
  });

  it('drops malformed provider envelopes while retaining valid JSON beyond the retired Voice-local budget', () => {
    const malformedProviderId = 'acme.voice/malformed';
    const largeProviderId = 'acme.voice/large';
    const validProviderId = 'acme.voice/valid-unknown';
    const parsed = voiceSettingsParse({
      providers: {
        [malformedProviderId]: { schemaVersion: 0, config: { nope: true } },
        [largeProviderId]: { schemaVersion: 1, config: { value: 'x'.repeat(70_000) } },
        [validProviderId]: { schemaVersion: 1, config: { kept: true } },
      },
    });

    expect(parsed.providers[malformedProviderId]).toBeUndefined();
    expect(parsed.providers[largeProviderId]).toEqual({ schemaVersion: 1, config: { value: 'x'.repeat(70_000) } });
    expect(parsed.providers[validProviderId]).toEqual({ schemaVersion: 1, config: { kept: true } });
  });

  it('defaults include ui activity feed + scope settings', () => {
    expect(voiceSettingsDefaults.ui.activityFeedEnabled).toBe(false);
    expect(voiceSettingsDefaults.ui.activityFeedAutoExpandOnStart).toBe(false);
    expect(voiceSettingsDefaults.ui.scopeDefault).toBeTypeOf('string');
  });

  it('defaults include opt-out privacy settings', () => {
    expect(voiceSettingsDefaults.privacy.shareToolNames).toBe(true);
    expect(voiceSettingsDefaults.privacy.sharePermissionRequests).toBe(true);
    expect(voiceSettingsDefaults.privacy.shareDeviceInventory).toBe(true);
    expect(voiceSettingsDefaults.privacy.shareFilePaths).toBe(false);
    expect(voiceSettingsDefaults.privacy.shareToolArgs).toBe(false);
  });

  it('parses ui activityFeedEnabled and keeps defaults for missing fields', () => {
    const parsed = voiceSettingsParse({ ui: { activityFeedEnabled: true } });
    expect(parsed.ui.activityFeedEnabled).toBe(true);
    expect(parsed.ui.activityFeedAutoExpandOnStart).toBe(false);
  });

  it('does not throw when ui fields are invalid', () => {
    const parsed = voiceSettingsParse({ ui: { activityFeedEnabled: 'yes' } });
    expect(parsed.ui.activityFeedEnabled).toBe(false);
  });

  it.each([true, false])('keeps the choice to share file paths and tool details: %s', shared => {
    const parsed = voiceSettingsParse({ privacy: { shareToolArgs: shared, shareFilePaths: shared } });
    expect(parsed.privacy).toMatchObject({ shareToolArgs: shared, shareFilePaths: shared });
  });

  it('defaults include ElevenLabs TTS voice selection', () => {
    const elevenLabs = readVoiceProviderSettingsConfig(voiceSettingsDefaults, elevenLabsProviderId);
    expect(elevenLabs).toHaveProperty('tts.voiceId', expect.any(String));
    // The plugin manifest is the sole authority for the shipped default; a
    // literal here would be a second copy that silently drifts from it.
    expect(elevenLabs).toHaveProperty('tts.voiceId', DEFAULT_ELEVENLABS_VOICE_ID);
    expect(voiceSettingsDefaults.welcome.enabled).toBe(false);
    expect(voiceSettingsDefaults.welcome.mode).toBe('immediate');
  });

  it('defaults include local voice agent transcript persistence settings', () => {
    const agent = readLocalConversationVoiceSettings(voiceSettingsDefaults).agent;
    expect(agent?.idleTtlSeconds).toBe(1800);
    expect(agent?.prewarmOnConnect).toBe(true);
    expect(agent?.resumabilityMode).toBe('replay');
    expect(agent?.providerResume?.fallbackToReplay).toBe(true);
    expect(agent?.replay?.strategy).toBe('recent_messages');
    expect(agent?.replay?.recentMessagesCount).toBeTypeOf('number');
    expect(voiceSettingsDefaults.welcome.enabled).toBe(false);
    expect(voiceSettingsDefaults.welcome.mode).toBe('immediate');
    expect(agent?.commitIsolation).toBe(false);
    expect(agent?.transcript?.persistenceMode).toBe('persistent');
    expect(agent.transcript).not.toHaveProperty('epoch');
  });

  it('defaults include hands-free endpointing settings for local voice', () => {
    const localConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    expect(localConversation?.handsFree?.endpointing?.silenceMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs);
    expect(localConversation?.handsFree?.endpointing?.minSpeechMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs);

    const localDirect = readLocalDirectVoiceSettings(voiceSettingsDefaults);
    expect(localDirect?.handsFree?.endpointing?.silenceMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs);
    expect(localDirect?.handsFree?.endpointing?.minSpeechMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs);
  });

  it('migrates legacy hands-free endpointing defaults to the new voice defaults', () => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          handsFree: {
            enabled: false,
            endpointing: { silenceMs: 450, minSpeechMs: 120 },
          },
        },
        local_direct: {
          handsFree: {
            enabled: false,
            endpointing: { silenceMs: 450, minSpeechMs: 120 },
          },
        },
      },
    });

    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.silenceMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs);
    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.minSpeechMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs);
    expect(readLocalDirectVoiceSettings(parsed).handsFree.endpointing.silenceMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs);
    expect(readLocalDirectVoiceSettings(parsed).handsFree.endpointing.minSpeechMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs);
  });

  it('preserves custom hands-free endpointing values when they are not the legacy defaults', () => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          handsFree: {
            enabled: true,
            endpointing: { silenceMs: 700, minSpeechMs: 300 },
          },
        },
      },
    });

    expect(readLocalConversationVoiceSettings(parsed).handsFree.enabled).toBe(true);
    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.silenceMs).toBe(700);
    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.minSpeechMs).toBe(300);
  });

  it('migrates the old minimum-speech default even when silence timeout is already on the newer default', () => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          handsFree: {
            enabled: false,
            endpointing: { silenceMs: VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs, minSpeechMs: 120 },
          },
        },
      },
    });

    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.silenceMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.silenceMs);
    expect(readLocalConversationVoiceSettings(parsed).handsFree.endpointing.minSpeechMs).toBe(VOICE_HANDS_FREE_ENDPOINTING_DEFAULTS.minSpeechMs);
  });

  it('defaults include a generous streamed-turn timeout for local voice agents', () => {
    const streaming = readLocalConversationVoiceSettings(voiceSettingsDefaults).streaming;
    expect(streaming?.enabled).toBe(true);
    expect(streaming?.ttsEnabled).toBe(true);
    expect(streaming?.turnStreamTimeoutMs).toBe(1800000);
  });

  it('defaults include local voice agent machine + directory policies', () => {
    const agent = readLocalConversationVoiceSettings(voiceSettingsDefaults).agent;
    expect(voiceSettingsDefaults.executionMachine.mode).toBe('auto');
    expect(voiceSettingsDefaults.executionMachine.machineId).toBe(null);
    expect(agent?.stayInVoiceHome).toBe(false);
    expect(agent?.teleportEnabled).toBe(true);
    expect(agent?.rootSessionPolicy).toBe('continue');
    expect(agent).not.toHaveProperty('maxWarmRoots');
    expect(agent?.voiceHomeSubdirName).toBeTypeOf('string');
  });

  it('defaults include local TTS provider selection', () => {
    const tts = readLocalDirectVoiceSettings(voiceSettingsDefaults).tts;
    expect(tts?.provider).toBe('device');
    expect(tts).not.toHaveProperty('openaiCompat');
    expect(readVoiceProviderSettingsConfig(
      voiceSettingsDefaults,
      'happier.voice.openai-compat/tts',
    )).toMatchObject({ model: 'tts-1', voiceName: 'alloy', format: 'mp3' });
    expect(tts?.localNeural?.model).toBe('kokoro');
    expect(tts?.localNeural?.assetId).toBe('kokoro-82m-v1.0-onnx-q8-wasm');
    expect(tts?.localNeural?.execution).toBe('auto');
  });

  it('defaults include local STT provider selection', () => {
    const stt = readLocalDirectVoiceSettings(voiceSettingsDefaults).stt;
    expect(stt?.provider).toBe('device');
    expect(stt).not.toHaveProperty('openaiCompat');
    expect(readVoiceProviderSettingsConfig(
      voiceSettingsDefaults,
      'happier.voice.openai-compat/stt',
    )).toMatchObject({ model: 'whisper-1' });
    expect(stt?.localNeural?.assetId).toBe(getDefaultModelPackId('stt_sherpa'));
    expect(stt?.localNeural?.execution).toBe('auto');
  });

  it('accepts local_neural as a local TTS provider (Kokoro model)', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          tts: {
            provider: 'local_neural',
            openaiCompat: { baseUrl: null, apiKey: null, model: 'tts-1', voice: 'alloy', format: 'mp3' },
            localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', voiceId: 'af_heart', speed: 1, execution: 'daemon' },
            googleCloud: { apiKey: null, voiceName: null, languageCode: null, format: 'mp3' },
            autoSpeakReplies: true,
            bargeInEnabled: true,
          },
        },
      },
    });

    const tts = readLocalDirectVoiceSettings(parsed).tts;
    expect(tts?.provider).toBe('local_neural');
    expect(tts?.localNeural?.model).toBe('kokoro');
    expect(tts?.localNeural?.assetId).toBe('kokoro-82m-v1.0-onnx-q8-wasm');
    expect(tts?.localNeural?.voiceId).toBe('af_heart');
    expect(tts?.localNeural?.execution).toBe('daemon');
  });

  it('accepts local_neural as a local STT provider', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          stt: {
            provider: 'local_neural',
            openaiCompat: { baseUrl: null, apiKey: null, model: 'whisper-1' },
            googleGemini: { apiKey: null, model: 'gemini-2.5-flash', language: null },
            localNeural: { assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', language: 'en', execution: 'device' },
          },
        },
      },
    });

    const stt = readLocalDirectVoiceSettings(parsed).stt;
    expect(stt?.provider).toBe('local_neural');
    expect(stt?.localNeural?.assetId).toBe('sherpa-onnx-streaming-zipformer-en-20M-2023-02-17');
    expect(stt?.localNeural?.execution).toBe('device');
  });

  it('drops undeployed local TTS endpoint configuration at the qualified boundary', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          tts: {
            baseUrl: 'http://localhost:1234',
            apiKey: null,
            model: 'tts-1',
            voice: 'alloy',
            format: 'mp3',
            useDeviceTts: false,
            autoSpeakReplies: true,
            bargeInEnabled: true,
          },
        },
      },
    });

    expect(readLocalDirectVoiceSettings(parsed).tts.provider).toBe('happier.voice.openai-compat/tts');
    expect(readLocalDirectVoiceSettings(parsed).tts).not.toHaveProperty('openaiCompat');
    expect(readVoiceProviderSettingsConfig(
      parsed,
      'happier.voice.openai-compat/tts',
    )).toMatchObject({ baseUrl: '' });
  });

  it('drops undeployed local STT endpoint configuration at the qualified boundary', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          stt: {
            baseUrl: 'http://localhost:1234',
            apiKey: null,
            model: 'whisper-1',
            useDeviceStt: false,
          },
        },
      },
    });

    expect(readLocalDirectVoiceSettings(parsed).stt.provider).toBe('happier.voice.openai-compat/stt');
    expect(readLocalDirectVoiceSettings(parsed).stt).not.toHaveProperty('openaiCompat');
    expect(readVoiceProviderSettingsConfig(
      parsed,
      'happier.voice.openai-compat/stt',
    )).toMatchObject({ baseUrl: '' });
  });

  it('preserves host-owned local-conversation fields while dropping undeployed speech endpoint config', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      adapters: {
        local_conversation: {
          conversationMode: 'direct_session',
          stt: { baseUrl: 'http://localhost:8000', apiKey: null, model: 'whisper-1', useDeviceStt: false },
          tts: {
            autoSpeakReplies: false,
            bargeInEnabled: true,
            provider: 'openai_compat',
            openaiCompat: { baseUrl: null, apiKey: null, model: 'tts-1', voice: 'alloy', format: 'mp3' },
            kokoro: { assetSetId: null, voiceId: null, speed: null },
          },
          networkTimeoutMs: 15_000,
          handsFree: { enabled: false, endpointing: { silenceMs: 5000, minSpeechMs: 1000 } },
          agent: {
            agentSource: 'session',
            agentId: 'claude',
            permissionPolicy: 'read_only',
            idleTtlSeconds: 300,
            chatModelSource: 'custom',
            chatModelId: 'default',
            commitModelSource: 'chat',
            commitModelId: 'default',
            providerChat: null,
            verbosity: 'short',
          },
          streaming: { enabled: false, ttsEnabled: false, ttsChunkChars: 200 },
        },
      },
    });

    expect(parsed.providers.local_conversation.config).toHaveProperty('stt');
    expect(parsed.providers.local_conversation.config).not.toHaveProperty('stt.openaiCompat');
    expect(readVoiceProviderSettingsConfig(
      parsed,
      'happier.voice.openai-compat/stt',
    )).toMatchObject({ baseUrl: '' });
    expect(parsed.providers.local_conversation.config).toHaveProperty('streaming.enabled', false);
  });

  it('strips retired direct Chat aliases instead of retaining a parallel runtime configuration', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      providers: {
        local_conversation: {
          schemaVersion: 1,
          config: {
            conversationMode: 'agent',
            agent: {
              backend: 'openai_compat',
              openaiCompat: { maxTokens: -9 },
            },
          },
        },
      },
    });

    expect(parsed.providers.local_conversation.config).toHaveProperty('agent');
    expect(parsed.providers.local_conversation.config).not.toHaveProperty('agent.backend');
    expect(parsed.providers.local_conversation.config).not.toHaveProperty('agent.openaiCompat');
    expect(readLocalConversationVoiceSettings(parsed).agent.providerChat).toBeNull();
  });

  it('migrates legacy device STT toggle into provider format', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          stt: {
            baseUrl: null,
            apiKey: null,
            model: 'whisper-1',
            useDeviceStt: true,
          },
        },
      },
    });

    expect(readLocalDirectVoiceSettings(parsed).stt.provider).toBe('device');
  });

  it('accepts google_cloud as a local TTS provider', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          tts: {
            provider: 'google_cloud',
            openaiCompat: { baseUrl: null, apiKey: null, model: 'tts-1', voice: 'alloy', format: 'mp3' },
            localNeural: { model: 'kokoro', assetId: null, voiceId: null, speed: null },
            googleCloud: { apiKey: null, voiceName: 'en-US-Wavenet-D', languageCode: 'en-US', format: 'mp3' },
            autoSpeakReplies: true,
            bargeInEnabled: true,
          },
        },
      },
    });

    expect(readLocalDirectVoiceSettings(parsed).tts.provider).toBe('happier.voice.google/google-cloud-tts');
    expect(readLocalDirectVoiceSettings(parsed).tts).not.toHaveProperty('providers');
    expect(parsed.providers['happier.voice.google/google-cloud-tts']).toEqual({
      schemaVersion: 2,
      config: expect.objectContaining({ voiceName: 'en-US-Wavenet-D' }),
    });
  });

  it('migrates legacy device TTS toggle into provider format', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          tts: {
            baseUrl: null,
            apiKey: null,
            model: 'tts-1',
            voice: 'alloy',
            format: 'mp3',
            useDeviceTts: true,
            autoSpeakReplies: true,
            bargeInEnabled: true,
          },
        },
      },
    });

    expect(readLocalDirectVoiceSettings(parsed).tts.provider).toBe('device');
  });
});
