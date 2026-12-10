import { describe, expect, it } from 'vitest';
import { dataForSeoAccountRuntime, DATAFORSEO_MANUAL_MODE } from './account.js';
import { DATAFORSEO_ORIGIN } from './provider.js';

describe('SEO-DataForSEO accountRuntime W75 perf cost contract', () => {
  it('reads and writes login + password credentials concurrently across complete, status, and materialize', async () => {
    let getInFlight = 0;
    let maxGet = 0;
    let setInFlight = 0;
    let maxSet = 0;
    const store = new Map<string, string>();
    const creds = {
      async get(key: string) {
        getInFlight += 1;
        if (getInFlight > maxGet) maxGet = getInFlight;
        await new Promise((r) => setTimeout(r, 15));
        getInFlight -= 1;
        return store.get(key) ?? null;
      },
      async set(key: string, value: string) {
        setInFlight += 1;
        if (setInFlight > maxSet) maxSet = setInFlight;
        await new Promise((r) => setTimeout(r, 15));
        setInFlight -= 1;
        store.set(key, value);
      },
    };
    const okBody = new TextEncoder().encode(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{}] }] }));
    const http = {
      request: async ({ url }: { url: string }) => ({ status: 200, finalUrl: url, headers: {}, body: okBody }),
    };
    const mode = dataForSeoAccountRuntime.authentication.modes[DATAFORSEO_MANUAL_MODE]!;
    if (mode.kind !== 'manual') throw new Error('Expected manual mode');
    const completeRes = await mode.complete(
      { fields: { apiLogin: 'user@example.com', apiPassword: 'secret' } },
      { signal: new AbortController().signal, attemptCredentials: creds, services: { http } } as never,
    );
    expect(completeRes.status).toBe('connected');
    expect(maxSet).toBe(2);

    const statusRes = await dataForSeoAccountRuntime.status(
      { signal: new AbortController().signal, credentials: creds, services: { http } } as never,
    );
    expect(statusRes.status).toBe('connected');
    expect(maxGet).toBe(2);

    maxGet = 0;
    const matRes = await dataForSeoAccountRuntime.materialize(
      { kind: 'httpHeaders', origin: DATAFORSEO_ORIGIN, headerNames: ['authorization'] },
      { signal: new AbortController().signal, credentials: creds, services: { http } } as never,
    );
    expect(matRes.kind).toBe('httpHeaders');
    expect(maxGet).toBe(2);
  });
});
