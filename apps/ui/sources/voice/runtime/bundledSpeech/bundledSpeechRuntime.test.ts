import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { createVoiceSpeechOutputBoundary } from '@/dev/testkit/harness/voiceSpeechOutputBoundary';
import { createDeferred, createHydratedPlainMachineFixture, createSessionFixture } from '@/dev/testkit';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { tryWriteServerEnabledBitInPlace} from '@happier-dev/protocol/features/serverEnabledBit';
import { type VoiceProviderContribution } from '@happier-dev/protocol/plugins/contributions/voice';
import { DaemonVoiceSpeechCatalogRequestSchema, DaemonVoiceSpeechTranscribeRequestSchema,
  DaemonVoiceSpeechTranscribeUploadInitRequestSchema, DaemonVoiceSpeechTranscribeUploadInitResponseSchema,
  DaemonVoiceSpeechTranscribeUploadChunkRequestSchema, DaemonVoiceSpeechTranscribeUploadChunkResponseSchema,
  DaemonVoiceSpeechTranscribeUploadFinalizeResponseSchema, DaemonVoiceSpeechTranscribeResponseSchema,
  type DaemonVoiceSpeechTranscribeRequest } from '@happier-dev/protocol/daemon/voiceSpeech';
import { VoiceProviderCatalogResponseSchema } from '@happier-dev/protocol/voice/providerOperations';
import { decodeBase64 } from '@/encryption/base64';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { SessionVoicePreferenceV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import { createVoicePlaybackController } from '@/voice/runtime/playback/VoicePlaybackController';

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
const speech = createVoiceSpeechOutputBoundary({ getAccount: () => account });
let reply: (request: Readonly<{ method: string; payload: unknown }>, signal: AbortSignal) => Promise<unknown>;
const wireRequests = installSessionActionRpcBoundary((request, context) => {
  const split = request.method.indexOf(':');
  expect(request.method.slice(0, split)).toBe('runtime-machine');
  return reply({ method: request.method.slice(split + 1), payload: request.params }, context.signal);
});
await loadSyncSingletonForTests();
// Storage, the registry and speech controllers share the Sync/client module
// graph. Establish their dependencies in the incumbent client-fixture order.
const { storage } = await import('@/sync/domains/state/storage');
const { sync } = await import('@/sync/sync');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
const { createVoiceProviderRegistry } = await import('@/voice/registry/providerRegistry');
const { createBundledSpeechRuntime } = await import('./bundledSpeechRuntime');
const { t } = await import('@/text');
const { prepareLocalVoiceTtsRequest } = await import('@/voice/backends/tts/localVoiceTtsProviderControllers');
const { parseLocalVoiceTtsSettings } = await import('@/voice/local/localVoiceSettings');
const { voiceSessionBindingStore, bindVoiceRuntimeAttemptBinding, createVoiceRuntimeAttemptBindingOwner } =
  await import('@/voice/binding/voiceConversationBindingStore');
const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
const features = createRootLayoutFeaturesResponse();
if (!tryWriteServerEnabledBitInPlace(features, 'machines.liveStream.serverRouted', true)) throw new Error('Missing relay feature fixture');
const relayFeatures = FeaturesResponseSchema.parse({ ...features,
  capabilities: { ...features.capabilities, machines: { ...features.capabilities.machines,
    liveStream: { serverRouted: { caps: {}, disabledReason: null } } } },
});
const transcribeReply = vi.fn<(request: DaemonVoiceSpeechTranscribeRequest) => Promise<string>>();
let synthesisSignal: AbortSignal | undefined;
let uploadedBytes: Uint8Array;
let savedSecretResources: ReadonlyArray<Readonly<{ entry: object } & Record<string, unknown>>> = [];
const wav = { bytes: new Uint8Array([1, 2]), mimeType: 'audio/wav' as const };

beforeEach(async ({ task }) => {
  const direct = task.name.includes('zero Machines');
  const mode = task.name.includes('e2ee') ? 'e2ee' : 'plain';
  const credentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'runtime-account' })).toString('base64url')}.signature`,
    ...(mode === 'e2ee' ? { secret: Buffer.alloc(32, 71).toString('base64url') } : {}),
  };
  savedSecretResources = [];
  const purposes = createConnectedPurposeCatalogHttpBoundary({ initialValue: 'absent' });
  const { filesystem } = speech.reset();
  filesystem.files.set('file:///recording.wav', new Uint8Array([1, 2, 3, 4]));
  wireRequests.length = 0;
  synthesisSignal = undefined;
  uploadedBytes = new Uint8Array();
  transcribeReply.mockReset();
  transcribeReply.mockResolvedValue(' hello from package ');
  speech.speechSynthesizeRpc.mockResolvedValue(wav);
  const speechReply = speech.machineRpc.getMockImplementation()!;
  reply = async (request, signal) => {
    if (request.method === 'daemon.voice.speech.catalog') {
      DaemonVoiceSpeechCatalogRequestSchema.parse(request.payload);
      return VoiceProviderCatalogResponseSchema.parse({ ok: true, items: [] });
    }
    if (request.method === 'daemon.voice.speech.transcribe.upload.init') {
      const input = DaemonVoiceSpeechTranscribeUploadInitRequestSchema.parse(request.payload);
      expect(input.sizeBytes).toBe(4);
      return DaemonVoiceSpeechTranscribeUploadInitResponseSchema.parse({ success: true, uploadId: 'runtime-upload',
        chunkSizeBytes: 4 });
    }
    if (request.method === 'daemon.voice.speech.transcribe.upload.chunk') {
      const input = DaemonVoiceSpeechTranscribeUploadChunkRequestSchema.parse(request.payload);
      uploadedBytes = decodeBase64(input.contentBase64, 'base64');
      return DaemonVoiceSpeechTranscribeUploadChunkResponseSchema.parse({ success: true });
    }
    if (request.method === 'daemon.voice.speech.transcribe.upload.finalize') return DaemonVoiceSpeechTranscribeUploadFinalizeResponseSchema.parse({
      success: true, uploadId: 'runtime-upload', sizeBytes: uploadedBytes.byteLength,
      sha256: createHash('sha256').update(uploadedBytes).digest('hex'),
    });
    if (request.method === 'daemon.voice.speech.transcribe') {
      const input = DaemonVoiceSpeechTranscribeRequestSchema.parse(request.payload);
      return DaemonVoiceSpeechTranscribeResponseSchema.parse({ ok: true, requestId: input.requestId,
        text: await transcribeReply(input) });
    }
    if (request.method === 'daemon.voice.speech.synthesize') synthesisSignal = signal;
    return await speechReply(request);
  };
  account = await restoreServerAccountForTest({ serverUrl: 'https://bundled-runtime.test',
    accountId: 'runtime-account', credentials, credentialScope: 'restored-home', request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/health') return Response.json({ status: 'ok' });
      if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
      if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
      if (direct && path === '/v1/machines') return Response.json([]);
      if (direct && path === purposes.path) return await purposes.handle(input, init);
      if (direct && path === '/v1/account/saved-secrets/resources') return Response.json({ resources: savedSecretResources.map(resource => resource.entry) });
      if (direct && path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: savedSecretResources });
      if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(relayFeatures);
      const machine = speech.answerMachineHttpRequest(input, 'runtime-machine', 'runtime-account', init);
      if (machine) return machine;
      return null;
    } });
  await publishMachineInventoryForTest({ serverId: account.home.id, accountId: 'runtime-account' }, direct ? []
    : [createHydratedPlainMachineFixture({ id: 'runtime-machine', accountId: 'runtime-account', machine: { activeAt: Date.now() } })]);
  const currentSettings = storage.getState().settings;
  const voiceDelta = normalizeVoiceSettingsLocalDelta({ voice: { ...currentSettings.voice,
    executionMachine: direct ? { mode: 'auto' } : { mode: 'fixed', machineId: 'runtime-machine' } } }, currentSettings);
  storage.getState().applySettingsForScope(storage.getState().settingsScope!, settingsParse({ ...currentSettings, ...voiceDelta }),
    (storage.getState().settingsVersion ?? 0) + 1);
});
afterEach(async () => {
  voiceSessionBindingStore.getState().unbind('runtime-conversation');
  voiceConversationRuntimeMachine.reset();
  await account?.dispose(); speech.disposeNativeSdkBridge();
});
afterAll(() => speech.disposeAudioSession());

type SpeechDeclaration = Extract<VoiceProviderContribution, Readonly<{ kind: 'speech' }>>;

const CATALOG_STT_DECLARATION = Object.freeze({
  id: 'catalog-stt',
  title: 'Catalog speech-to-text',
  kind: 'speech',
  roles: ['dictation_stt'],
  platforms: ['web'],
  settings: {
    schemaVersion: 2,
    fields: [{
      id: 'catalogModel',
      title: 'Model',
      schema: { type: 'string', minLength: 1, maxLength: 256 },
      default: 'acme-default',
      presentation: { control: 'select' },
    }, {
      id: 'language',
      title: 'Language',
      schema: { type: 'string', maxLength: 64 },
      default: '',
      presentation: { control: 'text' },
    }],
  },
  catalogs: [{ kind: 'models', settingFieldId: 'catalogModel', allowCustom: true }],
} satisfies SpeechDeclaration);

const CATALOG_TTS_DECLARATION = Object.freeze({
  id: 'catalog-tts',
  title: 'Catalog text-to-speech',
  kind: 'speech',
  roles: ['conversation_tts'],
  platforms: ['web'],
  settings: {
    schemaVersion: 2,
    fields: [{
      id: 'catalogVoice',
      title: 'Voice',
      schema: { type: 'string', maxLength: 256 },
      default: '',
      presentation: { control: 'select' },
    }, {
      id: 'languageCode',
      title: 'Language',
      schema: { type: 'string', maxLength: 64 },
      default: '',
      presentation: { control: 'text' },
    }, {
      id: 'format',
      title: 'Audio format',
      schema: { type: 'string', enum: ['mp3', 'wav'] },
      default: 'mp3',
      presentation: {
        control: 'select',
        options: [{ value: 'mp3', title: 'MP3' }, { value: 'wav', title: 'WAV' }],
      },
    }, {
      id: 'speakingRate',
      title: 'Speaking rate',
      schema: { type: 'number', minimum: 0.25, maximum: 4 },
      default: 1,
      presentation: { control: 'number', step: 0.05 },
    }, {
      id: 'pitch',
      title: 'Pitch',
      schema: { type: 'number', minimum: -20, maximum: 20 },
      default: 0,
      presentation: { control: 'number', step: 0.5 },
    }],
    readiness: [{ kind: 'setting_nonempty', settingId: 'catalogVoice' }],
  },
  catalogs: [{ kind: 'voices', settingFieldId: 'catalogVoice', allowCustom: true }],
} satisfies SpeechDeclaration);

const CATALOG_STT_ID = 'happier.voice.acme/catalog-stt';
const CATALOG_TTS_ID = 'happier.voice.acme/catalog-tts';

function createSpeechRegistry(
  declarations: readonly SpeechDeclaration[],
  enabledPluginIds: ReadonlySet<string> | null = null,
) {
  const pluginId = 'happier.voice.acme';
  const contributions = declarations.map((declaration) => Object.freeze({
    pluginId,
    providerId: `${pluginId}/${declaration.id}`,
    declaration,
  }));
  const presentations = declarations.map((declaration) => Object.freeze({
    providerId: `${pluginId}/${declaration.id}`,
    settingsSectionId: `voice.speech.${declaration.id}`,
    createSettingsSpec: () => null,
  }));
  return Object.freeze({
    registry: createVoiceProviderRegistry({
      bundledContributions: contributions,
      bundledPresentations: presentations,
      enabledPluginIds,
    }),
    providerId: (localId: string) => `${pluginId}/${localId}`,
    entries: contributions,
  });
}

describe('bundledSpeechRuntime', () => {
  const config = { catalogVoice: 'voice', format: 'wav', languageCode: '', speakingRate: 1, pitch: 0 };
  const runtimeFor = (declarations: readonly SpeechDeclaration[]) => createBundledSpeechRuntime({
    registry: createSpeechRegistry(declarations).registry,
  });
  const inputs = () => speech.speechSynthesizeRpc.mock.calls.map(([request]) => request.input);
  it('does not start a prepared audio file after its playback attempt was interrupted', async () => {
    const filesystem = speech.reset().filesystem;
    const controller = createVoicePlaybackController();
    const write = vi.spyOn(filesystem.fs.File.prototype, 'write').mockImplementationOnce(() => {
      controller.interrupt();
    });
    try {
      await runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, {
        text: 'Hello.', providerConfig: config,
        registerPlaybackStopper: controller.registerStopper.captureAttempt!(),
      });

      expect(speech.encodedAudio.start).not.toHaveBeenCalled();
      expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
    } finally {
      write.mockRestore();
    }
  });
  const prepare = async (preference: SessionVoicePreferenceV1 | null) => {
    const target = createSessionFixture({ id: 'runtime-target', serverId: account.home.id, encryptionMode: 'plain',
      metadata: { path: '/runtime', host: 'runtime.test', machineId: 'runtime-machine',
        work: { voicePreference: preference } } });
    const conversation = createSessionFixture({ id: 'runtime-conversation', serverId: account.home.id, encryptionMode: 'plain',
      metadata: { path: '/runtime-voice', host: 'runtime.test', machineId: 'runtime-machine',
        work: { voicePreference: preference ? { ...preference, value: 'history-voice' } : null } } });
    storage.setState({ sessions: { ...storage.getState().sessions, [target.id]: target, [conversation.id]: conversation } });
    voiceConversationRuntimeMachine.reset();
    bindVoiceRuntimeAttemptBinding({ owner: createVoiceRuntimeAttemptBindingOwner(), binding: {
      adapterId: 'local_direct', controlSessionId: 'runtime-control', conversationSessionId: 'runtime-conversation',
      conversationSessionAddress: { serverId: account.home.id, sessionId: 'runtime-conversation' },
      targetSessionAddress: { serverId: account.home.id, sessionId: target.id },
      lifetime: 'runtime_attempt', transcriptMode: 'native_session', updatedAt: Date.now(),
    } });
    voiceConversationRuntimeMachine.transitionToConnecting({ controlSessionId: 'runtime-control' });
    voiceConversationRuntimeMachine.transitionToSpeaking({ controlSessionId: 'runtime-control' });
    const preparation = await prepareLocalVoiceTtsRequest({ sessionId: 'runtime-control', text: 'hello',
      settings: storage.getState().settings, tts: parseLocalVoiceTtsSettings({ provider: CATALOG_TTS_ID }),
      networkTimeoutMs: 15_000, registerPlaybackStopper: () => () => {}, onSpeaking: () => {} });
    if (!preparation) throw new Error('Real bound Session speech preparation unavailable');
    return preparation;
  };
  const assertPrivateSettingsStayLocal = () => {
    for (const request of wireRequests) {
      expect(request.params).not.toHaveProperty('model');
      expect(request.params).not.toHaveProperty('language');
      expect(request.params).not.toHaveProperty('voiceName');
      expect(request.params).not.toHaveProperty('format');
    }
  };

  it('carries the captured Session voice into synthesis and publishes only the actually accepted playback voice', async () => {
    const playbackEntered = createDeferred<void>();
    const preference = { providerContributionId: CATALOG_TTS_ID, settingFieldPath: 'catalogVoice', value: ' bound-voice ' };
    const actualVoice = { ...preference, value: 'bound-voice' };
    speech.speechSynthesizeRpc.mockResolvedValueOnce({ ...wav, appliedVoice: actualVoice });
    speech.encodedAudio.start.mockImplementationOnce(async () => { playbackEntered.resolve(); });
    const preparation = await prepare(preference);
    const speaking = runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, {
      text: 'hello', providerConfig: config,
      preparation, registerPlaybackStopper: () => () => {},
    });
    await playbackEntered.promise;
    expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
    expect(speech.speechSynthesizeRpc.mock.calls[0]?.[0].voicePreference).toEqual(preference);
    expect(voiceConversationRuntimeMachine.getSnapshot().inUseVoice).toBeUndefined();
    speech.encodedAudio.emit('started');
    expect(voiceConversationRuntimeMachine.getSnapshot().inUseVoice).toMatchObject(actualVoice);
    speech.encodedAudio.emit('finished');
    await speaking;
    expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
  });

  it('stops a registered speech request while the voice catalog is still loading', async () => {
    const entered = createDeferred<void>();
    const retired = createDeferred<void>();
    const completeCatalog = createDeferred<unknown>();
    const respond = reply;
    reply = async (request, signal) => {
      if (request.method !== 'daemon.voice.speech.catalog') return respond(request, signal);
      entered.resolve();
      signal.addEventListener('abort', () => {
        retired.resolve();
        completeCatalog.reject(signal.reason);
      }, { once: true });
      return completeCatalog.promise;
    };
    const preparation = await prepare(null);
    const playback = createVoicePlaybackController();
    const speaking = runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, {
      text: 'Do not play a stopped request.', providerConfig: config,
      preparation, registerPlaybackStopper: playback.registerStopper,
    });
    try {
      await entered.promise;
      playback.interrupt();
      const outcome = await Promise.race([
        retired.promise.then(() => 'aborted'),
        new Promise(resolve => setTimeout(() => resolve('pending'), 0)),
      ]);
      expect(outcome).toBe('aborted');
      await expect(speaking).resolves.toBeUndefined();
    } finally {
      completeCatalog.resolve(VoiceProviderCatalogResponseSchema.parse({ ok: true, items: [] }));
      await speaking.catch(() => {});
    }
    expect(speech.encodedAudio.start).not.toHaveBeenCalled();
  });

  it('drops a synthesis completed after its captured target retires', async () => {
    const pending = createDeferred<typeof wav>();
    const synthesisEntered = createDeferred<void>();
    const preparation = await prepare(null);
    speech.speechSynthesizeRpc.mockImplementationOnce(() => {
      synthesisEntered.resolve();
      voiceSessionBindingStore.getState().unbind('runtime-conversation');
      return pending.promise;
    });
    const speaking = runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, {
      text: 'hello', providerConfig: config,
      preparation, registerPlaybackStopper: () => () => {},
    });
    await synthesisEntered.promise;
    expect(speech.speechSynthesizeRpc).toHaveBeenCalledOnce();
    pending.resolve(wav);
    await speaking;
    expect(speech.encodedAudio.start).not.toHaveBeenCalled();
  });

  it.each([
    ['multibyte replies', 9, '😀界你好。 继续。'],
    ['unfinished brackets', 5000, `[ ${'a'.repeat(5100)}`],
    ['literal long links', 5000, `[${'a'.repeat(5100)}](https://example.test/docs)`],
  ])('batches %s by the declared UTF-8 cap through the real settings owner', async (_kind, maxInputUtf8Bytes, text) => {
    const declaration = { ...CATALOG_TTS_DECLARATION, limits: { synthesize: { maxInputUtf8Bytes } } };
    await runtimeFor([declaration]).speak(CATALOG_TTS_ID, { text, providerConfig: config, registerPlaybackStopper: () => () => {} });
    const received = inputs();
    expect(received.length).toBeGreaterThan(1);
    expect(received.every(batch => new TextEncoder().encode(batch).byteLength <= maxInputUtf8Bytes)).toBe(true);
    expect(received.join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''));
    expect(speech.encodedAudio.start).toHaveBeenCalledTimes(received.length);
  });

  it.each([
    [undefined, ['First sentence.', 'Second sentence. Third sentence.', 'Last sentence.']],
    [24, ['First sentence.', 'Second sentence.', 'Third sentence.', 'Last sentence.']],
  ] as const)('starts long read-aloud early and groups later sentences within the provider cap %s', async (maxInputUtf8Bytes, expected) => {
    const declaration = maxInputUtf8Bytes === undefined ? CATALOG_TTS_DECLARATION : {
      ...CATALOG_TTS_DECLARATION, limits: { synthesize: { maxInputUtf8Bytes } },
    };
    const runtime = runtimeFor([declaration]);
    const registerPlaybackStopper = () => () => {};
    await runtime.speak(CATALOG_TTS_ID, {
      text: 'First sentence. Second sentence. Third sentence. Last sentence.',
      readAloudChunkChars: 34,
      providerConfig: config,
      registerPlaybackStopper,
    });
    expect(inputs()).toEqual(expected);

    await runtime.speak(CATALOG_TTS_ID, {
      text: 'Yes. All done.',
      readAloudChunkChars: 34,
      providerConfig: config,
      registerPlaybackStopper,
    });
    expect(inputs().slice(expected.length)).toEqual(['Yes. All done.']);
  });

  it('finishes the current clip before surfacing a prefetched synthesis failure', async () => {
    const declaration = { ...CATALOG_TTS_DECLARATION, limits: { synthesize: { maxInputCharacters: 20 } } };
    speech.speechSynthesizeRpc.mockResolvedValueOnce(wav);
    speech.failNextSynthesis('provider_unavailable');
    const first = speech.holdNextPlayback('encoded');
    const playback = createVoicePlaybackController();
    const speaking = runtimeFor([declaration]).speak(CATALOG_TTS_ID, {
      text: 'First short reply. Second short reply. Third short reply.', providerConfig: config,
      registerPlaybackStopper: playback.registerStopper,
    });
    const outcome = speaking.then(() => null, (error: unknown) => error);
    try {
      await first.started;
      await expect.poll(inputs).toEqual(['First short reply.', 'Second short reply.']);
      expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(1);
      first();
      expect(await outcome).toMatchObject({ code: 'provider_unavailable' });
      expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
      expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
    } finally {
      playback.interrupt();
      await outcome;
    }
  });

  it('prefetches exactly one standalone batch and aborts its daemon request when stopped', async () => {
    const declaration = { ...CATALOG_TTS_DECLARATION, limits: { synthesize: { maxInputCharacters: 20 } } };
    const pending = createDeferred<typeof wav>();
    speech.speechSynthesizeRpc.mockResolvedValueOnce(wav).mockImplementationOnce(() => pending.promise);
    const playback = createVoicePlaybackController();
    const first = speech.holdNextPlayback('encoded');
    const speaking = runtimeFor([declaration]).speak(CATALOG_TTS_ID, {
      text: 'First short reply. Second short reply. Third short reply.', providerConfig: config,
      registerPlaybackStopper: playback.registerStopper,
    });
    try {
      await first.started;
      await expect.poll(inputs).toEqual(['First short reply.', 'Second short reply.']);
      expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
      expect(synthesisSignal?.aborted).toBe(false);
      playback.interrupt();
      await speaking;
      expect(synthesisSignal?.aborted).toBe(true);
      expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
      expect(speech.encodedAudio.stop).toHaveBeenCalledOnce();
      expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
    } finally {
      playback.interrupt();
      pending.resolve(wav);
      await speaking;
    }
  });

  it('abandons lookahead and keeps the original playback failure', async () => {
    const declaration = { ...CATALOG_TTS_DECLARATION, limits: { synthesize: { maxInputCharacters: 20 } } };
    const pending = createDeferred<typeof wav>();
    const playbackFailure = createDeferred<void>();
    const error = new Error('Audio output failed');
    speech.speechSynthesizeRpc.mockResolvedValueOnce(wav).mockImplementationOnce(() => pending.promise);
    speech.encodedAudio.start.mockImplementationOnce(async () => {
      await playbackFailure.promise;
      throw error;
    });
    const playback = createVoicePlaybackController();
    const speaking = runtimeFor([declaration]).speak(CATALOG_TTS_ID, {
      text: 'First short reply. Second short reply. Third short reply.', providerConfig: config,
      registerPlaybackStopper: playback.registerStopper,
    });
    const outcome = speaking.then(() => null, (failure: unknown) => failure);
    try {
      await expect.poll(inputs).toEqual(['First short reply.', 'Second short reply.']);
      playbackFailure.resolve();
      expect(await outcome).toBe(error);
      expect(synthesisSignal?.aborted).toBe(true);
    } finally {
      playback.interrupt();
      playbackFailure.resolve();
      pending.resolve(wav);
      await outcome;
    }
  });

  it('projects enabled bundled speech engines and removes them fail-closed when their package is disabled', () => {
    const declarations = [CATALOG_STT_DECLARATION, CATALOG_TTS_DECLARATION];
    const enabled = runtimeFor(declarations);
    const disabled = createBundledSpeechRuntime({ registry: createSpeechRegistry(declarations, new Set()).registry });
    expect(enabled.sttProviderIds()).toContain(CATALOG_STT_ID);
    expect(enabled.ttsProviderIds()).toContain(CATALOG_TTS_ID);
    expect(disabled.sttProviderIds()).not.toContain(CATALOG_STT_ID);
    expect(disabled.ttsProviderIds()).not.toContain(CATALOG_TTS_ID);
  });

  it.each(['file', 'in-memory segment'] as const)('transcribes the %s through the package-owned descriptor', async (input) => {
    const recorded = input === 'file'
      ? { uri: 'file:///recording.wav' }
      : { uri: 'recording.wav', webBlob: new Blob([Uint8Array.of(5, 6, 7, 8)], { type: 'audio/wav' }) };
    await expect(runtimeFor([CATALOG_STT_DECLARATION]).transcribeRecordedAudio(CATALOG_STT_ID, {
      ...recorded, providerConfig: { catalogModel: 'gemini-test', language: 'fr' }, capturePurpose: 'dictation',
    })).resolves.toBe('hello from package');
    expect(transcribeReply).toHaveBeenCalledWith(expect.objectContaining({
      target: { pluginId: 'happier.voice.acme', localId: 'catalog-stt' }, mimeType: 'audio/wav', capturePurpose: 'dictation',
    }));
    expect(uploadedBytes).toEqual(input === 'file' ? Uint8Array.of(1, 2, 3, 4) : Uint8Array.of(5, 6, 7, 8));
    assertPrivateSettingsStayLocal();
  });

  it.each([
    { platform: 'ios', mode: 'plain', plugin: 'happier.voice.openai-compat', stt: 'stt', tts: 'tts' },
    { platform: 'web', mode: 'plain', plugin: 'happier.voice.openai-compat', stt: 'stt', tts: 'tts' },
    { platform: 'ios', mode: 'e2ee', plugin: 'happier.voice.google', stt: 'gemini-stt', tts: 'google-cloud-tts' },
  ] as const)('dictates to a draft and reads aloud with zero Machines on a $mode Account ($platform)', async ({ platform, plugin, stt, tts }) => {
    const { getBundledBaseVoiceProviderRegistry } = await import('@/voice/registry/internalContributions');
    const { pushRuntimeFetchOverlay, runtimeFetch } = await import('@/utils/system/runtimeFetch');
    const { createRecordedAudioTranscriptionController } = await import('@/voice/runtime/input/recordedAudioTranscriptionController');
    const { createVoiceDictationController } = await import('@/voice/dictation/VoiceDictationController');
    const { applyDictationToComposer } = await import('@/components/sessions/agentInput/applyDictationToComposer');
    const registry = getBundledBaseVoiceProviderRegistry();
    const sttId = `${plugin}/${stt}`;
    const ttsId = `${plugin}/${tts}`;
    const google = stt === 'gemini-stt';
    const key = 'fixture-speech-key';
    const accountStore = storage.getState();
    const scope = accountStore.settingsScope!;
    const encryptedValue = sync.encryptSecretValue(key);
    expect(encryptedValue).not.toBeNull();
    expect(JSON.stringify(encryptedValue)).not.toContain(key);

    const heldSynthesis = createDeferred<void>();
    const closedSynthesis = createDeferred<void>();
    const requests: Array<{ path: string; key: string | string[] | undefined; body: string }> = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const path = request.url ?? '';
      requests.push({ path, key: google ? request.headers['x-goog-api-key'] : request.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8') });
      if (requests.at(-1)?.body.includes('Stop this reply.')) {
        response.once('close', () => closedSynthesis.resolve());
        heldSynthesis.resolve();
        return;
      }
      if (path === '/v1/voices?languageCode=en-US') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ voices: [{ name: 'en-US-Test-A', languageCodes: ['en-US'] }] }));
      } else if (path === '/v1/audio/speech') {
        response.setHeader('content-type', 'audio/wav');
        response.end(Buffer.from(wav.bytes));
      } else {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(path === '/v1/text:synthesize' ? { audioContent: Buffer.from(wav.bytes).toString('base64') }
          : google ? { candidates: [{ content: { parts: [{ text: 'recorded on this device' }] } }] }
            : { text: 'recorded on this device' }));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback server address');
    const origin = `http://127.0.0.1:${address.port}`;
    const recordingUri = platform === 'web' ? 'blob:https://bundled-runtime.test/browser-recording' : 'file:///recording.wav';
    let recordingReads = 0;
    const disposeFetch = pushRuntimeFetchOverlay(next => (url, init) => {
      if (String(url) === recordingUri && platform === 'web') {
        recordingReads += 1;
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'audio/wav' } }));
      }
      const target = new URL(String(url));
      if (target.origin === origin) return globalThis.fetch(url, init);
      if (target.hostname === 'generativelanguage.googleapis.com' || target.hostname === 'texttospeech.googleapis.com') {
        return globalThis.fetch(new URL(target.pathname + target.search, origin), init);
      }
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBeNull();
      expect(new Headers(init?.headers).get('authorization')).not.toContain(key);
      expect(String(init?.body)).not.toContain(key);
      return next(url, init);
    });
    try {
      const ttsConfig = { ...registry.get(ttsId)?.providerSettings?.defaultConfig, format: 'wav' as const,
        ...(google ? { voiceName: 'en-US-Test-A', languageCode: 'en-US' } : { baseUrl: origin + '/v1' }) };
      const { voice: currentVoice, ...accountSettings } = accountStore.settings;
      const settings = settingsParse({
        ...accountSettings,
        secrets: [{ id: 'secret-speech', name: 'Speech', kind: 'apiKey', encryptedValue, createdAt: 1, updatedAt: 1 }],
        voiceSettingsV1: {
          ...currentVoice,
          providerId: 'local_conversation',
          dictation: { sttBinding: 'same_as_local' },
          providers: {
            local_conversation: { schemaVersion: 1, config: { stt: { provider: sttId }, tts: { provider: ttsId } } },
            [sttId]: { schemaVersion: 2, config: { ...registry.get(sttId)?.providerSettings?.defaultConfig,
              ...(!google ? { baseUrl: origin + '/v1' } : {}) } },
            [ttsId]: { schemaVersion: 2, config: ttsConfig },
          },
          credentialBindings: [stt, tts].map(localId => ({
            contribution: { pluginId: plugin, localId }, credentialSlotId: 'api_key',
            credentialSource: { kind: 'savedSecret' }, credentialBindings: { account: { api_key: 'secret-speech' } },
          })),
        },
      });
      accountStore.applySettingsForScope(scope, settings, (accountStore.settingsVersion ?? 0) + 1);
      const transcription = createRecordedAudioTranscriptionController();
      let admittedBlob: Blob | null = null;
      const controller = createVoiceDictationController({
        captureOwner: {
          startCapture: async () => {},
          stopCapture: async () => ({ provider: 'recorded_audio', uri: recordingUri }),
          stopSession: async () => {},
        },
        getSettings: () => storage.getState().settings,
        transcribeRecordedAudio: params => transcription.transcribe({ ...params, webBlob: admittedBlob }),
        measureRecordedAudioBytes: async uri => {
          if (platform !== 'web') return 4;
          admittedBlob = await (await runtimeFetch(uri)).blob();
          return admittedBlob.size;
        },
        deleteRecordedAudio: async () => {},
      });
      // The Web SDK replaces capture and the recording URL, while the
      // registered provider and upload run through the production controller.
      const priorPlatform = speech.platform.value;
      speech.platform.value = platform;
      const result = await (async () => {
        try {
          await expect(controller.toggle('composer')).resolves.toEqual({ kind: 'started' });
          return await controller.toggle('composer');
        } finally {
          speech.platform.value = priorPlatform;
        }
      })();
      expect(result.kind).toBe('completed');
      if (platform === 'web') expect(recordingReads).toBe(1);
      if (result.kind !== 'completed' || !result.text) throw new Error(JSON.stringify(controller.getSnapshot()));
      const draft = applyDictationToComposer({ input: null, state: { text: 'Draft:', selection: { start: 6, end: 6 } }, text: result.text });
      expect(draft.text).toBe('Draft: recorded on this device');
      expect(requests[0]?.body).toContain(google ? 'AQIDBA==' : 'name="file"');

      const runtime = createBundledSpeechRuntime({ registry });
      const playback = createVoicePlaybackController();
      const playbackOptions = {
        readAloudChunkChars: 50,
        providerConfig: ttsConfig,
        registerPlaybackStopper: playback.registerStopper,
      };
      await runtime.speak(ttsId, { ...playbackOptions, text: 'Read this reply.' });
      expect(requests[1]?.body).toContain('Read this reply.');
      expect(requests.map(request => request.key)).toEqual([google ? key : `Bearer ${key}`, google ? key : `Bearer ${key}`]);
      expect(speech.encodedAudio.start).toHaveBeenCalledOnce();

      if (google) {
        const preference = { providerContributionId: ttsId, settingFieldPath: 'voiceName', value: 'fr-FR-Test-A' };
        await runtime.speak(ttsId, { ...playbackOptions, text: 'Read with my Session voice.', preparation: await prepare(preference) });
        const [catalog, synthesis] = requests.slice(-2);
        expect(catalog?.path).toBe('/v1/voices?languageCode=en-US');
        expect(JSON.parse(synthesis!.body).voice).toEqual({ name: 'fr-FR-Test-A', languageCode: 'en-US' });
        expect(speech.encodedAudio.start).toHaveBeenCalledTimes(2);
      }

      const pending = runtime.speak(ttsId, { ...playbackOptions, text: 'Stop this reply.' });
      await expect(Promise.race([
        heldSynthesis.promise.then(() => 'request entered'),
        pending.then(() => 'playback finished'),
      ])).resolves.toBe('request entered');
      const stopped = expect(pending).rejects.toMatchObject({ code: 'cancelled' });
      playback.interrupt();
      await stopped;
      await closedSynthesis.promise;
      expect(speech.encodedAudio.start).toHaveBeenCalledTimes(google ? 2 : 1);

      const { invokeVoiceSettingsOperation } = await import('@/voice/settings/voiceSettingsOperationInvoker');
      const hearSample = () => invokeVoiceSettingsOperation('tts_test', 'conversation', {
        accountScope: scope, isCurrent: () => true, readSettings: async () => storage.getState().settings, mutateSettings: async () => {},
      });
      await expect(hearSample()).resolves.toEqual({ status: 'completed' });
      expect(requests.at(-1)?.body).toContain(t('settingsVoice.local.testTtsSample'));
      expect(speech.encodedAudio.start).toHaveBeenCalledTimes(google ? 3 : 2);
      server.closeAllConnections();
      server.close();
      await expect(hearSample()).resolves.toEqual({ status: 'unavailable', reason: 'speech_endpoint_unreachable' });
      expect(wireRequests).toHaveLength(0);
    } finally {
      disposeFetch();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('never spends a key somebody else shared with zero Machines on a plain Account', async () => {
    const { getBundledBaseVoiceProviderRegistry } = await import('@/voice/registry/internalContributions');
    const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
    const registry = getBundledBaseVoiceProviderRegistry();
    const ttsId = 'happier.voice.openai-compat/tts';
    const resourceId = 'resource-shared-speech';
    const ref = `happier:shared-secret:v1:${resourceId}`;
    savedSecretResources = [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Speech', kind: 'apiKey', value: 'fixture-shared-key' } }),
      entry: { ref, source: 'shared_resource', relationship: 'recipient', name: 'Speech', kind: 'apiKey', encryptionMode: 'plain',
        owner: null, accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: null, revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } } }];
    const endpointRequests: Array<string | null> = [];
    const disposeFetch = pushRuntimeFetchOverlay(next => async (url, init) => {
      if (new URL(String(url)).hostname !== 'speech.fixture.test') return next(url, init);
      endpointRequests.push(new Headers(init?.headers).get('authorization'));
      return new Response(wav.bytes, { headers: { 'content-type': wav.mimeType } });
    });
    try {
      const { settings, settingsScope, settingsVersion, applySettingsForScope } = storage.getState();
      const config = { ...registry.get(ttsId)?.providerSettings?.defaultConfig, format: 'wav' as const, baseUrl: 'https://speech.fixture.test/v1' };
      applySettingsForScope(settingsScope!, settingsParse({ ...settings, voiceSettingsV1: { ...settings.voice,
        providers: { [ttsId]: { schemaVersion: 2, config } },
        credentialBindings: [{ contribution: { pluginId: 'happier.voice.openai-compat', localId: 'tts' }, credentialSlotId: 'api_key',
          credentialSource: { kind: 'savedSecret' }, credentialBindings: { account: { api_key: ref } } }] } }), (settingsVersion ?? 0) + 1);
      const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
      await refreshSavedSecretCatalog(settingsScope!);

      await expect(createBundledSpeechRuntime({ registry }).speak(ttsId, { readAloudChunkChars: 50, providerConfig: config,
        text: 'Read this reply.', registerPlaybackStopper: createVoicePlaybackController().registerStopper,
      })).rejects.toMatchObject({ code: 'machine_unavailable' });
      expect(endpointRequests).toEqual([]);
    } finally { disposeFetch(); }
  });

  it('fails closed before STT dispatch when the canonical root settings envelope is missing', async () => {
    await expect(runtimeFor([CATALOG_STT_DECLARATION]).transcribeRecordedAudio(CATALOG_STT_ID, {
      uri: 'file:///recording.wav', providerConfig: null,
    })).rejects.toMatchObject({ code: 'provider_settings_invalid' });
    expect(transcribeReply).not.toHaveBeenCalled();
    expect(wireRequests).toEqual([]);
  });

  it('synthesizes and plays through host substrate while package config validation fails closed', async () => {
    const playbackEntered = createDeferred<void>();
    speech.encodedAudio.start.mockImplementationOnce(async () => { playbackEntered.resolve(); });
    const onPlaybackStarted = vi.fn();
    const runtime = runtimeFor([CATALOG_TTS_DECLARATION]);
    const speaking = runtime.speak(CATALOG_TTS_ID, { text: 'hello', providerConfig: config,
      registerPlaybackStopper: () => () => {}, onPlaybackStarted });
    await playbackEntered.promise;
    expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
    expect(speech.speechSynthesizeRpc.mock.calls[0]?.[0]).toMatchObject({
      target: { pluginId: 'happier.voice.acme', localId: 'catalog-tts' }, input: 'hello',
    });
    assertPrivateSettingsStayLocal();
    expect(onPlaybackStarted).not.toHaveBeenCalled();
    speech.encodedAudio.emit('started');
    speech.encodedAudio.emit('finished');
    await speaking;
    expect(onPlaybackStarted).toHaveBeenCalledOnce();
    await expect(runtime.speak(CATALOG_TTS_ID, { text: 'bad', providerConfig: { speakingRate: 99 },
      registerPlaybackStopper: () => () => {} })).rejects.toMatchObject({ code: 'provider_settings_invalid' });
    expect(speech.speechSynthesizeRpc).toHaveBeenCalledOnce();
  });

  it('cancels in-flight bundled synthesis before playback and suppresses a late result', async () => {
    const pending = createDeferred<typeof wav>();
    const synthesisEntered = createDeferred<void>();
    speech.speechSynthesizeRpc.mockImplementationOnce(() => {
      synthesisEntered.resolve();
      return pending.promise;
    });
    const cancellation: { current: (() => void) | null } = { current: null };
    const speaking = runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, { text: 'cancel me', providerConfig: config,
      registerPlaybackStopper: stopper => {
        cancellation.current = stopper;
        return () => { if (cancellation.current === stopper) cancellation.current = null; };
      } });
    const outcome = expect(speaking).rejects.toMatchObject({ name: 'AbortError', code: 'MACHINE_RPC_ABORTED' });
    await synthesisEntered.promise;
    expect(speech.speechSynthesizeRpc).toHaveBeenCalledOnce();
    cancellation.current!();
    expect(synthesisSignal?.aborted).toBe(true);
    pending.resolve(wav);
    await outcome;
    expect(cancellation.current).toBeNull();
    expect(speech.encodedAudio.start).not.toHaveBeenCalled();
  });

  it('does not report speaking when bundled synthesis fails before playback', async () => {
    speech.failNextSynthesis('provider_unavailable');
    const onPlaybackStarted = vi.fn();
    await expect(runtimeFor([CATALOG_TTS_DECLARATION]).speak(CATALOG_TTS_ID, { text: 'hello', providerConfig: config,
      registerPlaybackStopper: () => () => {}, onPlaybackStarted })).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(speech.encodedAudio.start).not.toHaveBeenCalled();
    expect(onPlaybackStarted).not.toHaveBeenCalled();
  });

  it('validates a declared text model without carrying it over the daemon RPC', async () => {
    transcribeReply.mockResolvedValueOnce('openai-compatible result');
    const declaration: SpeechDeclaration = { id: 'text-stt', title: 'Text-configured speech-to-text', kind: 'speech',
      roles: ['dictation_stt'], platforms: ['ios'], settings: { schemaVersion: 2, fields: [{
        id: 'model', title: 'Model', schema: { type: 'string', minLength: 1, maxLength: 256 }, default: 'whisper-1', presentation: { control: 'text' },
      }] } };
    await expect(runtimeFor([declaration]).transcribeRecordedAudio('happier.voice.acme/text-stt', {
      uri: 'file:///recording.wav', providerConfig: { model: 'whisper-custom' },
    })).resolves.toBe('openai-compatible result');
    expect(transcribeReply).toHaveBeenCalledOnce();
    assertPrivateSettingsStayLocal();
  });

  it('validates declared text voice and model settings without carrying them over the daemon RPC', async () => {
    const declaration: SpeechDeclaration = { id: 'text-tts', title: 'Text-configured text-to-speech', kind: 'speech',
      roles: ['conversation_tts'], platforms: ['ios'], settings: { schemaVersion: 2, fields: [
        { id: 'model', title: 'Model', schema: { type: 'string', minLength: 1, maxLength: 256 }, default: 'tts-1', presentation: { control: 'text' } },
        { id: 'voiceName', title: 'Voice', schema: { type: 'string', minLength: 1, maxLength: 256 }, default: 'alloy', presentation: { control: 'text' } },
        { id: 'format', title: 'Format', schema: { type: 'string', enum: ['mp3', 'wav'] }, default: 'mp3',
          presentation: { control: 'select', options: [{ value: 'mp3', title: 'MP3' }, { value: 'wav', title: 'WAV' }] } },
      ] } };
    await runtimeFor([declaration]).speak('happier.voice.acme/text-tts', { text: 'hello',
      providerConfig: { model: 'tts-custom', voiceName: 'verse', format: 'mp3' }, registerPlaybackStopper: () => () => {} });
    expect(speech.speechSynthesizeRpc).toHaveBeenCalledOnce();
    expect(speech.encodedAudio.start).toHaveBeenCalledOnce();
    assertPrivateSettingsStayLocal();
  });
});
