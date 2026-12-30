import { afterEach, expect, it, vi } from 'vitest';

import { getJson, postJson } from './http.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const url = 'https://reports.example.test/report';
const timeoutMs = 1_000;

it.each([
  { method: 'GET', status: 200 },
  { method: 'GET', status: 503 },
  { method: 'POST', status: 200 },
  { method: 'POST', status: 503 },
])('keeps the existing deadline while reading the $method $status body', async ({ method, status }) => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { body = controller; },
  }), { status });

  vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init: RequestInit) => {
    signal = init.signal ?? undefined;
    signal?.addEventListener('abort', () => body?.error(signal?.reason), { once: true });
    return response;
  });

  const request = method === 'GET' ? getJson({ url, timeoutMs }) : postJson({ url, timeoutMs, body: {} });
  const result = request.catch((error: unknown) => error);
  try {
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(response.bodyUsed).toBe(true);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    const error = await result;
    if (status === 200) expect(error).toMatchObject({ name: 'AbortError' });
    else expect(error).toMatchObject({ message: 'Request failed (503): unknown error' });
  } finally {
    if (!signal?.aborted) body?.close();
    await result;
  }
});
