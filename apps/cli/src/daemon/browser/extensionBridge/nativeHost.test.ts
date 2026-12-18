import http from 'node:http';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createMockChrome } from './extension.testkit';

import {
  connectNativeMessagingHostToDaemon,
  createNativeMessageFrameDecoder,
  encodeChunkedNativeMessages,
  encodeNativeMessageFrame,
  EXTENSION_BRIDGE_EVENTS_PATH,
  EXTENSION_BRIDGE_REPLY_PATH,
  NATIVE_MESSAGING_CHUNK_DATA_BYTES,
  NATIVE_MESSAGING_MAX_FRAME_BYTES,
} from './nativeHost';

describe('extensionBridge nativeHost framing & chunking', () => {
  it('encodes and decodes 32-bit LE length-prefixed JSON across arbitrary byte splits', () => {
    const received: unknown[] = [];
    const decoder = createNativeMessageFrameDecoder((msg) => received.push(msg));

    const msg1 = { kind: 'hello', browser: 'chrome', version: '132.0.0.0' };
    const msg2 = { kind: 'cdp_response', id: 42, result: { title: 'Hello — 世界 🌍' } };
    const combined = Buffer.concat([encodeNativeMessageFrame(msg1), encodeNativeMessageFrame(msg2)]);

    // Verify 4-byte LE header of first frame
    const firstByteLen = Buffer.byteLength(JSON.stringify(msg1), 'utf8');
    expect(combined.readUInt32LE(0)).toBe(firstByteLen);

    // Feed 1–3 bytes at a time to stress split headers and split UTF-8 characters
    for (let offset = 0; offset < combined.length; offset += 3) {
      decoder.push(combined.subarray(offset, Math.min(offset + 3, combined.length)));
    }

    expect(received).toEqual([msg1, msg2]);
  });

  it('chunks >1 MB payloads into 600 KB base64 frames and reassembles them transparently', () => {
    // Construct a ~1.5 MB screenshot payload
    const largeScreenshot = 'A'.repeat(1_500_000);
    const payload = { kind: 'cdp_response', id: 7, result: { data: largeScreenshot } };

    const frames = encodeChunkedNativeMessages(payload);
    expect(frames.length).toBeGreaterThan(2);

    for (const frame of frames) {
      const payloadByteLength = frame.readUInt32LE(0);
      expect(payloadByteLength).toBeLessThan(NATIVE_MESSAGING_MAX_FRAME_BYTES);
      expect(frame.length).toBe(4 + payloadByteLength);
      const parsed = JSON.parse(frame.subarray(4).toString('utf8')) as Record<string, unknown>;
      expect(parsed.__happierChunk).toBe(true);
      expect(typeof parsed.data).toBe('string');
      expect((parsed.data as string).length).toBeLessThanOrEqual(NATIVE_MESSAGING_CHUNK_DATA_BYTES);
    }

    const received: unknown[] = [];
    const decoder = createNativeMessageFrameDecoder((msg) => received.push(msg));
    for (const frame of frames) {
      decoder.push(frame);
    }

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(payload);
  });

  it('keeps small payloads in a single unchunked frame', () => {
    const payload = { kind: 'ping', seq: 1 };
    const frames = encodeChunkedNativeMessages(payload);
    expect(frames).toHaveLength(1);
    const parsed = JSON.parse(frames[0].subarray(4).toString('utf8')) as Record<string, unknown>;
    expect(parsed.__happierChunk).toBeUndefined();
    expect(parsed).toEqual(payload);
  });

  it('rejects oversized single frames exceeding Chrome native messaging max frame size', () => {
    const errors: Error[] = [];
    const decoder = createNativeMessageFrameDecoder(
      () => {},
      (err) => errors.push(err),
    );
    const header = Buffer.alloc(4);
    header.writeUInt32LE(NATIVE_MESSAGING_MAX_FRAME_BYTES + 1, 0);
    decoder.push(header);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/frame size/i);
  });

  it('serializes unchunked payloads only once in encodeChunkedNativeMessages', () => {
    const toJSON = vi.fn(() => ({ kind: 'ping', seq: 9 }));
    const frames = encodeChunkedNativeMessages({ toJSON });
    expect(frames).toHaveLength(1);
    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  it('reuses a single keep-alive TCP socket for postToDaemon and preserves FIFO order', async () => {
    const receivedBodies: Array<{ seq: number }> = [];
    const replySockets = new Set<unknown>();
    const events: { response?: http.ServerResponse } = {};

    const server = http.createServer((req, res) => {
      if (req.url === EXTENSION_BRIDGE_EVENTS_PATH) {
        events.response = res;
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('\n');
        return;
      }
      if (req.url === EXTENSION_BRIDGE_REPLY_PATH) {
        replySockets.add(req.socket);
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { seq: number };
          receivedBodies.push(parsed);
          res.writeHead(200);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    try {
      const session = await connectNativeMessagingHostToDaemon({
        daemonPort: port,
        controlToken: 'tok-test',
        stdin,
        stdout,
      });

      for (let seq = 1; seq <= 4; seq += 1) {
        stdin.write(encodeNativeMessageFrame({ seq }));
      }

      await vi.waitFor(() => {
        expect(receivedBodies).toHaveLength(4);
      });

      expect(receivedBodies.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
      expect(replySockets.size).toBe(1);

      events.response!.destroy();
      await session.closed;
      expect(stdin.readableFlowing).toBe(false);
      expect(stdin.destroyed).toBe(false);
    } finally {
      events.response?.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('delivers lifecycle and command replies while a capture acknowledgement is pending', async () => {
    const received: string[] = [];
    let captureResponse: http.ServerResponse | undefined;
    const server = http.createServer((req, res) => {
      if (req.url === EXTENSION_BRIDGE_EVENTS_PATH) {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('\n');
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const { kind } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { kind: string };
        received.push(kind);
        if (kind === 'capture_submit') {
          captureResponse = res;
          return;
        }
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const replies: unknown[] = [];
    const decoder = createNativeMessageFrameDecoder(reply => replies.push(reply));
    stdout.on('data', chunk => decoder.push(chunk));
    let session: Awaited<ReturnType<typeof connectNativeMessagingHostToDaemon>> | undefined;
    try {
      session = await connectNativeMessagingHostToDaemon({ daemonPort: port, controlToken: 'tok-test', stdin, stdout });
      stdin.write(encodeNativeMessageFrame({ kind: 'capture_submit', requestId: 'capture' }));
      await vi.waitFor(() => expect(captureResponse).toBeDefined());
      stdin.write(encodeNativeMessageFrame({ kind: 'tab_lifecycle', event: 'detached', reason: 'user_revoked' }));
      stdin.write(encodeNativeMessageFrame({ kind: 'bridge_reply', requestId: 'another-tab', ok: true, result: {} }));

      await vi.waitFor(() => expect(received).toEqual(['capture_submit', 'tab_lifecycle', 'bridge_reply']));
      expect(replies).toEqual([]);
      captureResponse!.end(JSON.stringify({ ok: true, captured: true }));
      await vi.waitFor(() => expect(replies).toContainEqual({ kind: 'capture_ack', requestId: 'capture', ok: true }));
    } finally {
      session?.close();
      captureResponse?.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('delivers real capture_ack success and typed failure through the extension consumer (BR-C1 / BR-R2)', async () => {
    const events: { response?: http.ServerResponse } = {};
    let shouldAccept = false;

    const server = http.createServer((req, res) => {
      if (req.url === EXTENSION_BRIDGE_EVENTS_PATH) {
        events.response = res;
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('\n');
        return;
      }
      if (req.url === EXTENSION_BRIDGE_REPLY_PATH) {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          if (shouldAccept) {
            res.end(JSON.stringify({ ok: true, captured: true }));
          } else {
            res.end(
              JSON.stringify({
                ok: false,
                captured: false,
                errorCode: 'capture_target_unavailable',
                error: 'No active session is available.',
              }),
            );
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const mock = createMockChrome();
    mock.chrome.tabs.query.mockResolvedValue([{ id: 25, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 }]);
    mock.chrome.scripting.executeScript.mockResolvedValue([{ result: { kind: 'tab', textExcerpt: 'hello' } }]);
    // Chrome owns the native-messaging pipe. Keep the actual host's framing and acknowledgement producer beneath it.
    mock.nativePort.postMessage.mockImplementation(message => {
      mock.postedNativeMessages.push(message);
      stdin.write(encodeNativeMessageFrame(message));
    });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    const outboundMessages: Array<Record<string, unknown>> = [];
    const decoder = createNativeMessageFrameDecoder((msg) => {
      outboundMessages.push(msg as Record<string, unknown>);
      mock.emitNativeMessage(msg);
    });
    stdout.on('data', (chunk: Buffer) => decoder.push(chunk));

    let session: Awaited<ReturnType<typeof connectNativeMessagingHostToDaemon>> | undefined;
    try {
      session = await connectNativeMessagingHostToDaemon({
        daemonPort: port,
        controlToken: 'tok-test',
        stdin,
        stdout,
      });

      await expect(controller.triggerActiveTabCapture({ mode: 'tab', destination: 'active_session' })).resolves.toEqual({
        ok: false, errorCode: 'capture_target_unavailable', error: 'No active session is available.',
      });
      const failedRequest = mock.postedNativeMessages.find((message) => (message as { kind?: string }).kind === 'capture_submit') as { requestId: string };
      expect(outboundMessages.find((m) => m.requestId === failedRequest.requestId)).toMatchObject({
        kind: 'capture_ack',
        requestId: failedRequest.requestId,
        ok: false,
        errorCode: 'capture_target_unavailable',
        error: 'No active session is available.',
      });

      shouldAccept = true;
      await expect(controller.triggerActiveTabCapture({ mode: 'tab', destination: 'active_session' })).resolves.toEqual({ ok: true });
      const captures = mock.postedNativeMessages.filter((message) => (message as { kind?: string }).kind === 'capture_submit') as Array<{ requestId: string }>;
      expect(captures[1]!.requestId).not.toBe(failedRequest.requestId);
      expect(outboundMessages.find((m) => m.requestId === captures[1]!.requestId)).toMatchObject({
        kind: 'capture_ack',
        requestId: captures[1]!.requestId,
        ok: true,
      });

      session.close();
      await session.closed;
    } finally {
      controller.disconnect();
      session?.close();
      await session?.closed;
      events.response?.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
