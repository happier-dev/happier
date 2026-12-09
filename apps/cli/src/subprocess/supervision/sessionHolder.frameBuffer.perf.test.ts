import { Duplex, PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';

import { readAdoptableHolderHello, SessionHolderChild } from './sessionHolder';

function encodeHolderFrame(kind: string, payload: Buffer, sequence?: number): Buffer {
  const header = Buffer.alloc(sequence === undefined ? 5 : 13);
  header.write(kind, 0, 1, 'ascii');
  header.writeUInt32BE(header.length - 5 + payload.length, 1);
  if (sequence !== undefined) header.writeBigUInt64BE(BigInt(sequence), 5);
  return Buffer.concat([header, payload]);
}

describe('SessionHolderChild frame buffer cost contract', () => {
  it('assembles a multi-chunk stdout frame and paused adopt replay in O(K) without per-chunk Buffer.concat', async () => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const channel = Duplex.from({ readable: incoming, writable: outgoing });
    const child = new SessionHolderChild('/unused-perf-fixture.sock', 'primary');

    const received: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => received.push(chunk));

    // Prepare frames BEFORE spying on Buffer.concat so test setup does not skew counts.
    const helloFrame = encodeHolderFrame(
      'H',
      Buffer.from(JSON.stringify({ protocol: 1, holderPid: 1001, agentPid: 1002, replayFrom: 1 }), 'utf8'),
    );
    const largePayload = Buffer.alloc(512 * 1024, 0x61); // 512 KB stdout frame
    const largeFrame = encodeHolderFrame('o', largePayload, 1);
    const pausedPayload = Buffer.alloc(256 * 1024, 0x62); // 256 KB replay while paused
    const pausedFrame = encodeHolderFrame('o', pausedPayload, 2);

    const chunkSize = 4096;
    const largeChunks: Buffer[] = [];
    for (let offset = 0; offset < largeFrame.length; offset += chunkSize) {
      largeChunks.push(largeFrame.subarray(offset, Math.min(offset + chunkSize, largeFrame.length)));
    }
    const pausedChunks: Buffer[] = [];
    for (let offset = 0; offset < pausedFrame.length; offset += chunkSize) {
      pausedChunks.push(pausedFrame.subarray(offset, Math.min(offset + chunkSize, pausedFrame.length)));
    }

    const concatSpy = vi.spyOn(Buffer, 'concat');
    try {
      child.attachSocket(channel, () => undefined);
      channel.emit('data', helloFrame);

      // Deliver 128 x 4KB individual socket 'data' events for one 512KB frame
      // (simulating real OS socket chunk arrivals; O(K^2) before: 128+ Buffer.concat calls copying ~32MB).
      for (const chunk of largeChunks) {
        channel.emit('data', chunk);
      }

      // Pause delivery (like adopt pauseAfterHello) and deliver 64 x 4KB socket 'data' events.
      child.pauseDelivery();
      for (const chunk of pausedChunks) {
        channel.emit('data', chunk);
      }
      child.resumeDelivery();
      await setImmediate();

      const totalReceived = received.reduce((sum, buf) => sum + buf.byteLength, 0);
      expect(totalReceived).toBe(largePayload.byteLength + pausedPayload.byteLength);
      expect(received[0]?.byteLength).toBe(largePayload.byteLength);
      expect(received[0]?.[0]).toBe(0x61);
      expect(received[0]?.[largePayload.byteLength - 1]).toBe(0x61);
      expect(received[1]?.byteLength).toBe(pausedPayload.byteLength);
      expect(received[1]?.[0]).toBe(0x62);
      expect(received[1]?.[pausedPayload.byteLength - 1]).toBe(0x62);

      // O(K) frame assembly: at most 1 concat/assembly per completed multi-chunk frame (<= 4 total vs ~192 before).
      expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(4);
    } finally {
      concatSpy.mockRestore();
      child.detach();
    }
  });

  it('reads a multi-chunk adoptable holder hello without O(K^2) per-chunk Buffer.concat', async () => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const channel = Duplex.from({ readable: incoming, writable: outgoing });

    const hello = {
      protocol: 1,
      holderPid: 42,
      agentPid: 43,
      replayFrom: 1,
      meta: { role: 'primary', padding: 'x'.repeat(64 * 1024) },
    };
    const helloFrame = encodeHolderFrame('H', Buffer.from(JSON.stringify(hello), 'utf8'));
    const chunks: Buffer[] = [];
    for (let offset = 0; offset < helloFrame.length; offset += 1024) {
      chunks.push(helloFrame.subarray(offset, Math.min(offset + 1024, helloFrame.length)));
    }

    const concatSpy = vi.spyOn(Buffer, 'concat');
    try {
      const resultPromise = readAdoptableHolderHello(channel, {
        socketPath: '/unused.sock',
        holderPid: 42,
        agentPid: 43,
        role: 'primary',
      });
      for (const chunk of chunks) {
        channel.emit('data', chunk);
      }
      await expect(resultPromise).resolves.toBe(true);
      // 65 x 1KB chunks -> <= 2 Buffer.concat calls instead of 65 O(K^2) copies.
      expect(concatSpy.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      concatSpy.mockRestore();
    }
  });
});
