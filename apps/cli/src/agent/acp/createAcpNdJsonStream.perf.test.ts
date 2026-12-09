import { describe, expect, it, vi } from 'vitest';

import { DefaultTransport } from '@/agent/transport/DefaultTransport';
import { createAcpFilteredStdoutReadable } from './createAcpFilteredStdoutReadable';
import { createAcpNdJsonStream } from './createAcpNdJsonStream';

describe('ACP NDJSON & filtered stdout streaming cost contract', () => {
  it('frames a 512KB multi-chunk NDJSON message in O(K) without per-chunk String.prototype.split scans', async () => {
    const body = 'x'.repeat(512 * 1024);
    const frameBytes = new TextEncoder().encode(
      `${JSON.stringify({ jsonrpc: '2.0', id: 7, result: { text: body } })}\n`
      + `${JSON.stringify({ jsonrpc: '2.0', id: 8, result: { ok: true } })}\n`,
    );

    const chunkSize = 4096;
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < frameBytes.length; offset += chunkSize) {
      chunks.push(frameBytes.subarray(offset, Math.min(offset + chunkSize, frameBytes.length)));
    }

    const input = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });

    const stream = createAcpNdJsonStream(new WritableStream<Uint8Array>(), input);
    const reader = stream.readable.getReader();
    const received: unknown[] = [];
    const splitSpy = vi.spyOn(String.prototype, 'split');
    let newlineSplitCalls = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        received.push(value);
      }
      newlineSplitCalls = splitSpy.mock.calls.filter(([sep]) => (sep as unknown) === '\n').length;
    } finally {
      splitSpy.mockRestore();
    }

    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({ jsonrpc: '2.0', id: 7, result: { text: body } });
    expect(received[1]).toMatchObject({ jsonrpc: '2.0', id: 8, result: { ok: true } });

    // BEFORE: 131 O(K^2) full-buffer content.split('\n') scans. AFTER: 0.
    expect(newlineSplitCalls).toBe(0);
  });

  it('reuses original UTF-8 bytes without TextEncoder.encode re-encoding for pass-through JSON frames', async () => {
    const messageCount = 100;
    const payload = Array.from({ length: messageCount }, (_, i) => JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's-perf', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `chunk-${i}-🌱` } } },
    })).join('\n') + '\n';
    const rawBytes = new TextEncoder().encode(payload);

    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      const readable = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(rawBytes);
          controller.close();
        },
      });
      const filtered = createAcpFilteredStdoutReadable({
        readable,
        transport: new DefaultTransport('perf-acp'),
      });
      const stream = createAcpNdJsonStream(new WritableStream<Uint8Array>(), filtered);
      const reader = stream.readable.getReader();
      const received: unknown[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        received.push(value);
      }

      expect(received).toHaveLength(messageCount);
      expect(received[0]).toMatchObject({
        params: { update: { content: { text: 'chunk-0-🌱' } } },
      });
      expect(received[messageCount - 1]).toMatchObject({
        params: { update: { content: { text: `chunk-${messageCount - 1}-🌱` } } },
      });

      // BEFORE: 100 redundant UTF-8 re-encodes thrown away by takePreparsedAcpFrame. AFTER: 0.
      expect(encodeSpy.mock.calls.length).toBe(0);
    } finally {
      encodeSpy.mockRestore();
    }
  });
});
