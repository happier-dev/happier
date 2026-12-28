import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenAiCompatibleLlm } from './adapters.js';
import type { LlmUsage } from './usage.js';

describe('W72 Pass #11 — voice-realtime-bridge SSE parser cost contract', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses 200 streamed SSE frames (LF, CRLF, multi-line data, comments, tool calls, DONE) with 0 RegExp.exec and 0 String.split calls', async () => {
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    let expectedText = '';
    for (let i = 0; i < 190; i += 1) {
      const token = `tok${i} `;
      expectedText += token;
      const sep = i % 2 === 0 ? '\n\n' : '\r\n\r\n';
      const payload = JSON.stringify({ choices: [{ delta: { content: token } }] });
      chunks.push(encoder.encode(`: keepalive\n${i % 5 === 0 ? 'event: delta\r\n' : ''}data: ${payload}${sep}`));
    }
    // Multi-line data event + tool call delta + usage + [DONE]
    chunks.push(encoder.encode('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"ping","arguments":"{\\"a\\":"}}]}}]}\r\n\r\n'));
    chunks.push(encoder.encode('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}\n\n'));
    chunks.push(encoder.encode('data: {"usage":{"prompt_tokens":10,\ndata: "completion_tokens":5,"prompt_tokens_details":{"cached_tokens":2}}}\n\n'));
    chunks.push(encoder.encode('data: [DONE]\n\n'));

    const combined = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }
    const sliceSize = Math.ceil(combined.byteLength / 10);
    let pos = 0;
    let pulled = 0;
    let execSpy: ReturnType<typeof vi.spyOn> | null = null;
    let splitSpy: ReturnType<typeof vi.spyOn> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 2 && execSpy === null) {
          // Attach after sse() has constructed its TextDecoder so we measure steady-state SSE framing only.
          execSpy = vi.spyOn(RegExp.prototype, 'exec');
          splitSpy = vi.spyOn(String.prototype, 'split');
        }
        if (pos >= combined.byteLength) {
          controller.close();
          return;
        }
        const end = Math.min(combined.byteLength, pos + sliceSize);
        controller.enqueue(combined.subarray(pos, end));
        pos = end;
      },
    });
    const response = new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);

    const llm = createOpenAiCompatibleLlm({ url: 'https://example.test/v1/chat/completions', model: 'test-model' });
    let text = '';
    let usage: LlmUsage | null = null;
    let calls: unknown[] = [];
    let sawFirstToolDelta = false;
    for await (const event of llm([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) {
      if ('text' in event) text += event.text;
      if ('usage' in event) usage = event.usage;
      if ('calls' in event) calls = event.calls;
      if ('firstToolDelta' in event) sawFirstToolDelta = true;
    }

    const execCalls = execSpy?.mock.calls.length ?? -1;
    const splitCalls = splitSpy?.mock.calls.length ?? -1;
    execSpy?.mockRestore();
    splitSpy?.mockRestore();

    expect(text).toBe(expectedText);
    expect(sawFirstToolDelta).toBe(true);
    expect(usage).toEqual({ input: 10, output: 5, cached: 2 });
    expect(calls).toHaveLength(1);
    expect(execCalls).toBe(0);
    expect(splitCalls).toBe(0);
  });
});
