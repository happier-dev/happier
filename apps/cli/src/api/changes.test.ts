import { describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { fetchChanges, fetchChangesAccountId, hasPhysicalSessionDeletion } from './changes';
import { HttpStatusError } from './client/httpStatusError';

vi.mock('axios');

describe('physical Session deletion', () => {
  it.each([
    { title: 'physical deletion of the recorded Session', status: 200, entityId: 'old-session', hint: { v: 2, lifecycle: 'deleted' }, expected: true },
    { title: 'a different Session', status: 200, entityId: 'different-session', hint: { v: 2, lifecycle: 'deleted' }, expected: false },
    { title: 'Account-relative removal', status: 200, entityId: 'old-session', hint: { v: 1, lifecycle: 'deleted' }, expected: false },
    { title: 'withdrawn access', status: 200, entityId: 'old-session', hint: null, expected: false },
    { title: 'Home unavailable', status: 503, entityId: 'old-session', hint: { v: 2, lifecycle: 'deleted' }, expected: false },
  ])('requires Home evidence for $title', async ({ status, entityId, hint, expected }) => {
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      const target = new URL(String(url));
      if (options?.headers?.Authorization !== 'Bearer requester') return { status: 403, data: {} };
      if (target.pathname === '/v2/cursor') return { status: 200, data: { cursor: 9, changesFloor: 7 } };
      if (target.pathname !== '/v2/changes' || target.searchParams.get('after') !== '7'
        || target.searchParams.get('sessionId') !== 'old-session') return { status: 400, data: {} };
      return { status, data: { changes: [{ cursor: 8, kind: 'session', entityId, changedAt: 1, hint }], nextCursor: 9 } };
    });
    await expect(hasPhysicalSessionDeletion({ token: 'requester', sessionId: 'old-session' })).resolves.toBe(expected);
  });
});

describe('fetchChanges', () => {
  it('requests only caller-consumed domains while accepting an older unselected response', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: {
      changes: [{ cursor: 4, kind: 'feed', entityId: 'legacy-feed', changedAt: 1 }], nextCursor: 4,
    } });
    const result = await fetchChanges({ token: fetchChanges.name, after: 3, kinds: ['session', 'share'] });
    const url = new URL(String(vi.mocked(axios.get).mock.calls.at(-1)?.[0]));
    expect(url.pathname).toBe('/v2/changes');
    expect(Object.fromEntries(url.searchParams)).toEqual({ after: '3', limit: '200', kinds: 'session,share' });
    expect(result).toMatchObject({ status: 'ok', response: { changes: [{ kind: 'feed' }], nextCursor: 4 } });
  });

  it('reads Account identity from the captured Home with its credential', async () => {
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      if (url !== 'https://workflow-home.test/v1/account/profile'
        || options?.headers?.Authorization !== 'Bearer exact-home-token') {
        return { status: 401, data: { error: 'not-authenticated' } };
      }
      return { status: 200, data: { id: 'workflow-account' } };
    });
    await expect(fetchChangesAccountId({ token: 'exact-home-token',
      serverHttpBaseUrl: 'https://workflow-home.test',
    })).resolves.toBe('workflow-account');
  });

  it('reads a changes page with additive page and row fields', async () => {
    (axios.get as any).mockResolvedValue({
      status: 200,
      data: {
        changes: [{ cursor: 1, kind: 'session', entityId: 's1', changedAt: 1, hint: null, newerRowFact: true }],
        nextCursor: 1,
        newerPageFact: true,
      },
    });

    const result = await fetchChanges({ token: 't', after: 0 });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.response.nextCursor).toBe(1);
    expect(result.response).toEqual({
      nextCursor: 1, changes: [{ cursor: 1, kind: 'session', entityId: 's1', changedAt: 1, hint: null }],
    });
  });

  it.each([true, false])('accepts additive pluginDomain hints only for the matching plugin (%s)', async matches => {
    (axios.get as any).mockResolvedValue({
      status: 200,
      data: {
        changes: [{
          cursor: 1,
          kind: 'pluginDomain',
          entityId: 'pluginDomain/example.tasks/availability',
          changedAt: Date.now(),
          hint: {
            pluginDomain: 'availability',
            pluginId: matches ? 'example.tasks' : 'different.plugin',
            revision: 1,
          },
        }],
        nextCursor: 1,
      },
    });

    const result = await fetchChanges({ token: 't', after: 0 });
    if (!matches) {
      expect(result).toMatchObject({ status: 'error' });
      return;
    }
    expect(result).toMatchObject({ status: 'ok' });
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.response.changes[0]?.hint).toEqual({ pluginDomain: 'availability', pluginId: 'example.tasks' });
  });

  it.each([false, true])('parses cursor-gone (410) with additive answer %s', async (additive) => {
    (axios.get as any).mockResolvedValue({
      status: 410,
      data: { error: 'cursor-gone', currentCursor: 42, ...(additive ? { newerAnswer: true } : {}) },
    });

    const result = await fetchChanges({ token: 't', after: 999 });
    expect(result).toEqual({ status: 'cursor-gone', currentCursor: 42 });
  });

  it('returns error when /v2/changes is missing (e.g. old server 404)', async () => {
    (axios.get as any).mockResolvedValue({
      status: 404,
      data: { error: 'not-found' },
    });

    const result = await fetchChanges({ token: 't', after: 0 });
    expect(result.status).toBe('error');
  });

  it('requests and parses one exact Session access probe without changing the feed cursor', async () => {
    (axios.get as any).mockResolvedValue({
      status: 200,
      data: {
        changes: [],
        nextCursor: 37,
        sessionAccessProbe: {
          v: 1,
          sessionId: 'session-current',
          throughCursor: 37,
          status: 'available',
        },
      },
    });

    const result = await fetchChanges({
      token: 't',
      after: 0,
      sessionAccessSessionId: 'session-current',
    });

    const url = new URL(String(vi.mocked(axios.get).mock.calls.at(-1)?.[0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ after: '0', limit: '200', sessionAccessSessionId: 'session-current' });
    expect(result).toMatchObject({
      status: 'ok',
      response: {
        sessionAccessProbe: {
          sessionId: 'session-current',
          throughCursor: 37,
          status: 'available',
        },
      },
    });
  });

  it.each([401, 403] as const)('returns canonical not_authenticated error for auth status %i', async (status) => {
    // A 403 that names its reason is a refusal; without one it is a failed sign-in.
    (axios.get as any).mockResolvedValue({
      status,
      data: status === 401 ? { error: 'not-authenticated' } : '',
    });

    const result = await fetchChanges({ token: 't', after: 0 });

    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('expected error');
    expect(result.error).toBeInstanceOf(HttpStatusError);
    expect(result.error).toMatchObject({
      code: 'not_authenticated',
      response: { status },
    });
  });

  it.each([401, 403] as const)('fetchChangesAccountId throws canonical not_authenticated for profile auth status %i', async (status) => {
    const changesModule = await import('./changes') as typeof import('./changes') & {
      fetchChangesAccountId?: (opts: { token: string }) => Promise<string>;
    };
    expect(typeof changesModule.fetchChangesAccountId).toBe('function');
    if (!changesModule.fetchChangesAccountId) return;

    // A 403 that names its reason is a refusal; without one it is a failed sign-in.
    (axios.get as any).mockResolvedValue({
      status,
      data: status === 401 ? { error: 'not-authenticated' } : '',
    });

    await expect(changesModule.fetchChangesAccountId({ token: 't' })).rejects.toMatchObject({
      code: 'not_authenticated',
      response: { status },
    });
  });
});
