import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { acceptHostedVoiceProcessing, hasAcceptedHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  let mintPurpose: 'conversation' | 'dictation' | undefined;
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
    mintPurpose = undefined;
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
          return Response.json({ allowed: true, token: 'provider-token', leaseId: 'lease-1', bindingNonce: 'nonce-1', expiresAtMs, endpointUrl: "wss://bridge.example.test/v1/realtime", reservedSeconds: 12, purpose: mintPurpose });
        }
        if (path === '/v1/voice/session/release' && refusesRelease) return Response.json({ ok: false, reason: 'upstream_error' }, { status: 503 });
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
    const capture = createHostedDictationCapture({ onWithdraw: async () => {}, onError: failure, onPartialTranscript: partial });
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
});
