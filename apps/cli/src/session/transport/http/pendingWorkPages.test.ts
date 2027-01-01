import { afterEach, expect, it, vi } from 'vitest';

import { fetchPendingManagerNotices } from './sessionManagerNoticeHttp';
import { fetchSessionUsageLimitWaits } from './sessionUsageLimitWaitsHttp';

const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/client/credentialAxios', () => ({ default: { get } }));

afterEach(() => get.mockReset());

const read = { token: 'token', signal: new AbortController().signal };

it('takes up waits and notices to which a newer Home adds fields', async () => {
  const wait = { status: 'armed', dueAtMs: 5, sessionId: 'session-1', intentRevision: 2 };
  get.mockResolvedValueOnce({ status: 200, data: { waits: [{ ...wait, later: true }], nextCursor: null, later: true } });
  await expect(fetchSessionUsageLimitWaits(read)).resolves.toEqual({ waits: [wait], nextCursor: null });

  get.mockResolvedValueOnce({ status: 200, data: { notices: [], nextCursor: null, later: true } });
  await expect(fetchPendingManagerNotices(read)).resolves.toEqual({ notices: [], nextCursor: null });

  get.mockResolvedValueOnce({ status: 200, data: { waits: [{ ...wait, status: 'refused' }], nextCursor: null } });
  await expect(fetchSessionUsageLimitWaits(read)).rejects.toThrow();
});
