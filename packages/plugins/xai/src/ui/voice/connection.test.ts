import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';

const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({ Platform: platform }));

import { createXaiWebSocketDriver } from './connection.js';
import { createXaiRealtimeProtocolAdapter } from './protocol.js';

class FakeWebSocket {
  static readonly OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  constructor(readonly url: string, readonly protocols?: string | string[]) {}
  addEventListener(type: string, listener: (event: unknown) => void) {
    const listeners = this.listeners.get(type) ?? new Set(); listeners.add(listener); this.listeners.set(type, listeners);
  }
  removeEventListener(type: string, listener: (event: unknown) => void) { this.listeners.get(type)?.delete(listener); }
  emit(type: string, event: unknown = {}) { for (const listener of this.listeners.get(type) ?? []) listener(event); }
  send(value: string) { this.sent.push(value); }
  close() { this.readyState = 3; this.emit('close', { code: 1000, reason: '' }); }
}

function jsonEventWithExactUtf8Bytes(totalBytes: number): string {
  const values = ['', '', '', '', '', '', '', ''];
  let remaining = totalBytes
    - new TextEncoder().encode(JSON.stringify({ type: 'fixture', values })).byteLength;
  if (remaining < 0) throw new Error('fixture_too_small');
  for (let index = 0; index < values.length; index += 1) {
    const bytes = Math.min(64 * 1024, remaining);
    values[index] = `${'é'.repeat(Math.floor(bytes / 2))}${bytes % 2 === 0 ? '' : 'x'}`;
    remaining -= bytes;
  }
  if (remaining !== 0) throw new Error('fixture_too_large');
  const serialized = JSON.stringify({ type: 'fixture', values });
  if (new TextEncoder().encode(serialized).byteLength !== totalBytes) {
    throw new Error('fixture_byte_length_mismatch');
  }
  return serialized;
}

describe('xAI WebSocket driver', () => {
  it('carries PCM, session identity, interruption and batched tools over a real socket', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const protocol = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'aborted' }) });
    const audio = vi.fn();
    const identity = vi.fn();
    const decoded: unknown[] = [];
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', value: 'test-token', placement: 'websocket_subprotocol', expiresAtMs: Date.now() + 60_000 },
      endpoint: `ws://127.0.0.1:${address.port}/realtime`,
      model: 'test', conversationId: null, sessionUpdate: { type: 'session.update' },
      createWebSocket: (url, protocols) => new WebSocket(url, protocols),
      onAudioDelta: (value) => { audio(value); return true; },
    });
    try {
      const peer = new Promise<Readonly<{ socket: WebSocket; sessionUpdate: Promise<unknown[]> }>>(resolve => {
        server.once('connection', socket => resolve({ socket, sessionUpdate: once(socket, 'message') }));
      });
      const opening = driver.open({
        signal: new AbortController().signal,
        onControl: (event) => decoded.push(...protocol.decodeControl(event as Parameters<typeof protocol.decodeControl>[0])),
        onTransport: identity,
        onRemoteClose: vi.fn(),
      });
      const { socket, sessionUpdate } = await peer;
      await opening;
      expect(JSON.parse(String((await sessionUpdate)[0]))).toEqual({ type: 'session.update' });
      const cancel = protocol.encodeTurnControl('cancel_response');
      const truncate = protocol.encodeTurnControl('truncate_playback', { itemId: 'item', playedMs: 125 });
      expect(cancel).toEqual({ type: 'response.cancel' });
      expect(truncate).toEqual({ type: 'conversation.item.truncate', item_id: 'item', content_index: 0, audio_end_ms: 125 });
      for (const control of [cancel, truncate]) {
        const received = once(socket, 'message');
        await driver.sendControl(control);
        expect(JSON.parse(String((await received)[0]))).toEqual(control);
      }
      for (const event of [
        { type: 'session.created', event_id: 'session', session: { id: 'sess' } },
        { type: 'response.audio.delta', event_id: 'audio', item_id: 'item', delta: 'AQI=' },
        { type: 'response.output_audio.delta', event_id: 'audio2', item_id: 'item', delta: 'AwQ=' },
        { type: 'response.done', event_id: 'done', response: { id: 'reply', status: 'completed', output: [
          { type: 'function_call', call_id: 'first', name: 'firstTool', arguments: '{}' },
          { type: 'function_call', call_id: 'second', name: 'secondTool', arguments: '{}' },
        ] } },
      ]) socket.send(JSON.stringify(event));
      await vi.waitFor(() => {
        expect(identity).toHaveBeenCalledWith({ type: 'session_identity', sessionId: 'sess' });
        expect(audio.mock.calls).toEqual([['AQI='], ['AwQ=']]);
        expect(decoded).toContainEqual(expect.objectContaining({ type: 'tool_calls', calls: [
          expect.objectContaining({ callId: 'first' }), expect.objectContaining({ callId: 'second' }),
        ] }));
      });
    } finally {
      await driver.close({ code: 'user_stop' });
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('silences a cancelled greeting before the provider names it and plays the next reply', async () => {
    const socket = new FakeWebSocket('');
    const onAudioDelta = vi.fn(() => true);
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', value: 'test-token', placement: 'websocket_subprotocol', expiresAtMs: Date.now() + 60_000 },
      model: 'test', conversationId: null, sessionUpdate: { type: 'session.update' },
      greetOnOpen: true, createWebSocket: () => socket, onAudioDelta,
    });
    const opening = driver.open({ signal: new AbortController().signal, onControl() {}, onTransport() {}, onRemoteClose() {} });
    socket.readyState = 1;
    socket.emit('open');
    await opening;
    try {
      expect(socket.sent.map(value => JSON.parse(value).type)).toEqual(['session.update', 'response.create']);
      await driver.sendControl({ type: 'response.cancel' });
      const reply = (id: string, delta: string) => {
        for (const event of [
          { type: 'response.created', response: { id } },
          { type: 'response.output_audio.delta', response_id: id, delta },
        ]) socket.emit('message', { data: JSON.stringify(event) });
      };
      reply('greeting', 'AQI=');
      await driver.sendControl({ type: 'response.create' });
      reply('next', 'AwQ=');
      expect(onAudioDelta.mock.calls).toEqual([['AwQ=']]);
    } finally {
      await driver.close({ code: 'user_stop' });
    }
  });

  it.each(['rate_limit_exceeded', 'invalid_request_error'])('preserves safe close cause %s before and after opening', async (reason) => {
    for (const opened of [false, true]) {
      const socket = new FakeWebSocket('wss://example.test');
      const onRemoteClose = vi.fn();
      const driver = createXaiWebSocketDriver({ auth: { kind: 'subprotocol_token', value: 'secret', placement: 'websocket_subprotocol', expiresAtMs: Date.now() + 60000 },
        model: 'test', conversationId: null, sessionUpdate: {}, createWebSocket: () => socket });
      const opening = driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose });
      const failure = opened ? null : expect(opening).rejects.toMatchObject({ failureCause: { nativeErrorCode: '1008', nativeErrorReason: reason } });
      if (opened) { socket.readyState = 1; socket.emit('open'); await opening; }
      socket.emit('close', { code: 1008, reason });
      if (failure) await failure;
      else expect(onRemoteClose).toHaveBeenCalledWith('xai_websocket_closed:1008', expect.objectContaining({ failureCause: expect.objectContaining({ nativeErrorCode: '1008', nativeErrorReason: reason }) }));
      await driver.close({ code: 'user_stop' });
    }
  });
  afterEach(() => {
    platform.OS = 'web';
    vi.unstubAllGlobals();
  });

  it.each(['Bearer private-token /Users/private', 'xai-client-secret.private'])('omits private close reason %s and suppresses failures after a user stop', async (reason) => {
    const socket = new FakeWebSocket('wss://example.test');
    const onControl = vi.fn(); const onRemoteClose = vi.fn();
    const driver = createXaiWebSocketDriver({ auth: { kind: 'subprotocol_token', value: 'secret', placement: 'websocket_subprotocol', expiresAtMs: Date.now() + 60000 },
      model: 'test', conversationId: null, sessionUpdate: {}, createWebSocket: () => socket });
    const opening = driver.open({ signal: new AbortController().signal, onControl, onTransport: vi.fn(), onRemoteClose });
    socket.readyState = 1; socket.emit('open'); await opening;
    socket.emit('close', { code: 1008, reason });
    const event = onRemoteClose.mock.calls[0]?.[1];
    expect(event.failureCause).not.toHaveProperty('nativeErrorReason');
    expect(JSON.stringify(event)).not.toContain('private');
    onControl.mockClear(); onRemoteClose.mockClear();
    await driver.close({ code: 'user_stop' });
    socket.emit('close', { code: 1000, reason: 'normal_close' });
    expect(onControl).not.toHaveBeenCalled();
    expect(onRemoteClose).not.toHaveBeenCalled();
  });

  it.each(['web', 'ios', 'android'])('opens the portable %s transport with the platform auth placement', async (os) => {
    platform.OS = os;
    const constructed: unknown[][] = [];
    class PlatformWebSocket extends FakeWebSocket {
      constructor(url: string, protocols?: string | string[], options?: unknown) {
        super(url, protocols);
        constructed.push([url, protocols, options]);
        queueMicrotask(() => { this.readyState = FakeWebSocket.OPEN; this.emit('open'); });
      }
    }
    vi.stubGlobal('WebSocket', PlatformWebSocket);
    const driver = createXaiWebSocketDriver({
      auth: os === 'web'
        ? { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 }
        : { kind: 'bearer_token', placement: 'authorization_header', value: 'native-client-secret', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null,
      sessionUpdate: { type: 'session.update', session: {} },
    });
    await driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose: vi.fn() });
    expect(constructed).toEqual([[expect.stringContaining('wss://api.x.ai/v1/realtime'),
      os === 'web' ? ['xai-client-secret.short'] : undefined,
      os === 'web' ? undefined : { headers: { Authorization: 'Bearer native-client-secret' } },
    ]]);
    await driver.close({ code: 'user_stop' });
  });

  it('settles an in-flight open when the connection is closed before WebSocket open', async () => {
    const socket = new FakeWebSocket('');
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket: () => socket,
    });
    const opening = driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose: vi.fn() });
    await driver.close({ code: 'replaced' });
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('uses the official endpoint, model query, browser subprotocol and nested session update', async () => {
    let socket!: FakeWebSocket;
    const createWebSocket = vi.fn((url: string, protocols?: string | string[]) => {
      socket = new FakeWebSocket(url, protocols);
      queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
      return socket;
    });
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: 'conv old/id', sessionUpdate: { type: 'session.update', session: { voice: 'eve' } },
      createWebSocket,
    });
    await driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose: vi.fn() });
    expect(socket.url).toBe('wss://api.x.ai/v1/realtime?model=grok-voice-think-fast-1.0&conversation_id=conv+old%2Fid');
    expect(socket.protocols).toEqual(['xai-client-secret.short']);
    expect(socket.sent.map(JSON.parse)).toEqual([{ type: 'session.update', session: { voice: 'eve' } }]);
  });

  it('maps conversation identity/audio, bounds backpressure and removes listeners on close', async () => {
    let socket!: FakeWebSocket;
    const createWebSocket = (url: string, protocols?: string | string[]) => {
      socket = new FakeWebSocket(url, protocols);
      queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
      return socket;
    };
    const onTransport = vi.fn(); const onControl = vi.fn(); const onAudioDelta = vi.fn(); const onRemoteClose = vi.fn();
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket, onAudioDelta, maxBufferedAmountBytes: 16,
    });
    await driver.open({ signal: new AbortController().signal, onControl, onTransport, onRemoteClose });
    // Synthetic internal/control vectors must never become PCM playback.
    for (const type of ['response.reasoning.delta', 'response.function_call_arguments.delta', 'conversation.item.created']) {
      socket.emit('message', { data: JSON.stringify({ type, delta: 'private internal text' }) });
    }
    expect(onAudioDelta).not.toHaveBeenCalled();
    socket.emit('message', { data: JSON.stringify({ type: 'conversation.created', conversation: { id: 'conv1' } }) });
    socket.emit('message', { data: JSON.stringify({ type: 'response.output_audio.delta', delta: 'AA==' }) });
    socket.emit('message', { data: JSON.stringify({ type: 'response.audio.delta', delta: 'AQ==' }) });
    expect(onTransport).toHaveBeenCalledWith({ type: 'session_identity', sessionId: 'conv1' });
    expect(onAudioDelta).toHaveBeenNthCalledWith(1, 'AA==');
    expect(onAudioDelta).toHaveBeenNthCalledWith(2, 'AQ==');
    socket.bufferedAmount = 17;
    expect(() => driver.sendAudioChunk('AQI=')).toThrow(expect.objectContaining({ code: 'voice_connection_backpressure' }));
    socket.emit('error');
    expect(onRemoteClose).toHaveBeenCalledWith('xai_websocket_error');
    await driver.close({ code: 'user_stop' });
    expect([...socket.listeners.values()].every((listeners) => listeners.size === 0)).toBe(true);
  });

  it('names the reply whose sound ended, because the next one may already be under way', async () => {
    const socket = new FakeWebSocket('');
    const protocol = createXaiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const decoded: unknown[] = [];
    const drained: (() => void)[] = [];
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket: () => {
        queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
        return socket;
      },
      onAudioDelta: () => true,
      captureOutputPlayback: () => ({ waitForDrain: () => new Promise(resolve => { drained.push(() => resolve('completed')); }) }),
    });
    await driver.open({ signal: new AbortController().signal, onTransport: vi.fn(), onRemoteClose: vi.fn(),
      onControl: event => decoded.push(...protocol.decodeControl(event as Parameters<typeof protocol.decodeControl>[0])) });
    for (const id of ['word', 'question']) {
      socket.emit('message', { data: JSON.stringify({ type: 'response.output_audio.delta', event_id: `${id}-sound`, response_id: id, item_id: `${id}-item`, delta: 'AA==' }) });
      socket.emit('message', { data: JSON.stringify({ type: 'response.done', event_id: `${id}-done`, response: { id, status: 'completed', output: [] } }) });
    }
    for (const finish of drained) finish();
    await vi.waitFor(() => expect(decoded.filter(event => (event as { type: string }).type === 'assistant_output_stopped'))
      .toEqual(['word', 'question'].map(responseId => ({ type: 'assistant_output_stopped', responseId }))));
  });

  it('enforces the measured inbound UTF-8 byte cap before parsing xAI controls', async () => {
    const socket = new FakeWebSocket('');
    const onControl = vi.fn();
    const onRemoteClose = vi.fn();
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket: () => {
        queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
        return socket;
      },
    });
    await driver.open({ signal: new AbortController().signal, onControl, onTransport: vi.fn(), onRemoteClose });

    const inboundControlBytes = 512 * 1024;
    const exact = jsonEventWithExactUtf8Bytes(inboundControlBytes);
    expect(exact.length).toBeLessThan(inboundControlBytes);
    socket.emit('message', { data: exact });
    expect(onControl).toHaveBeenCalledTimes(1);

    const oversized = jsonEventWithExactUtf8Bytes(inboundControlBytes + 1);
    expect(oversized.length).toBeLessThan(inboundControlBytes);
    socket.emit('message', { data: oversized });
    expect(onControl).toHaveBeenCalledTimes(1);
    expect(onRemoteClose).toHaveBeenCalledWith('xai_control_oversized');
  });

  it('turns malformed provider audio into a connection failure instead of throwing from the event listener', async () => {
    const socket = new FakeWebSocket('');
    const onRemoteClose = vi.fn();
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket: () => {
        queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
        return socket;
      },
      onAudioDelta: () => { throw new Error('invalid_pcm'); },
    });
    await driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose });
    expect(() => socket.emit('message', { data: JSON.stringify({ type: 'response.output_audio.delta', delta: 'bad' }) })).not.toThrow();
    expect(onRemoteClose).toHaveBeenCalledWith('xai_output_audio_invalid');
  });

  it('fails the connection when canonical playback rejects an output chunk for backpressure', async () => {
    const socket = new FakeWebSocket('');
    const onRemoteClose = vi.fn();
    const driver = createXaiWebSocketDriver({
      auth: { kind: 'subprotocol_token', placement: 'websocket_subprotocol', value: 'xai-client-secret.short', expiresAtMs: Date.now() + 300_000 },
      model: 'grok-voice-think-fast-1.0', conversationId: null, sessionUpdate: { type: 'session.update', session: {} },
      createWebSocket: () => {
        queueMicrotask(() => { socket.readyState = FakeWebSocket.OPEN; socket.emit('open'); });
        return socket;
      },
      onAudioDelta: () => false,
    });
    await driver.open({ signal: new AbortController().signal, onControl: vi.fn(), onTransport: vi.fn(), onRemoteClose });
    socket.emit('message', { data: JSON.stringify({ type: 'response.output_audio.delta', delta: 'AA==' }) });
    expect(onRemoteClose).toHaveBeenCalledWith('xai_output_audio_backpressure');
  });
});
