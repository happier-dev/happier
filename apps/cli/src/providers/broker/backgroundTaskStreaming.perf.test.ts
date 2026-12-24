import { describe, expect, it, vi } from 'vitest';

import { createBackgroundTaskStreaming } from './backgroundTaskStreaming';

function makeSseResponse(chunks: readonly Uint8Array[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

describe('backgroundTaskStreaming SSE framing cost contract', () => {
  it('frames a 512KB multi-chunk SSE data line in O(K) without per-chunk buffer.slice flattening', async () => {
    const bigArgs = JSON.stringify({ content: 'a'.repeat(512 * 1024) });
    const completedEvent = JSON.stringify({
      type: 'response.completed',
      response: {
        output: [
          { type: 'function_call', call_id: 'call-1', name: 'write_note', arguments: bigArgs },
        ],
      },
    });
    const deltaEvent = JSON.stringify({ type: 'response.output_text.delta', delta: 'hello ' });
    const rawSse = `data: ${deltaEvent}\r\n\r\ndata: ${completedEvent}\r\n\r\n`;
    const encoded = new TextEncoder().encode(rawSse);

    // Split into 512+ small 1KB chunks, including an explicit \r / \n split boundary.
    const chunks: Uint8Array[] = [];
    const firstCr = rawSse.indexOf('\r');
    chunks.push(encoded.subarray(0, firstCr + 1)); // ends right on '\r'
    let offset = firstCr + 1;
    while (offset < encoded.length) {
      const next = Math.min(offset + 1024, encoded.length);
      chunks.push(encoded.subarray(offset, next));
      offset = next;
    }

    // Construct Response and AbortSignal before spying so only SSE streaming slices are counted.
    const response = makeSseResponse(chunks);
    const signal = new AbortController().signal;
    const streamTurn = createBackgroundTaskStreaming({
      protocol: 'openai_responses',
      tools: [],
      post: async () => response,
    });

    const deltas: string[] = [];
    const sliceSpy = vi.spyOn(String.prototype, 'slice');
    let accumulatedSlices = 0;
    let result: Awaited<ReturnType<typeof streamTurn>>;
    try {
      result = await streamTurn({
        text: 'go',
        signal,
        onTextDelta: (delta) => deltas.push(delta),
      });
      accumulatedSlices = sliceSpy.mock.contexts.filter(value => String(value).length > 1024).length;
    } finally {
      sliceSpy.mockRestore();
    }

    expect(result.text).toBe('hello ');
    expect(deltas).toEqual(['hello ']);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]).toEqual({
      id: 'call-1',
      name: 'write_note',
      args: { content: 'a'.repeat(512 * 1024) },
    });

    // The accumulated line may be sliced once per line, never once per arriving chunk (that was
    // 530+ slices and O(K^2) flattening). Only such long receivers count: the runtime and the
    // test loader slice short paths of their own while this turn runs.
    expect(accumulatedSlices).toBeLessThanOrEqual(5);
  });
});
