import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import type {
  VoiceAccountOperationService,
  VoiceCredentialAccess,
} from '@happier-dev/plugin-sdk/voice';
import type { RealtimeVoiceProviderRuntime, VoiceConnectionMediaHost } from '@happier-dev/plugin-sdk/voice/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { activate, activateHappierHostedVoice } from './runtime.js';
import * as publicVoiceModule from './index.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

const SENTINEL_TOOL = Object.freeze({
  name: 'sendSessionMessage',
  description: 'Send a message to the selected coding session.',
  parameters: Object.freeze({ type: 'object', properties: Object.freeze({ message: Object.freeze({ type: 'string' }) }) }),
});
const VALID_CONFIG = Object.freeze({
  model: Object.freeze({ kind: 'pinned' as const, id: 'gpt-realtime' }),
  voice: 'marin',
  instructions: null,
  turnDetection: 'server_vad' as const,
  inputTranscriptionModel: null,
});

function createAccountOperations(
  token = 'ek_short',
  expiresAtMs = Date.now() + 60_000,
) {
  return Object.freeze({
    request: vi.fn(async (_input: Parameters<VoiceAccountOperationService['request']>[0]) => Object.freeze({
      status: 200,
      finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
      headers: Object.freeze({ 'content-type': 'application/json' }),
      body: new TextEncoder().encode(JSON.stringify({
        value: token,
        expires_at: Math.floor(expiresAtMs / 1_000),
        session: {
          type: 'realtime',
          object: 'realtime.session',
          id: 'sess_current_contract',
          model: VALID_CONFIG.model.id,
        },
      })),
    })),
  });
}

function createCredentialAccess<P extends 'prepare' | 'connection'>(
  phase: P,
  mediated: VoiceAccountOperationService | null,
): VoiceCredentialAccess<P> {
  return Object.freeze({ phase, mediated, raw: null });
}

function registerPublicLeaf() {
  const register = vi.fn();
  activate({ voiceProviders: { register } });
  return Object.freeze({ register, leaf: register.mock.calls[0]![1] });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAI Realtime runtime contribution', () => {
  it('prepares custom PCM from the linked Provider and never mints official auth', async () => {
    const account = createAccountOperations();
    const providerConnections = { resolveBearer: vi.fn(async () => ({
      kind: 'ready' as const, baseUrl: 'https://voice.example.test/realtime', bearer: 'custom-bearer',
    })) };
    const { leaf } = registerPublicLeaf();
    const signal = new AbortController().signal;
    const prepared = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, platform: 'web',
      providerConfig: { ...VALID_CONFIG, billingMode: 'custom', providerConnectionId: 'pc_voice' },
      credentials: createCredentialAccess('prepare', account), providerConnections, hostedConversation: null, signal,
    });
    expect(prepared).toMatchObject({ kind: 'prepared', session: { microphoneMode: 'host_pcm' } });
    expect(account.request).not.toHaveBeenCalled();
    providerConnections.resolveBearer.mockClear();
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 2, reason: 'initial', request: null, platform: 'web',
      providerConfig: { ...VALID_CONFIG, billingMode: 'custom', providerConnectionId: 'pc_voice',
        endpointUrl: 'wss://unlinked.example.test/realtime' },
      credentials: createCredentialAccess('prepare', account), providerConnections, hostedConversation: null, signal,
    })).resolves.toEqual({ kind: 'declined', code: 'credential_unavailable' });
    expect(providerConnections.resolveBearer).not.toHaveBeenCalled();
    expect(account.request).not.toHaveBeenCalled();
  });

  it('connects hosted PCM with the admitted token and reconnects without minting again', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const endpointUrl = `ws://127.0.0.1:${address.port}/realtime`;
    const account = createAccountOperations('public-openai-token');
    const hostedConversation = {
      start: vi.fn(async () => ({
        allowed: true, token: 'hosted-token', leaseId: 'lease', bindingNonce: 'nonce',
        endpointUrl, expiresAtMs: Date.now() + 60_000,
      })),
      complete: vi.fn().mockRejectedValueOnce(new Error('attestation unavailable')).mockResolvedValue(undefined),
      abort: vi.fn(),
    };
    const register = vi.fn();
    activateHappierHostedVoice({ voiceProviders: { register } });
    const leaf: RealtimeVoiceProviderRuntime = register.mock.calls[0]![1];
    const external = registerPublicLeaf().leaf;
    await expect(external.protocol.preflight({
      providerConfig: { ...VALID_CONFIG, billingMode: 'happier' },
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ kind: 'declined', code: 'voice_provider_settings_invalid' });
    const pcm = {
      enqueueOutput: vi.fn(() => true), waitForOutputDrain: vi.fn(), clearOutput: vi.fn(), connection: { state: () => 'open' },
      captureOutputPlayback: () => ({ waitForDrain: async () => 'completed' as const }),
    };
    const media = {
      createPcmConnection: vi.fn((_input: Parameters<VoiceConnectionMediaHost['createPcmConnection']>[0]) => pcm),
      createWebRtcConnection: vi.fn(),
    };
    const replayText = Array.from({ length: 40 }, (_, index) => `Turn ${index}: ${'words '.repeat(2_500)}`.trim());
    const NativeWebSocket = globalThis.WebSocket;
    const signal = new AbortController().signal;
    vi.stubGlobal('WebSocket', WebSocket);
    try {
      for (const reason of ['initial', 'reconnect'] as const) {
        if (reason === 'reconnect') vi.stubGlobal('WebSocket', NativeWebSocket);
        const replayed: string[] = [];
        const prepared = await leaf.protocol.prepare({
          controlSessionId: 'voice', attemptId: 1, reason, request: null, platform: 'web',
          providerConfig: reason === 'initial'
            ? VALID_CONFIG
            : { ...VALID_CONFIG, endpointUrl: 'wss://changed-origin.example/realtime' },
          credentials: createCredentialAccess('prepare', account),
          hostedConversation, signal,
          attemptPolicy: { instructions: '', assistantLanguage: null, spokenReplies: 'automatic', welcome: { enabled: false, mode: 'immediate' } },
        });
        expect(prepared).toMatchObject({ kind: 'prepared', session: { microphoneMode: 'host_pcm' } });
        await leaf.createConnection({ session: prepared.session, attemptId: 1, media, tools: [], execution: { kind: 'direct_media' } });
        const { driver, onInputChunk } = media.createPcmConnection.mock.lastCall![0];
        const ready = new Promise<Readonly<{
          socket: WebSocket;
          request: import('node:http').IncomingMessage;
          sessionUpdate: Promise<unknown[]>;
        }>>(resolve => {
          server.once('connection', (socket, request) => {
            resolve({ socket, request, sessionUpdate: once(socket, 'message') });
            if (reason === 'reconnect') {
              socket.on('message', data => {
                const event = JSON.parse(String(data));
                if (event.type === 'conversation.item.create') replayed.push(event.item.content[0].text);
              });
            }
            socket.send(JSON.stringify({ type: 'session.created', event_id: reason, session: {
              id: 'sess', ...(reason === 'initial' ? { happier_image_tool_results: true, happier_exact_speech: true } : {}),
            } }));
          });
        });
        const identity = vi.fn();
        const decoded: unknown[] = [];
        const remoteClosed = Promise.withResolvers<{ reason: string; failure?: Error }>();
        await driver.open({
          signal, onTransport: identity, onRemoteClose: (reason, failure) => remoteClosed.resolve({ reason, failure }),
          onControl: (event) => decoded.push(...leaf.protocol.decodeControl(event)),
        });
        const { socket, request, sessionUpdate } = await ready;
        expect(JSON.parse(String((await sessionUpdate)[0]))).toMatchObject({ type: 'session.update', session: {
          audio: { input: { format: { type: 'audio/pcm', rate: 24_000 } } },
        } });
        expect(request.headers['sec-websocket-protocol']?.split(',').map(value => value.trim()))
          .toEqual(['realtime', 'openai-insecure-api-key.hosted-token']);
        if (reason === 'reconnect') {
          await vi.waitFor(() => expect(replayed).toEqual(['Run the checks.', ...replayText]));
        }
        const received = once(socket, 'message');
        onInputChunk('AQI=');
        expect(JSON.parse(String((await received)[0]))).toEqual({ type: 'input_audio_buffer.append', audio: 'AQI=' });
        for (const [action, payload, expected] of [
          ['cancel_response', undefined, { type: 'response.cancel' }],
          ['truncate_playback', { itemId: 'item', playedMs: 125 },
            { type: 'conversation.item.truncate', item_id: 'item', audio_end_ms: 125, content_index: 0 }],
        ] as const) {
          const wire = once(socket, 'message');
          await driver.sendControl(leaf.protocol.encodeTurnControl(action, payload));
          expect(JSON.parse(String((await wire)[0]))).toEqual(expected);
        }
        for (const event of [
          { type: 'response.audio.delta', event_id: `audio-${reason}`, item_id: 'item', delta: 'AQI=' },
          { type: 'response.done', event_id: `done-${reason}`, response: { id: 'reply', status: 'completed', output: [
            { type: 'function_call', call_id: 'first', name: 'firstTool', arguments: '{}' },
            { type: 'function_call', call_id: 'second', name: 'secondTool', arguments: '{}' },
          ] } },
        ]) socket.send(JSON.stringify(event));
        await vi.waitFor(() => {
          expect(pcm.enqueueOutput).toHaveBeenLastCalledWith('AQI=');
          expect(identity).toHaveBeenCalledWith({ type: 'session_identity', sessionId: 'sess' });
          expect(decoded).toContainEqual(expect.objectContaining({ type: 'tool_calls', calls: [
            expect.objectContaining({ callId: 'first' }), expect.objectContaining({ callId: 'second' }),
          ] }));
          expect(decoded).toContainEqual({ type: 'assistant_output_stopped', responseId: 'reply' });
        });
        const picture = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]) } as const;
        if (reason === 'initial') {
          const contextFrame = once(socket, 'message');
          const [pictureFailure] = leaf.encodeContextUpdate('Picture unavailable', 'turn');
          await driver.sendControl(pictureFailure);
          expect(JSON.parse(String((await contextFrame)[0]))).toMatchObject({
            type: 'conversation.item.create', item: { role: 'system', happier_continuation: true },
          });
          const [typedPicture] = leaf.encodeTextTurn('What is here?', [picture], { typedByPerson: true });
          const pictureFrame = once(socket, 'message');
          const refused = expect(driver.sendControl(typedPicture)).rejects.toMatchObject({
            code: 'voice_image_turn_started', effectAttempted: false,
          });
          const { event_id: eventId } = JSON.parse(String((await pictureFrame)[0]));
          socket.send(JSON.stringify({ type: 'error', error: { event_id: eventId, code: 'voice_image_turn_started' } }));
          await refused;

          const readoutFrame = once(socket, 'message');
          const speaking = leaf.playHostText!({ text: 'Shall I send it?', signal });
          const forced = await Promise.race([
            readoutFrame.then(([data]) => JSON.parse(String(data)).item), speaking,
          ]);
          expect(forced).toMatchObject({ type: 'force_message', content: [{ type: 'output_text', text: 'Shall I send it?' }] });
          for (const event of [
            { type: 'response.created', event_id: 'exact-1', response: { id: 'exact' } },
            { type: 'response.output_item.added', event_id: 'exact-item', response_id: 'exact', output_index: 0,
              item: { type: 'message', id: forced.id, role: 'assistant' } },
            { type: 'response.output_audio.delta', event_id: 'exact-2', response_id: 'exact', item_id: forced.id, delta: 'AQI=' },
            { type: 'response.output_audio_transcript.done', event_id: 'exact-3', response_id: 'exact', item_id: forced.id, transcript: 'Shall I send it?' },
            { type: 'response.done', event_id: 'exact-4', response: { id: 'exact', status: 'completed', output: [] } },
          ]) socket.send(JSON.stringify(event));
          expect(await speaking).toEqual({ status: 'completed' });
        } else {
          await expect(leaf.playHostText!({ text: 'Shall I send it?', signal })).resolves.toMatchObject({ status: 'unavailable' });
        }
        if (reason === 'initial') {
          expect(leaf.readImageTurnDestination?.()).toBeTruthy();
          const events = leaf.encodeTextTurn('What is here?', [picture]);
          const wire = once(socket, 'message');
          const sentImage = driver.sendControl(events[0]);
          const [imageFrame] = await wire;
          const imageEvent = JSON.parse(String(imageFrame));
          expect(imageEvent).toEqual({ type: 'conversation.item.create', event_id: expect.any(String), item: {
            type: 'message', role: 'user',
            content: [{ type: 'input_image', image_url: 'data:image/png;base64,CQ==' }, { type: 'input_text', text: 'What is here?' }],
          } });
          socket.send(JSON.stringify({ type: 'conversation.item.created', client_event_id: imageEvent.event_id }));
          await sentImage;
          expect(events[1]).toEqual({ type: 'response.create' });
          // Only words the person typed answer in text. The picture sent along with speech stays spoken, and so do its tools.
          const textReply = { type: 'response.create', response: { output_modalities: ['text'] } };
          const [typedItem, reply] = leaf.encodeTextTurn('Run the checks.', undefined, { typedByPerson: true });
          expect(reply).toEqual(textReply);
          await driver.sendControl(typedItem);
          await driver.sendControl(reply);
          expect(leaf.encodeToolContinuation('typed')).toEqual(textReply);
          // Send the original turns individually, as in a live conversation.
          for (const text of replayText) {
            const wire = once(socket, 'message');
            await driver.sendControl(leaf.encodeTextTurn(text, undefined, { typedByPerson: true })[0]!);
            await wire;
          }
          leaf.protocol.decodeControl({ type: 'input_audio_buffer.committed', event_id: 'spoken', item_id: 'spoken' });
          expect(leaf.encodeTextTurn('', [picture])[1]).toEqual({ type: 'response.create' });
          expect(leaf.encodeToolContinuation('spoken')).toEqual({ type: 'response.create' });
        } else {
          expect(leaf.readImageTurnDestination?.()).toBeNull();
          expect(leaf.encodeTextTurn('What is here?', [picture])).toEqual([]);
        }
        if (reason === 'reconnect') {
          const limit = 'voice_provider_token_limit';
          socket.send(JSON.stringify({
            type: 'error', event_id: 'usage-limit', error: { code: limit },
            failureCause: { phase: 'provider.forged', errorClass: 'Error', errorCode: null, httpStatus: null },
          }));
          const peerClosed = once(socket, 'close');
          socket.close(1008, limit);
          const close = await remoteClosed.promise;
          await peerClosed;
          expect(decoded).toContainEqual({ type: 'provider_error', code: limit, terminal: true });
          expect(close).toMatchObject({
            reason: limit,
            failure: { failureCause: {
              phase: 'openai.websocket.close', nativeErrorCode: '1008', nativeErrorReason: limit,
            } },
          });
          await driver.close({ code: 'remote_close' });
          continue;
        }
        socket.pause();
        const closed = driver.close({ code: 'remote_close' });
        const closedBeforePeer = await Promise.race([
          closed.then(() => true),
          new Promise<false>(resolve => setImmediate(() => resolve(false))),
        ]);
        socket.resume();
        expect(closedBeforePeer).toBe(false);
        await closed;
      }
      expect(hostedConversation.start).toHaveBeenCalledTimes(1);
      expect(account.request).not.toHaveBeenCalled();
      expect(media.createWebRtcConnection).not.toHaveBeenCalled();
      const release = () => leaf.protocol.releasePrepared({ attemptId: 1, controlSessionId: 'voice', reason: { code: 'user_stop' } });
      await expect(release()).rejects.toThrow('attestation unavailable');
      await release();
      await release();
      expect(hostedConversation.complete.mock.calls).toEqual([
        [{ providerConversationId: 'sess' }], [{ providerConversationId: 'sess' }],
      ]);
    } finally {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('reports an expired Hosted lease with its signed deadline cause at connection and reconnect', async () => {
    const hostedConversation = {
      start: vi.fn(async () => ({
        allowed: true, token: 'hosted-token', leaseId: 'lease', bindingNonce: 'nonce',
        endpointUrl: 'wss://hosted.example.test/v1/realtime', expiresAtMs: Date.now() + 1_000,
        reservedSeconds: 1, deadlineCause: 'voice_balance_depleted' as const,
      })),
      complete: vi.fn(),
      abort: vi.fn(),
    };
    const register = vi.fn();
    activateHappierHostedVoice({ voiceProviders: { register } });
    const leaf: RealtimeVoiceProviderRuntime = register.mock.calls[0]![1];
    const media = { createPcmConnection: vi.fn(), createWebRtcConnection: vi.fn() };
    const signal = new AbortController().signal;
    const prepare = (reason: 'initial' | 'reconnect') => leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason, request: null, platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', null), hostedConversation, signal,
    });
    const now = Date.now;
    let elapsedMs = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsedMs);
    try {
      const prepared = await prepare('initial');
      if (prepared.kind !== 'prepared') throw new Error('Hosted admission was not prepared');
      elapsedMs += 1_001;
      await expect(leaf.createConnection({ session: prepared.session, attemptId: 1, media, tools: [],
        execution: { kind: 'direct_media' } })).rejects.toMatchObject({ code: 'voice_balance_depleted' });
      await expect(prepare('reconnect')).resolves.toEqual({ kind: 'declined', code: 'voice_balance_depleted' });
      expect(media.createPcmConnection).not.toHaveBeenCalled();
      expect(hostedConversation.start).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it('refuses a custom URL when only vendor-pinned credential access is available', async () => {
    const { leaf } = registerPublicLeaf();
    const account = createAccountOperations('public-openai-or-codex-token');
    const raw = { materialize: vi.fn() };
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, platform: 'web',
      providerConfig: { ...VALID_CONFIG, endpointUrl: 'wss://custom.example/realtime' },
      credentials: { phase: 'prepare', mediated: account, raw }, signal: new AbortController().signal,
    })).resolves.toEqual({ kind: 'declined', code: 'credential_unavailable' });
    expect(account.request).not.toHaveBeenCalled();
    expect(raw.materialize).not.toHaveBeenCalled();
  });

  it('mints the standalone session with the attempt prompt and provider custom instructions', async () => {
    const { leaf } = registerPublicLeaf();
    const account = createAccountOperations();
    const instructions = 'Use only readCurrentUiContext. Reply in fr-FR.\n'.repeat(300);
    await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null,
      platform: 'web', providerConfig: { ...VALID_CONFIG, instructions: 'Use concise project terminology.' },
      credentials: createCredentialAccess('prepare', account),
      attemptPolicy: {
        instructions,
        assistantLanguage: 'fr-FR', welcome: { enabled: false, mode: 'immediate' },
      },
      signal: new AbortController().signal,
    });
    expect(account.request.mock.calls[0]![0].parameters).toMatchObject({ body: { session: {
      instructions: expect.stringContaining('readCurrentUiContext'),
    } } });
    const parameters = account.request.mock.calls[0]![0].parameters as { body: { session: { instructions: string } } };
    expect(parameters.body.session.instructions).toContain('Reply in fr-FR');
    expect(parameters.body.session.instructions).toContain('Use concise project terminology.');
    expect(parameters.body.session.instructions).toContain(instructions);
  });

  it.each([
    ['automatic', undefined, { response: { output_modalities: ['text'] } }],
    ['always', undefined, {}],
    ['off', ['text'], {}],
  ] as const)('answers with spoken replies %s', async (spokenReplies, sessionModalities, typedReply) => {
    const { leaf } = registerPublicLeaf();
    const account = createAccountOperations();
    const signal = new AbortController().signal;
    const prepared = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', account), signal,
      attemptPolicy: { instructions: '', assistantLanguage: null, spokenReplies, welcome: { enabled: false, mode: 'immediate' } },
    });
    const minted = account.request.mock.calls[0]![0].parameters as { body: { session: Record<string, unknown> } };
    expect(minted.body.session.output_modalities).toEqual(sessionModalities);
    await leaf.createConnection({ session: prepared.session, attemptId: 1, tools: [], execution: { kind: 'direct_media' }, signal,
      media: { createWebRtcConnection: () => ({ kind: 'webrtc' }), createPcmConnection: vi.fn() } });

    // A typed turn and the tool calls it needs share one way of answering; speaking next answers aloud again.
    const reply = { type: 'response.create', ...typedReply };
    expect(leaf.encodeTextTurn('Run the checks', undefined, { typedByPerson: true }).at(-1)).toEqual(reply);
    expect(leaf.encodeToolContinuation('response-1')).toEqual(reply);
    leaf.protocol.decodeControl({ type: 'input_audio_buffer.committed', event_id: 'event-1', item_id: 'item-1' });
    expect(leaf.encodeToolContinuation('response-2')).toEqual({ type: 'response.create' });
  });

  it.each(['web', 'ios', 'android'] as const)(
    'admits the same public runtime on %s',
    async (platform) => {
      const { leaf } = registerPublicLeaf();

      await expect(leaf.protocol.preflight({
        controlSessionId: 'voice',
        attemptId: 1,
        request: null,
        signal: new AbortController().signal,
        platform,
        providerConfig: VALID_CONFIG,
      })).resolves.toEqual({ kind: 'ready' });

      await expect(leaf.protocol.prepare({
        controlSessionId: 'voice',
        attemptId: 1,
        reason: 'initial',
        request: null,
        signal: new AbortController().signal,
        platform,
        providerConfig: VALID_CONFIG,
        credentials: createCredentialAccess('prepare', createAccountOperations()),
      })).resolves.toMatchObject({ kind: 'prepared' });
    },
  );

  it('exports direct public activation and mints auth through the attempt-scoped account operation', async () => {
    const register = vi.fn();
    const activate = (
      publicVoiceModule as Readonly<{
        activate?: (api: Readonly<{ voiceProviders: Readonly<{ register: typeof register }> }>) => void;
      }>
    ).activate;

    expect(activate).toBeTypeOf('function');
    if (!activate) return;
    activate({ voiceProviders: { register } });

    expect(register).toHaveBeenCalledTimes(1);
    const leaf = register.mock.calls[0]![1];
    const request = vi.fn(async () => Object.freeze({
      status: 200,
      finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
      headers: Object.freeze({ 'content-type': 'application/json' }),
      body: new TextEncoder().encode(JSON.stringify({
        value: 'short-lived-openai-artifact',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
        session: {
          type: 'realtime',
          object: 'realtime.session',
          id: 'sess_current_contract',
          model: 'gpt-realtime',
        },
      })),
    }));

    const prepared = await leaf.protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: 'initial',
      request: null,
      signal: new AbortController().signal,
      platform: 'web',
      providerConfig: {
        model: { kind: 'pinned', id: 'gpt-realtime' },
        voice: 'marin',
        instructions: null,
        turnDetection: 'server_vad',
        inputTranscriptionModel: null,
      },
      credentials: createCredentialAccess('prepare', Object.freeze({ request })),
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(prepared).toMatchObject({
      kind: 'prepared',
      session: {
        config: { preparationId: expect.any(Number) },
      },
    });
    if (prepared.kind === 'prepared') {
      expect(JSON.stringify(prepared.session)).not.toContain('short-lived-openai-artifact');
    }
  });

  it('uses a valid manifest-local activation id without changing the stable provider identity', () => {
    const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
    expect(ingested.ok).toBe(true);
    expect(PLUGIN_MANIFEST.contributes.voiceProviders[0]?.id).toBe('realtime-openai');

    const { register } = registerPublicLeaf();

    expect(register.mock.calls[0]?.[0]).toBe('realtime-openai');
  });

  it.each([
    ['switches to another account', createAccountOperations('account-b')],
    ['deletes the admitted account', Object.freeze({
      request: vi.fn(async () => {
        throw Object.assign(new Error('credential_unavailable'), {
          code: 'credential_unavailable',
        });
      }),
    })],
  ] as const)('keeps minted auth attempt-local when the source %s before reconnect', async (
    _change,
    changedAccountOperations,
  ) => {
    const accountOperations = createAccountOperations('account-a');
    const { register } = registerPublicLeaf();

    expect(register).toHaveBeenCalledTimes(1);
    expect(register.mock.calls[0]![0]).toBe('realtime-openai');
    const leaf = register.mock.calls[0]![1];
    expect(leaf.outputLevelMeter).toBe('unavailable');
    await expect(leaf.protocol.preflight({
      controlSessionId: 'voice', attemptId: 1, request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
    })).resolves.toEqual({ kind: 'ready' });
    expect(accountOperations.request).not.toHaveBeenCalled();

    const initial = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', accountOperations),
    });
    const reconnect = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'reconnect', request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', changedAccountOperations),
    });
    expect(initial).toMatchObject({ kind: 'prepared' });
    expect(reconnect).toMatchObject({ kind: 'prepared' });
    expect(accountOperations.request).toHaveBeenCalledTimes(1);
    expect(changedAccountOperations.request).not.toHaveBeenCalled();

    await leaf.protocol.releasePrepared?.({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: { code: 'user_stop' },
    });
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'reconnect', request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', changedAccountOperations),
    })).resolves.toEqual({ kind: 'declined', code: 'voice_auth_expired' });
    expect(changedAccountOperations.request).not.toHaveBeenCalled();

    await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 2, reason: 'initial', request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', changedAccountOperations),
    }).catch(() => undefined);
    expect(changedAccountOperations.request).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the host account operation cannot mint WebRTC auth', async () => {
    const { leaf } = registerPublicLeaf();
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, signal: new AbortController().signal,
      platform: 'web',
      providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', Object.freeze({
        request: async () => {
          throw Object.assign(new Error('credential_unavailable'), { code: 'credential_unavailable' });
        },
      })),
    })).rejects.toMatchObject({ code: 'credential_unavailable' });
  });

  it('scopes prepared auth to its attempt, rearms it only for reconnect, and fails closed after expiry', async () => {
    const { leaf } = registerPublicLeaf();
    const prepare = async (
      token: string,
      signal = new AbortController().signal,
      attemptId = 1,
      expiresAtMs = Date.now() + 60_000,
    ) => await leaf.protocol.prepare({
      controlSessionId: 'voice',
      attemptId,
      reason: 'initial',
      request: null,
      signal,
      platform: 'web',
      providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', createAccountOperations(token, expiresAtMs)),
      attemptPolicy: {
        instructions: 'Greet briefly, then wait.', assistantLanguage: null,
        welcome: { enabled: true, mode: 'immediate' },
      },
    });
    type NegotiatedWebRtcInput = Parameters<
      Parameters<RealtimeVoiceProviderRuntime['createConnection']>[0]['media']['createWebRtcConnection']
    >[0];
    const negotiatedInputs: NegotiatedWebRtcInput[] = [];
    const createConnection = async (
      session: Readonly<{ config: unknown; safeMetadata: unknown }>,
      attemptId = 1,
    ) => await leaf.createConnection({
      session,
      attemptId,
      mic: { getStream: () => null },
      interruption: { duckGain: 0.18, retainedOutputMaxMs: 1_500 },
      levels: { onOutputLevel: vi.fn() },
      media: {
        createWebRtcConnection: vi.fn((input: NegotiatedWebRtcInput) => {
          negotiatedInputs.push(input);
          return Object.freeze({ kind: 'webrtc' as const });
        }),
        createPcmConnection: vi.fn(),
      },
      tools: [],
      ui: {},
      signal: new AbortController().signal,
      execution: { kind: 'direct_media' },
      credentials: createCredentialAccess('connection', null),
    });

    const stale = await prepare('short-lived-stale');
    expect(stale.kind).toBe('prepared');
    if (stale.kind !== 'prepared') return;
    expect(JSON.stringify(stale.session)).not.toContain('short-lived-stale');

    const released = await prepare('short-lived-released');
    expect(released.kind).toBe('prepared');
    if (released.kind !== 'prepared') return;
    await expect(createConnection(stale.session)).rejects.toThrow('voice_webrtc_preparation_invalid');

    expect(leaf.protocol.releasePrepared).toBeTypeOf('function');
    await leaf.protocol.releasePrepared?.({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: { code: 'user_stop' },
    });
    await expect(createConnection(released.session)).rejects.toThrow('voice_webrtc_preparation_invalid');

    const abortController = new AbortController();
    const abortedRequest = vi.fn(async () => {
      abortController.abort();
      return createAccountOperations('short-lived-aborted').request();
    });
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: 'initial',
      request: null,
      signal: abortController.signal,
      platform: 'web',
      providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess(
        'prepare',
        Object.freeze({ request: abortedRequest }),
      ),
    })).resolves.toEqual({ kind: 'aborted' });

    const offerAuthorizations: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      offerAuthorizations.push(new Headers(init?.headers).get('authorization') ?? '');
      return new Response('answer-sdp', { status: 201 });
    }));

    const active = await prepare(
      'short-lived-active',
      new AbortController().signal,
      2,
    );
    expect(active.kind).toBe('prepared');
    if (active.kind !== 'prepared') return;
    await leaf.protocol.releasePrepared?.({
      controlSessionId: 'voice',
      attemptId: 1,
      reason: { code: 'user_stop' },
    });
    await expect(createConnection(active.session, 2)).resolves.toEqual({ kind: 'webrtc' });
    await expect(createConnection(active.session, 2)).rejects.toThrow('voice_webrtc_preparation_invalid');

    const changedAccountOperations = createAccountOperations('short-lived-account-b');
    const reconnect = await leaf.protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 2,
      reason: 'reconnect',
      request: null,
      signal: new AbortController().signal,
      platform: 'web',
      providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', changedAccountOperations),
    });
    expect(reconnect.kind).toBe('prepared');
    if (reconnect.kind !== 'prepared') return;
    expect(changedAccountOperations.request).not.toHaveBeenCalled();
    await expect(createConnection(reconnect.session, 2)).resolves.toEqual({ kind: 'webrtc' });
    await expect(createConnection(reconnect.session, 2)).rejects.toThrow('voice_webrtc_preparation_invalid');

    for (const input of negotiatedInputs) {
      await input.signaling.exchangeOffer({
        offerSdp: 'offer-sdp',
        signal: new AbortController().signal,
      });
    }
    const initialControls: unknown[] = [];
    const reconnectControls: unknown[] = [];
    await negotiatedInputs[0]!.control.onOpen({ sendJson: async (event) => { initialControls.push(event); } });
    await negotiatedInputs[1]!.control.onOpen({ sendJson: async (event) => { reconnectControls.push(event); } });
    expect(initialControls).toEqual([expect.objectContaining({ type: 'session.update' }), { type: 'response.create' }]);
    expect(reconnectControls).toEqual([expect.objectContaining({ type: 'session.update' })]);
    expect(offerAuthorizations).toEqual([
      'Bearer short-lived-active',
      'Bearer short-lived-active',
    ]);

    const now = Date.now();
    const expiring = await prepare(
      'short-lived-expiring',
      new AbortController().signal,
      3,
      now + 60_000,
    );
    expect(expiring.kind).toBe('prepared');
    if (expiring.kind !== 'prepared') return;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    await expect(createConnection(expiring.session, 3)).rejects.toMatchObject({
      code: 'voice_auth_expired',
    });
    nowSpy.mockRestore();

    const authRefresh = await prepare(
      'short-lived-auth-refresh',
      new AbortController().signal,
      4,
    );
    expect(authRefresh.kind).toBe('prepared');
    if (authRefresh.kind !== 'prepared') return;
    const remintOperations = createAccountOperations('must-not-remint');
    await expect(leaf.protocol.prepare({
      controlSessionId: 'voice',
      attemptId: 4,
      reason: 'auth_refresh',
      request: null,
      signal: new AbortController().signal,
      platform: 'web',
      providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', remintOperations),
    })).resolves.toEqual({ kind: 'declined', code: 'voice_auth_expired' });
    expect(remintOperations.request).not.toHaveBeenCalled();
    await expect(createConnection(authRefresh.session, 4)).rejects.toThrow(
      'voice_webrtc_preparation_invalid',
    );
    await expect(leaf.protocol.refreshAuth?.(new AbortController().signal)).resolves.toBe(false);
  });

  it('registers only the public executable leaf while keeping OpenAI WebRTC semantics provider-owned', async () => {
    let state = 'opening';
    const connection = Object.freeze({ kind: 'webrtc' as const, state: () => state });
    const createWebRtcConnection = vi.fn(() => connection);
    const { register } = registerPublicLeaf();
    expect(register).toHaveBeenCalledWith('realtime-openai', expect.objectContaining({
      kind: 'conversation',
      protocol: expect.any(Object),
      createConnection: expect.any(Function),
      encodeContextUpdate: expect.any(Function),
      encodeTextTurn: expect.any(Function),
      encodePostCancelControls: expect.any(Function),
      encodePostBargeInControls: expect.any(Function),
    }));
    const leaf = register.mock.calls[0]![1];
    expect(leaf).not.toHaveProperty('resolveSurfaceCapabilities');
    await expect(leaf.protocol.preflight({
      controlSessionId: 'voice', attemptId: 1, request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
    })).resolves.toEqual({ kind: 'ready' });
    expect(leaf.encodeTextTurn('hello')).toEqual([
      {
        type: 'conversation.item.create',
        item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
      },
      { type: 'response.create' },
    ]);
    expect(leaf.encodeContextUpdate('workspace changed')).toEqual([
      {
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'system',
          content: [{ type: 'input_text', text: '[Context update]\nworkspace changed' }],
        },
      },
    ]);
    expect(leaf.encodePostCancelControls()).toEqual([{ type: 'output_audio_buffer.clear' }]);
    expect(leaf.encodePostBargeInControls()).toEqual([{ type: 'response.create' }]);
    const prepared = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason: 'initial', request: null, signal: new AbortController().signal,
      platform: 'web', providerConfig: VALID_CONFIG,
      credentials: createCredentialAccess('prepare', createAccountOperations()),
    });
    expect(prepared).toMatchObject({ kind: 'prepared', session: { safeMetadata: { model: 'gpt-realtime' } } });
    expect(prepared.session.safeMetadata).not.toHaveProperty('providerId');
    expect(JSON.stringify(prepared.session.safeMetadata)).not.toContain('ek_short');

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init).toMatchObject({ method: 'POST', body: 'offer-sdp' });
      return new Response('answer-sdp', { status: 201 });
    }));
    const connectionCredentialRequest = vi.fn(async () => {
      throw new Error('createConnection must not reacquire long-lived credentials');
    });
    await expect(leaf.createConnection({
      session: prepared.session,
      attemptId: 1,
      mic: { getStream: () => null },
      interruption: { duckGain: 0.18, retainedOutputMaxMs: 1_500 },
      levels: { onOutputLevel: vi.fn() },
      media: { createWebRtcConnection, createPcmConnection: vi.fn() },
      tools: [SENTINEL_TOOL],
      ui: {},
      signal: new AbortController().signal,
      execution: { kind: 'direct_media' },
      credentials: createCredentialAccess('connection', Object.freeze({
        request: connectionCredentialRequest,
      })),
    })).resolves.toBe(connection);
    expect(connectionCredentialRequest).not.toHaveBeenCalled();
    const negotiated = createWebRtcConnection.mock.calls[0]![0];
    await expect(negotiated.signaling.exchangeOffer({
      offerSdp: 'offer-sdp',
      signal: new AbortController().signal,
    })).resolves.toEqual({ answerSdp: 'answer-sdp' });
    const sendJson = vi.fn(async () => undefined);
    expect(leaf.readImageTurnDestination?.() ?? null).toBeNull();
    state = 'open';
    await negotiated.control.onOpen({ sendJson });
    expect(leaf.readImageTurnDestination?.()).toBeTruthy();
    const picture = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]) } as const;
    const imageItem = { type: 'conversation.item.create', item: { type: 'message', role: 'user',
      content: [{ type: 'input_image', image_url: 'data:image/png;base64,CQ==' }] } };
    expect(leaf.encodeTextTurn('', [picture])).toEqual([imageItem, { type: 'response.create' }]);
    const toolDelivery = { v: 1, responseId: 'reply', callId: 'look', toolName: 'look', order: 0,
      status: 'success', output: { ok: true }, image: picture } as const;
    expect(leaf.encodeToolResults([toolDelivery])).toEqual([
      { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'look', output: '{"ok":true}' } },
      { ...imageItem, item: { ...imageItem.item, content: [
        ...imageItem.item.content, { type: 'input_text', text: 'Picture from tool call look' },
      ] } },
    ]);
    expect(sendJson).toHaveBeenCalledWith({
      type: 'session.update',
      event_id: expect.any(String),
      session: {
        type: 'realtime',
        tools: [{ type: 'function', ...SENTINEL_TOOL }],
        tool_choice: 'auto',
      },
    });
    expect(negotiated.control.label).toBe('oai-events');
    expect(createWebRtcConnection).toHaveBeenCalledWith({
      signaling: expect.objectContaining({ exchangeOffer: expect.any(Function) }),
      control: expect.objectContaining({ label: 'oai-events', onOpen: expect.any(Function) }),
    });
    await leaf.protocol.releasePrepared({ attemptId: 1 });
    expect(leaf.readImageTurnDestination?.()).toBeNull();
    expect(leaf.encodeTextTurn('', [picture])).toEqual([]);
  });
});
