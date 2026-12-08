import { describe, expect, it } from 'vitest';

import {
  createNativeMessageFrameDecoder,
  encodeChunkedNativeMessages,
  encodeNativeMessageFrame,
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
});
