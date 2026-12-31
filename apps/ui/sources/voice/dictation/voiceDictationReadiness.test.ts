import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import { describe, expect, it, vi } from 'vitest';
import * as voiceSettings from '@/sync/domains/settings/voiceSettings';

import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { createVoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';
import { applyVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';
import { settingsParse, type Settings } from '@/sync/domains/settings/settings';
import {
  readLocalConversationVoiceSettings,
  readLocalDirectVoiceSettings,
  voiceSettingsDefaults,
  writeLocalConversationVoiceSettings,
  writeLocalDirectVoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { saveAndUseAccountVoiceCredential } from '@/voice/credentials/accountVoiceCredential';
import { resolveVoiceProviderLocalAvailability } from '@/voice/settings/voiceProviderLocalAvailability';

import {
  resolveVoiceDictationNativeLocalNeuralPackId,
  resolveVoiceDictationReadiness,
} from './voiceDictationReadiness';

describe('resolveVoiceDictationReadiness', () => {
  const registry = createDefaultVoiceProviderRegistry();

  it('resolves followed hosted Dictation independently of the local speech engine', () => {
    const disabled = createDefaultVoiceProviderRegistry({ enabledPluginIds: new Set() });
    const hosted = applyVoiceConversationsMode(voiceSettingsDefaults, disabled, 'hosted');
    expect(hosted?.providerId).toBe(HAPPIER_HOSTED_VOICE_PROVIDER_ID);
    if (!hosted) throw new Error('Expected the published Happier Voice option');
    const voice = { ...hosted,
      dictation: { ...voiceSettingsDefaults.dictation, sttBinding: 'same_as_local' as const },
    };
    const result = resolveVoiceDictationReadiness({
      registry: disabled, settings: { voice }, platform: 'web', connectedPurposes: null,
      executionMachineId: null, localAvailability: resolveVoiceProviderLocalAvailability({
        platformOs: 'web', daemonFeatureEnabled: false, serverFeatures: null,
      }),
    });
    expect(result.providerId).toBe('hosted');
  });

  function addCredential(
    settings: Settings,
    providerId: string,
    credentialSlotId: string,
    machineId: string,
  ): Settings {
    const contribution = providerId === 'happier.voice.google/gemini-stt'
      ? { pluginId: 'happier.voice.google', localId: 'gemini-stt' }
      : { pluginId: 'happier.voice.openai-compat', localId: 'stt' };
    const entry = registry.get(providerId);
    if (entry?.kind !== 'voice.speech-engine.v1' || entry.declaration?.kind !== 'speech') {
      throw new Error(`Expected current speech declaration ${providerId}`);
    }
    return saveAndUseAccountVoiceCredential({
      settings,
      contribution,
      credentialSlotId: 'api_key',
      expectedSettingsVersion: 0,
      currentDeclaration: entry.declaration,
      machineId,
      value: `${providerId}-${credentialSlotId}`,
      generateId: () => `${providerId}-${credentialSlotId}-${machineId}`,
      now: 1,
      expectedSecretId: null,
      expectedSecretUpdatedAt: null,
    }).settings;
  }

  const GOOGLE_STT_PROVIDER_ID = 'happier.voice.google/gemini-stt';
  const OPENAI_COMPAT_STT_PROVIDER_ID = 'happier.voice.openai-compat/stt';
  const SETTINGS_MODE_DICTATION_PROVIDER_ID = 'happier.voice.fixture/settings-mode-stt';

  function createSettingsModeDictationRegistry() {
    // Authored public declaration input; the real registry owns settings projection.
    const declaration = VoiceProviderContributionSchema.parse({
      id: 'settings-mode-stt', title: 'Fixture', kind: 'speech', roles: ['dictation_stt'], platforms: ['web'],
      settings: { schemaVersion: 1, fields: [
        { id: 'model', title: 'Model', schema: { type: 'string', minLength: 1, maxLength: 128 }, default: 'fixture-model', presentation: { control: 'text' } },
        { id: 'mode', title: 'Mode', schema: { type: 'string', enum: ['daemon'] }, default: 'daemon', presentation: { control: 'select', options: [{ value: 'daemon', title: 'Daemon' }] } },
      ] },
    });
    return createVoiceProviderRegistry({
      bundledContributions: [{
        pluginId: 'happier.voice.fixture',
        providerId: SETTINGS_MODE_DICTATION_PROVIDER_ID,
        declaration,
      }],
      bundledPresentations: [{
        providerId: SETTINGS_MODE_DICTATION_PROVIDER_ID,
        settingsSectionId: 'voice.fixture.settings-mode-stt',
        createSettingsSpec: () => ({ titleKey: 'Fixture', subtitleKey: 'Fixture', detailKey: 'Fixture', iconName: 'cloud', fields: [], test: null }),
      }],
    });
  }

  const daemonReadyAvailability = resolveVoiceProviderLocalAvailability({
    platformOs: 'web',
    daemonFeatureEnabled: true,
    serverFeatures: null,
    daemonDirectRouteAvailability: 'available',
    daemonModelState: 'ready',
    daemonRuntimeState: 'available',
    daemonPcmCapture: 'available',
  });

  it('names the model and the language it cannot recognise', async () => {
    const readiness = resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] }, registry, platform: 'web', executionMachineId: 'machine-1',
      localAvailability: { ...daemonReadyAvailability, daemon: { ...daemonReadyAvailability.daemon!, modelState: 'language_unavailable' } },
      settings: { voice: { dictation: { sttBinding: 'explicit', language: 'ar', stt: {
        provider: 'local_neural', localNeural: { execution: 'daemon', assetId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8' },
      } } } },
    });
    expect(readiness).toMatchObject({ code: 'language_unavailable', recoveryAction: 'switch_provider' });
    const { resolveVoiceProviderReadinessPresentation, translateVoiceReadiness } =
      await import('@/voice/settings/panels/voiceProviderReadinessPresentation');
    expect(resolveVoiceProviderReadinessPresentation(readiness, translateVoiceReadiness).summary)
      .toMatch(/^Parakeet v3 doesn’t recognise Arabic\b.* Choose another language or another service\.$/);
  });

  it('consumes the normalized Dictation snapshot without another root Voice parse', () => {
    const parse = vi.spyOn(voiceSettings, 'voiceSettingsParse');
    try {
      expect(resolveVoiceDictationNativeLocalNeuralPackId({ registry, platform: 'ios', settings: { voice: {
        dictation: { sttBinding: 'explicit', stt: { provider: 'local_neural', localNeural: {
          execution: 'device', assetId: 'dictation-pack',
        } } },
      } } })).toBe('dictation-pack');
      // The snapshot producer currently owns two parses; readiness adds none.
      expect(parse.mock.calls.length).toBeLessThanOrEqual(2);
    } finally { parse.mockRestore(); }
  });

  it('keeps an unobserved daemon target retryable ahead of stale runtime and model facts', () => {
    const defaults = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = writeLocalConversationVoiceSettings(voiceSettingsDefaults, { ...defaults,
      stt: { ...defaults.stt, provider: 'local_neural',
        localNeural: { ...defaults.stt.localNeural, execution: 'daemon' } },
    });
    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] }, registry,
      settings: settingsParse({ voice: { ...voice, dictation: { ...voice.dictation, sttBinding: 'same_as_local' } } }),
      platform: 'web', executionMachineId: null, executionMachineSelectionKind: 'selected_unknown',
      localAvailability: { ...daemonReadyAvailability, daemon: { ...daemonReadyAvailability.daemon!,
        runtimeState: 'unknown', modelState: 'unknown' } },
    })).toMatchObject({ status: 'unavailable', code: 'execution_machine_unknown', recoveryAction: 'retry' });
  });

  it('projects device Dictation as ready only when native speech recognition is known available', () => {
    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'ios',
      executionMachineId: null,
      localAvailability: resolveVoiceProviderLocalAvailability({
        platformOs: 'ios',
        daemonFeatureEnabled: false,
        serverFeatures: null,
        nativeDeviceSpeechRecognition: 'available',
      }),
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: { provider: 'device' },
          },
        },
      },
    })).toMatchObject({
      providerId: 'device',
      status: 'ready',
      code: 'ready',
    });
  });

  it.each([
    ['unavailable', 'device_stt_unavailable'],
    ['unknown', 'device_stt_availability_unknown'],
  ] as const)(
    'fails native device Dictation closed when speech recognition is %s',
    (nativeDeviceSpeechRecognition, code) => {
      expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
        registry,
        platform: 'ios',
        executionMachineId: null,
        localAvailability: resolveVoiceProviderLocalAvailability({
          platformOs: 'ios',
          daemonFeatureEnabled: false,
          serverFeatures: null,
          nativeDeviceSpeechRecognition,
        }),
        settings: {
          voice: {
            dictation: {
              sttBinding: 'explicit',
              language: null,
              stt: { provider: 'device' },
            },
          },
        },
      })).toMatchObject({
        providerId: 'device',
        status: 'unavailable',
        code,
      });
    },
  );

  it.each([
    [
      { support: 'available', onDevice: 'available' },
      { status: 'ready', code: 'ready' },
    ],
    [
      { support: 'cloud_only', onDevice: 'unsupported' },
      { status: 'ready', code: 'ready' },
    ],
    [
      { support: 'unavailable', onDevice: 'unsupported' },
      { status: 'unavailable', code: 'device_stt_unavailable' },
    ],
    [
      { support: 'unknown', onDevice: 'unknown' },
      { status: 'unavailable', code: 'device_stt_availability_unknown' },
    ],
  ] as const)(
    'projects web device Dictation from passive browser support %s',
    (browserSpeechCapability, expected) => {
      expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
        registry,
        platform: 'web',
        executionMachineId: null,
        localAvailability: resolveVoiceProviderLocalAvailability({
          platformOs: 'web',
          daemonFeatureEnabled: false,
          serverFeatures: null,
          browserSpeechCapability,
        }),
        settings: {
          voice: {
            dictation: {
              sttBinding: 'explicit',
              language: null,
              stt: { provider: 'device' },
            },
          },
        },
      })).toMatchObject({
        providerId: 'device',
        ...expected,
      });
    },
  );

  it.each([
    ['another person\'s key, no Machine', 'recipient', null, 'none', 'execution_machine_missing', 'select_execution_machine'],
    ['another person\'s key, chosen Machine away', 'recipient', null, 'selected_unreachable', 'execution_machine_incompatible', 'select_execution_machine'],
    ['another person\'s key, Machine reachable, not approved', 'recipient', 'machine-a', 'resolved', 'credential_approval_required', 'review_credential_access'],
    ['the person\'s own key, no Machine', 'owner', null, 'none', 'ready', 'none'],
  ] as const)('names what is really missing for %s', (_case, relationship, executionMachineId, executionMachineSelectionKind, code, recoveryAction) => {
    const ref = 'happier:shared-secret:v1:speech';
    const contribution = { pluginId: 'happier.voice.google', localId: 'gemini-stt' };
    const settings = settingsParse({ voiceSettingsV1: { credentialBindings: [{
      contribution, credentialSlotId: 'api_key',
      credentialSource: { kind: 'savedSecret' }, credentialBindings: { account: { api_key: ref } },
    }] } });
    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] }, registry, platform: 'web',
      settings: { ...settings, voice: { ...voiceSettingsDefaults, dictation: { ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit', stt: { ...voiceSettingsDefaults.dictation.stt, provider: GOOGLE_STT_PROVIDER_ID } } } },
      executionMachineId, executionMachineSelectionKind,
      localAvailability: resolveVoiceProviderLocalAvailability({ platformOs: 'web', daemonFeatureEnabled: false, serverFeatures: null }),
      ...(executionMachineId ? { rawCredentialAuthorization: { contribution, machineId: executionMachineId,
        realm: 'daemon', phase: 'speech', status: 'approval_required' } } : {}),
      resolveSavedSecret: () => ({ ref, kind: 'shared_resource', status: 'ready', secret: null, revision: 1, fingerprint: null,
        entry: { ref, source: 'shared_resource', relationship, name: 'Speech', kind: 'apiKey', encryptionMode: 'plain',
          owner: null, accessSources: [], audience: null, ownerAccountId: null, revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } } as never }),
    })).toMatchObject({ code, recoveryAction });
  });

  it('admits a configured OpenAI-compatible endpoint for dictation without a Machine', () => {
    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: null,
      localAvailability: resolveVoiceProviderLocalAvailability({
        platformOs: 'web',
        daemonFeatureEnabled: false,
        serverFeatures: null,
      }),
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: 'en-US',
            stt: {
              provider: 'happier.voice.openai-compat/stt',
            },
          },
          providers: {
            'happier.voice.openai-compat/stt': {
              schemaVersion: 2,
              config: {
                baseUrl: 'https://speech.example.test/v1',
                insecureLocalOriginConsent: '',
                insecureLocalConsentMachineId: '',
                model: 'whisper-1',
                language: '',
              },
            },
          },
        },
      },
    })).toMatchObject({
      providerId: 'happier.voice.openai-compat/stt',
      status: 'ready',
      code: 'ready',
    });
  });

  it.each([
    {
      label: 'blank',
      config: {
        baseUrl: '',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'whisper-1',
        language: '',
      },
      expected: { status: 'needs_setup', code: 'settings_missing_required_setting' },
    },
    {
      label: 'valid HTTPS',
      config: {
        baseUrl: 'https://speech.example.test/v1',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'whisper-1',
        language: '',
      },
      expected: { status: 'ready', code: 'ready' },
    },
    {
      label: 'invalid',
      config: {
        baseUrl: 'not-an-endpoint',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'whisper-1',
        language: '',
      },
      expected: { status: 'incompatible', code: 'endpoint_incompatible' },
    },
    {
      label: 'plain HTTP',
      config: {
        baseUrl: 'http://localhost:11434/v1',
        insecureLocalOriginConsent: '',
        insecureLocalConsentMachineId: '',
        model: 'whisper-1',
        language: '',
      },
      expected: { status: 'ready', code: 'ready' },
    },
  ])('projects $label OpenAI-compatible Dictation endpoint policy from the qualified root envelope', ({ config, expected }) => {
    const settings = settingsParse({
      voice: {
        providers: {
          [OPENAI_COMPAT_STT_PROVIDER_ID]: {
            schemaVersion: 2,
            config,
          },
        },
        dictation: {
          sttBinding: 'explicit',
          language: 'en-US',
          stt: { provider: OPENAI_COMPAT_STT_PROVIDER_ID },
        },
      },
    });

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: 'machine-a',
      localAvailability: daemonReadyAvailability,
      settings,
    })).toMatchObject({
      providerId: OPENAI_COMPAT_STT_PROVIDER_ID,
      ...expected,
    });
  });

  it.each([
    {
      label: 'a malformed current envelope',
      envelope: { schemaVersion: 1, config: { model: 'fixture-model', mode: 42 } },
      expected: { status: 'needs_setup', code: 'settings_invalid' },
    },
    {
      label: 'an unsupported future envelope',
      envelope: { schemaVersion: 2, config: { model: 'fixture-model', mode: 'daemon' } },
      expected: { status: 'incompatible', code: 'settings_unsupported_version' },
    },
  ])('uses the canonical provider-settings projection for $label', ({ envelope, expected }) => {
    const settings = settingsParse({
      voice: {
        providers: {
          [SETTINGS_MODE_DICTATION_PROVIDER_ID]: envelope,
        },
        dictation: {
          sttBinding: 'explicit',
          language: null,
          stt: { provider: SETTINGS_MODE_DICTATION_PROVIDER_ID },
        },
      },
    });
    const settingsModeRegistry = createSettingsModeDictationRegistry();

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry: settingsModeRegistry,
      platform: 'web',
      executionMachineId: 'machine-a',
      localAvailability: daemonReadyAvailability,
      settings,
    })).toMatchObject({
      providerId: SETTINGS_MODE_DICTATION_PROVIDER_ID,
      ...expected,
    });
  });

  it('carries a ready settings mode into Dictation readiness', () => {
    const settings = settingsParse({
      voice: {
        providers: {
          [SETTINGS_MODE_DICTATION_PROVIDER_ID]: { schemaVersion: 1, config: { model: 'fixture-model', mode: 'daemon' } },
        },
        dictation: {
          sttBinding: 'explicit',
          language: null,
          stt: { provider: SETTINGS_MODE_DICTATION_PROVIDER_ID },
        },
      },
    });
    const settingsModeRegistry = createSettingsModeDictationRegistry();

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry: settingsModeRegistry,
      platform: 'web',
      executionMachineId: 'machine-a',
      localAvailability: daemonReadyAvailability,
      settings,
    })).toMatchObject({
      providerId: SETTINGS_MODE_DICTATION_PROVIDER_ID,
      status: 'ready',
      code: 'ready',
    });
  });

  it.each(['auto', 'device'] as const)(
    'does not turn daemon facts into native local-neural %s Dictation readiness',
    (execution) => {
      const localAvailability = resolveVoiceProviderLocalAvailability({
        platformOs: 'ios',
        daemonFeatureEnabled: false,
        serverFeatures: null,
        daemonModelState: 'missing',
        daemonRuntimeState: 'unavailable',
        nativeDeviceSpeechRecognition: 'available',
      });
      const settings = settingsParse({
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: {
              provider: 'local_neural',
              localNeural: {
                assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                execution,
              },
            },
          },
        },
      });

      expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
        registry,
        platform: 'ios',
        executionMachineId: null,
        localAvailability,
        settings,
      })).toMatchObject({
        providerId: 'local_neural',
        status: 'unavailable',
        code: 'model_unknown',
        recoveryAction: 'retry',
      });
    },
  );

  it('uses the checked selected native Local Neural model fact instead of reporting it unknown', () => {
    const localAvailability = resolveVoiceProviderLocalAvailability({
      platformOs: 'ios',
      daemonFeatureEnabled: false,
      serverFeatures: null,
      nativeDeviceSpeechRecognition: 'available',
    });
    const settings = settingsParse({
      voice: {
        dictation: {
          sttBinding: 'explicit',
          language: null,
          stt: {
            provider: 'local_neural',
            localNeural: {
              assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
              execution: 'device',
            },
          },
        },
      },
    });

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'ios',
      executionMachineId: null,
      localAvailability,
      settings,
      nativeLocalNeuralModel: 'ready',
    })).toMatchObject({
      providerId: 'local_neural',
      status: 'ready',
      code: 'ready',
    });
  });

  it('uses the Dictation runtime snapshot pack for a same-as-local native Local Neural selection', () => {
    const localDirect = readLocalDirectVoiceSettings(voiceSettingsDefaults);
    const localConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const withDirectPack = writeLocalDirectVoiceSettings({
      ...voiceSettingsDefaults,
      providerId: 'local_direct',
    }, {
      ...localDirect,
      stt: {
        ...localDirect.stt,
        provider: 'local_neural',
        localNeural: {
          ...localDirect.stt.localNeural,
          assetId: 'selected-direct-pack',
          execution: 'device',
        },
      },
    });
    const voice = writeLocalConversationVoiceSettings(withDirectPack, {
      ...localConversation,
      stt: {
        ...localConversation.stt,
        provider: 'local_neural',
        localNeural: {
          ...localConversation.stt.localNeural,
          assetId: 'unselected-conversation-pack',
          execution: 'device',
        },
      },
    });
    const settings = settingsParse({
      voice: {
        ...voice,
        dictation: {
          ...voice.dictation,
          sttBinding: 'same_as_local',
        },
      },
    });

    expect(resolveVoiceDictationNativeLocalNeuralPackId({
      registry,
      settings,
      platform: 'ios',
    })).toBe('selected-direct-pack');
  });

  it.each([
    [GOOGLE_STT_PROVIDER_ID, 'api_key'],
    [OPENAI_COMPAT_STT_PROVIDER_ID, 'api_key'],
  ] as const)(
    'projects selected-machine %s credential readiness from its current declaration before and after removal',
    (providerId, credentialSlotId) => {
      const voice = {
        ...(providerId === OPENAI_COMPAT_STT_PROVIDER_ID
          ? {
              providers: {
                [OPENAI_COMPAT_STT_PROVIDER_ID]: {
                  schemaVersion: 2,
                  config: {
                    baseUrl: 'https://speech.example.test/v1',
                    insecureLocalOriginConsent: '',
                    insecureLocalConsentMachineId: '',
                    model: 'whisper-1',
                    language: '',
                  },
                },
              },
            }
          : {}),
        dictation: {
          sttBinding: 'explicit' as const,
          language: 'en-US',
          stt: {
            provider: providerId,
          },
        },
      };
      const missing = settingsParse({ voice });
      const project = (settings: Settings, credentialReady = false) => resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
        registry,
        platform: 'web',
        executionMachineId: 'machine-a',
        localAvailability: daemonReadyAvailability,
        settings,
        ...(credentialReady ? {
          rawCredentialAuthorization: {
            contribution: providerId === GOOGLE_STT_PROVIDER_ID
              ? { pluginId: 'happier.voice.google', localId: 'gemini-stt' }
              : { pluginId: 'happier.voice.openai-compat', localId: 'stt' },
            machineId: 'machine-a',
            realm: 'daemon',
            phase: 'speech',
            status: 'ready',
          },
        } : {}),
      });

      const credentialRequired = providerId === GOOGLE_STT_PROVIDER_ID;
      expect(project(missing)).toMatchObject(credentialRequired
        ? { providerId, status: 'needs_setup', code: 'credential_missing' }
        : { providerId, status: 'ready', code: 'ready' });

      const ready = addCredential(missing, providerId, credentialSlotId, 'machine-a');
      expect(project(ready, true)).toMatchObject({
        providerId,
        status: 'ready',
        code: 'ready',
      });

      expect(project(settingsParse({ ...ready, secrets: [] }), true)).toMatchObject(credentialRequired
        ? { providerId, status: 'needs_setup', code: 'credential_missing' }
        : { providerId, status: 'ready', code: 'ready' });
    },
  );

  it('uses the selected Local STT credential when Dictation follows Local', () => {
    const local = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = writeLocalConversationVoiceSettings(
      {
        ...voiceSettingsDefaults,
        dictation: {
          ...voiceSettingsDefaults.dictation,
          sttBinding: 'same_as_local',
        },
      },
      {
        ...local,
        stt: { ...local.stt, provider: 'happier.voice.google/gemini-stt' },
      },
    );
    const missing = settingsParse({ voice });
    const project = (settings: Settings, credentialReady = false) => resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: 'machine-a',
      localAvailability: daemonReadyAvailability,
      settings,
      ...(credentialReady ? {
        rawCredentialAuthorization: {
          contribution: { pluginId: 'happier.voice.google', localId: 'gemini-stt' },
          machineId: 'machine-a',
          realm: 'daemon',
          phase: 'speech',
          status: 'ready',
        },
      } : {}),
    });

    expect(project(missing)).toMatchObject({
      providerId: 'happier.voice.google/gemini-stt',
      status: 'needs_setup',
      code: 'credential_missing',
    });
    expect(project(addCredential(missing, 'happier.voice.google/gemini-stt', 'api_key', 'machine-a'), true)).toMatchObject({
      providerId: 'happier.voice.google/gemini-stt',
      status: 'ready',
      code: 'ready',
    });
  });

  it('fails daemon-backed Dictation closed when direct heavy audio is unavailable and relay is disabled by policy', () => {
    const localAvailability = resolveVoiceProviderLocalAvailability({
      platformOs: 'web',
      daemonFeatureEnabled: true,
      serverFeatures: null,
      daemonModelState: 'ready',
      daemonRuntimeState: 'available',
      daemonPcmCapture: 'available',
    });

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: 'machine-online',
      localAvailability,
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: {
              provider: 'local_neural',
              localNeural: {
                assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                execution: 'daemon',
              },
            },
          },
        },
      },
    })).toMatchObject({
      providerId: 'local_neural',
      status: 'unavailable',
      code: 'daemon_relay_disabled',
      recoveryAction: 'switch_provider',
    });
  });

  it('distinguishes a selected unreachable execution machine from no selection', () => {
    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: null,
      executionMachineSelectionKind: 'selected_unreachable',
      localAvailability: daemonReadyAvailability,
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: {
              provider: 'local_neural',
              localNeural: {
                assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                execution: 'daemon',
              },
            },
          },
        },
      },
    })).toMatchObject({
      providerId: 'local_neural',
      status: 'unavailable',
      code: 'execution_machine_incompatible',
      recoveryAction: 'select_execution_machine',
    });
  });

  it.each(['direct', 'relay'] as const)(
    'keeps daemon-backed Dictation ready when the selected machine heavy-audio route is %s',
    (route) => {
      expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
        registry,
        platform: 'web',
        executionMachineId: 'machine-online',
        localAvailability: {
          ...daemonReadyAvailability,
          daemon: {
            ...daemonReadyAvailability.daemon!,
            route,
          },
        },
        settings: {
          voice: {
            dictation: {
              sttBinding: 'explicit',
              language: null,
              stt: {
                provider: 'local_neural',
                localNeural: {
                  assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                  execution: 'daemon',
                },
              },
            },
          },
        },
      })).toMatchObject({
        providerId: 'local_neural',
        status: 'ready',
        code: 'ready',
      });
    },
  );

  it('fails daemon-backed Dictation closed when Auto has no active execution machine', () => {
    const catalogUnknownAvailability = resolveVoiceProviderLocalAvailability({
      platformOs: 'web',
      daemonFeatureEnabled: true,
      serverFeatures: null,
      daemonDirectRouteAvailability: 'available',
      daemonPcmCapture: 'available',
    });

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: null,
      localAvailability: catalogUnknownAvailability,
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: {
              provider: 'local_neural',
              localNeural: {
                assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                execution: 'auto',
              },
            },
          },
        },
      },
    })).toMatchObject({
      providerId: 'local_neural',
      status: 'needs_setup',
      code: 'execution_machine_missing',
    });
  });

  it.each([
    [undefined, 'unavailable', 'server_feature_disabled', 'switch_provider'],
    ['checking', 'unavailable', 'server_feature_unknown', 'switch_provider'],
    ['unknown', 'unavailable', 'server_feature_unknown', 'switch_provider'],
    ['policy_disabled', 'needs_setup', 'feature_policy_disabled', 'open_features'],
  ] as const)('reports daemon feature %s before unknown runtime and model catalog facts', (availability, status, code, recoveryAction) => {
    const catalogUnknownAvailability = resolveVoiceProviderLocalAvailability({
      platformOs: 'web',
      daemonFeatureEnabled: false,
      daemonFeatureAvailability: availability,
      serverFeatures: null,
      daemonDirectRouteAvailability: 'available',
      daemonPcmCapture: 'available',
    });

    expect(resolveVoiceDictationReadiness({
      connectedPurposes: { v: 1, bindings: [] },
      registry,
      platform: 'web',
      executionMachineId: 'machine-online',
      localAvailability: catalogUnknownAvailability,
      settings: {
        voice: {
          dictation: {
            sttBinding: 'explicit',
            language: null,
            stt: {
              provider: 'local_neural',
              localNeural: {
                assetId: 'sherpa-streaming-zipformer-bilingual-zh-en',
                execution: 'daemon',
              },
            },
          },
        },
      },
    })).toMatchObject({
      providerId: 'local_neural',
      status,
      code,
      recoveryAction,
    });
  });
});
