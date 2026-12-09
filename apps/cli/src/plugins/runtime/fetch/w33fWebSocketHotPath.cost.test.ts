import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';

import { createPluginWebSocketConnection } from './webSocket';

describe('W33-F plugin WebSocket hot-path cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('drains 150 buffered text messages with 0 Array.prototype.shift calls and 0 per-message TextEncoder/TextDecoder allocations', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }

    let serverSocketReady: (() => void) | null = null;
    const serverConnected = new Promise<void>((resolve) => {
      serverSocketReady = resolve;
    });
    const serverMessages: string[] = [];
    let sendBurst!: () => void;

    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        serverMessages.push(String(data));
      });
      sendBurst = () => {
        for (let i = 0; i < 150; i += 1) {
          socket.send(`msg-${i}`);
        }
      };
      serverSocketReady?.();
    });

    const connection = await createPluginWebSocketConnection({
      url: `ws://127.0.0.1:${address.port}/`,
      maxPendingMessages: 256,
      maxPendingBytes: 1024 * 1024,
    });
    await serverConnected;

    const OriginalTextEncoder = globalThis.TextEncoder;
    const OriginalTextDecoder = globalThis.TextDecoder;
    let encoderConstructions = 0;
    let decoderConstructions = 0;

    const SpyTextEncoder = function (this: TextEncoder) {
      encoderConstructions += 1;
      return new OriginalTextEncoder();
    } as unknown as typeof TextEncoder;
    SpyTextEncoder.prototype = OriginalTextEncoder.prototype;

    const SpyTextDecoder = function (
      this: TextDecoder,
      ...args: ConstructorParameters<typeof TextDecoder>
    ) {
      decoderConstructions += 1;
      return new OriginalTextDecoder(...args);
    } as unknown as typeof TextDecoder;
    SpyTextDecoder.prototype = OriginalTextDecoder.prototype;

    vi.stubGlobal('TextEncoder', SpyTextEncoder);
    vi.stubGlobal('TextDecoder', SpyTextDecoder);

    try {
      // Send 50 text messages from client -> server.
      for (let i = 0; i < 50; i += 1) {
        await connection.send({ kind: 'text', text: `outbound-${i}` });
      }

      // Burst 150 text messages from server -> client so they buffer in the receive queue.
      sendBurst();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const originalShift = Array.prototype.shift;
      let shiftCalls = 0;
      Array.prototype.shift = function wrappedShift(this: unknown[]) {
        shiftCalls += 1;
        return originalShift.call(this);
      };
      const received: string[] = [];
      try {
        for (let i = 0; i < 150; i += 1) {
          const msg = await connection.receive();
          if (msg.kind !== 'text') throw new Error(`Expected text message, got ${msg.kind}`);
          received.push(msg.text);
        }
      } finally {
        Array.prototype.shift = originalShift;
      }

      expect(received).toHaveLength(150);
      expect(received[0]).toBe('msg-0');
      expect(received[149]).toBe('msg-149');
      expect(shiftCalls).toBe(0);
      expect(encoderConstructions).toBe(0);
      expect(decoderConstructions).toBe(0);
    } finally {
      connection.close();
      await connection.closed;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});
