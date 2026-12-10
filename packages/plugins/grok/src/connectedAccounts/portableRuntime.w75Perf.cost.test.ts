import { describe, expect, it } from 'vitest';
import { createXaiPortableConnectedAccountRuntime } from './portableRuntime.js';

describe('Grok xAI portableRuntime W75 perf cost contract', () => {
  it('stages all 4 credential keys concurrently in writeXaiCredential', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const written = new Map<string, string | null>();
    const bump = async (key: string, value: string | null) => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      written.set(key, value);
    };
    const runtime = createXaiPortableConnectedAccountRuntime();
    const res = await runtime.authentication.modes['api-key']!.complete(
      { fields: { apiKey: 'xai-test-key' } },
      {
        invokedAtMs: Date.now(),
        signal: new AbortController().signal,
        attempt: { kind: 'connect' },
        attemptCredentials: {
          get: async () => null,
          set: (k: string, v: string) => bump(k, v),
          delete: (k: string) => bump(k, null),
        },
        configuration: { target: { modeId: 'api-key' }, values: {}, getSecret: async () => null },
        services: { http: { request: async () => ({ status: 200, finalUrl: '', headers: {}, body: new Uint8Array() }) } },
      } as never,
    );
    expect(res.status).toBe('connected');
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(written.get('apiKey')).toBe('xai-test-key');
  });
});
