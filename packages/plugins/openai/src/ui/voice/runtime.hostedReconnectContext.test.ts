import { VoiceRealtimeJsonValueSchema, type RealtimeVoiceProviderRuntime, type VoiceConnectionMediaHost } from '@happier-dev/plugin-sdk/voice/client';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

// The real Hosted Voice bridge is the far side of this socket. Only its model,
// speech-to-text and speech providers are replaced.
import { createVoiceRealtimeBridge, type Message, type SttEvent } from '../../../../../voice-realtime-bridge/src/index.js';
import { activateHappierHostedVoice } from './runtime.js';
import type { VoiceRealtimeToolDelivery } from '@happier-dev/protocol/voice/realtime/events';

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.unstubAllGlobals();
});

it.each([
  { playedMs: 100, heard: 'First check passed.' },
  { playedMs: 0, heard: '' },
])('carries only the heard Hosted reply across a same-lease reconnect after $playedMs ms of playback', async ({ playedMs, heard }) => {
  const spoken = ['Open the Atlas project', 'and its last test?'];
  const modelRequests: Message[][] = [];
  const claims: string[] = [];
  let leaseOpen = false;
  const bridge = createVoiceRealtimeBridge({
    nativeGemini: { pricedMedia: true },
    verifyLease: token => token === 'hosted-token' ? { leaseId: 'lease', exp: (Date.now() + 120_000) / 1000 } : null,
    async claimLease({ leaseId }) {
      if (leaseOpen) return { ok: false, reason: 'already_claimed' };
      leaseOpen = true;
      claims.push(leaseId);
      return { ok: true, reservedSeconds: 120, ...(claims.length === 1 ? { supportsImageInput: true as const } : {}) };
    },
    async heartbeatLease() {},
    async closeLease() { leaseOpen = false; },
    stt: (emit: (event: SttEvent) => void) => ({
      append() {
        const text = spoken.shift();
        if (text) queueMicrotask(() => { emit({ type: 'start' }); emit({ type: 'final', text }); });
      },
      commit() {},
      close() {},
    }),
    async *llm(messages) {
      modelRequests.push(structuredClone(messages));
      yield { usage: { input: 10, output: 5, cached: 0 } };
      if (modelRequests.length === 1) {
        yield { calls: [{ id: 'open_atlas', type: 'function', function: {
          name: 'action_execute', arguments: '{"actionId":"computer.input","input":{"captureId":"picture","operation":{"kind":"click","x":220,"y":540}}}',
        } }] };
      } else if (modelRequests.length === 2) {
        yield { text: 'Atlas is open.' };
      } else if (modelRequests.length === 3) {
        yield { text: 'Noted.' };
      } else if (modelRequests.length === 4) {
        yield { text: 'First check passed.' };
        yield { text: ' The second check is still running.' };
      } else {
        yield { text: 'Its last test passed.' };
      }
    },
    async *tts() { yield new Uint8Array(4800); },
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  cleanup.push(() => { bridge.close(); bridge.server.closeAllConnections(); });
  const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;

  const hostedConversation = {
    start: vi.fn(async () => ({
      allowed: true as const, token: 'hosted-token', leaseId: 'lease', bindingNonce: 'nonce', endpointUrl,
      expiresAtMs: Date.now() + 120_000,
    })),
    complete: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const register = vi.fn();
  activateHappierHostedVoice({ voiceProviders: { register } });
  const leaf: RealtimeVoiceProviderRuntime = register.mock.calls[0]![1];
  const pcm = {
    enqueueOutput: vi.fn(() => true), waitForOutputDrain: vi.fn(), clearOutput: vi.fn(), connection: { state: () => 'open' },
    captureOutputPlayback: () => ({ waitForDrain: async () => 'drained' as const }),
  };
  const media = {
    createPcmConnection: vi.fn((_input: Parameters<VoiceConnectionMediaHost['createPcmConnection']>[0]) => pcm),
    createWebRtcConnection: vi.fn(),
  };
  const tool = { name: 'action_execute', description: 'Run an Action.', parameters: { type: 'object', properties: {} } };
  const signal = new AbortController().signal;
  vi.stubGlobal('WebSocket', WebSocket);
  const wire = vi.spyOn(WebSocket.prototype, 'send');
  cleanup.push(() => { wire.mockRestore(); });
  const conversationFramesSince = (index: number) => wire.mock.calls.slice(index).map(([data]) => JSON.parse(String(data)))
    .filter(event => event.type === 'conversation.item.create' || event.type === 'response.create');

  const prepare = (reason: 'initial' | 'reconnect') => leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason, request: null, platform: 'web',
      providerConfig: {
        model: { kind: 'pinned', id: 'gpt-realtime' }, voice: 'marin', instructions: null,
        turnDetection: 'server_vad', inputTranscriptionModel: null,
      },
      credentials: { phase: 'prepare', mediated: null, raw: null }, hostedConversation, signal,
    });
  const connect = async (reason: 'initial' | 'reconnect') => {
    const prepared = await prepare(reason);
    if (prepared.kind !== 'prepared') throw new Error(`prepare ${reason}: ${JSON.stringify(prepared)}`);
    await leaf.createConnection({ session: prepared.session, attemptId: 1, media, tools: [tool], execution: { kind: 'direct_media' } });
    const { driver, onInputChunk } = media.createPcmConnection.mock.lastCall![0];
    const controls: Array<Readonly<Record<string, unknown>>> = [];
    const decoded: unknown[] = [];
    await driver.open({
      signal, onTransport() {}, onRemoteClose() {},
      onControl(event) {
        driver.onReceived?.(VoiceRealtimeJsonValueSchema.parse(event));
        controls.push(event as Readonly<Record<string, unknown>>);
        decoded.push(...leaf.protocol.decodeControl(event));
      },
    });
    // Happier disables provider auto-response; the host requests each reply.
    const speak = async () => {
      onInputChunk('AQI=');
      await vi.waitFor(() => expect(controls).toContainEqual(expect.objectContaining({
        type: 'conversation.item.input_audio_transcription.completed',
      })));
      await driver.sendControl({ type: 'response.create' });
    };
    return { driver, speak, controls, decoded };
  };

  const first = await connect('initial');
  await first.speak();
  await vi.waitFor(() => expect(first.decoded).toContainEqual(expect.objectContaining({
    type: 'tool_calls', calls: [expect.objectContaining({ callId: 'open_atlas', arguments: {
      actionId: 'computer.input', input: { captureId: 'picture', operation: { kind: 'click', x: 220, y: 540 }, coordinateSpace: 'normalized_1000' },
    } })],
  })));
  // The Action runs once, and its result continues the first turn.
  const toolResult: VoiceRealtimeToolDelivery = {
    v: 1, responseId: 'reply', callId: 'open_atlas', toolName: 'action_execute', order: 0,
    status: 'success', output: { status: 'dispatched' },
    image: { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([3, 2, 1]) },
  };
  expect(leaf.encodeToolResults([toolResult])[0]).toHaveProperty('item.image');
  for (const event of leaf.encodeToolResults([toolResult])) await first.driver.sendControl(event);
  await first.driver.sendControl({ type: 'response.create' });
  await vi.waitFor(() => expect(first.controls).toContainEqual(expect.objectContaining({
    type: 'response.output_audio_transcript.done', transcript: 'Atlas is open.',
  })));
  expect(modelRequests[1]).toContainEqual(expect.objectContaining({
    role: 'tool', content: '{"status":"dispatched"}',
    image: { type: 'image', mimeType: 'image/png', data: 'AwIB' },
  }));
  expect(modelRequests[1]?.find(message => message.role === 'tool')?.content).not.toContain('AwIB');
  const picture = { width: 860, height: 640, scale: 1 };
  const [typedItem] = leaf.encodeTextTurn('Use the staging branch', [{
    kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]),
    marks: { v: 1, image: picture, marks: [
      { id: 'circle', kind: 'ellipse', color: 'red', size: 'm', rect: { x: 485.9, y: 576, width: 129, height: 54.4 } },
      { id: 'arrow', kind: 'arrow', color: 'red', size: 'm', from: { x: 0, y: 0 }, to: { x: 550, y: 603 } },
    ] },
  }], { typedByPerson: true });
  await first.driver.sendControl(typedItem!);
  await first.driver.sendControl({ type: 'response.create', response: { output_modalities: ['text'] } });
  await vi.waitFor(() => expect(modelRequests[2]).toContainEqual(expect.objectContaining({
    role: 'user',
    parts: expect.arrayContaining([expect.objectContaining({ type: 'image' }), expect.objectContaining({ type: 'text', text: expect.stringContaining('[Marks on preceding image]') })]),
  })));
  // Clicks on this route are 0..1000 per side, so the marks must point there in the same numbers.
  const marksText = JSON.stringify(modelRequests[2]).match(/\[Marks on preceding image\](.*?)\}\]\}/)?.[0].replaceAll('\\', '') ?? '';
  expect(marksText).toContain('"rect":{"x":565,"y":900,"width":150,"height":85}');
  expect(marksText).toContain('"from":{"x":0,"y":0},"to":{"x":640,"y":942}');
  expect(marksText).not.toContain('860');
  await vi.waitFor(() => expect(first.controls).toContainEqual(expect.objectContaining({
    type: 'response.output_text.done', text: 'Noted.',
  })));

  const [cutOffQuestion] = leaf.encodeTextTurn('What comes next?');
  await first.driver.sendControl(cutOffQuestion!);
  await first.driver.sendControl({ type: 'response.create' });
  const queued = await vi.waitFor(() => {
    const turn = first.controls.find(frame => frame.type === 'response.output_audio_transcript.done'
      && frame.transcript === 'First check passed. The second check is still running.');
    expect(turn?.item_id).toEqual(expect.any(String));
    return turn!;
  });
  const truncate = leaf.encodePostCancelControls?.({ itemId: String(queued.item_id), playedMs });
  for (const control of truncate ?? []) await first.driver.sendControl(control);
  const acknowledgement = await vi.waitFor(() => {
    const frame = first.controls.find(event => event.type === 'conversation.item.truncated');
    expect(frame).toMatchObject({ item_id: queued.item_id, audio_end_ms: playedMs });
    return frame;
  });

  // A network drop ends the socket. The same attempt reconnects with its admitted lease.
  await first.driver.close({ code: 'remote_close' });
  // A typed turn sent into the dropped socket is refused by the transport, so it
  // never reached the model and is not earlier dialogue.
  const [refusedTurn] = leaf.encodeTextTurn('Delete the cache');
  await expect(first.driver.sendControl(refusedTurn!)).rejects.toThrow('voice_connection_not_open');
  await vi.waitFor(() => expect(leaseOpen).toBe(false));
  const beforeReconnect = wire.mock.calls.length;
  const second = await connect('reconnect');
  expect(leaf.encodeToolResults([toolResult])[0]).not.toHaveProperty('item.image');
  const replay = conversationFramesSince(beforeReconnect);
  expect(modelRequests).toHaveLength(4);
  await second.speak();
  await vi.waitFor(() => expect(second.controls).toContainEqual(expect.objectContaining({
    type: 'response.output_audio_transcript.done', transcript: 'Its last test passed.',
  })));
  await second.driver.close({ code: 'user_stop' });

  expect(hostedConversation.start).toHaveBeenCalledTimes(1);
  expect(claims).toEqual(['lease', 'lease']);
  // The model sees each earlier turn with the authority it had before the drop.
  const followUp = modelRequests[4]!;
  expect(followUp).toEqual([
    { role: 'user', content: 'Open the Atlas project' },
    { role: 'assistant', content: 'Atlas is open.' },
    { role: 'user', content: 'Use the staging branch' },
    { role: 'assistant', content: 'Noted.' },
    { role: 'user', content: 'What comes next?' },
    ...(heard ? [{ role: 'assistant', content: heard }] : []),
    { role: 'user', content: 'and its last test?' },
  ]);
  expect(acknowledgement).toMatchObject({ transcript: heard });
  expect(replay.map(frame => frame.type)).toEqual(Array(heard ? 6 : 5).fill('conversation.item.create'));
  // Earlier Actions are not replayed or offered again.
  expect(followUp.some(message => message.role === 'tool' || 'tool_calls' in message)).toBe(false);
  expect(second.controls.some(event => event.type === 'response.function_call_arguments.done')).toBe(false);
  expect(modelRequests).toHaveLength(5);

  const finishCompletion = Promise.withResolvers<void>();
  hostedConversation.complete.mockReturnValueOnce(finishCompletion.promise);
  const end = leaf.protocol.releasePrepared!({ controlSessionId: 'voice', attemptId: 1, reason: { code: 'user_stop' } });
  try {
    expect(await prepare('reconnect')).toMatchObject({ kind: 'declined' });
  } finally {
    finishCompletion.resolve();
    await end;
  }
  await vi.waitFor(() => expect(leaseOpen).toBe(false));
  const beforeStart = wire.mock.calls.length;
  const fresh = await connect('initial');
  expect(conversationFramesSince(beforeStart)).toEqual([]);
  expect(modelRequests).toHaveLength(5);
  await fresh.driver.close({ code: 'user_stop' });
});

it.each([60, 180])('continues a Hosted conversation after %i completed spoken exchanges', async (exchanges) => {
  // 15 words in each direction at a combined 150 words/minute.
  const exchangeMs = 12_000;
  const question = (n: number) => `For item ${n}, could you check the notes and tell me what still needs attention?`;
  const answer = (n: number) => `Item ${n} is ready for review, and the remaining step is to confirm the owner.`;
  let elapsed = performance.now();
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  cleanup.push(() => clock.mockRestore());

  const claims: string[] = [];
  let ended = Promise.withResolvers<void>();
  let exchange = 0;
  let latestRequest: Message[] = [];
  const reservedSeconds = Math.max(1_200, exchanges * exchangeMs / 1_000 + 60);
  const expiresAtMs = Date.now() + reservedSeconds * 1_000;
  const bridge = createVoiceRealtimeBridge({
    verifyLease: token => token === 'hosted-token' ? { leaseId: 'lease', exp: expiresAtMs / 1_000 } : null,
    async claimLease({ leaseId }) {
      claims.push(leaseId);
      ended = Promise.withResolvers<void>();
      return { ok: true, reservedSeconds };
    },
    async heartbeatLease() {},
    async closeLease() { ended.resolve(); },
    stt: (emit: (event: SttEvent) => void) => ({
      append() {
        queueMicrotask(() => {
          emit({ type: 'start' });
          emit({ type: 'final', text: question(exchange) });
        });
      },
      commit() {},
      close() {},
    }),
    async *llm(messages) {
      latestRequest = structuredClone(messages);
      yield { usage: { input: 10, output: 5, cached: 0 } };
      yield { text: answer(exchange) };
    },
    async *tts() { yield new Uint8Array(4_800); },
  });
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  cleanup.push(() => { bridge.close(); bridge.server.closeAllConnections(); });
  const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;

  const hostedConversation = {
    start: vi.fn(async () => ({
      allowed: true as const, token: 'hosted-token', leaseId: 'lease', bindingNonce: 'nonce', endpointUrl, expiresAtMs,
    })),
    complete: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
  const sockets: WebSocket[] = [];
  vi.stubGlobal('WebSocket', class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      sockets.push(this);
    }
  });
  const register = vi.fn();
  activateHappierHostedVoice({ voiceProviders: { register } });
  const leaf: RealtimeVoiceProviderRuntime = register.mock.calls[0]![1];
  const signal = new AbortController().signal;
  const media = {
    createPcmConnection: vi.fn((_input: Parameters<VoiceConnectionMediaHost['createPcmConnection']>[0]) => ({
      enqueueOutput: () => true,
      waitForOutputDrain: vi.fn(),
      clearOutput: vi.fn(),
      connection: { state: () => 'open' },
      captureOutputPlayback: () => ({ waitForDrain: async () => 'drained' as const }),
    })),
    createWebRtcConnection: vi.fn(),
  };
  const connect = async (reason: 'initial' | 'reconnect') => {
    const prepared = await leaf.protocol.prepare({
      controlSessionId: 'voice', attemptId: 1, reason, request: null, platform: 'web',
      providerConfig: {
        model: { kind: 'pinned', id: 'gpt-realtime' }, voice: 'marin', instructions: null,
        turnDetection: 'server_vad', inputTranscriptionModel: null,
      },
      credentials: { phase: 'prepare', mediated: null, raw: null }, hostedConversation, signal,
    });
    if (prepared.kind !== 'prepared') throw new Error(`prepare ${reason}: ${JSON.stringify(prepared)}`);
    await leaf.createConnection({ session: prepared.session, attemptId: 1, media, tools: [], execution: { kind: 'direct_media' } });
    const { driver, onInputChunk } = media.createPcmConnection.mock.lastCall![0];
    const remoteClose = Promise.withResolvers<{ reason: string; error?: unknown }>();
    let transcribed = Promise.withResolvers<void>();
    let reply = Promise.withResolvers<string>();
    const withSocket = <T>(next: Promise<T>) => Promise.race([
      next,
      remoteClose.promise.then(({ reason, error }) => { throw error ?? new Error(reason); }),
    ]);
    await driver.open({
      signal,
      onTransport() {},
      onRemoteClose(reason, error) { remoteClose.resolve({ reason, error }); },
      onControl(event) {
        driver.onReceived?.(VoiceRealtimeJsonValueSchema.parse(event));
        const frame = event as { type: string; transcript?: string };
        if (frame.type === 'conversation.item.input_audio_transcription.completed') transcribed.resolve();
        if (frame.type === 'response.output_audio_transcript.done') reply.resolve(frame.transcript ?? '');
      },
    });
    const socket = sockets.at(-1)!;
    if (reason === 'reconnect') {
      // The pong follows the replay frames on this socket. Keep the ingress
      // clock fixed through replay and advance it again only for live speech.
      const replayArrived = withSocket(once(socket, 'pong'));
      socket.ping();
      await replayArrived;
    }
    return {
      async speak() {
        exchange++;
        elapsed += exchangeMs;
        transcribed = Promise.withResolvers<void>();
        reply = Promise.withResolvers<string>();
        onInputChunk('AQI=');
        await withSocket(transcribed.promise);
        await driver.sendControl({ type: 'response.create' });
        expect(await withSocket(reply.promise)).toBe(answer(exchange));
      },
      async drop() {
        socket.terminate();
        await remoteClose.promise;
        await ended.promise;
      },
      close: () => driver.close({ code: 'user_stop' }),
    };
  };

  let connection = await connect('initial');
  for (let n = 0; n < exchanges; n++) await connection.speak();
  for (let reconnect = 0; reconnect < (exchanges === 60 ? 2 : 1); reconnect++) {
    await connection.drop();
    connection = await connect('reconnect');
    await connection.speak();
    expect(latestRequest.filter(message => message.role === 'user' || message.role === 'assistant')).toHaveLength(exchange * 2 - 1);
    expect(latestRequest.slice(-3)).toEqual([
      { role: 'user', content: question(exchange - 1) },
      { role: 'assistant', content: answer(exchange - 1) },
      { role: 'user', content: question(exchange) },
    ]);
  }
  expect(hostedConversation.start).toHaveBeenCalledTimes(1);
  expect(claims).toEqual(exchanges === 60 ? ['lease', 'lease', 'lease'] : ['lease', 'lease']);
  await connection.close();
});
