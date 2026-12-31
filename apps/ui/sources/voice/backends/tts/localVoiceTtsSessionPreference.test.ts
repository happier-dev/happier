import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, createSessionFixture } from '@/dev/testkit';
import { createVoiceSpeechOutputBoundary } from '@/dev/testkit/harness/voiceSpeechOutputBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { DaemonVoiceInferenceModelsStatusResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import type { BundledSpeechPreparation } from '@/voice/runtime/bundledSpeech/bundledSpeechRuntime';
import type { VoicePlaybackStopperRegistrar } from '@/voice/runtime/playback/VoicePlaybackController';
import type { LocalVoiceTtsRequest } from './localVoiceTtsProviderControllers';

let account: Awaited<ReturnType<typeof serveAccountHomes>>;
let disconnect: (() => Promise<void>) | undefined;
const speechBoundary = createVoiceSpeechOutputBoundary({ getAccount: async () => {
  const home = account.homes.voice!;
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl);
  if (!credentials) throw new Error('TTS preference Account credentials unavailable');
  return { home, credentials };
} });
const { machineRpc, encodedAudio, daemonStreamStartRpc } = speechBoundary;
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { sync } = await import('@/sync/sync');
const { createDefaultLocalVoiceTtsProviderControllers } = await import('./localVoiceTtsProviderControllers');
const { createLocalVoiceTtsController } = await import('./localVoiceTtsController');
const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
const { previewLocalNeuralTts, localNeuralTtsPreviewController } = await import('@/voice/settings/panels/localTts/providers/localNeural/previewLocalNeuralTts');
const { voiceSettingsParse, readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
const { captureDaemonVoiceModelCatalogObservation } = await import('@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation');
const { readLocalNeuralVoiceCatalog } = await import('@/voice/kokoro/assets/readLocalNeuralVoiceCatalog');
const initialSettings = storage.getState().settings;
const initialMachines = storage.getState().machines;
const initialMachineLists = storage.getState().machineListByServerId;
const initialSessions = storage.getState().sessions;
const parsedStatusReply = DaemonVoiceInferenceModelsStatusResponseSchema.parse({ ok: true, models: [{
  kind: 'tts_sherpa', packId: 'kokoro-82m-v1.0-onnx-q8-wasm', model: 'kokoro', version: '1',
  executionSupport: ['daemon'], runtimeFamily: 'sherpa_kokoro_offline', runtimeSupported: true,
  installState: 'installed', progress: null, lastError: null, updatedAtMs: 1,
  voices: [{ id: 'af_heart', title: 'Heart' }, { id: 'am_adam', title: 'Adam' }], defaultVoiceId: 'af_heart',
}] });
if (!parsedStatusReply.ok) throw new Error('Expected ok statusReply fixture');
const statusReply = parsedStatusReply;
const serverFeatures = FeaturesResponseSchema.parse({ features: {
  voice: { enabled: true }, execution: { runs: { enabled: true } },
  machines: { enabled: true, liveStream: { enabled: true, serverRouted: { enabled: true } } },
}, capabilities: { machines: { liveStream: { serverRouted: { disabledReason: null, caps: {
  maxBitrateBps: 64_000, maxFramesPerSecond: 50, maxFrameBytes: 16_000,
  maxDurationMs: 60_000, maxTotalBytes: 1_000_000, maxConcurrentStreamsPerAccount: 2,
  maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1,
} } } } } });
let answerStatus: () => Promise<unknown>;
let httpSessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
afterAll(() => speechBoundary.disposeAudioSession());

describe('local model Session voice consumption', () => {
  beforeEach(async () => {
    speechBoundary.reset();
    answerStatus = async () => statusReply;
    const speechRpc = machineRpc.getMockImplementation();
    machineRpc.mockImplementation(async request => request.method === 'daemon.inference.models.status'
      ? answerStatus() : speechRpc?.(request));
    // The Account has no persisted Sessions; preferences below are later local projections.
    httpSessions = {};
    const sessionHttp = createSessionMetadataHttpBoundary(() => httpSessions);
    account = await serveAccountHomes({ homes: [{ key: 'voice', serverUrl: 'https://tts-preference.test', accountId: 'tts-account' }],
      route: async request => {
        const sessionReply = sessionHttp.handle(request.url);
        if (sessionReply) return sessionReply;
        const machineReply = speechBoundary.answerMachineHttpRequest(request.url, 'tts-machine', 'tts-account', request);
        if (machineReply) return machineReply;
        if (request.path === '/v1/features') return Response.json(serverFeatures);
        if (request.path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers }) ?? undefined;
      } });
    disconnect = await account.restoreActiveConnection();
    await sync.resumeSync('manual');
    await vi.waitFor(() => expect(storage.getState().machines['tts-machine']?.access?.resourceMode).toBe('plain'));
    const machine = storage.getState().machines['tts-machine']!;
    storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ experiments: true, featureToggles: {
      voice: true, 'execution.runs': true, 'voice.agent': true, 'voice.daemonInference': true,
    }, voice: { ...storage.getState().settings.voice,
      executionMachine: { mode: 'fixed', machineId: machine.id, autoMachineId: null } } }, storage.getState().settings));
  });

  afterEach(async () => {
    localNeuralTtsPreviewController.stop();
    await disconnect?.();
    disconnect = undefined;
    await account?.dispose();
    speechBoundary.disposeNativeSdkBridge();
    voiceSessionBindingStore.getState().unbind('speech-carrier');
    storage.setState({ settings: initialSettings, machines: initialMachines, machineListByServerId: initialMachineLists, sessions: initialSessions });
    resetServerFeaturesClientForTests();
  });
  function beginSpeak(value: string | null, current: () => boolean = () => true, speed: number | null = 1.2,
    inheritedVoiceId = 'af_heart') {
    const voice = voiceSettingsParse({ providerId: 'local_conversation' });
    const cfg = readLocalConversationVoiceSettings(voice);
    const applied = vi.fn();
    const speaking = vi.fn();
    const failed = vi.fn();
    const preparation: BundledSpeechPreparation = {
      targetSessionAddress: null, isCurrent: current, onVoiceApplied: applied,
      preference: value === null ? null
        : { providerContributionId: 'happier.voice.builtin/local-neural', settingFieldPath: 'voiceId', value },
    };
    const request: LocalVoiceTtsRequest = {
      text: 'hello', settings: { voice }, networkTimeoutMs: 15000,
      tts: { ...cfg.tts, provider: 'local_neural', localNeural: { ...cfg.tts.localNeural,
        assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', execution: 'daemon', voiceId: inheritedVoiceId, speed } },
      registerPlaybackStopper: () => () => {}, onSpeaking: speaking, onTtsFailed: failed,
      preparation,
    };
    const pending = createDefaultLocalVoiceTtsProviderControllers().get('local_neural')!.speak(request);
    return { applied, failed, speaking, request, pending };
  }

  async function speak(value: string, current: () => boolean = () => true, speed: number | null = 1.2) {
    const result = beginSpeak(value, current, speed);
    await result.pending;
    return result;
  }

  it.each(['direct', 'bound', 'global', 'inherit', 'foreign_home', 'shared'] as const)(
    'resolves %s Session selection through the real TTS entry point before its first synthesis', async mode => {
      const homeId = account.homes.voice!.id;
      const target = createSessionFixture({ id: 'speech-target', serverId: mode === 'foreign_home' ? 'other-home' : homeId, metadata: {
        path: '/speech-target', host: 'voice.test', work: { voicePreference: {
          providerContributionId: 'happier.voice.builtin/local-neural', settingFieldPath: 'voiceId', value: 'am_adam',
        } },
      } });
      const carrier = createSessionFixture({ id: 'speech-carrier', serverId: homeId, metadata: target.metadata });
      storage.setState({ sessions: { ...initialSessions, [target.id]: target, [carrier.id]: carrier } });
      if (mode === 'bound' || mode === 'global' || mode === 'shared') voiceSessionBindingStore.getState().bind({
        adapterId: 'local_conversation', controlSessionId: carrier.id, conversationSessionId: carrier.id,
        conversationSessionAddress: { serverId: homeId, sessionId: carrier.id }, transcriptMode: 'synthetic',
        targetSessionAddress: mode === 'bound' || mode === 'shared' ? { serverId: homeId, sessionId: target.id } : null, updatedAt: 1,
      });
      if (mode === 'inherit') storage.setState({ sessions: { ...storage.getState().sessions,
        [target.id]: createSessionFixture({ ...target, metadata: { path: '/speech-target', host: 'voice.test' } }),
      } });
      if (mode === 'shared') storage.setState({ sessions: { ...storage.getState().sessions,
        [target.id]: createSessionFixture({ id: target.id, serverId: homeId, accessLevel: 'view', canApprovePermissions: false,
          metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null }),
      } });
      const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
      const failed = vi.fn();
      await createLocalVoiceTtsController().speak({
        sessionId: mode === 'bound' || mode === 'global' || mode === 'shared' ? carrier.id : target.id,
        text: 'first spoken reply', settings: storage.getState().settings,
        tts: { ...cfg.tts, provider: 'local_neural', localNeural: { ...cfg.tts.localNeural,
          assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', execution: 'daemon', voiceId: 'af_heart', speed: 1.2 } },
        networkTimeoutMs: 15000, registerPlaybackStopper: () => () => {}, onSpeaking: () => {}, onTtsFailed: failed,
      });
      if (mode === 'foreign_home') {
        expect(failed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tts_failed', reason: 'session_metadata_unavailable' }));
        expect(daemonStreamStartRpc).not.toHaveBeenCalled();
        expect(encodedAudio.start).not.toHaveBeenCalled();
        return;
      }
      expect(failed).not.toHaveBeenCalled();
      expect(daemonStreamStartRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        voiceId: mode === 'direct' || mode === 'bound' ? 'am_adam' : 'af_heart', speed: 1.2,
      }));
      expect(encodedAudio.start).toHaveBeenCalledOnce();
    },
  );

  it('hydrates a newly selected bound Session before speaking its queued reply with that Session voice', async () => {
    const homeId = account.homes.voice!.id;
    const target = createSessionFixture({ id: 'new-speech-target', serverId: homeId, metadata: {
      path: '/new-target', host: 'voice.test', work: { voicePreference: {
        providerContributionId: 'happier.voice.builtin/local-neural', settingFieldPath: 'voiceId', value: 'am_adam',
      } },
    } });
    httpSessions[target.id] = target;
    const carrier = createSessionFixture({ id: 'speech-carrier', serverId: homeId });
    storage.setState({ sessions: { ...initialSessions, [carrier.id]: carrier } });
    voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: carrier.id,
      conversationSessionId: carrier.id, conversationSessionAddress: { serverId: homeId, sessionId: carrier.id },
      transcriptMode: 'synthetic', targetSessionAddress: { serverId: homeId, sessionId: target.id }, updatedAt: 1 });
    const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
    const failed = vi.fn();
    await createLocalVoiceTtsController().speak({ sessionId: carrier.id, text: 'Your new Session is ready',
      settings: storage.getState().settings, tts: { ...cfg.tts, provider: 'local_neural',
        localNeural: { ...cfg.tts.localNeural, assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', execution: 'daemon', voiceId: 'af_heart' } },
      networkTimeoutMs: 15000, registerPlaybackStopper: () => () => {}, onSpeaking: () => {}, onTtsFailed: failed });
    expect(failed).not.toHaveBeenCalled();
    expect(daemonStreamStartRpc).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: 'Your new Session is ready', voiceId: 'am_adam',
    }));
    expect(encodedAudio.start).toHaveBeenCalledOnce();
  });

  it('retires direct Session speech if its qualified metadata disappears during the catalog read', async () => {
    const target = createSessionFixture({ id: 'speech-target', serverId: account.homes.voice!.id, metadata: {
      path: '/speech-target', host: 'voice.test', work: { voicePreference: {
        providerContributionId: 'happier.voice.builtin/local-neural', settingFieldPath: 'voiceId', value: 'am_adam',
      } },
    } });
    storage.setState({ sessions: { ...initialSessions, [target.id]: target } });
    const catalog = createDeferred<unknown>();
    const readingCatalog = createDeferred<void>();
    answerStatus = () => { readingCatalog.resolve(); return catalog.promise; };
    const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
    const failed = vi.fn();
    const pending = createLocalVoiceTtsController().speak({
      sessionId: target.id, text: 'retired reply', settings: storage.getState().settings,
      tts: { ...cfg.tts, provider: 'local_neural', localNeural: { ...cfg.tts.localNeural,
        assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', execution: 'daemon', voiceId: 'af_heart' } },
      networkTimeoutMs: 15000, registerPlaybackStopper: () => () => {}, onSpeaking: () => {}, onTtsFailed: failed,
    });
    await readingCatalog.promise;
    expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.inference.models.status' }));
    storage.setState({ sessions: initialSessions });
    catalog.resolve(statusReply);
    await pending;
    expect(daemonStreamStartRpc).not.toHaveBeenCalled();
    expect(encodedAudio.start).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });

  it('uses the chosen installed voice without changing model/speed and publishes it only after audio starts', async () => {
    let startPhysicalAudio!: () => void;
    const playbackReady = createDeferred<void>();
    encodedAudio.start.mockImplementationOnce(async () => {
      startPhysicalAudio = () => { encodedAudio.emit('started'); encodedAudio.emit('finished'); };
      playbackReady.resolve();
    });
    const result = beginSpeak('am_adam');
    await playbackReady.promise;
    expect(startPhysicalAudio).toBeTypeOf('function');
    expect(result.applied).not.toHaveBeenCalled();
    expect(result.speaking).not.toHaveBeenCalled();
    expect(daemonStreamStartRpc).toHaveBeenCalledWith(expect.objectContaining({ voiceId: 'am_adam', speed: 1.2,
      packId: 'kokoro-82m-v1.0-onnx-q8-wasm' }));
    startPhysicalAudio();
    await result.pending;
    expect(result.failed).not.toHaveBeenCalled();
    expect(result.applied).toHaveBeenCalledWith(expect.objectContaining({ value: 'am_adam', displayName: 'Adam' }));
    expect(result.speaking).toHaveBeenCalledOnce();
    expect(result.request.tts.localNeural.voiceId).toBe('af_heart');
  });

  it.each([
    { speed: null, expected: 1 },
    { speed: 1.2, expected: 1.2 },
    { speed: Number.NaN, expected: 1 },
    { speed: Number.POSITIVE_INFINITY, expected: 1 },
  ])('previews the same effective speed as runtime for $speed without rewriting stored options', async ({ speed, expected }) => {
    const { request, failed } = await speak('am_adam', () => true, speed);
    expect(failed).not.toHaveBeenCalled();
    expect(daemonStreamStartRpc).toHaveBeenLastCalledWith(expect.objectContaining({ speed: expected }));
    await previewLocalNeuralTts({ config: { ...request.tts.localNeural, voiceId: 'am_adam' },
      sample: 'preview', timeoutMs: request.networkTimeoutMs,
      registerPlaybackStopper: () => () => {} });
    expect(daemonStreamStartRpc).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'preview', speed: expected }));
    expect(request.tts.localNeural.speed).toBe(speed);
  });

  it('reports the installed pack default when the inherited voice was retired', async () => {
    const result = beginSpeak(null, () => true, 1.2, 'retired-voice');
    await result.pending;

    expect(result.failed).not.toHaveBeenCalled();
    expect(daemonStreamStartRpc).toHaveBeenCalledWith(expect.objectContaining({ voiceId: 'af_heart' }));
    expect(result.applied).toHaveBeenCalledWith(expect.objectContaining({ value: 'af_heart', displayName: 'Heart' }));
    expect(result.request.tts.localNeural.voiceId).toBe('retired-voice');
  });

  it('refuses a removed voice rather than playing the account default', async () => {
    const result = await speak('removed');
    expect(result.failed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tts_failed', reason: 'voice_missing' }));
    expect(daemonStreamStartRpc).not.toHaveBeenCalled();
    expect(encodedAudio.start).not.toHaveBeenCalled();
    expect(result.applied).not.toHaveBeenCalled();
  });

  it('does not synthesize or publish when the captured attempt is no longer current', async () => {
    const result = await speak('am_adam', () => false);
    expect(daemonStreamStartRpc).not.toHaveBeenCalled();
    expect(encodedAudio.start).not.toHaveBeenCalled();
    expect(result.applied).not.toHaveBeenCalled();
  });

  it('retires an awaited catalog result before synthesis when its attempt changes', async () => {
    let current = true;
    const catalog = createDeferred<unknown>();
    const readingCatalog = createDeferred<void>();
    answerStatus = () => { readingCatalog.resolve(); return catalog.promise; };
    const result = beginSpeak('am_adam', () => current);
    await readingCatalog.promise;
    expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.inference.models.status' }));
    current = false;
    catalog.resolve(statusReply);
    await result.pending;
    expect(result.failed).not.toHaveBeenCalled();
    expect(daemonStreamStartRpc).not.toHaveBeenCalled();
    expect(encodedAudio.start).not.toHaveBeenCalled();
    expect(result.applied).not.toHaveBeenCalled();
  });

  it('previews a catalog-only local voice through the shared preview owner and real local speech path', async () => {
    const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
    const attempt = localNeuralTtsPreviewController.begin('am_adam');
    try {
      await previewLocalNeuralTts({ config: { ...cfg.tts.localNeural, execution: 'daemon', voiceId: 'am_adam' },
        sample: 'preview', timeoutMs: cfg.networkTimeoutMs, ...attempt });
    } finally {
      attempt.finish();
    }
    expect(daemonStreamStartRpc).toHaveBeenCalledWith(expect.objectContaining({ voiceId: 'am_adam', text: 'preview' }));
    expect(encodedAudio.start).toHaveBeenCalledOnce();
    expect(localNeuralTtsPreviewController.read()).toBeNull();
  });

  it('stops a local preview while synthesis is pending without starting late audio', async () => {
    const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
    let releaseSynthesis!: () => void;
    const synthesis = createDeferred<void>();
    const synthesizing = createDeferred<void>();
    daemonStreamStartRpc.mockImplementationOnce(() => { synthesizing.resolve(); return synthesis.promise; });
    releaseSynthesis = () => synthesis.resolve();
    const attempt = localNeuralTtsPreviewController.begin('am_adam');
    const pending = previewLocalNeuralTts({ config: { ...cfg.tts.localNeural, execution: 'daemon', voiceId: 'am_adam' },
      sample: 'preview', timeoutMs: cfg.networkTimeoutMs, ...attempt }).finally(attempt.finish);
    const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await synthesizing.promise;
    expect(daemonStreamStartRpc).toHaveBeenCalled();
    expect(localNeuralTtsPreviewController.stop()).toBe(true);
    releaseSynthesis();
    await cancelled;
    expect(encodedAudio.start).not.toHaveBeenCalled();
    expect(localNeuralTtsPreviewController.read()).toBeNull();
  });

  it('reuses the canonical daemon voice model observation across streamed Kokoro clauses and skips extra status RPCs', async () => {
    const statusCalls = () => machineRpc.mock.calls.filter(
      ([req]) => req?.method === 'daemon.inference.models.status',
    ).length;

    // Cold first clause populates the canonical observation once; clauses 2 and 3 reuse it (1 RPC total, not 3).
    for (let i = 0; i < 3; i += 1) {
      const res = beginSpeak(null, () => true, 1.2, 'af_heart');
      await res.pending;
      expect(res.failed).not.toHaveBeenCalled();
      expect(res.applied).toHaveBeenCalledWith(expect.objectContaining({ value: 'af_heart', displayName: 'Heart' }));
    }
    expect(statusCalls()).toBe(1);

    // Explicit invalidation (e.g. install/uninstall) forces a fresh status RPC on the next clause.
    captureDaemonVoiceModelCatalogObservation('tts-machine').invalidate();
    const afterInvalidate = beginSpeak('am_adam', () => true, 1.2, 'af_heart');
    await afterInvalidate.pending;
    expect(afterInvalidate.failed).not.toHaveBeenCalled();
    expect(afterInvalidate.applied).toHaveBeenCalledWith(expect.objectContaining({ value: 'am_adam', displayName: 'Adam' }));
    expect(statusCalls()).toBe(2);

    // Explicit Settings retry (requireFresh: true) always performs a live daemon read.
    const cfg = readLocalConversationVoiceSettings(voiceSettingsParse({ providerId: 'local_conversation' }));
    await readLocalNeuralVoiceCatalog({
      config: { ...cfg.tts.localNeural, assetId: 'kokoro-82m-v1.0-onnx-q8-wasm', execution: 'daemon', voiceId: 'af_heart' },
      originMachineId: 'tts-machine',
      resolvedExecution: 'daemon',
      requireFresh: true,
    });
    expect(statusCalls()).toBe(3);
  });

  it('issues zero daemon status RPCs when warmDaemonVoiceInference already populated the canonical observation', async () => {
    const statusCalls = () => machineRpc.mock.calls.filter(
      ([req]) => req?.method === 'daemon.inference.models.status',
    ).length;
    captureDaemonVoiceModelCatalogObservation('tts-machine').observeModels(statusReply.models);

    for (let i = 0; i < 3; i += 1) {
      const res = beginSpeak(i === 1 ? 'am_adam' : null, () => true, 1.2, 'af_heart');
      await res.pending;
      expect(res.failed).not.toHaveBeenCalled();
      expect(res.applied).toHaveBeenCalledWith(expect.objectContaining(
        i === 1 ? { value: 'am_adam', displayName: 'Adam' } : { value: 'af_heart', displayName: 'Heart' },
      ));
    }
    const removed = await speak('removed');
    expect(removed.failed).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tts_failed', reason: 'voice_missing' }));
    expect(statusCalls()).toBe(0);
  });

  it('does not return an empty catalog or reuse errored snapshots when a concurrent warm supersedes a cold read', async () => {
    const coldRead = createDeferred<unknown>();
    const coldStarted = createDeferred<void>();
    answerStatus = () => { coldStarted.resolve(); return coldRead.promise; };

    const pendingSpeak = beginSpeak('am_adam', () => true, 1.2, 'af_heart');
    await coldStarted.promise;

    // Concurrent warmDaemonVoiceInferenceOnVoiceHomeAttach publishes the pack while our read is in flight.
    if (!statusReply.ok) throw new Error('expected ok statusReply');
    captureDaemonVoiceModelCatalogObservation('tts-machine').observeModels(statusReply.models);
    coldRead.resolve(statusReply);
    await pendingSpeak.pending;

    expect(pendingSpeak.failed).not.toHaveBeenCalled();
    expect(pendingSpeak.applied).toHaveBeenCalledWith(expect.objectContaining({ value: 'am_adam', displayName: 'Adam' }));

    // A snapshot carrying a non-null errorCode must never be reused even if stale statuses remain present.
    const observation = captureDaemonVoiceModelCatalogObservation('tts-machine');
    observation.publish({ ...observation.getSnapshot(), errorCode: 'machine_unreachable' });
    const callsBefore = machineRpc.mock.calls.filter(([req]) => req?.method === 'daemon.inference.models.status').length;
    answerStatus = async () => statusReply;
    const afterError = beginSpeak('am_adam', () => true, 1.2, 'af_heart');
    await afterError.pending;
    const callsAfter = machineRpc.mock.calls.filter(([req]) => req?.method === 'daemon.inference.models.status').length;
    expect(callsAfter).toBe(callsBefore + 1);
    expect(afterError.failed).not.toHaveBeenCalled();
  });
});
