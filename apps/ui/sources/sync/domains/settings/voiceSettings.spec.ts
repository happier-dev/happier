import { describe, expect, it } from 'vitest';

import { voiceSettingsDefaults, voiceSettingsParse } from './voiceSettings';

describe('voiceSettings', () => {
  it('defaults include ui activity feed + scope settings', () => {
    expect((voiceSettingsDefaults as any).ui?.activityFeedEnabled).toBe(false);
    expect((voiceSettingsDefaults as any).ui?.activityFeedAutoExpandOnStart).toBe(false);
    expect((voiceSettingsDefaults as any).ui?.scopeDefault).toBeTypeOf('string');
  });

  it('defaults include opt-out privacy settings', () => {
    expect((voiceSettingsDefaults as any).privacy?.shareToolNames).toBe(true);
    expect((voiceSettingsDefaults as any).privacy?.sharePermissionRequests).toBe(true);
    expect((voiceSettingsDefaults as any).privacy?.shareDeviceInventory).toBe(true);
    expect((voiceSettingsDefaults as any).privacy?.shareFilePaths).toBe(false);
    expect((voiceSettingsDefaults as any).privacy?.shareToolArgs).toBe(false);
  });

  it('parses ui activityFeedEnabled and keeps defaults for missing fields', () => {
    const parsed = voiceSettingsParse({ ui: { activityFeedEnabled: true } });
    expect((parsed as any).ui?.activityFeedEnabled).toBe(true);
    expect((parsed as any).ui?.activityFeedAutoExpandOnStart).toBe(false);
  });

  it('does not throw when ui fields are invalid', () => {
    const parsed = voiceSettingsParse({ ui: { activityFeedEnabled: 'yes' } });
    expect((parsed as any).ui?.activityFeedEnabled).toBe(false);
  });

  it('parses privacy booleans (including shareToolArgs)', () => {
    const parsed = voiceSettingsParse({ privacy: { shareToolArgs: false, shareFilePaths: false } });
    expect((parsed as any).privacy?.shareToolArgs).toBe(false);
    expect((parsed as any).privacy?.shareFilePaths).toBe(false);
  });

  it('defaults include ElevenLabs TTS voice selection', () => {
    expect((voiceSettingsDefaults as any).adapters?.realtime_elevenlabs?.tts?.voiceId).toBeTypeOf('string');
    expect(String((voiceSettingsDefaults as any).adapters?.realtime_elevenlabs?.tts?.voiceId)).toBe('EST9Ui6982FZPSi7gCHi');
    expect((voiceSettingsDefaults as any).adapters?.realtime_elevenlabs?.welcome?.enabled).toBe(false);
    expect((voiceSettingsDefaults as any).adapters?.realtime_elevenlabs?.welcome?.mode).toBe('immediate');
  });

  it('defaults include local voice agent transcript persistence settings', () => {
    const agent = (voiceSettingsDefaults as any).adapters?.local_conversation?.agent;
    expect(agent?.idleTtlSeconds).toBe(1800);
    expect(agent?.prewarmOnConnect).toBe(true);
    expect(agent?.resumabilityMode).toBe('replay');
    expect(agent?.providerResume?.fallbackToReplay).toBe(true);
    expect(agent?.replay?.strategy).toBe('recent_messages');
    expect(agent?.replay?.recentMessagesCount).toBeTypeOf('number');
    expect(agent?.welcome?.enabled).toBe(false);
    expect(agent?.welcome?.mode).toBe('immediate');
    expect(agent?.commitIsolation).toBe(false);
    expect(agent?.transcript?.persistenceMode).toBe('ephemeral');
    expect(agent?.transcript?.epoch).toBe(0);
  });

  it('defaults older Local voice settings to send and preserves the composer choice', () => {
    const legacy = voiceSettingsParse({ adapters: { local_conversation: { conversationMode: 'direct_session' } } });
    expect(legacy.adapters.local_conversation.transcriptDelivery).toBe('send');

    const optedIn = voiceSettingsParse({ adapters: { local_conversation: { transcriptDelivery: 'composer' } } });
    expect(optedIn.adapters.local_conversation.transcriptDelivery).toBe('composer');
  });

  it('defaults include hands-free endpointing settings for local voice', () => {
    const localConversation = (voiceSettingsDefaults as any).adapters?.local_conversation;
    expect(localConversation?.handsFree?.endpointing?.silenceMs).toBe(5000);
    expect(localConversation?.handsFree?.endpointing?.minSpeechMs).toBe(1000);

    const localDirect = (voiceSettingsDefaults as any).adapters?.local_direct;
    expect(localDirect?.handsFree?.endpointing?.silenceMs).toBe(5000);
    expect(localDirect?.handsFree?.endpointing?.minSpeechMs).toBe(1000);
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

    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.silenceMs).toBe(5000);
    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.minSpeechMs).toBe(1000);
    expect((parsed as any).adapters?.local_direct?.handsFree?.endpointing?.silenceMs).toBe(5000);
    expect((parsed as any).adapters?.local_direct?.handsFree?.endpointing?.minSpeechMs).toBe(1000);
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

    expect((parsed as any).adapters?.local_conversation?.handsFree?.enabled).toBe(true);
    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.silenceMs).toBe(700);
    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.minSpeechMs).toBe(300);
  });

  it('migrates the old minimum-speech default even when silence timeout is already on the newer default', () => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          handsFree: {
            enabled: false,
            endpointing: { silenceMs: 5000, minSpeechMs: 120 },
          },
        },
      },
    });

    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.silenceMs).toBe(5000);
    expect((parsed as any).adapters?.local_conversation?.handsFree?.endpointing?.minSpeechMs).toBe(1000);
  });

  it('defaults include a generous streamed-turn timeout for local voice agents', () => {
    const streaming = (voiceSettingsDefaults as any).adapters?.local_conversation?.streaming;
    expect(streaming?.enabled).toBe(true);
    expect(streaming?.ttsEnabled).toBe(true);
    expect(streaming?.turnStreamTimeoutMs).toBe(1800000);
  });

  it('defaults include local voice agent machine + directory policies', () => {
    const agent = (voiceSettingsDefaults as any).adapters?.local_conversation?.agent;
    expect(agent?.machineTargetMode).toBe('auto');
    expect(agent?.machineTargetId).toBe(null);
    expect(agent?.autoTargetMachineId).toBe(null);
    expect(agent?.stayInVoiceHome).toBe(false);
    expect(agent?.teleportEnabled).toBe(true);
    expect(agent?.rootSessionPolicy).toBe('single');
    expect(agent?.maxWarmRoots).toBeTypeOf('number');
    expect(agent?.voiceHomeSubdirName).toBeTypeOf('string');
  });

  it('defaults include local TTS provider selection', () => {
    const tts = (voiceSettingsDefaults as any).adapters?.local_direct?.tts;
    // Device speech works without configuration; network providers need a base URL first.
    expect(tts?.provider).toBe('device');
    expect(tts?.openaiCompat?.model).toBe('tts-1');
    expect(tts?.openaiCompat?.voice).toBe('alloy');
    expect(tts?.openaiCompat?.format).toBe('mp3');
    expect(tts?.localNeural?.model).toBe('kokoro');
    expect(tts?.localNeural?.assetId).toBe('kokoro-82m-v1.0-onnx-q8-wasm');
  });

  it('defaults include local STT provider selection', () => {
    const stt = (voiceSettingsDefaults as any).adapters?.local_direct?.stt;
    expect(stt?.provider).toBe('device');
    expect(stt?.openaiCompat?.model).toBe('whisper-1');
    expect(stt?.localNeural?.assetId).toBe('sherpa-onnx-streaming-zipformer-en-20M-2023-02-17');
  });

  it('keeps a stored provider choice when the default changes', () => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          stt: { provider: 'openai_compat', openaiCompat: { baseUrl: 'http://stt.local', apiKey: null, model: 'whisper-1' } },
          tts: { provider: 'openai_compat', openaiCompat: { baseUrl: 'http://tts.local' } },
        },
      },
    });
    expect(parsed.adapters.local_conversation.stt.provider).toBe('openai_compat');
    expect(parsed.adapters.local_conversation.tts.provider).toBe('openai_compat');
  });

  it('degrades only the unrecognized fields of local adapter settings written by a newer app', () => {
    // Shape a newer app version could persist: new enum values, a new field, and otherwise valid choices.
    const parsed = voiceSettingsParse({
      providerId: 'local_conversation',
      adapters: {
        realtime_elevenlabs: { billingMode: 'enterprise', tts: { voiceId: 'voice_custom' } },
        local_direct: {
          stt: { provider: 'local_neural', localNeural: { assetId: 'sherpa-custom', language: 'sv' } },
          tts: { provider: 'future_tts', localNeural: { voiceId: 'af_heart' }, autoSpeakReplies: false },
        },
        local_conversation: {
          conversationMode: 'agent',
          networkTimeoutMs: 20000,
          stt: {
            provider: 'future_cloud_stt',
            localNeural: { assetId: 'sherpa-custom', language: 'sv' },
            futureCloudStt: { region: 'eu' },
          },
          tts: {
            provider: 'local_neural',
            localNeural: { model: 'kokoro', assetId: 'kokoro-custom', voiceId: 'af_heart', speed: 1.25 },
            bargeInEnabled: false,
          },
          handsFree: { enabled: true, endpointing: { silenceMs: 1200, minSpeechMs: 'adaptive' } },
          agent: { permissionPolicy: 'full_access', chatModelId: 'claude-custom', maxWarmRoots: 5 },
        },
      },
    });

    const lc = parsed.adapters.local_conversation;
    expect(lc.conversationMode).toBe('agent');
    expect(lc.networkTimeoutMs).toBe(20000);
    expect(lc.stt.provider).toBe('device');
    expect(lc.stt.localNeural).toEqual({ assetId: 'sherpa-custom', language: 'sv' });
    expect(lc.tts.provider).toBe('local_neural');
    expect(lc.tts.localNeural).toEqual({ model: 'kokoro', assetId: 'kokoro-custom', voiceId: 'af_heart', speed: 1.25 });
    expect(lc.tts.bargeInEnabled).toBe(false);
    expect(lc.handsFree).toEqual({ enabled: true, endpointing: { silenceMs: 1200, minSpeechMs: 1000 } });
    expect(lc.agent.permissionPolicy).toBe('read_only');
    expect(lc.agent.chatModelId).toBe('claude-custom');
    expect(lc.agent.maxWarmRoots).toBe(5);

    const ld = parsed.adapters.local_direct;
    expect(ld.stt.provider).toBe('local_neural');
    expect(ld.stt.localNeural.assetId).toBe('sherpa-custom');
    expect(ld.tts.provider).toBe('device');
    expect(ld.tts.localNeural.voiceId).toBe('af_heart');
    expect(ld.tts.autoSpeakReplies).toBe(false);

    expect(parsed.adapters.realtime_elevenlabs.billingMode).toBe('happier');
    expect(parsed.adapters.realtime_elevenlabs.tts.voiceId).toBe('voice_custom');
  });

  it.each([
    ['a nested value missing a required field', { encryptedValue: { t: 'enc-v2', c: 'cipher' } }],
    ['an empty secret object', {}],
    ['an array where an object belongs', [{ _isSecretValue: true }]],
  ])('finishes parsing and keeps sibling choices when a secret is %s', (_case, apiKey) => {
    const parsed = voiceSettingsParse({
      adapters: {
        local_conversation: {
          conversationMode: 'agent',
          stt: { provider: 'openai_compat', openaiCompat: { baseUrl: 'http://stt.local', apiKey, model: 'whisper-large' } },
        },
      },
    });
    const stt = parsed.adapters.local_conversation.stt;
    expect(parsed.adapters.local_conversation.conversationMode).toBe('agent');
    expect(stt.provider).toBe('openai_compat');
    expect(stt.openaiCompat.baseUrl).toBe('http://stt.local');
    expect(stt.openaiCompat.model).toBe('whisper-large');
    expect(stt.openaiCompat.apiKey).toBeNull();
  });

  it('accepts local_neural as a local TTS provider (Kokoro model)', () => {
    const parsed = voiceSettingsParse({
      providerId: 'local_direct',
      adapters: {
        local_direct: {
          tts: {
            provider: 'local_neural',
            openaiCompat: { baseUrl: null, apiKey: null, model: 'tts-1', voice: 'alloy', format: 'mp3' },
            localNeural: { model: 'kokoro', assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', voiceId: 'af_heart', speed: 1 },
            googleCloud: { apiKey: null, voiceName: null, languageCode: null, format: 'mp3' },
            autoSpeakReplies: true,
            bargeInEnabled: true,
          },
        },
      },
    });

    const tts = (parsed as any).adapters?.local_direct?.tts;
    expect(tts?.provider).toBe('local_neural');
    expect(tts?.localNeural?.model).toBe('kokoro');
    expect(tts?.localNeural?.assetId).toBe('kokoro-82m-v1.0-onnx-q8-wasm');
    expect(tts?.localNeural?.voiceId).toBe('af_heart');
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
            localNeural: { assetId: 'sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', language: 'en' },
          },
        },
      },
    });

    const stt = (parsed as any).adapters?.local_direct?.stt;
    expect(stt?.provider).toBe('local_neural');
    expect(stt?.localNeural?.assetId).toBe('sherpa-onnx-streaming-zipformer-en-20M-2023-02-17');
  });

  it('migrates legacy local TTS settings into provider format', () => {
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

    expect((parsed as any).adapters?.local_direct?.tts?.provider).toBe('openai_compat');
    expect((parsed as any).adapters?.local_direct?.tts?.openaiCompat?.baseUrl).toBe('http://localhost:1234');
  });

  it('migrates legacy local STT settings into provider format', () => {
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

    expect((parsed as any).adapters?.local_direct?.stt?.provider).toBe('openai_compat');
    expect((parsed as any).adapters?.local_direct?.stt?.openaiCompat?.baseUrl).toBe('http://localhost:1234');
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

    expect((parsed as any).adapters?.local_direct?.stt?.provider).toBe('device');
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

    expect((parsed as any).adapters?.local_direct?.tts?.provider).toBe('google_cloud');
    expect((parsed as any).adapters?.local_direct?.tts?.googleCloud?.voiceName).toBe('en-US-Wavenet-D');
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

    expect((parsed as any).adapters?.local_direct?.tts?.provider).toBe('device');
  });
});
