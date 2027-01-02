import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { acceptHostedVoiceProcessing, hasAcceptedHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { answerVoiceRealtimePreparationHttpRequest } from '@/dev/testkit/harness/voiceRealtimePreparationHttpBoundary';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } from '@/dev/testkit/harness/voiceWebRtcHarness';
import {
  installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';

const RealWebSocket = globalThis.WebSocket;

vi.mock('socket.io-client', async (importOriginal) => (
  await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('@/voice/runtime/mic/createLiveMicSession', () => vi.importActual('@/voice/runtime/mic/createLiveMicSession.web'));
vi.mock('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture', () => vi.importActual('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture.web'));
installDisconnectedServerSocketBoundary();

import { createBundledHostedConversationService } from './bundledConversationRuntimeHost';

describe('createBundledHostedConversationService', () => {
  let requestOrigins: string[] = [];
  const requests: Array<{ path: string; body: unknown; authorization: string | null }> = [];
  let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
  let accountVoice: typeof settingsDefaults.voice;
  let accountSettingsVersion: number;
  let admissionStarted: boolean;
  /** The bridge still carries that call, as in another tab. */
  let refusesRelease: boolean;
  let holdAdmission: boolean;
  let observedAbort: boolean;
  let rejectNextTokenRequest: boolean;
  let mintPurpose: 'conversation' | 'dictation' | undefined;
  let endpointUrl: string;
  let expiresAtMs: number;
  /** The leases the Home still counts as running. */
  let running: Set<string>;
  let admissionEntered = createDeferred<void>();

  beforeEach(async () => {
    requests.length = 0;
    requestOrigins = [];
    admissionStarted = false;
    refusesRelease = false;
    admissionEntered = createDeferred<void>();
    holdAdmission = false;
    observedAbort = false;
    rejectNextTokenRequest = false;
    mintPurpose = undefined;
    endpointUrl = "wss://bridge.example.test/v1/realtime";
    expiresAtMs = 12_000;
    running = new Set();
    const accountId = 'hosted-account';
    accountVoice = acceptHostedVoiceProcessing(settingsDefaults.voice);
    accountSettingsVersion = 1;
    account = await restoreServerAccountForTest({
      serverUrl: 'https://hosted-service.example.test',
      additionalRequestOrigins: ['https://selected-address.example.test'],
      accountId,
      credentialScope: 'restored-home',
      request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
        if (path === '/v2/account/settings') {
          return Response.json({ version: accountSettingsVersion, content: { t: 'plain', v: { voiceSettingsV1: accountVoice } } });
        }
        if (!path.startsWith('/v1/voice/')) {
          return answerVoiceRealtimePreparationHttpRequest(url, {})
            ?? createEmptyAccountBootstrapHttpResponse(path, init);
        }
        requestOrigins.push(new URL(String(url)).origin);
        requests.push({ path, body: JSON.parse(String(init?.body)), authorization: new Headers(init?.headers).get('Authorization') });
        if (path === '/v1/voice/token') {
          admissionStarted = true;
          admissionEntered.resolve();
          if (rejectNextTokenRequest) {
            rejectNextTokenRequest = false;
            throw new TypeError('Failed to fetch');
          }
          if (holdAdmission) {
            const signal = init?.signal;
            if (!signal) throw new Error('Expected the Hosted token request to be cancellable');
            if (!signal.aborted) {
              await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            }
            observedAbort = signal.aborted;
            throwIfAborted(signal);
          }
          if (running.size) return Response.json({ allowed: false, reason: 'too_many_sessions' }, { status: 429 });
          return Response.json({ allowed: true, token: 'provider-token', leaseId: 'lease-1', bindingNonce: 'nonce-1', expiresAtMs, endpointUrl, reservedSeconds: 12, purpose: mintPurpose });
        }
        if ((path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') && refusesRelease) {
          return Response.json({ ok: false, reason: 'upstream_error' }, { status: 503 });
        }
        if (path === '/v1/voice/session/release') running.delete(JSON.parse(String(init?.body)).leaseId);
        if (path === '/v1/voice/session/complete' || path === '/v1/voice/session/release') return Response.json({ ok: true });
        throw new Error(`Unexpected hosted request: ${path}`);
      },
    });
    await sync.refreshAccountSettingsFromServer(1, storage.getState().settingsScope);
    expect(hasAcceptedHostedVoiceProcessing(storage.getState().settings.voice)).toBe(true);
  });

  afterEach(async () => {
    await account?.dispose();
    vi.restoreAllMocks();
  });

  it('binds the minted lease to one attempt and completes through the canonical API', async () => {
    const service = createBundledHostedConversationService({
      signal: new AbortController().signal,
      isCurrent: () => true,
    });

    await expect(service.start({ sessionId: 'session-1' })).resolves.toEqual({
      allowed: true,
      token: 'provider-token',
      leaseId: 'lease-1',
      bindingNonce: 'nonce-1',
      expiresAtMs: 12_000,
      endpointUrl: "wss://bridge.example.test/v1/realtime",
      reservedSeconds: 12,
    });
    await service.complete({ providerConversationId: 'provider-conversation-1' });
    await service.complete({ providerConversationId: 'ignored-second-completion' });

    expect(requests).toEqual([
      { path: '/v1/voice/token', body: { sessionId: 'session-1' }, authorization: `Bearer ${account.credentials.token}` },
      { path: '/v1/voice/session/complete', body: { leaseId: 'lease-1', providerConversationId: 'provider-conversation-1' }, authorization: `Bearer ${account.credentials.token}` },
    ]);
  });

  it('sends the sign-in to the address the connection selected for this Home', async () => {
    const { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } = await import('@/sync/domains/server/serverRuntime');
    expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'selected-address',
      runtimeOrigin: 'https://selected-address.example.test', carrier: 'https' })).toBe(true);
    const service = createBundledHostedConversationService({ signal: new AbortController().signal, isCurrent: () => true });
    await service.start({ sessionId: 'session-1' });
    expect(requestOrigins).toEqual(['https://selected-address.example.test']);
  });

  it('aborts in-flight admission without creating a second server settlement writer', async () => {
    holdAdmission = true;
    const service = createBundledHostedConversationService({
      signal: new AbortController().signal,
      isCurrent: () => true,
    });

    const start = service.start({ sessionId: null });
    await admissionEntered.promise;
    expect(admissionStarted).toBe(true);
    await service.abort();
    await expect(start).rejects.toMatchObject({ name: 'AbortError' });

    expect(observedAbort).toBe(true);
    expect(requests).toEqual([{ path: '/v1/voice/token', body: {}, authorization: `Bearer ${account.credentials.token}` }]);
  });

  it.each([{ elsewhere: false }, { elsewhere: true }])('lets go of the call this App lost with its page, unless it still runs (elsewhere: $elsewhere)', async ({ elsewhere }) => {
    const service = () => createBundledHostedConversationService({ signal: new AbortController().signal, isCurrent: () => true });
    expect(await service().start({ sessionId: null })).toMatchObject({ allowed: true });
    // The page went away in the middle of the call: nothing ended it, and the Home still counts it.
    running.add('lease-1');
    refusesRelease = elsewhere;
    requests.length = 0;

    expect(await service().start({ sessionId: null })).toMatchObject(elsewhere ? { allowed: false, reason: 'too_many_sessions' } : { allowed: true });
    expect(requests.map(({ path }) => path)).toEqual(['/v1/voice/token', '/v1/voice/session/release', ...(elsewhere ? [] : ['/v1/voice/token'])]);
  });

  it('releases a minted lease when the attempt aborts before completion', async () => {
    const service = createBundledHostedConversationService({
      signal: new AbortController().signal,
      isCurrent: () => true,
    });

    await service.start({ sessionId: 'session-1' });
    await service.abort();
    await service.abort();

    expect(requests).toEqual([
      { path: '/v1/voice/token', body: { sessionId: 'session-1' }, authorization: `Bearer ${account.credentials.token}` },
      { path: '/v1/voice/session/release', body: { leaseId: 'lease-1' }, authorization: `Bearer ${account.credentials.token}` },
    ]);
  });

  it.each([undefined, 'conversation'] as const)('releases a Dictation mint with a mismatched purpose (%s)', async purpose => {
    mintPurpose = purpose;
    const service = createBundledHostedConversationService({
      signal: new AbortController().signal, isCurrent: () => true, purpose: 'dictation',
    });
    await expect(service.start({ sessionId: null })).rejects.toMatchObject({ code: 'provider_response_invalid' });
    expect(requests.map(({ path, body }) => [path, body])).toEqual([
      ['/v1/voice/token', { purpose: 'dictation' }],
      ['/v1/voice/session/release', { leaseId: 'lease-1' }],
    ]);
  });

  it.each([['Finished words', false], ['', false], ['', true]] as const)(
    'streams only speech and settles the lease (transcript %j, withdrawn %j)', async (transcript, withdrawn) => {
    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 12_000;
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    const sent: Array<{ type: string; audio?: string }> = [];
    class DictationSocket extends EventTarget {
      readyState = 0;
      bufferedAmount = 0;
      constructor() {
        super();
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          this.message({ type: 'session.created', session: { id: 'dictation-session' } });
        });
      }
      send(data: string) {
        const event = JSON.parse(data);
        sent.push(event);
        if (event.type === 'input_audio_buffer.append') {
          this.message({ type: 'conversation.item.input_audio_transcription.delta', delta: 'Fin' });
        }
        if (event.type === 'input_audio_buffer.commit') {
          this.message({ type: 'conversation.item.input_audio_transcription.completed', transcript });
        }
      }
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
      private message(data: unknown) {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
    }
    vi.stubGlobal('WebSocket', DictationSocket);
    const { createHostedDictationCapture } = await import('../dictation/hostedDictationCapture');
    const { resolveVoiceDictationSttCapturePlan } = await import('../dictation/voiceDictationRuntimeSettings');
    const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
    const { createDefaultVoiceProviderRegistry } = await import('./defaultRegistry');
    const { applyVoiceConversationsMode } = await import('@happier-dev/protocol/voice/settings/providerSelection');
    const { replaceExternalVoiceProviderProjectionAuthority, removeExternalVoiceProviderRegistration } =
      await import('./externalVoiceProviderRegistrations');
    const projection = {};
    replaceExternalVoiceProviderProjectionAuthority(null, projection, new Map());
    const failure = vi.fn();
    const partial = vi.fn();
    const capture = createHostedDictationCapture({ onWithdraw: async () => {}, onError: failure, onPartialTranscript: partial, maxRecordingBytes: 60_000_000 });
    const { voiceDictationController } = await import('../dictation/voiceDictationRuntime');
    try {
      const defaults = voiceSettingsParse({});
      const voice = applyVoiceConversationsMode({
        ...defaults, dictation: { ...defaults.dictation, sttBinding: 'same_as_local' },
      }, createDefaultVoiceProviderRegistry(), 'hosted');
      expect(voice?.providerId).toBeTruthy();
      const { plan } = resolveVoiceDictationSttCapturePlan({ voice });
      if (plan.provider !== 'hosted') throw new Error('Expected linked hosted dictation');
      if (withdrawn) {
        accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted' } };
        await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);
        await voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null });
        expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'listening' });
        audio.emitInput(new Float32Array(480).fill(0.25));
        const { hostedProcessingAcceptedV1: _accepted, ...privacy } = accountVoice.privacy;
        accountVoice = { ...accountVoice, privacy };
        await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);
        await vi.waitFor(() => {
          expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'idle' });
          expect(browser.micTrack.readyState).toBe('ended');
          expect(requests.map(({ path }) => path)).toContain('/v1/voice/session/complete');
        });
      } else {
        await capture.startCapture({ sessionId: 'composer', provider: plan.provider, handsFree: false });
        audio.emitInput(new Float32Array(480).fill(0.25));
        expect(await capture.stopCapture('composer')).toBe(transcript);
        expect(partial).toHaveBeenCalledWith({ controlSessionId: 'composer', transcript: 'Fin' });
        expect(failure).not.toHaveBeenCalled();
      }
      expect(sent.map(event => event.type)).toEqual([
        'session.update', 'input_audio_buffer.append', ...(withdrawn ? [] : ['input_audio_buffer.commit']),
      ]);
      expect(Buffer.from(sent[1]!.audio!, 'base64')).toHaveLength(960);
    } finally {
      await voiceDictationController.cancel();
      await capture.stopSession();
      removeExternalVoiceProviderRegistration(projection);
      browser.restore();
      vi.unstubAllGlobals();
    }
    expect(requests.map(({ path, body }) => [path, body])).toEqual([
      ['/v1/voice/token', { purpose: 'dictation' }],
      ['/v1/voice/session/complete', { leaseId: 'lease-1', providerConversationId: 'dictation-session' }],
    ]);
  });

  it.each([
    { provider: 'deepgram', language: 'fr-FR', expected: 'fr' },
    { provider: 'deepgram', language: 'fr-CA', expected: 'fr-CA' },
    { provider: 'deepgram', language: 'zh-TW', expected: 'zh-TW' },
    { provider: 'deepgram', language: null, expected: 'multi' },
    { provider: 'deepgram', language: 'eo', expected: null },
    { provider: 'assemblyai', language: 'fr-FR', expected: null },
  ])('delivers Hosted Dictation language $language to $provider ($expected)', async ({ provider, language, expected }) => {
    const { createVoiceRealtimeBridge, createDeepgramStt, createAssemblyAiStt } =
      await import('../../../../../packages/voice-realtime-bridge/src/index');
    const { voiceDictationController } = await import('../dictation/voiceDictationRuntime');
    const recognizer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    onTestFinished(async () => {
      for (const socket of recognizer.clients) socket.terminate();
      await new Promise<void>(resolve => recognizer.close(() => resolve()));
    });
    await once(recognizer, 'listening');
    const address = recognizer.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const languages: Array<string | null> = [];
    recognizer.on('connection', (socket, request) => {
      languages.push(new URL(request.url ?? '/', 'http://localhost').searchParams.get('language'));
      socket.on('message', (frame, isBinary) => {
        if (isBinary) return;
        const { type } = JSON.parse(frame.toString());
        if (type === 'CloseStream') {
          socket.send(JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'Recognized words' }] } }));
          socket.send(JSON.stringify({ type: 'Metadata' }));
        }
        if (type === 'ForceEndpoint') socket.send(JSON.stringify({ type: 'Turn', end_of_turn: true, transcript: 'Recognized words' }));
      });
    });

    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 60_000;
    const createStt = provider === 'deepgram' ? createDeepgramStt : createAssemblyAiStt;
    const model = provider === 'deepgram' ? 'model=nova-3&language=multi' : 'speech_model=universal-streaming-multilingual';
    const bridge = createVoiceRealtimeBridge({
      verifyLease: token => token === 'provider-token'
        ? { leaseId: 'lease-1', purpose: 'dictation', exp: expiresAtMs / 1000 } : null,
      claimLease: async () => ({ ok: true, reservedSeconds: 60 }),
      heartbeatLease: async () => {},
      closeLease: async () => {},
      stt: createStt({ apiKey: 'fixture', url: `ws://127.0.0.1:${address.port}/listen?${model}` }),
      async *llm() { throw new Error('Dictation must only recognize speech'); },
      async *tts() { throw new Error('Dictation must only recognize speech'); },
    });
    onTestFinished(() => bridge.close());
    bridge.server.listen(0, '127.0.0.1');
    await once(bridge.server, 'listening');
    const bridgeAddress = bridge.server.address();
    if (!bridgeAddress || typeof bridgeAddress === 'string') throw new Error('Expected a TCP listener');
    endpointUrl = `ws://127.0.0.1:${bridgeAddress.port}/v1/realtime`;

    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('WebSocket', RealWebSocket);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    try {
      accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted', language } };
      await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);
      const target = { controlId: 'composer', transcriptionSessionId: null };
      const start = await voiceDictationController.toggle(target);
      if (voiceDictationController.getSnapshot().status === 'listening') {
        audio.emitInput(new Float32Array(480).fill(0.25));
        const result = await voiceDictationController.toggle(target);
        if (expected !== null) expect(result).toEqual({ kind: 'completed', text: 'Recognized words' });
      }
      if (expected === null) {
        expect(voiceDictationController.getSnapshot()).toMatchObject({
          status: 'idle', failure: { reason: 'stt_language_unavailable' },
        });
        expect(languages).toEqual([]);
      } else {
        expect(start).toEqual({ kind: 'started' });
        expect(languages).toEqual([expected]);
      }
    } finally {
      await voiceDictationController.cancel();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('rejects admission after the owning Voice generation is revoked', async () => {
    const service = createBundledHostedConversationService({
      signal: new AbortController().signal,
      isCurrent: () => false,
    });

    await expect(service.start({ sessionId: null })).rejects.toMatchObject({
      code: 'hosted_conversation_generation_revoked',
    });
    expect(requests).toEqual([]);
  });

  it.each([
    { seconds: 3 },
    { seconds: 12 },
    { seconds: 3, upstreamFailureAfterFinish: true },
    { seconds: 120, slow: true },
    { seconds: 120, cancel: true },
  ])('replays $seconds seconds of kept Dictation over a real socket (slow: $slow, cancel: $cancel, upstream failure after Finish: $upstreamFailureAfterFinish)', async ({ seconds, slow, cancel, upstreamFailureAfterFinish }) => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    endpointUrl = `ws://127.0.0.1:${address.port}/dictation`;
    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 180_000;
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });

    const { voiceDictationController } = await import('../dictation/voiceDictationRuntime');
    const dropped = createDeferred<void>();
    let connections = 0;
    let commits = 0;
    let cancellation: Promise<void> | undefined;
    const received: Buffer[] = [];
    server.on('connection', socket => {
      const first = ++connections === 1;
      if (!first && slow) {
        socket.pause();
        // Keep the receiver genuinely blocked across client event-loop turns.
        setTimeout(() => socket.resume(), 50);
      }
      socket.on('message', data => {
        const event = JSON.parse(String(data)) as { type: string; audio?: string };
        if (event.type === 'input_audio_buffer.append') {
          if (first && !upstreamFailureAfterFinish) socket.close(1011);
          if (!first) {
            received.push(Buffer.from(event.audio!, 'base64'));
            if (cancel && !cancellation) cancellation = voiceDictationController.discard('composer');
          }
        }
        if (event.type === 'input_audio_buffer.commit') {
          if (first && upstreamFailureAfterFinish) {
            socket.send(JSON.stringify({
              type: 'conversation.item.input_audio_transcription.failed', error: { code: 'voice_stt_failed' },
            }));
          } else {
            commits += 1;
            socket.send(JSON.stringify({
              type: 'conversation.item.input_audio_transcription.completed', transcript: 'Recovered words',
            }));
          }
        }
      });
    });
    try {
      // Observe the client's close before feeding the rest of the recording.
      vi.stubGlobal('WebSocket', class extends RealWebSocket {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          this.addEventListener('close', () => dropped.resolve(), { once: true });
        }
      });
      accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted' } };
      await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);
      const target = { controlId: 'composer', transcriptionSessionId: null };
      await expect(voiceDictationController.toggle(target)).resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.25));
      if (!upstreamFailureAfterFinish) await dropped.promise;
      const frame = new Float32Array(480).fill(0.5);
      const totalFrames = seconds * 50;
      for (let i = 1; i < totalFrames; i += 1) {
        audio.emitInput(frame);
        await setImmediate();
      }
      await expect(voiceDictationController.toggle(target)).resolves.toEqual({ kind: 'cancelled' });
      await vi.waitFor(() => expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: {
          reason: upstreamFailureAfterFinish ? 'transcription_failed' : 'server_unreachable', canRetry: true,
        },
      }));

      const result = await voiceDictationController.retry('composer');
      if (cancel) {
        expect(cancellation).toBeDefined();
        await cancellation;
        expect(result).toEqual({ kind: 'cancelled' });
        expect(received.length).toBeGreaterThan(0);
        expect(received.length).toBeLessThan(totalFrames);
        expect(commits).toBe(0);
        await expect(voiceDictationController.retry('composer')).resolves.toEqual({ kind: 'cancelled' });
      } else {
        expect({ result, frames: received.length, commits }).toEqual({
          result: { kind: 'completed', text: 'Recovered words' }, frames: totalFrames, commits: 1,
        });
        expect(Buffer.concat(received).equals(Buffer.concat([
          Buffer.alloc(960, Buffer.from([0, 32])),
          Buffer.alloc((totalFrames - 1) * 960, Buffer.from([0, 64])),
        ]))).toBe(true);
      }
    } finally {
      await voiceDictationController.cancel();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps Hosted dictation audio across a network loss and retries the same recording', async () => {
    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 12_000;
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    const sockets: Array<DictationSocket> = [];
    class DictationSocket extends EventTarget {
      readyState = 0;
      bufferedAmount = 0;
      readonly events: Array<{ type: string; audio?: string }> = [];
      constructor() {
        super();
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          this.message({ type: 'session.created', session: { id: `dictation-session-${sockets.length}` } });
        });
      }
      send(data: string) {
        const event = JSON.parse(data) as { type: string; audio?: string };
        this.events.push(event);
        if (event.type === 'input_audio_buffer.append' && (sockets.length === 1 || sockets.length === 2)) {
          this.close();
        } else if (event.type === 'input_audio_buffer.commit' && sockets.length === 3) {
          this.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Recovered words' });
        }
      }
      close() {
        if (this.readyState === 3) return;
        this.dispatchEvent(new Event('error'));
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
      lateTranscript(transcript: string) {
        this.message({ type: 'conversation.item.input_audio_transcription.completed', transcript });
      }
      private message(data: unknown) {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
    }
    vi.stubGlobal('WebSocket', DictationSocket);
    const { voiceDictationController } = await import('../dictation/voiceDictationRuntime');
    try {
      accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted' } };
      await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);

      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.25));
      await vi.waitFor(() => expect(sockets[0]?.readyState).toBe(3));
      expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'listening' });
      audio.emitInput(new Float32Array(480).fill(0.5));
      await new Promise(resolve => setTimeout(resolve, 100));

      // The App's socket dropped, but the bridge still has the old connection.
      running.add('lease-1');
      refusesRelease = true;
      const firstFinish = voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null });
      await expect(firstFinish).resolves.toEqual({ kind: 'cancelled' });
      expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'server_unreachable', canRetry: true },
      });

      rejectNextTokenRequest = true;
      const firstRetry = voiceDictationController.retry('composer');
      await expect(firstRetry).resolves.toEqual({ kind: 'cancelled' });
      expect(sockets).toHaveLength(1);
      expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'server_unreachable', canRetry: true },
      });

      const beforeCapacityRetry = requests.length;
      await expect(voiceDictationController.retry('composer')).resolves.toEqual({ kind: 'cancelled' });
      expect(requests.slice(beforeCapacityRetry).map(({ path, body }) => ({ path, body }))).toEqual([
        { path: '/v1/voice/token', body: { purpose: 'dictation' } },
        { path: '/v1/voice/session/release', body: { leaseId: 'lease-1' } },
      ]);
      expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'too_many_sessions', canRetry: true },
      });

      running.delete('lease-1');
      refusesRelease = false;
      const secondRetry = voiceDictationController.retry('composer');
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      sockets[0]!.lateTranscript('stale words from the first socket');
      await expect(secondRetry).resolves.toEqual({ kind: 'cancelled' });
      expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'server_unreachable', canRetry: true },
      });

      const thirdRetry = voiceDictationController.retry('composer');
      await vi.waitFor(() => expect(sockets).toHaveLength(3));
      await expect(thirdRetry).resolves.toEqual({ kind: 'completed', text: 'Recovered words' });
      expect(sockets[0]!.events.filter(event => event.type === 'input_audio_buffer.append')).toHaveLength(1);
      expect(sockets[1]!.events.filter(event => event.type === 'input_audio_buffer.append')).toHaveLength(1);
      expect(sockets[2]!.events.filter(event => event.type === 'input_audio_buffer.append')).toHaveLength(2);
      expect(requests.filter(request => request.path === '/v1/voice/token')).toHaveLength(5);
    } finally {
      await voiceDictationController.cancel();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['transport', 'transport overflow', 'capture'] as const)('settles recorded Dictation after %s', async interruption => {
    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 12_000;
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    const sockets: Array<DictationSocket> = [];
    class DictationSocket extends EventTarget {
      readyState = 0;
      bufferedAmount = 0;
      readonly events: Array<{ type: string; audio?: string }> = [];
      constructor() {
        super();
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          this.message({ type: 'session.created', session: { id: `ceiling-session-${sockets.length}` } });
        });
      }
      send(data: string) {
        const event = JSON.parse(data) as { type: string; audio?: string };
        this.events.push(event);
        if (interruption !== 'capture' && sockets.length === 1 && event.type === 'input_audio_buffer.append') this.close();
        if (sockets.length === 2 && event.type === 'input_audio_buffer.commit') {
          queueMicrotask(() => this.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Kept first chunk' }));
        }
      }
      close() {
        if (this.readyState === 3) return;
        this.dispatchEvent(new Event('error'));
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
      private message(data: unknown) {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
    }
    vi.stubGlobal('WebSocket', DictationSocket);
    const { createHostedDictationCapture } = await import('../dictation/hostedDictationCapture');
    const { createVoiceDictationController } = await import('../dictation/VoiceDictationController');
    let controller: ReturnType<typeof createVoiceDictationController>;
    const capture = createHostedDictationCapture({
      onWithdraw: async () => {},
      onError: error => controller.reportCaptureError(error),
      onPartialTranscript: partial => controller.reportPartialTranscript(partial),
      maxRecordingBytes: interruption === 'transport overflow' ? 960
        : interruption === 'transport' ? 1920 : 60_000_000,
    });
    controller = createVoiceDictationController({
      captureOwner: { ...capture, stopCapture: async args => ({ provider: 'hosted' as const, text: await capture.stopCapture(args.sessionId) }) },
      getSettings: () => storage.getState().settings,
      transcribeRecordedAudio: async () => null,
      measureRecordedAudioBytes: async () => null,
      deleteRecordedAudio: async () => {},
    });
    try {
      accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted' } };
      await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);

      await expect(controller.toggle('composer')).resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.25));
      if (interruption !== 'capture') {
        await vi.waitFor(() => expect(sockets[0]?.readyState).toBe(3));
        audio.emitInput(new Float32Array(480).fill(0.5));
      } else {
        await vi.waitFor(() => expect(sockets[0]?.events.some(event => event.type === 'input_audio_buffer.append')).toBe(true));
        audio.emitInput(new Float32Array(480 * 128).fill(0.5));
      }
      if (interruption === 'transport overflow') {
        await vi.waitFor(() => expect(controller.getSnapshot()).toMatchObject({
          status: 'idle', failure: { reason: 'recorded_audio_limit_exceeded' },
        }));
        expect(controller.getSnapshot().failure).not.toHaveProperty('canRetry');
        await expect(controller.retry('composer')).resolves.toEqual({ kind: 'cancelled' });
        expect(sockets).toHaveLength(1);
        return;
      }
      if (interruption === 'transport') {
        await expect(controller.toggle('composer')).resolves.toEqual({ kind: 'cancelled' });
      }
      await vi.waitFor(() => expect(controller.getSnapshot()).toMatchObject({
        status: 'idle', failure: { canRetry: true, ...(interruption === 'transport' ? { reason: 'server_unreachable' } : {}) },
      }));

      const retry = controller.retry('composer');
      await vi.waitFor(() => expect(sockets).toHaveLength(2));
      await expect(retry).resolves.toEqual({ kind: 'completed', text: 'Kept first chunk' });
      const replayed = sockets[1]!.events.filter(event => event.type === 'input_audio_buffer.append');
      expect(replayed[0]?.audio).toBe(sockets[0]!.events.find(event => event.type === 'input_audio_buffer.append')?.audio);
      if (interruption === 'capture') return;
      expect(replayed).toHaveLength(2);

      await expect(controller.toggle('composer')).resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.75));
      audio.emitInput(new Float32Array(480).fill(1));
      audio.emitInput(new Float32Array(480).fill(0.5));
      await vi.waitFor(() => expect(sockets).toHaveLength(3));
      sockets[2]!.close();
      await vi.waitFor(() => expect(controller.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'recorded_audio_limit_exceeded' },
      }));
      await expect(controller.retry('composer')).resolves.toEqual({ kind: 'cancelled' });
      expect(sockets).toHaveLength(3);
    } finally {
      await controller.cancel();
      await capture.stopSession();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['discard', 'close the note'] as const)('lets Discard release retained Hosted audio after a retry admission failure: %s', async leave => {
    mintPurpose = 'dictation';
    expiresAtMs = Date.now() + 12_000;
    const audio = new TestVoiceAudioContext();
    const browser = installVoiceWebRtcBrowserBoundary();
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    vi.stubGlobal('window', { AudioContext: class { constructor() { return audio; } } });
    const sockets: Array<DictationSocket> = [];
    class DictationSocket extends EventTarget {
      readyState = 0;
      bufferedAmount = 0;
      readonly events: Array<{ type: string; audio?: string }> = [];
      constructor() {
        super();
        sockets.push(this);
        queueMicrotask(() => {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
          this.message({ type: 'session.created', session: { id: `discard-session-${sockets.length}` } });
        });
      }
      send(data: string) {
        const event = JSON.parse(data) as { type: string; audio?: string };
        this.events.push(event);
        if (sockets.length === 1 && event.type === 'input_audio_buffer.append') this.close();
        if (sockets.length === 2 && event.type === 'input_audio_buffer.commit') {
          this.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Fresh words' });
        }
      }
      close() {
        if (this.readyState === 3) return;
        this.dispatchEvent(new Event('error'));
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
      private message(data: unknown) {
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
    }
    vi.stubGlobal('WebSocket', DictationSocket);
    const { voiceDictationController } = await import('../dictation/voiceDictationRuntime');
    try {
      accountVoice = { ...accountVoice, dictation: { ...accountVoice.dictation, sttBinding: 'hosted' } };
      await sync.refreshAccountSettingsFromServer(++accountSettingsVersion, storage.getState().settingsScope);

      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.25));
      await vi.waitFor(() => expect(sockets[0]?.readyState).toBe(3));
      audio.emitInput(new Float32Array(480).fill(0.5));
      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'cancelled' });
      rejectNextTokenRequest = true;
      await expect(voiceDictationController.retry('composer')).resolves.toEqual({ kind: 'cancelled' });
      expect(voiceDictationController.getSnapshot()).toMatchObject({
        status: 'idle', failure: { reason: 'server_unreachable', canRetry: true },
      });
      if (leave === 'close the note') {
        voiceDictationController.dismissFailure(voiceDictationController.getSnapshot().failure!.id);
        expect(voiceDictationController.getSnapshot().failure).toMatchObject({ canRetry: true });
      }
      await voiceDictationController.discard('composer');

      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'started' });
      audio.emitInput(new Float32Array(480).fill(0.75));
      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'completed', text: 'Fresh words' });
      expect(sockets).toHaveLength(2);
      expect(sockets[1]!.events.filter(event => event.type === 'input_audio_buffer.append')).toHaveLength(1);

      // Nothing was said yet, so there is nothing to send again.
      rejectNextTokenRequest = true;
      await expect(voiceDictationController.toggle({ controlId: 'composer', transcriptionSessionId: null }))
        .resolves.toEqual({ kind: 'cancelled' });
      expect(voiceDictationController.getSnapshot()).toMatchObject({ status: 'idle', failure: { reason: 'server_unreachable' } });
      expect(voiceDictationController.getSnapshot().failure).not.toHaveProperty('canRetry');
    } finally {
      await voiceDictationController.cancel();
      browser.restore();
      vi.unstubAllGlobals();
    }
  });
});
