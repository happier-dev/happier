import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createDeferred, waitForTestEvent } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { DEFAULT_SESSION_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/sessionCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createXaiVoiceRuntimeEnvironment, XaiVoiceWebSocket as FakeWebSocket, XAI_VOICE_HISTORY_SESSION_ID as XAI_HISTORY_SESSION_ID, type XaiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/xaiVoiceRuntime';
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (
  await import('@/dev/testkit/mocks/reactNative')
).createReactNativeWebMock({ Platform: { OS: 'web' } }));
vi.mock('expo-audio', async () => (
  await import('@/dev/testkit/mocks/expoAudio')
).expoAudioModuleMock());
import { createPlainSessionByIdResponseFixture, createSessionFixture } from "@/dev/testkit/fixtures/sessionFixtures";
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { readStoredSessionMessages } from "@happier-dev/session-core/messages";
import { getActiveServerSnapshot } from "@/sync/domains/server/serverRuntime";
import { storage } from "@/sync/domains/state/storage";
import { readLocalConversationVoiceSettings, readVoiceSettingsInput, voiceSettingsParse, writeLocalConversationVoiceSettings } from "@/sync/domains/settings/voiceSettings";
import { normalizeVoiceSettingsLocalDelta } from "@/sync/domains/settings/voiceSettingsPersistence";
import { sync } from "@/sync/sync";
import { voiceSessionBindingManager } from "@/voice/binding/voiceConversationBindingRuntime";
import { voiceSessionBindingStore } from "@/voice/binding/voiceConversationBindingStore";
import { readVoiceProviderConversationMetadata, writeVoiceProviderConversationMetadata } from "@/voice/persistence/voiceProviderConversationMetadata";
import { performVoiceAdapterRuntimeAction } from "@/voice/session/voiceAdapterRegistry";
import { readCanonicalVoiceTranscriptSnapshot } from "@/voice/transcript/voiceConversationTranscript";
import { selectVoiceTranscriptEntriesForConversationSession } from "@/voice/transcript/voiceTranscriptSelectors";
import { VOICE_RUNTIME_CONFIG_DEFAULTS } from '@/voice/runtime/voiceRuntimeConfigDefaults';

let environment: XaiVoiceRuntimeEnvironment;
let answerHome: ((path: string, init?: RequestInit) => Response | null | Promise<Response | null>) | null = null;

describe('realtime_grok source-composed direct-media persistence gate', () => {
  beforeEach(async () => {
    answerHome = null;
    environment = await createXaiVoiceRuntimeEnvironment({
      serverIdentityId: 'srv_xai_composed',
      connectedHome: true,
      accountRequest: (input, init) => answerHome?.(new URL(String(input)).pathname, init) ?? null,
    });
  });

  afterEach(async () => {
    await environment.dispose();
    vi.restoreAllMocks();
  });

  it('refreshes expired xAI client authority while retaining the actually persisted provider conversation', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      const first = FakeWebSocket.instances[0]!;
      first.emitConversationId('conv-auth-refresh');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-auth-refresh'));
      first.emit('message', { data: JSON.stringify({
        type: 'error', event_id: 'auth-expiration-initial', error: { code: 'client_secret_expired' },
      }) });
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(FakeWebSocket.instances).toHaveLength(2));
      await waitForTestEvent(composed.runtime.adapter.subscribe!, () => expect(composed.runtime.adapter.getSnapshot().status).toBe('connected'));
      const replacement = FakeWebSocket.instances[1]!;
      expect(new URL(replacement.url).searchParams.get('conversation_id')).toBe('conv-auth-refresh');
      expect(composed.providerFetch.mock.calls.filter(([url]) => String(url).endsWith('/client_secrets'))).toHaveLength(2);
      expect(first.readyState).toBe(3);
      expect(replacement.readyState).toBe(FakeWebSocket.OPEN);
      expect(composed.getController().getOwnedAttemptId()).not.toBeNull();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it.each([
    { memoryEnabled: true, expectedConversationId: 'conv-before-disconnect' },
    { memoryEnabled: false, expectedConversationId: null },
  ] as const)('uses the carrier memory setting ($memoryEnabled) on a replacement Grok connection', async ({
    memoryEnabled, expectedConversationId,
  }) => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      const first = FakeWebSocket.instances[0]!;
      first.emitConversationId('conv-before-disconnect');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-before-disconnect'));

      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      await composed.runtime.adapter.start({
        sessionId: '', requestedTargetSessionAddress: null,
        conversationSelection: { kind: 'continue', conversationSessionAddress: {
          serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID,
        } },
      });
      const continued = FakeWebSocket.instances[1]!;
      expect(new URL(continued.url).searchParams.get('conversation_id')).toBe('conv-before-disconnect');

      await sync.patchSessionMetadataWithRetry(XAI_HISTORY_SESSION_ID, metadata => ({
        ...metadata, work: { ...(metadata.work as object | undefined), memoryEnabled },
      }));
      expect(environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID)?.work).toMatchObject({ memoryEnabled });

      continued.emit('close', { code: 1006, reason: '' });
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(FakeWebSocket.instances).toHaveLength(3));
      await waitForTestEvent(composed.runtime.adapter.subscribe!, () => {
        expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      });
      expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.get('conversation_id')).toBe(expectedConversationId);
    } finally {
      await composed.dispose();
    }
  });

  it.each(['first_message_after_open', 'after_reconnect_settles'] as const)(
    'paces repeated successful xAI auth refresh through visible cancellable backoff (%s)', async timing => {
      await environment.installSettings(true);
      const composed = await environment.createRuntime();
      const emitSecondExpiration = (socket: FakeWebSocket) => socket.emit('message', { data: JSON.stringify({
        type: 'error', event_id: `auth-expiration-${FakeWebSocket.instances.indexOf(socket)}`,
        error: { code: 'client_secret_expired' },
      }) });
      const emit = FakeWebSocket.prototype.emit;
      if (timing === 'first_message_after_open') {
        vi.spyOn(FakeWebSocket.prototype, 'emit').mockImplementation(function (this: FakeWebSocket, type, event) {
          emit.call(this, type, event);
          if (type === 'open' && FakeWebSocket.instances[1] === this) emitSecondExpiration(this);
        });
      }
      try {
        await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
        const first = FakeWebSocket.instances[0]!;
        const attemptId = composed.getController().getOwnedAttemptId();
        first.emitConversationId('conv-auth-refresh-repeated');
        await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
          environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
        )?.conversationId).toBe('conv-auth-refresh-repeated'));
        const backoffMs = VOICE_RUNTIME_CONFIG_DEFAULTS.realtime.reconnect.baseBackoffMs;
        type Backoff = { handle: ReturnType<typeof setTimeout>; hasElapsed: () => boolean };
        let nextBackoff = createDeferred<Backoff>();
        const schedule = globalThis.setTimeout;
        vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
          if (delay !== backoffMs) return schedule(callback, delay, ...args);
          let elapsed = false;
          const handle = schedule(() => {
            elapsed = true;
            callback(...args);
          }, delay);
          nextBackoff.resolve({ handle, hasElapsed: () => elapsed });
          return handle;
        });
        const cancel = vi.spyOn(globalThis, 'clearTimeout');
        const waitForBackoff = async (socketCount: number) => {
          // Auth and WebSocket cleanup run on the real event loop before the
          // reconnect clock starts. Observe the actual timer at that boundary.
          const backoff = await nextBackoff.promise;
          nextBackoff = createDeferred<Backoff>();
          expect(FakeWebSocket.instances).toHaveLength(socketCount);
          expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
            presentationState: 'reconnecting', reconnectRetryAvailable: true, canStop: true,
          });
          return backoff;
        };
        const waitForReplacement = async (socketCount: number) => {
          const backoff = await waitForBackoff(socketCount);
          await waitForTestEvent(FakeWebSocket.subscribe, () => expect(FakeWebSocket.instances).toHaveLength(socketCount + 1));
          expect(backoff.hasElapsed()).toBe(true);
        };
        first.emit('message', { data: JSON.stringify({
          type: 'error', event_id: 'auth-expiration-first', error: { code: 'client_secret_expired' },
        }) });
        await waitForReplacement(1);
        const second = FakeWebSocket.instances[1]!;
        if (timing === 'after_reconnect_settles') {
          await waitForTestEvent(composed.runtime.adapter.subscribe!, () => expect(composed.runtime.adapter.getSnapshot().status).toBe('connected'));
          emitSecondExpiration(second);
        }
        await waitForReplacement(2);
        const third = FakeWebSocket.instances[2]!;
        expect(new URL(third.url).searchParams.get('conversation_id')).toBe('conv-auth-refresh-repeated');
        await waitForTestEvent(composed.runtime.adapter.subscribe!, () => expect(composed.runtime.adapter.getSnapshot().status).toBe('connected'));
        expect(composed.getController().getOwnedAttemptId()).toBe(attemptId);
        emitSecondExpiration(third);
        const replacedBackoff = await waitForBackoff(3);
        // A deliberate Start replaces the retrying attempt without awaiting
        // its backoff. Fresh admission uses the real Account/transport owners.
        await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
        expect(cancel).toHaveBeenCalledWith(replacedBackoff.handle);
        expect(replacedBackoff.hasElapsed()).toBe(false);
        expect(composed.getController().getOwnedAttemptId()).not.toBe(attemptId);
        expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
        const fresh = FakeWebSocket.instances.at(-1)!;
        expect(fresh).not.toBe(third);
        const openedAfterStart = FakeWebSocket.instances.length;
        emitSecondExpiration(fresh);
        const stoppedBackoff = await waitForBackoff(openedAfterStart);
        await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
        expect(cancel).toHaveBeenCalledWith(stoppedBackoff.handle);
        expect(stoppedBackoff.hasElapsed()).toBe(false);
        expect(FakeWebSocket.instances).toHaveLength(openedAfterStart);
        expect(composed.getController().getOwnedAttemptId()).toBeNull();
      } finally {
        await composed.runtime.dispose();
        composed.hostLease.revoke();
      }
    },
  );

  it('says a failed reply on the live call and clears it when the next reply speaks', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      const socket = FakeWebSocket.instances[0]!;
      const finish = (id: string, status: string) => socket.emit('message', { data: JSON.stringify({
        type: 'response.done', event_id: `done-${id}`, response: { id, status },
      }) });
      finish('stopped-reply', 'cancelled');
      finish('failed-reply', 'failed');
      const failed = await waitForTestEvent(composed.runtime.adapter.subscribe!, composed.runtime.adapter.getSnapshot,
        snapshot => snapshot.errorMessage !== undefined);
      // The call stays open: the person asks again, so no control restarts it.
      expect(failed).toMatchObject({ status: 'connected', canStop: true,
        errorCode: 'provider_error', errorMessage: 'voice_response_incomplete', errorRecoveryAction: 'none' });
      const captureContext = environment.audioContexts.find(context => context.processor.onaudioprocess !== null)!;
      socket.emit('message', { data: JSON.stringify({
        type: 'response.output_audio.delta', event_id: 'next-audio', item_id: 'next-reply', delta: 'AQACAA==',
      }) });
      await captureContext.sourceCreated();
      await waitForTestEvent(composed.runtime.adapter.subscribe!, composed.runtime.adapter.getSnapshot,
        snapshot => snapshot.mode === 'speaking' && !snapshot.errorMessage);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it.each(['buffer_full', 'closed_after_send'] as const)(
    'offers Retry after xAI transport failure without replaying the tool result (%s)', async transportLoss => {
    await environment.installSettings(true);
    storage.setState(current => {
      const voice = voiceSettingsParse(readVoiceSettingsInput(current.settings));
      const next = { ...voice, privacy: { ...voice.privacy, shareDeviceInventory: true } };
      return { settings: { ...current.settings, ...normalizeVoiceSettingsLocalDelta({ voice: next }, current.settings) } };
    });
    const composed = await environment.createRuntime();
    const inventoryRequest = vi.fn(async () => {
      // The actual xAI driver, not a replaced sendControl decision, observes
      // the browser SDK's full send buffer before attempting result delivery.
      if (transportLoss === 'buffer_full') FakeWebSocket.instances[0]!.bufferedAmount = 512 * 1024 + 1;
      return Response.json([]);
    });
    if (transportLoss === 'closed_after_send') {
      const send = FakeWebSocket.prototype.send;
      vi.spyOn(FakeWebSocket.prototype, 'send').mockImplementation(function (this: FakeWebSocket, value) {
        send.call(this, value);
        if (this === FakeWebSocket.instances[0] && JSON.parse(value).item?.type === 'function_call_output') {
          this.emit('close', { code: 1006, reason: '' });
        }
      });
    }
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({ status: 'connected' });
      const first = FakeWebSocket.instances[0]!;
      first.emitConversationId('conv-stable-tool');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-stable-tool'));
      environment.machineInventoryRequest = inventoryRequest;
      first.emit('message', { data: JSON.stringify({
        type: 'response.created', event_id: 'stable-tool-created', response: { id: 'stable-tool-response' },
      }) });
      first.emit('message', { data: JSON.stringify({
        type: 'response.function_call_arguments.done', event_id: 'stable-tool-arguments', response_id: 'stable-tool-response',
        call_id: 'stable-tool-call', name: 'listMachines', arguments: JSON.stringify({ refresh: true }),
      }) });
      first.emit('message', { data: JSON.stringify({
        type: 'response.done', event_id: 'stable-tool-done', response: { id: 'stable-tool-response', status: 'completed' },
      }) });
      const failure = await waitForTestEvent(composed.runtime.adapter.subscribe!, composed.runtime.adapter.getSnapshot,
        snapshot => !snapshot.canStop && snapshot.errorCode !== undefined);
      expect(failure).toMatchObject({
        status: 'error', errorCode: 'voice_tool_result_delivery_unrecoverable', errorRecoveryAction: 'retry',
      });
      expect(FakeWebSocket.instances).toHaveLength(1);
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      expect(FakeWebSocket.instances).toHaveLength(2);
      const second = FakeWebSocket.instances[1]!;
      expect(new URL(second.url).searchParams.get('conversation_id')).toBe('conv-stable-tool');
      expect(second.sent.map(value => JSON.parse(value)).filter(event => (
        event.item?.type === 'function_call_output' || event.type === 'response.create'
      ))).toEqual([]);
      expect(first.sent.map(value => JSON.parse(value)).filter(event => (
        event.item?.type === 'function_call_output'
      ))).toEqual(transportLoss === 'closed_after_send' ? [expect.objectContaining({ item: expect.objectContaining({
        call_id: 'stable-tool-call', output: expect.stringContaining('items'),
      }) })] : []);
      expect(inventoryRequest).toHaveBeenCalledOnce();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('releases old microphone and sound and drops a late Home result while a fresh call answers', async () => {
    await environment.installSettings(true);
    storage.setState(current => {
      const voice = voiceSettingsParse(readVoiceSettingsInput(current.settings));
      const next = { ...voice, privacy: { ...voice.privacy, shareDeviceInventory: true } };
      return { settings: { ...current.settings, ...normalizeVoiceSettingsLocalDelta({ voice: next }, current.settings) } };
    });
    const inventoryRequested = createDeferred<void>();
    const inventoryResponse = createDeferred<Response>();
    const inventoryRequest = vi.fn(() => {
      inventoryRequested.resolve();
      return inventoryResponse.promise;
    });
    const machineRow = createPlainMachineRowFixture({ id: 'pending-read-machine', accountId: 'xai-composed-account' });
    const composed = await environment.createRuntime();
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      const first = FakeWebSocket.instances[0]!;
      first.emitConversationId('conv-pending-read');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-pending-read'));
      environment.machineInventoryRequest = inventoryRequest;
      first.emit('message', { data: JSON.stringify({
        type: 'response.function_call_arguments.done', event_id: 'pending-read-arguments', response_id: 'pending-read-response',
        call_id: 'pending-read-call', name: 'listMachines', arguments: JSON.stringify({ refresh: true }),
      }) });
      first.emit('message', { data: JSON.stringify({
        type: 'response.done', event_id: 'pending-read-done', response: { id: 'pending-read-response', status: 'completed' },
      }) });
      await inventoryRequested.promise;
      const oldMicTrack = environment.browser.micTrack;
      const oldAudio = environment.audioContexts.find(context => context.processor.onaudioprocess !== null)!;
      first.emit('message', { data: JSON.stringify({
        type: 'response.output_audio.delta', event_id: 'old-audio', delta: 'AQACAA==',
      }) });
      const oldSound = await oldAudio.sourceCreated();
      await oldSound.started;
      // The browser error event reports transport loss without a provider close cause.
      first.emit('error');
      const failure = await waitForTestEvent(composed.runtime.adapter.subscribe!, composed.runtime.adapter.getSnapshot,
        snapshot => !snapshot.canStop && snapshot.errorCode !== undefined);
      expect(failure).toMatchObject({
        status: 'error', errorCode: 'voice_tool_result_delivery_unrecoverable', errorRecoveryAction: 'retry',
      });
      expect(oldMicTrack.readyState).toBe('ended');
      expect(oldSound.stop).toHaveBeenCalledOnce();
      expect(FakeWebSocket.instances).toHaveLength(1);
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      expect(FakeWebSocket.instances).toHaveLength(2);
      const second = FakeWebSocket.instances[1]!;
      expect(new URL(second.url).searchParams.get('conversation_id')).toBe('conv-pending-read');
      inventoryResponse.resolve(Response.json([machineRow]));
      await waitForTestEvent(storage.subscribe, () => expect(storage.getState().machines[machineRow.id]).toBeDefined());
      const newAudio = environment.audioContexts.find(context => context.processor.onaudioprocess !== null)!;
      expect(newAudio).not.toBe(oldAudio);
      second.emit('message', { data: JSON.stringify({
        type: 'response.output_audio.delta', event_id: 'current-audio', delta: 'AwAEAA==',
      }) });
      const newSound = await newAudio.sourceCreated();
      await newSound.started;
      expect(newAudio.sources).toEqual([newSound]);
      expect(newSound.buffer?.samples).toEqual(new Float32Array([3 / 32_767, 4 / 32_767]));
      expect(oldAudio.sources).toEqual([oldSound]);
      expect(FakeWebSocket.instances.flatMap(socket => socket.sent.map(value => JSON.parse(value))).filter(event => (
        event.item?.type === 'function_call_output' || event.type === 'response.create'
      ))).toEqual([]);
      expect(inventoryRequest).toHaveBeenCalledOnce();
    } finally {
      inventoryResponse.resolve(Response.json([]));
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it.each([
    ['NotFoundError', 'mic_unavailable', 'retry'],
    ['NotAllowedError', 'mic_permission_denied', 'open_settings'],
  ] as const)('presents the PCM microphone recovery for %s', async (name, errorCode, errorRecoveryAction) => {
    await environment.installSettings(false);
    const composed = await environment.createRuntime();
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('Microphone unavailable', name));
    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null }).catch(error => {
        expect(error).toMatchObject({ code: errorCode });
      });
      expect(composed.runtime.adapter.getSnapshot()).toMatchObject({
        status: 'error', errorCode, errorRecoveryAction,
      });
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('runs approved SavedSecret through public activation, host PCM/WebSocket, and the canonical history carrier', async () => {
    await environment.installSettings(false);
    const composed = await environment.createRuntime();

    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });

      expect(composed.providerFetch.mock.calls.filter(([url]) => String(url).endsWith('/client_secrets'))).toHaveLength(1);
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
      expect(environment.audioContexts.some(context => context.createMediaStreamSource.mock.calls.some(([stream]) => stream === environment.browser.micStream))).toBe(true);
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(FakeWebSocket.instances[0]?.protocols).toEqual([
        'xai-client-secret.source-composed',
      ]);
      const captureContext = environment.audioContexts.find(context => context.processor.onaudioprocess !== null);
      if (!captureContext) throw new Error('The real PCM capture did not subscribe to browser input');
      captureContext.emitInput(new Float32Array(2_400).fill(0.25));
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(FakeWebSocket.instances[0]!.sent.map(value => JSON.parse(value))).toContainEqual(
        expect.objectContaining({ type: 'input_audio_buffer.append', audio: expect.any(String) }),
      ));
      FakeWebSocket.instances[0]!.emit('message', { data: JSON.stringify({ type: 'response.output_audio.delta', delta: 'AQACAA==' }) });
      await captureContext.sourceCreated();
      expect(captureContext.sources).toHaveLength(1);
      expect(captureContext.sources[0]?.buffer?.samples).toEqual(new Float32Array([1 / 32_767, 2 / 32_767]));
      expect(Object.keys(storage.getState().sessions)).toEqual([
        XAI_HISTORY_SESSION_ID,
      ]);
      const binding = voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      );
      expect(binding).toMatchObject({
        adapterId: 'happier.voice.xai/realtime-grok',
        lifetime: 'runtime_attempt',
        targetSessionAddress: null,
      });
      expect(binding?.conversationSessionId).toBe(XAI_HISTORY_SESSION_ID);
      expect(storage.getState().sessions[binding!.conversationSessionId]).toMatchObject({
        id: XAI_HISTORY_SESSION_ID,
        active: false,
      });
      await expect(voiceSessionBindingManager.ensureBoundForOpenConversation({
        openConversationSessionId: binding!.conversationSessionId,
        fallbackControlSessionId: composed.controlSessionId,
        activeAdapterId: 'happier.voice.xai/realtime-grok',
        providerId: 'happier.voice.xai/realtime-grok',
        requestedTargetSessionId: null,
      })).resolves.toEqual({
        conversationSessionId: XAI_HISTORY_SESSION_ID,
        conversationServerId: binding!.conversationSessionAddress.serverId,
      });

      FakeWebSocket.instances[0]!.emitConversationId('conv-runtime-only');
      await Promise.resolve();
      expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();

      FakeWebSocket.instances[0]!.emit('message', {
        data: JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          event_id: 'xai-source-composed-user-final',
          item_id: 'xai-source-composed-user',
          transcript: 'hello through Grok Voice',
        }),
      });
      await waitForTestEvent(storage.subscribe, () => expect(
        readCanonicalVoiceTranscriptSnapshot(binding!.conversationSessionId),
      ).toEqual([
        expect.objectContaining({
          role: 'user',
          text: 'hello through Grok Voice',
        }),
      ]));
      await waitForTestEvent(storage.subscribe, () => {
        expect(readStoredSessionMessages(storage.getState(), binding!.conversationSessionId)).toEqual([
          expect.objectContaining({
            kind: 'user-text',
            text: 'hello through Grok Voice',
          }),
        ]);
      });

      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      expect(voiceSessionBindingStore.getState().getByControlSessionId(
        composed.controlSessionId,
      )).toBeNull();
      expect(environment.browser.micTrack.stop).toHaveBeenCalled();
      expect(environment.audioContexts.every(context => context.close.mock.calls.length > 0)).toBe(true);
      expect(captureContext.sources[0]?.stop).toHaveBeenCalled();
      expect(captureContext.processor.disconnect).toHaveBeenCalled();
      expect(readCanonicalVoiceTranscriptSnapshot(
        binding!.conversationSessionId,
      )).toEqual([]);
      expect(storage.getState().sessions[binding!.conversationSessionId])
        .toBeDefined();
      expect(readStoredSessionMessages(storage.getState(), binding!.conversationSessionId)).toEqual([
        expect.objectContaining({ kind: 'user-text', text: 'hello through Grok Voice' }),
      ]);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  /** Presses Start in a Session a colleague shared with edit access; `owned` makes it the person's own, not loaded yet. */
  async function startInListedSession(owned = false, queuedScenario?: string, equalNames = false) {
    await environment.installSettings(true);
    const { serverId, serverUrl } = getActiveServerSnapshot();
    const address = { serverId, sessionId: queuedScenario ? `first-session-${queuedScenario}` : 'colleague-session' };
    // The Home gives the owner part, with computer, folder and choices, to the Session's owner only.
    const metadata = { path: '', host: '', summary: { text: 'Fix the login page', updatedAt: 1 } };
    const listed = createSessionFixture({ id: address.sessionId, serverId, active: !queuedScenario, presence: 'online', encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata, ownerMetadataView: equalNames ? metadata : null,
      ...(owned ? {} : { accessLevel: 'edit' as const, canApprovePermissions: false }) });
    const secondTitle = equalNames ? 'Fix the login page' : 'Release notes';
    const second = { ...listed, id: `second-session-${queuedScenario}`,
      metadata: { ...listed.metadata!, path: '/work/backend', summary: { text: secondTitle, updatedAt: 1 } } };
    const secondRecord = createPlainSessionByIdResponseFixture({ ...second, ownerMetadataView: second.metadata });
    const pending = queuedScenario ? [listed, ...(equalNames ? [] : [second])].map(({ id }) => createSessionPendingHttpBoundary(id)) : [];
    const executeRemote = vi.fn(() => ({ status: 'accepted', localId: 'clarified-xai-send' }));
    const { connectRealtimeVoiceRecipientHome } = await import('@/dev/testkit/harness/realtimeVoiceRecipientHome');
    const otherHome = equalNames ? await connectRealtimeVoiceRecipientHome({
      callingServerId: serverId, sessionId: second.id, title: secondTitle, execute: executeRemote,
    }) : null;
    storage.getState().applySessions([...Object.values(storage.getState().sessions), listed, ...(queuedScenario && !equalNames ? [second] : [])]);
    const messages: Array<{ path: string; body: string }> = [];
    answerHome = (path, init) => {
      if (queuedScenario && (path === '/v1/features' || path === '/v1/features/authenticated')) {
        return Response.json(createRootLayoutFeaturesResponse({
          features: { voice: { enabled: true, happierVoice: { enabled: true } } }, capabilities: {
          session: { ...DEFAULT_SESSION_CAPABILITIES, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 } },
        } }));
      }
      for (const boundary of pending) {
        const response = boundary.handle(new URL(path, serverUrl), init);
        if (response) return response;
      }
      if (init?.method === 'POST' && /\/sessions\/[^/]+\//.test(path)) messages.push({ path, body: String(init.body) });
      const record = createPlainSessionByIdResponseFixture(owned ? listed : { ...listed, ownerMetadataView: listed.metadata });
      if (queuedScenario && path === `/v2/sessions/${second.id}`) {
        return Response.json(secondRecord);
      }
      if (path === '/v2/sessions') return Response.json({
        sessions: queuedScenario && !equalNames ? [record.session, secondRecord.session] : [record.session], hasNext: false, nextCursor: null,
      });
      return path === `/v2/sessions/${address.sessionId}` ? Response.json(record) : null;
    };
    if (queuedScenario) {
      const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      expect(await getServerFeaturesSnapshot({ serverId, force: true })).toMatchObject({
        status: 'ready', features: { capabilities: { session: { pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 } } } },
      });
    }
    const composed = await environment.createRuntime();
    const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
    const lifecycle = createVoiceSessionLifecycleController();
    lifecycle.setConfiguredProviderId(environment.xaiEntry().providerId);
    await lifecycle.toggle(address);
    return { address, secondSessionId: second.id, secondTitle, composed, lifecycle, messages, pending, otherHome, executeRemote, async dispose() {
      await lifecycle.dispose();
      await composed.dispose();
      await otherHome?.dispose();
    } };
  }

  it('talks in a Session a colleague shared, and keeps what is said out of the colleague’s Session', async () => {
    const call = await startInListedSession();
    try {
      expect(call.lifecycle.getSnapshot()).toMatchObject({ status: 'connected' });
      const socket = FakeWebSocket.instances[0]!;
      expect(voiceSessionBindingStore.getState().getByControlSessionId(call.address.sessionId)).toMatchObject({
        conversationSessionId: XAI_HISTORY_SESSION_ID, targetSessionAddress: call.address });
      const say = async (id: string, transcript: string) => {
        const heard = call.messages.length;
        socket.emit('message', { data: JSON.stringify({ type: 'input_audio_buffer.committed', event_id: `${id}-spoken`, item_id: id }) });
        socket.emit('message', { data: JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed',
          event_id: `${id}-heard`, item_id: id, transcript }) });
        await waitForTestEvent(environment.subscribeNetwork, () => expect(call.messages.length).toBeGreaterThan(heard));
      };
      await say('heard-item', 'my own private question');
      expect(call.messages.map(message => message.path)).toEqual([`/v2/sessions/${XAI_HISTORY_SESSION_ID}/messages`]);
      const useTool = async (name: string, input: Readonly<Record<string, unknown>>, id = name) => {
        socket.emit('message', { data: JSON.stringify({ type: 'response.created', event_id: `${id}-created`,
          response: { id: `${id}-response`, status: 'in_progress' } }) });
        socket.emit('message', { data: JSON.stringify({ type: 'response.function_call_arguments.done', event_id: `${id}-arguments`,
          response_id: `${id}-response`, call_id: id, name, arguments: JSON.stringify(input) }) });
        socket.emit('message', { data: JSON.stringify({ type: 'response.done', event_id: `${id}-done`,
          response: { id: `${id}-response`, status: 'completed' } }) });
        const answer = () => socket.sent.map(value => JSON.parse(value)).find(event => event.item?.call_id === id)?.item.output;
        await waitForTestEvent(FakeWebSocket.subscribe, () => expect(answer()).toBeDefined());
        return JSON.parse(answer());
      };
      const { address } = call;
      const { localId: _first, ...sent } = await useTool('sendSessionMessage', { sessionTitle: null, message: 'Add a test' });
      expect(storage.getState().sessionPending[address.sessionId]?.messages).toEqual([expect.objectContaining({ text: 'Add a test' })]);
      // The person cuts off the App's sentence, then asks for another send.
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(socket.sent.map(value => JSON.parse(value)))
        .toContainEqual(expect.objectContaining({ item: expect.objectContaining({ type: 'force_message' }) })));
      for (const [type, status] of [['response.created', 'in_progress'], ['response.done', 'cancelled']]) {
        socket.emit('message', { data: JSON.stringify({ type, event_id: `app-sentence-${status}`, response: { id: 'app-sentence', status } }) });
      }
      await say('next-item', 'Tell it to check the van too');
      // Asking for the answer too sends the same way.
      expect(await useTool('sendSessionMessage', { sessionTitle: null, message: 'Check the van', reply: 'wait' }, 'send-and-wait'))
        .toEqual({ ...sent, ok: true, localId: expect.any(String) });
      expect(storage.getState().sessionPending[address.sessionId]?.messages.map(({ text }) => text)).toEqual(['Add a test', 'Check the van']);
      expect(await useTool('getSessionActivity', { sessionId: address.sessionId })).toMatchObject({ ok: true, active: true });
      expect(await useTool('getSessionRecentMessages', { sessionId: address.sessionId })).toMatchObject({ ok: true });
      expect(await useTool('listSessions', {})).toMatchObject({ ok: true, serverId: address.serverId, sessions: [{ sessionId: address.sessionId, title: 'Fix the login page' }] });
      expect(await useTool('openSession', { sessionId: address.sessionId })).toMatchObject({ ok: true, status: 'opened', address });
      expect(call.messages.map(message => message.path)).toEqual(Array(2).fill(`/v2/sessions/${XAI_HISTORY_SESSION_ID}/messages`));
    } finally { await call.dispose(); }
  });

  it.each(['unknown name', 'equal names'] as const)('waits for a new xAI person turn after %s', async scenario => {
    const equal = scenario === 'equal names';
    const call = await startInListedSession(equal, 'recipient-refused', equal);
    try {
      const socket = FakeWebSocket.instances[0]!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const say = async (id: string, transcript: string) => {
        const heard = call.messages.length;
        emit({ type: 'input_audio_buffer.speech_started', event_id: `${id}-started`, item_id: id });
        emit({ type: 'input_audio_buffer.speech_stopped', event_id: `${id}-stopped`, item_id: id });
        emit({ type: 'input_audio_buffer.committed', event_id: `${id}-committed`, item_id: id });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: `${id}-heard`, item_id: id, transcript });
        await waitForTestEvent(environment.subscribeNetwork, () => expect(call.messages.length).toBeGreaterThan(heard));
      };
      const send = async (id: string, recipient: Record<string, unknown> = {}, canonical = false) => {
        const input = { sessionTitle: null, ...recipient, message: 'Add a note' };
        emit({ type: 'response.created', event_id: `${id}-created`, response: { id, status: 'in_progress' } });
        emit({ type: 'response.function_call_arguments.done', event_id: `${id}-arguments`, response_id: id,
          call_id: id, name: canonical ? 'action_execute' : 'sendSessionMessage',
          arguments: JSON.stringify(canonical ? { actionId: 'session.message.send', input } : input) });
        emit({ type: 'response.done', event_id: `${id}-done`, response: { id, status: 'completed' } });
        const output = () => socket.sent.map(frame => JSON.parse(frame)).find(event => event.item?.call_id === id)?.item.output;
        await waitForTestEvent(FakeWebSocket.subscribe, () => expect(output()).toBeDefined());
        return JSON.parse(output());
      };

      const sessionTitle = equal ? call.secondTitle : 'Will Opland';
      await say('request', `Tell ${sessionTitle} to add a note.`);
      const refused = await send('refused', { sessionTitle });
      expect(refused).toMatchObject({
        ok: false, errorCode: equal ? 'session_id_ambiguous' : 'session_not_found', details: { nextStep: expect.any(String) },
      });
      const held = { ok: false, errorCode: 'voice_tool_requires_user_input' };
      expect(await send('unnamed')).toMatchObject(held);
      const responseRequests = () => socket.sent.map(frame => JSON.parse(frame)).filter(event => event.type === 'response.create').length;
      const beforeQuestion = responseRequests();
      expect(await send('open-title', { sessionTitle: 'Fix the login page' }, true)).toMatchObject(held);
      expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual(equal ? [0] : [0, 0]);
      expect(call.executeRemote).not.toHaveBeenCalled();

      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(responseRequests()).toBeGreaterThan(beforeQuestion));
      emit({ type: 'response.created', event_id: 'question-created', response: { id: 'question', status: 'in_progress' } });
      emit({ type: 'response.output_audio_transcript.done', event_id: 'question-text', response_id: 'question',
        item_id: 'question-item', transcript: equal ? 'The web or backend one?' : 'Which Session did you mean?' });
      emit({ type: 'response.done', event_id: 'question-done', response: { id: 'question', status: 'completed' } });
      await vi.waitFor(() => expect(call.composed.getController().isTurnQuiet()).toBe(true));

      await say('answer', equal ? 'the backend one' : 'I meant Release notes.');
      if (equal) {
        const backend = refused.details.candidates.find((row: { serverName: string }) => row.serverName === 'Backend');
        expect(backend, JSON.stringify(refused.details)).toMatchObject({ serverId: call.otherHome!.serverId, sessionId: call.secondSessionId });
        const { serverId, sessionId } = backend;
        const accepted = await send('right', { sessionTitle, sessionId, serverId }, true);
        expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(call.executeRemote).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId, message: 'Add a note' }), expect.any(Object));
        expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual([0]);
      } else {
        const accepted = await send('right', { sessionTitle: call.secondTitle });
        expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, status: 'held' });
        expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual([0, 1]);
        expect(storage.getState().sessionPending[call.secondSessionId]?.messages.map(({ text }) => text)).toEqual(['Add a note']);
      }
    } finally { await call.dispose(); }
  });

  it.each(['two sends', 'one send', 'interrupted'] as const)('handles %s after saying a send was queued', async (scenario) => {
    const call = await startInListedSession(false, scenario.replaceAll(' ', '-'));
    try {
      const socket = FakeWebSocket.instances[0]!;
      const emit = (event: Readonly<Record<string, unknown>>) => socket.emit('message', { data: JSON.stringify(event) });
      const sent = () => socket.sent.map(value => JSON.parse(value));
      const requestCount = () => sent().filter(event => event.type === 'response.create').length;
      const readouts = () => sent().filter(event => event.item?.type === 'force_message').map(event => event.item);
      const toolResult = (id: string) => {
        const output = sent().find(event => event.item?.call_id === id)?.item.output;
        return output === undefined ? undefined : JSON.parse(output);
      };
      const useSend = (id: string, message: string, sessionTitle?: string) => {
        emit({ type: 'response.created', event_id: `${id}-created`, response: { id, status: 'in_progress' } });
        emit({ type: 'response.function_call_arguments.done', event_id: `${id}-arguments`, response_id: id,
          call_id: id, name: 'sendSessionMessage', arguments: JSON.stringify({ sessionTitle: sessionTitle ?? null, message }) });
        emit({ type: 'response.done', event_id: `${id}-done`, response: { id, status: 'completed' } });
      };
      emit({ type: 'input_audio_buffer.committed', event_id: 'committed', item_id: 'person' });
      emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'heard', item_id: 'person',
        transcript: scenario === 'one send' ? 'Tell the first session to add a test.'
          : 'Tell the first session to add a test, and then tell the second session to update the changelog.' });
      useSend('first', 'Add a test');
      await vi.waitFor(() => expect(readouts()).toHaveLength(1));
      const { id: itemId, content: [{ text }] } = readouts()[0];
      const { t } = await import('@/text');
      expect(toolResult('first')).toMatchObject({ ok: true, status: 'held' });
      expect(text).toBe(t('session.pendingActivation.queued.title'));
      const before = requestCount();
      const captureContext = environment.audioContexts.find(context => context.processor.onaudioprocess !== null)!;
      emit({ type: 'response.created', event_id: 'summary-created', response: { id: 'summary', status: 'in_progress' } });
      emit({ type: 'response.output_audio.delta', event_id: 'summary-audio', response_id: 'summary', item_id: itemId, delta: 'AQACAA==' });
      emit({ type: 'response.output_audio_transcript.done', event_id: 'summary-text', response_id: 'summary', item_id: itemId, transcript: text });
      await vi.waitFor(() => expect(captureContext.sources).toHaveLength(1));
      const [playback] = captureContext.sources;
      if (scenario === 'interrupted') {
        emit({ type: 'input_audio_buffer.speech_started', event_id: 'speech-started', item_id: 'new-person' });
        emit({ type: 'response.done', event_id: 'summary-done', response: { id: 'summary', status: 'cancelled' } });
        emit({ type: 'input_audio_buffer.speech_stopped', event_id: 'speech-stopped', item_id: 'new-person' });
        emit({ type: 'input_audio_buffer.committed', event_id: 'new-commit', item_id: 'new-person' });
        emit({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'new-words', item_id: 'new-person',
          transcript: 'Leave the second session alone. Tell the first one to add a screenshot.' });
        useSend('new-send', 'Add a screenshot');
        await vi.waitFor(() => expect(toolResult('new-send')).toMatchObject({ ok: true, status: 'held' }));
        expect(requestCount()).toBe(before);
        expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual([2, 0]);
        return;
      }
      emit({ type: 'response.done', event_id: 'summary-done', response: { id: 'summary', status: 'completed' } });
      expect(requestCount()).toBe(before);
      expect(playback?.onended).toBeTypeOf('function');
      playback?.onended?.();
      await vi.waitFor(() => expect(requestCount()).toBe(before + 1));
      if (scenario === 'one send') {
        const controller = call.composed.getController();
        emit({ type: 'response.created', event_id: 'no-more-work-created', response: { id: 'no-more-work', status: 'in_progress' } });
        await vi.waitFor(() => expect(controller.isTurnQuiet(false, 'no-more-work') && !controller.isTurnQuiet()).toBe(true));
        expect(controller.isAnswerOwed()).toBe(false);
        emit({ type: 'response.done', event_id: 'no-more-work-done', response: { id: 'no-more-work', status: 'failed' } });
        await vi.waitFor(() => expect(controller.isTurnQuiet()).toBe(true));
        expect(readouts()).toHaveLength(1);
        expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual([1, 0]);
        return;
      }
      // The socket only makes a second tool call once the App actually requests the follow-up.
      useSend('second', 'Update the changelog', call.secondTitle);
      await vi.waitFor(() => expect(toolResult('second'), JSON.stringify(toolResult('second'))).toMatchObject({ ok: true, status: 'held' }));
      expect(storage.getState().sessionPending[call.address.sessionId]?.messages.map(({ text }) => text)).toEqual(['Add a test']);
      expect(storage.getState().sessionPending[call.secondSessionId]?.messages.map(({ text }) => text)).toEqual(['Update the changelog']);
      expect(call.pending.map(boundary => boundary.enqueued.size)).toEqual([1, 1]);
      // Messages an earlier case left waiting for its own Session may still be delivered here.
      expect(call.messages.filter(({ path }) => [call.address.sessionId, call.secondSessionId].some(id => path.includes(`/${id}/`)))).toEqual([]);
    } finally { await call.dispose(); }
  });

  it('waits for the owner part of the person’s own Session instead of taking it for a shared one', async () => {
    const call = await startInListedSession(true);
    try {
      expect(call.lifecycle.getSnapshot().status).not.toBe('connected');
      expect(FakeWebSocket.instances).toHaveLength(0);
    } finally { await call.dispose(); }
  });

  it.each([
    { ends: 'answered', saying: true, blocked: false }, { ends: 'answered', saying: false, blocked: false },
    { ends: 'refused', saying: true, blocked: false }, { ends: 'refused', saying: false, blocked: false },
    { ends: 'never sent', saying: false, blocked: false }, { ends: 'answered', saying: true, blocked: true },
  ] as const)('says once why a Session’s answer is awaited and then how it ended ($ends, sentence still open: $saying, blocked: $blocked)', async ({ ends, saying, blocked }) => {
    await environment.installSettings(true);
    const { serverId, serverUrl } = getActiveServerSnapshot();
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createMachineReadBatchResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
    const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { t } = await import('@/text');
    const settled = createDeferred<unknown>();
    const received: unknown[] = [];
    const boundaries = await Promise.all((['action.spec.get', 'session.message.send'] as const).map(actionId =>
      createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: 'srv_xai_composed', accountId: 'xai-composed-account',
        machineId: 'm1', tokenEpoch: 0, actionId, execute: input => {
          if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(getActionSpec('session.message.send'),
            { surface: 'ui', includeOutputSchema: true }) };
          received.push(input);
          return settled.promise;
        } })));
    let pendingBlockedCount = blocked ? 1 : 0;
    const session = createSessionFixture({ id: 'working-session', serverId, active: true, presence: 'online', encryptionMode: 'plain',
      pendingBlockedCount, metadata: { path: '/repo', host: 'host', machineId: 'm1' } });
    storage.getState().applySessions([...Object.values(storage.getState().sessions), session]);
    answerHome = async (path, init) => {
      if (path === `/v2/sessions/${session.id}`) {
        const detail = createPlainSessionByIdResponseFixture(session);
        return Response.json({ ...detail, session: { ...detail.session, pendingBlockedCount } });
      }
      for (const boundary of boundaries) {
        const machine = { ...boundary.machine, operationProtocolCapabilitiesRevision: 1,
          operationProtocolCapabilities: ends === 'never sent' ? {} : { sessionMessageReply: { protocolVersions: [1] } } };
        if (path === '/v1/machines') return Response.json([machine]);
        if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machine : null);
        const answer = await boundary.handle(new URL(path, serverUrl), init);
        if (answer) return answer;
      }
      return null;
    };
    const composed = await environment.createRuntime();
    try {
      await composed.runtime.adapter.start({ sessionId: session.id, requestedTargetSessionAddress: { serverId, sessionId: session.id } });
      const socket = FakeWebSocket.instances[0]!;
      const emit = (id: string, event: Readonly<Record<string, unknown>>) =>
        socket.emit('message', { data: JSON.stringify({ event_id: id, ...event }) });
      const sent = () => socket.sent.map(value => JSON.parse(value));
      const sentences = () => sent().filter(event => event.item?.type === 'force_message').map(event => event.item.content[0].text);
      const requests = () => sent().filter(event => event.type === 'response.create').length;
      const output = (id: string) => sent().find(event => event.item?.call_id === id)?.item.output;
      const callTool = (id: string, input: Readonly<Record<string, unknown>>) => {
        emit(`${id}-created`, { type: 'response.created', response: { id: `${id}-response`, status: 'in_progress' } });
        emit(`${id}-arguments`, { type: 'response.function_call_arguments.done', response_id: `${id}-response`, call_id: id,
          name: 'sendSessionMessage', arguments: JSON.stringify(input) });
        emit(`${id}-done`, { type: 'response.done', response: { id: `${id}-response`, status: 'completed' } });
      };
      emit('spoken', { type: 'input_audio_buffer.committed', item_id: 'person' });
      emit('heard', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'person',
        transcript: 'Tell it to run the tests, then tell it to update the changelog' });
      callTool('first', { sessionTitle: null, message: 'Run the tests', reply: 'wait' });
      if (ends === 'never sent') {
        await waitForTestEvent(FakeWebSocket.subscribe, () => expect(requests()).toBe(1));
        expect(JSON.parse(output('first'))).toMatchObject({ status: 'rejected', code: 'session_input_target_update_required' });
        expect([received, sentences()]).toEqual([[], []]);
        return;
      }
      const waiting = blocked ? t('voiceSurface.sessionReplyBlocked') : t('voiceSurface.sessionReplyAwaited', {});
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(sentences()).toHaveLength(1));
      expect(sentences()).toEqual([waiting]);
      await waitForTestEvent(environment.subscribeNetwork, () => expect(received).toHaveLength(1));
      expect(output('first')).toBeUndefined();
      const asked = requests();
      emit('app-begins', { type: 'response.created', response: { id: 'app-sentence', status: 'in_progress' } });
      const endSentence = () => emit('app-ends', { type: 'response.done', response: { id: 'app-sentence', status: 'completed' } });
      if (!saying) endSentence();
      if (blocked) {
        pendingBlockedCount = 0;
        storage.getState().applySessions([{ ...session, pendingBlockedCount }]);
      }
      settled.resolve(ends === 'refused' ? { status: 'rejected', code: 'session_input_unauthorized' }
        : { status: 'replied', localId: 'first', outcome: { kind: 'answer', text: 'All green',
          messageRef: { kind: 'session', session: { serverId, sessionId: session.id }, messageId: 'answer' } } });
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(output('first')).toBeDefined());
      expect(JSON.parse(output('first'))).toMatchObject(ends === 'refused' ? { status: 'rejected' } : { status: 'replied' });
      if (saying) {
        // The sentence is heard to its end; the outcome waits behind it.
        expect(requests()).toBe(asked);
        endSentence();
      }
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(requests()).toBe(asked + 1));
      expect(sentences()).toHaveLength(1);
      // Telling the outcome is still the person's turn, so the second thing they asked for goes out in it.
      callTool('second', { sessionTitle: null, message: 'Update the changelog' });
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(output('second')).toBeDefined());
      expect(output('second')).not.toContain('voice_tool_requires_user_input');
      expect(received).toHaveLength(2);
      // Nothing is awaited here, so the promise is not made again.
      expect(sentences()).toEqual([waiting]);
    } finally {
      settled.resolve({ status: 'rejected', code: 'session_input_unauthorized' });
      await composed.dispose();
    }
  });

  it('persists and resumes the provider conversation on the durable history carrier', async () => {
    await environment.installSettings(true);
    let composed = await environment.createRuntime();

    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });

      expect(composed.providerFetch.mock.calls.filter(([url]) => String(url).endsWith('/client_secrets'))).toHaveLength(1);
      expect(FakeWebSocket.instances).toHaveLength(1);
      FakeWebSocket.instances[0]!.emitConversationId('conv-durable');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({
        conversationId: 'conv-durable',
      }));
      expect(storage.getState().sessions[XAI_HISTORY_SESSION_ID]?.metadata).not.toHaveProperty('voiceProviderConversationsV1');
      for (const attemptId of [1, 2]) {
        composed.hostLease.host.presentHostedLeaseNotice({ controlSessionId: composed.controlSessionId, attemptId,
          providerId: 'happier.voice.xai/realtime-grok', phase: 'started', remainingMs: 1_200_000 });
      }
      expect(selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
        .filter(entry => entry.kind === 'note')).toHaveLength(1);

      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      voiceSessionBindingStore.getState().bind({
        adapterId: 'happier.voice.xai/realtime-grok',
        controlSessionId: composed.controlSessionId,
        conversationSessionId: XAI_HISTORY_SESSION_ID,
        conversationSessionAddress: {
          serverId: getActiveServerSnapshot().serverId,
          sessionId: XAI_HISTORY_SESSION_ID,
        },
        lifetime: 'runtime_attempt',
        transcriptMode: 'synthetic',
        targetSessionAddress: null,
        updatedAt: 2,
      });
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });

      expect(composed.providerFetch.mock.calls.filter(([url]) => String(url).endsWith('/client_secrets'))).toHaveLength(2);
      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.get(
        'conversation_id',
      )).toBe('conv-durable');
      const providerOwner = { providerId: 'happier.voice.xai/realtime-grok', conversationSessionId: XAI_HISTORY_SESSION_ID };
      const resolveLifetime = composed.hostLease.host.resolveProviderConversationAccountLifetime;
      expect(resolveLifetime({ ...providerOwner, providerId: 'happier.voice.openai/realtime-openai' })).toBeNull();
      const accountLifetime = resolveLifetime(providerOwner);
      if (!accountLifetime) throw new Error('Expected conversation Account');

      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      expect(resolveLifetime(providerOwner)).toBeNull();
      const writeProviderConversationState =
        composed.hostLease.host.writeProviderConversationState;
      if (!writeProviderConversationState) {
        throw new Error('provider conversation persistence host missing');
      }
      await expect(writeProviderConversationState({
        ...providerOwner,
        accountLifetime,
        state: { conversationId: 'stale-after-stop' },
      })).rejects.toThrow('voice_provider_conversation_persistence_unavailable');
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({
        conversationId: 'conv-durable',
      });


      await composed.runtime.dispose();
      composed.hostLease.revoke();
      storage.setState(state => {
        const sessions = { ...state.sessions };
        delete sessions[XAI_HISTORY_SESSION_ID];
        return { sessions, sessionMessages: {} };
      });
      composed = await environment.createRuntime();
      await composed.runtime.adapter.start({
        sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
        conversationSelection: {
          kind: 'continue',
          conversationSessionAddress: {
            serverId: getActiveServerSnapshot().serverId,
            sessionId: XAI_HISTORY_SESSION_ID,
          },
        },
      });
      expect(FakeWebSocket.instances).toHaveLength(3);
      expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.get('conversation_id')).toBe('conv-durable');
      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('replays the call made without native resumption when it is turned back on', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({
      sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
      conversationSelection: { kind: 'continue', conversationSessionAddress: {
        serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID,
      } },
    });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
    const nativeId = 'conv-before-resumption-disabled';
    const words = 'I said this while resumption was disabled.';
    try {
      await start();
      FakeWebSocket.instances[0]!.emitConversationId(nativeId);
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )?.conversationId).toBe(nativeId));
      await stop();

      await environment.installSettings(false, 'original');
      await start();
      const withoutResume = FakeWebSocket.instances[1]!;
      expect(new URL(withoutResume.url).searchParams.has('conversation_id')).toBe(false);
      withoutResume.emit('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed', item_id: 'without-resume',
        event_id: 'without-resume-final', transcript: words,
      }) });
      await waitForTestEvent(storage.subscribe, () => expect(
        selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
          .map(entry => entry.text),
      ).toContain(words));
      await stop();

      await environment.installSettings(true, 'original');
      await start();
      const reenabled = FakeWebSocket.instances[2]!;
      expect(new URL(reenabled.url).searchParams.has('conversation_id')).toBe(false);
      expect(reenabled.sent.map(raw => JSON.parse(raw))).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'conversation.item.create', item: expect.objectContaining({
          role: 'user', content: [expect.objectContaining({ text: words })],
        }) }),
      ]));
      await stop();
    } finally {
      await composed.dispose();
    }
  });

  it('starts fresh with memory Off even when the selected Grok carrier has a native conversation', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });

    try {
      await start();
      FakeWebSocket.instances[0]!.emitConversationId('conv-before-memory-off');
      const readSavedId = () => readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )?.conversationId;
      await waitForTestEvent(storage.subscribe, () => expect(readSavedId()).toBe('conv-before-memory-off'));
      await stop();

      storage.setState(current => {
        const voice = voiceSettingsParse(readVoiceSettingsInput(current.settings));
        const local = readLocalConversationVoiceSettings(voice);
        const next = writeLocalConversationVoiceSettings(voice, {
          ...local, agent: { ...local.agent, transcript: { ...local.agent.transcript, persistenceMode: 'ephemeral' } },
        });
        return { settings: { ...current.settings, ...normalizeVoiceSettingsLocalDelta({ voice: next }, current.settings) } };
      });

      await start();
      expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.has('conversation_id')).toBe(false);
      FakeWebSocket.instances[1]!.emitConversationId('conv-with-memory-off');
      await stop();

      await start();
      expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.has('conversation_id')).toBe(false);
      expect(readSavedId()).toBe('conv-before-memory-off');
    } finally {
      await composed.dispose();
    }
  });

  it('starts default Grok with earlier words only for the same credential', async () => {
    await environment.installSettings(false);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({
      sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
      conversationSelection: { kind: 'continue', conversationSessionAddress: {
        serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID,
      } },
    });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
    const words = 'Earlier words in default Grok';
    try {
      await start();
      FakeWebSocket.instances[0]!.emit('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed', item_id: 'prior-grok-turn',
        event_id: 'prior-grok-turn-done', transcript: words,
      }) });
      await waitForTestEvent(storage.subscribe, () => expect(
        selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
          .map(entry => entry.text),
      ).toContain(words));
      await stop();

      await start();
      const sameCredentialSocket = FakeWebSocket.instances[1]!;
      expect(new URL(sameCredentialSocket.url).searchParams.has('conversation_id')).toBe(false);
      expect(sameCredentialSocket.sent.map(raw => JSON.parse(raw))).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'conversation.item.create', item: expect.objectContaining({
          role: 'user', content: [expect.objectContaining({ text: words })],
        }) }),
      ]));
      await stop();

      const before = storage.getState().settings;
      storage.getState().applySettingsLocal({ ...before, secrets: before.secrets.map(secret => ({
        ...secret, updatedAt: secret.updatedAt + 1,
      })) });
      await start();
      expect(FakeWebSocket.instances[2]!.sent.join('')).not.toContain(words);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it.each(['original', 'alternate'] as const)('scopes words spoken after Grok reconnect to the hearing account (%s)', async recipient => {
    await environment.installSettings(false);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({
      sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
      conversationSelection: { kind: 'continue', conversationSessionAddress: {
        serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID,
      } },
    });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
    const record = async (socket: FakeWebSocket, itemId: string, text: string) => {
      socket.emit('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed', item_id: itemId,
        event_id: itemId + '-done', transcript: text,
      }) });
      await waitForTestEvent(storage.subscribe, () => expect(
        selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
          .map(entry => entry.text),
      ).toContain(text));
    };
    try {
      await start();
      await record(FakeWebSocket.instances[0]!, 'before-reconnect', 'Words before reconnect');
      await environment.installSettings(false, 'alternate');
      FakeWebSocket.instances[0]!.emit('close', { code: 1006, reason: '' });
      await waitForTestEvent(FakeWebSocket.subscribe, () => expect(FakeWebSocket.instances).toHaveLength(2));
      await waitForTestEvent(composed.runtime.adapter.subscribe!, () => {
        expect(composed.runtime.adapter.getSnapshot().status).toBe('connected');
      });
      await record(FakeWebSocket.instances[1]!, 'after-reconnect', 'Words after reconnect');
      await stop();

      await environment.installSettings(false, recipient);
      await start();
      const items = FakeWebSocket.instances[2]!.sent.map(frame => JSON.parse(frame))
        .filter(frame => frame.type === 'conversation.item.create')
        .flatMap(frame => frame.item.content.map((part: { text?: string }) => part.text));
      expect(items).toEqual(recipient === 'alternate' ? ['Words after reconnect'] : []);
    } finally {
      await composed.dispose();
    }
  });

  it('keeps the previous Grok call out of the first socket after the credential rotates', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({
      sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
      conversationSelection: { kind: 'continue', conversationSessionAddress: {
        serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID,
      } },
    });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });

    try {
      await start();
      const first = FakeWebSocket.instances[0]!;
      first.emitConversationId('conv-before-credential-rotation');
      first.emit('message', { data: JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed', item_id: 'prior-grok-turn',
        event_id: 'prior-grok-turn-done', transcript: 'Earlier Grok words',
      }) });
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-before-credential-rotation'));
      await waitForTestEvent(storage.subscribe, () => expect(selectVoiceTranscriptEntriesForConversationSession(
        storage.getState(), XAI_HISTORY_SESSION_ID,
      ).map(entry => entry.text)).toContain('Earlier Grok words'));
      const address = { serverId: getActiveServerSnapshot().serverId, sessionId: XAI_HISTORY_SESSION_ID };
      const { readStoredSessionMessagesForAddress } = await import('@/sync/domains/messages/readStoredSessionMessagesForAddress');
      const { readConversationTurnOriginV1FromMessageMeta } = await import('@happier-dev/protocol/messages/structured/conversationTurnOriginV1');
      const stored = readStoredSessionMessagesForAddress(storage.getState(), address)
        .find(message => message.kind === 'user-text' && message.text === 'Earlier Grok words');
      const providerState = readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      );
      expect(providerState?.credentialIdentity).toEqual(expect.any(String));
      expect(readConversationTurnOriginV1FromMessageMeta(stored?.meta)?.source).toEqual({
        pluginId: environment.xaiEntry().pluginId, contributionId: environment.xaiEntry().declaration.id,
      });
      await stop();


      const before = storage.getState().settings;
      storage.getState().applySettingsLocal({ ...before, secrets: before.secrets.map(secret => ({
        ...secret, updatedAt: secret.updatedAt + 1,
      })) });
      const { t } = await import('@/text');
      const notice = t('voiceSurface.earlierConversationUnavailable', { service: resolvePluginLocalizedStringV2Text(environment.xaiEntry().declaration.title) });
      const countNotes = () => selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
        .filter(entry => entry.kind === 'note' && entry.text === notice).length;
      const { persistVoiceConversationSpokenAssistantText } = await import('@/voice/transcript/voiceConversationTranscript');
      const earlierLocalWords = 'Earlier Local Voice words';
      await persistVoiceConversationSpokenAssistantText({
        conversationSessionId: XAI_HISTORY_SESSION_ID, text: earlierLocalWords,
      });
      expect(selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
        .map(entry => entry.text)).toContain(earlierLocalWords);
      const notesBefore = countNotes();
      await start();
      const rotationSocket = FakeWebSocket.instances[1]!;
      const firstContext = await waitForTestEvent(FakeWebSocket.subscribe, () => rotationSocket.sent.map(raw => JSON.parse(raw))
        .find(frame => frame.type === 'session.update' && typeof frame.session?.instructions === 'string'), frame => frame !== undefined);
      expect(firstContext.session.instructions).not.toContain('Earlier Grok words');
      expect(firstContext.session.instructions).not.toContain(earlierLocalWords);
      expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.has('conversation_id')).toBe(false);
      await vi.waitFor(() => expect(countNotes()).toBe(notesBefore + 1));
      FakeWebSocket.instances[1]!.emitConversationId('conv-after-credential-rotation');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID), environment.xaiEntry().providerId,
      )?.conversationId).toBe('conv-after-credential-rotation'));
      await stop();
      await start();
      expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.get('conversation_id'))
        .toBe('conv-after-credential-rotation');
      expect(countNotes()).toBe(notesBefore + 1);
    } finally {
      await composed.dispose();
    }
  });

  it('opens the first Grok context without a retained native id when the Home transcript is unreadable', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({
      sessionId: '', requestedTargetSessionAddress: null, initialContext: '',
    });
    try {
      await start();
      FakeWebSocket.instances[0]!.emitConversationId('grok-unreadable-context');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )?.conversationId).toBe('grok-unreadable-context'));
      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });
      answerHome = (path, init) => path === `/v1/sessions/${XAI_HISTORY_SESSION_ID}/messages` && (init?.method ?? 'GET') === 'GET'
        ? Response.json({ messages: [{ id: 'hidden-grok-turn', seq: 1, localId: null, createdAt: 1,
          content: { t: 'encrypted', c: 'unopenable' } }], hasMore: false })
        : null;

      await start();
      const socket = FakeWebSocket.instances[1]!;
      await waitForTestEvent(FakeWebSocket.subscribe, () => socket.sent.some(raw => JSON.parse(raw).type === 'session.update'), Boolean);
      expect(new URL(socket.url).searchParams.has('conversation_id')).toBe(false);
      const { t } = await import('@/text');
      const notice = t('voiceSurface.earlierConversationUnavailable', { service: resolvePluginLocalizedStringV2Text(environment.xaiEntry().declaration.title) });
      await vi.waitFor(() => expect(selectVoiceTranscriptEntriesForConversationSession(storage.getState(), XAI_HISTORY_SESSION_ID)
        .filter(entry => entry.kind === 'note' && entry.text === notice)).toHaveLength(1));
    } finally {
      await composed.dispose();
    }
  });

  it('starts fresh after Voice Forget and remembers only the next Grok conversation', async () => {
    await environment.installSettings(true);
    const composed = await environment.createRuntime();
    const start = () => composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
    const stop = () => composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });

    try {
      await start();
      FakeWebSocket.instances[0]!.emitConversationId('conv-before-voice-forget');
      const readSavedId = () => readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )?.conversationId;
      await waitForTestEvent(storage.subscribe, () => expect(readSavedId()).toBe('conv-before-voice-forget'));
      await stop();

      const { resetGlobalVoiceAgentPersistence } = await import('@/voice/agent/resetGlobalVoiceAgentPersistence');
      await resetGlobalVoiceAgentPersistence();

      await start();
      expect(new URL(FakeWebSocket.instances[1]!.url).searchParams.has('conversation_id')).toBe(false);
      FakeWebSocket.instances[1]!.emitConversationId('conv-after-voice-forget');
      await waitForTestEvent(storage.subscribe, () => expect(readSavedId()).toBe('conv-after-voice-forget'));
      await stop();

      await start();
      expect(new URL(FakeWebSocket.instances[2]!.url).searchParams.get('conversation_id')).toBe('conv-after-voice-forget');
    } finally {
      await composed.dispose();
    }
  });

  it('forgets only Happier-owned xAI resumption metadata without a provider request', async () => {
    await environment.installSettings(true);
    environment.mockHistoryCarrierDiscovery();
    const composed = await environment.createRuntime();

    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      const socket = FakeWebSocket.instances[0]!;
      socket.emitConversationId('conv-forget-local-only');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({
        conversationId: 'conv-forget-local-only',
      }));
      const accountRequestCount = composed.providerFetch.mock.calls.length;
      const providerMessagesBeforeForget = [...socket.sent];

      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({ status: 'completed' });

      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();
      expect(composed.providerFetch).toHaveBeenCalledTimes(accountRequestCount);
      expect(socket.sent).toEqual(providerMessagesBeforeForget);

      socket.emitConversationId('conv-late-after-forget');
      await Promise.resolve();
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('forgets only the fixed history carrier after a retained direct-session attempt', async () => {
    await environment.installSettings(true);
    environment.installProviderConversationMetadata(XAI_HISTORY_SESSION_ID, 'conv-history-before-direct');
    const directTargetSessionId = 'direct-target-before-forget';
    storage.setState((current) => ({
      ...current,
      sessions: {
        ...current.sessions,
        [directTargetSessionId]: createSessionFixture({
          id: directTargetSessionId,
          serverId: getActiveServerSnapshot().serverId,
          active: true,
          encryptionMode: 'plain',
          metadata: writeVoiceProviderConversationMetadata({
            path: '/direct-target',
            host: 'happier.test',
          }, {
            providerId: 'happier.voice.xai/realtime-grok',
            state: { conversationId: 'conv-direct-before' },
            updatedAt: Date.now(),
          }),
        }),
      },
    }) as never);
    environment.mockHistoryCarrierDiscovery([directTargetSessionId, XAI_HISTORY_SESSION_ID]);
    const composed = await environment.createRuntime();

    try {
      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null, initialContext: '' });
      const historySocket = FakeWebSocket.instances[0]!;
      historySocket.emitConversationId('conv-history-current');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-history-current' }));
      await composed.runtime.adapter.stop({ sessionId: composed.controlSessionId });

      voiceSessionBindingStore.getState().bind({
        adapterId: 'happier.voice.xai/realtime-grok',
        controlSessionId: directTargetSessionId,
        conversationSessionId: directTargetSessionId,
        conversationSessionAddress: {
          serverId: getActiveServerSnapshot().serverId,
          sessionId: directTargetSessionId,
        },
        lifetime: 'runtime_attempt',
        transcriptMode: 'synthetic',
        targetSessionAddress: {
          serverId: getActiveServerSnapshot().serverId,
          sessionId: directTargetSessionId,
        },
        updatedAt: 2,
      });
      await composed.runtime.adapter.start({
        sessionId: directTargetSessionId,
        requestedTargetSessionAddress: {
          serverId: getActiveServerSnapshot().serverId,
          sessionId: directTargetSessionId,
        },
        initialContext: '',
      });
      const directSocket = FakeWebSocket.instances[1]!;
      expect(new URL(directSocket.url).searchParams.has('conversation_id')).toBe(false);
      directSocket.emitConversationId('conv-direct-current');
      await waitForTestEvent(storage.subscribe, () => expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(directTargetSessionId),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-direct-current' }));
      await composed.runtime.adapter.stop({ sessionId: directTargetSessionId });

      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({ status: 'completed' });

      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(directTargetSessionId),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-direct-current' });

      historySocket.emitConversationId('conv-history-late-after-forget');
      await Promise.resolve();
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('retries a failed history read before forgetting persisted xAI state and reopening Voice', async () => {
    await environment.installSettings(true);
    environment.installProviderConversationMetadata(XAI_HISTORY_SESSION_ID, 'conv-from-prior-process');
    const directTargetSessionId = 'direct-target-with-independent-state';
    storage.setState((current) => ({
      ...current,
      sessions: {
        ...current.sessions,
        [directTargetSessionId]: createSessionFixture({
          id: directTargetSessionId,
          active: true,
          encryptionMode: 'plain',
          metadata: writeVoiceProviderConversationMetadata({
            path: '/direct-target',
            host: 'happier.test',
          }, {
            providerId: 'happier.voice.xai/realtime-grok',
            state: { conversationId: 'conv-direct-target' },
            updatedAt: 1,
          }),
        }),
      },
    }) as never);
    environment.mockHistoryCarrierDiscovery([directTargetSessionId, XAI_HISTORY_SESSION_ID]);
    const providerFetch = environment.installProviderFetchBoundary();
    const patchSessionMetadata = vi.spyOn(sync, 'patchSessionMetadataWithRetry');
    const composed = await environment.createRuntime();
    voiceSessionBindingStore.getState().unbind(XAI_HISTORY_SESSION_ID);

    try {
      answerHome = (path, init) => path === `/v2/sessions/${XAI_HISTORY_SESSION_ID}`
        && (init?.method ?? 'GET') === 'GET' ? Response.json({}, { status: 503 }) : null;
      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({ status: 'failed', code: 'voice_runtime_action_failed' });
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-from-prior-process' });
      expect(patchSessionMetadata).not.toHaveBeenCalled();

      answerHome = null;
      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({ status: 'completed' });

      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toBeNull();
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(directTargetSessionId),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-direct-target' });
      expect(patchSessionMetadata).toHaveBeenCalledTimes(1);
      expect(providerFetch).not.toHaveBeenCalled();
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(composed.providerFetch).not.toHaveBeenCalled();

      await composed.runtime.adapter.start({ sessionId: '', requestedTargetSessionAddress: null });
      expect(new URL(FakeWebSocket.instances[0]!.url).searchParams.has('conversation_id')).toBe(false);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('treats an already-absent persisted ID as successful without a metadata mutation', async () => {
    await environment.installSettings(true);
    environment.mockHistoryCarrierDiscovery();
    const providerFetch = environment.installProviderFetchBoundary();
    const patchSessionMetadata = vi.spyOn(sync, 'patchSessionMetadataWithRetry');
    const composed = await environment.createRuntime();
    voiceSessionBindingStore.getState().unbind(XAI_HISTORY_SESSION_ID);

    try {
      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({ status: 'completed' });
      expect(patchSessionMetadata).not.toHaveBeenCalled();
      expect(providerFetch).not.toHaveBeenCalled();
      expect(FakeWebSocket.instances).toHaveLength(0);
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });

  it('does not report completed when the durable metadata clear fails', async () => {
    await environment.installSettings(true);
    environment.installProviderConversationMetadata(XAI_HISTORY_SESSION_ID, 'conv-mutation-fails');
    environment.mockHistoryCarrierDiscovery();
    environment.sessionHttp.rejectNextPatch(XAI_HISTORY_SESSION_ID, patch => patch.mode === 'owner'
      && patch.ownerMetadata.t === 'plain' && !patch.ownerMetadata.v.system?.voiceProviderConversationsV1);
    const composed = await environment.createRuntime();
    voiceSessionBindingStore.getState().unbind(XAI_HISTORY_SESSION_ID);

    try {
      await expect(performVoiceAdapterRuntimeAction(
        'happier.voice.xai/realtime-grok',
        'forget_provider_conversation',
      )).resolves.toEqual({
        status: 'failed',
        code: 'voice_runtime_action_failed',
      });
      expect(readVoiceProviderConversationMetadata(
        environment.readProviderConversationOwnerMetadata(XAI_HISTORY_SESSION_ID),
        'happier.voice.xai/realtime-grok',
      )).toMatchObject({ conversationId: 'conv-mutation-fails' });
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(composed.providerFetch).not.toHaveBeenCalled();
    } finally {
      await composed.runtime.dispose();
      composed.hostLease.revoke();
    }
  });
});
