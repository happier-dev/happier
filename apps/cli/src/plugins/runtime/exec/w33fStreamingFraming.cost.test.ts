import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  attachContentLengthFrameReader,
  encodeContentLengthFrame,
} from './contentLengthFraming';
import { createFramedBytesProcessClient } from './framedBytes';
import {
  BrokerControlFrameDecoder,
  encodeBrokerControlFrame,
} from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';

function spyOnBufferConcat() {
  const original = Buffer.concat.bind(Buffer);
  let calls = 0;
  let totalBytesCopied = 0;
  const spy = vi.spyOn(Buffer, 'concat').mockImplementation((list: readonly Uint8Array[], totalLength?: number) => {
    calls += 1;
    let sum = 0;
    for (const part of list) sum += part.byteLength;
    totalBytesCopied += totalLength ?? sum;
    return original(list, totalLength);
  });
  return {
    get calls() {
      return calls;
    },
    get totalBytesCopied() {
      return totalBytesCopied;
    },
    restore() {
      spy.mockRestore();
    },
  };
}

describe('W33-F streaming framing O(N) vs O(N^2) cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('contentLengthFraming avoids O(N^2) Buffer.concat amplification across 128 chunks and double-copy encode', () => {
    const payload = Buffer.alloc(128 * 2048, 0x61); // 256 KiB
    const tracker = spyOnBufferConcat();

    const encoded = encodeContentLengthFrame(payload);
    expect(tracker.calls).toBe(0);

    const stream = new PassThrough();
    const frames: Uint8Array[] = [];
    const errors: Error[] = [];
    const detach = attachContentLengthFrameReader(stream, (frame) => frames.push(frame), {
      maxFrameBytes: 512 * 1024,
      onError: (err) => errors.push(err),
      onTrailingPartialFrame: () => errors.push(new Error('unexpected trailing partial')),
    });

    const chunkSize = 2048;
    for (let offset = 0; offset < encoded.byteLength; offset += chunkSize) {
      stream.emit('data', encoded.subarray(offset, Math.min(encoded.byteLength, offset + chunkSize)));
    }
    stream.emit('end');
    detach();

    expect(errors).toEqual([]);
    expect(frames).toHaveLength(1);
    expect(Buffer.from(frames[0]!).equals(payload)).toBe(true);
    // O(N^2) BEFORE: >= 128 Buffer.concat calls copying > 16 MiB.
    // O(N) AFTER: <= 2 Buffer.concat calls copying <= 512 KiB.
    expect(tracker.calls).toBeLessThanOrEqual(2);
    expect(tracker.totalBytesCopied).toBeLessThanOrEqual(512 * 1024);
  });

  it('framedBytes avoids O(N^2) Buffer.concat amplification across 128 chunks and double-copy encode', async () => {
    const payload = Buffer.alloc(128 * 2048, 0x62); // 256 KiB
    const prefix = Buffer.allocUnsafe(4);
    prefix.writeUInt32BE(payload.byteLength, 0);
    const wire = Buffer.concat([prefix, payload]);

    const written: Uint8Array[] = [];
    const stream = new PassThrough();
    const client = createFramedBytesProcessClient({
      process: {
        pid: 1,
        kill: () => undefined,
        exited: new Promise(() => undefined),
      } as never,
      stdout: stream,
      write: async (bytes) => {
        written.push(bytes);
      },
      framing: 'lengthPrefix',
      maxFrameBytes: 512 * 1024,
    });

    const received: Uint8Array[] = [];
    client.client.subscribe((frame) => {
      received.push(frame);
    });

    const tracker = spyOnBufferConcat();
    await client.client.writeFrame(payload);
    expect(tracker.calls).toBe(0);
    expect(written).toHaveLength(1);
    expect(Buffer.from(written[0]!).equals(wire)).toBe(true);

    const chunkSize = 2048;
    for (let offset = 0; offset < wire.byteLength; offset += chunkSize) {
      stream.emit('data', wire.subarray(offset, Math.min(wire.byteLength, offset + chunkSize)));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(received).toHaveLength(1);
    expect(Buffer.from(received[0]!).equals(payload)).toBe(true);
    expect(tracker.calls).toBeLessThanOrEqual(2);
    expect(tracker.totalBytesCopied).toBeLessThanOrEqual(512 * 1024);
    client.dispose();
  });

  it('BrokerControlFrameDecoder avoids O(N^2) Buffer.concat across 128 chunks and reuses a single TextDecoder across frames', () => {
    const largeWire = encodeBrokerControlFrame({
      t: 'result',
      requestId: 'req-1',
      result: { payload: 'a'.repeat(32 * 1024) },
    });
    const smallWire = encodeBrokerControlFrame({ t: 'close_ok', requestId: 'req-2' });

    const OriginalTextDecoder = globalThis.TextDecoder;
    let decoderConstructions = 0;
    const SpyTextDecoder = function (
      this: TextDecoder,
      ...args: ConstructorParameters<typeof TextDecoder>
    ) {
      decoderConstructions += 1;
      return new OriginalTextDecoder(...args);
    } as unknown as typeof TextDecoder;
    SpyTextDecoder.prototype = OriginalTextDecoder.prototype;
    vi.stubGlobal('TextDecoder', SpyTextDecoder);

    const tracker = spyOnBufferConcat();
    try {
      const decoder = new BrokerControlFrameDecoder();
      const decoded: unknown[] = [];
      const chunkSize = 256;
      for (let offset = 0; offset < largeWire.byteLength; offset += chunkSize) {
        decoded.push(
          ...decoder.push(largeWire.subarray(offset, Math.min(largeWire.byteLength, offset + chunkSize))),
        );
      }
      for (let i = 0; i < 32; i += 1) {
        decoded.push(...decoder.push(smallWire));
      }

      expect(decoded).toHaveLength(33);
      expect(decoder.bufferedBytes).toBe(0);
      expect(tracker.calls).toBeLessThanOrEqual(2);
      expect(tracker.totalBytesCopied).toBeLessThanOrEqual(128 * 1024);
      expect(decoderConstructions).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
