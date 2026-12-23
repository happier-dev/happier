import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { persistExplicitSessionStopUsageLimitRecoveryCancellation } from './explicitStop';

afterEach(() => vi.restoreAllMocks());

it('waits for the Stop requester authorization before reading the encryption mode', async () => {
  // Home HTTP is the boundary; the Session is already gone from the Home.
  const http = vi.spyOn(axios, 'get').mockImplementation(async url => String(url).includes('/encryption/currentness')
    ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }
    : { status: 404, data: { error: 'Session not found' } });
  const stage = vi.fn(async () => {});
  const stop = (headers: Record<string, string> | null) => persistExplicitSessionStopUsageLimitRecoveryCancellation({
    credentials: { token: 'token', encryption: null },
    sessionId: 'session-1',
    mutationCustody: { stage },
    resolveAuthorizationHeaders: async () => headers,
  });

  await stop({ Authorization: 'Bearer stop-requester' });
  const currentness = http.mock.calls.find(([url]) => String(url).includes('/encryption/currentness'));
  expect(currentness?.[1]?.headers).toMatchObject({ Authorization: 'Bearer stop-requester' });
  await expect(stop(null)).rejects.toThrow('Stop Account currentness authorization unavailable');
});
