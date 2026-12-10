import { describe, expect, it } from 'vitest';
import { bitbucketPortableAuthentication } from './connectedAccountRuntime.js';

describe('SCM-Bitbucket connectedAccountRuntime W75 perf cost contract', () => {
  it('reads and writes identity + token credentials concurrently', async () => {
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
    const userBody = new TextEncoder().encode(JSON.stringify({
      uuid: '{11111111-2222-4333-8444-555555555555}',
      nickname: 'octo',
    }));
    const http = {
      request: async ({ url }: { url: string }) => ({ status: 200, finalUrl: url, headers: {}, body: userBody }),
    };

    const res = await bitbucketPortableAuthentication.authentication.modes.manual.complete(
      { fields: { identity: 'octo@example.com', token: 'bb-token' } },
      {
        signal: new AbortController().signal,
        attempt: { kind: 'connect' },
        attemptCredentials: creds,
        services: { http },
      } as never,
    );
    expect(res.status).toBe('connected');
    expect(maxSet).toBe(2);

    const mat = await bitbucketPortableAuthentication.materialize(
      { kind: 'httpHeaders', origin: 'https://api.bitbucket.org', headerNames: ['authorization'] },
      { signal: new AbortController().signal, credentials: creds, services: { http } } as never,
    );
    expect(mat.kind).toBe('httpHeaders');
    expect(maxGet).toBe(2);
  });
});
