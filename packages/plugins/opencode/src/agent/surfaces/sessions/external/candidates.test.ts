import { afterEach, describe, expect, it, vi } from 'vitest';

const openCodeClientMock = vi.hoisted(() => ({
  sessionList: vi.fn(),
  sessionStatusList: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock('./client.js', () => ({
  createOpenCodeExternalSessionClient: vi.fn(async () => openCodeClientMock),
}));

import {
  listOpenCodeSessionCandidates,
  parseOpenCodeSessionCandidate,
} from './candidates.js';

afterEach(() => {
  vi.restoreAllMocks();
  openCodeClientMock.sessionList.mockReset();
  openCodeClientMock.sessionStatusList.mockReset();
  openCodeClientMock.dispose.mockReset();
});
describe('listOpenCodeSessionCandidates', () => {
  it('reads the official OpenCode nested session update timestamp', () => {
    expect(parseOpenCodeSessionCandidate({
      id: 'oc-session-time',
      title: 'Timestamp fixture',
      time: {
        created: 1_700_000_000_000,
        updated: 1_700_000_123_456,
      },
    })).toMatchObject({
      remoteSessionId: 'oc-session-time',
      updatedAtMs: 1_700_000_123_456,
    });
  });

  it('rejects an id-only OpenCode row instead of assigning a clock-derived activity timestamp', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-15T00:00:00.000Z'));

    expect(parseOpenCodeSessionCandidate({
      id: 'oc-id-only',
      title: 'No stable update time',
    })).toBeNull();
    expect(now).not.toHaveBeenCalled();
  });

  it('reaches candidate 51 through a stable source continuation and preserves repeated ordering', async () => {
    const sessions = Array.from({ length: 51 }, (_, index) => ({
      id: `oc-session-${String(index + 1).padStart(3, '0')}`,
      title: `OpenCode session ${index + 1}`,
      time: { updated: 10_000 - index },
    }));
    openCodeClientMock.sessionList.mockImplementation(async (options: Readonly<{
      limit: number;
      cursor?: Readonly<{ kind: 'updatedAtMs'; updatedAtMs: number }>;
    }>) => {
      const anchor = options.cursor?.updatedAtMs;
      const visible = anchor === undefined
        ? sessions
        : sessions.filter((session) => session.time.updated < anchor);
      return { items: visible.slice(0, options.limit), nextCursor: null };
    });
    openCodeClientMock.dispose.mockResolvedValue(undefined);
    const request = {
      source: { kind: 'opencodeServer' as const, baseUrl: 'http://127.0.0.1:49196/' },
      dialect: 'v1' as const,
      limit: 50,
    };

    const first = await listOpenCodeSessionCandidates(request);
    const repeated = await listOpenCodeSessionCandidates(request);
    expect(first.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(
      sessions.slice(0, 50).map((session) => session.id),
    );
    expect(repeated.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(
      first.candidates.map((candidate) => candidate.remoteSessionId),
    );
    expect(first.nextCursor).toEqual(expect.any(String));
    if (!first.nextCursor) throw new Error('expected candidate continuation');

    const second = await listOpenCodeSessionCandidates({ ...request, cursor: first.nextCursor });
    expect(second).toMatchObject({
      candidates: [expect.objectContaining({ remoteSessionId: 'oc-session-051' })],
      nextCursor: null,
    });
    expect(openCodeClientMock.sessionList).toHaveBeenCalledWith(expect.objectContaining({
      cursor: { kind: 'updatedAtMs', updatedAtMs: 9_952 },
    }));
  });

  it('keeps an equal-timestamp candidate behind the page boundary reachable', async () => {
    const sessions = Array.from({ length: 51 }, (_, index) => ({
      id: `same-time-session-${String(index + 1).padStart(3, '0')}`,
      title: `Same-time session ${index + 1}`,
      time: { updated: 10_000 },
    }));
    openCodeClientMock.sessionList.mockImplementation(async (options: Readonly<{
      limit: number;
      cursor?: Readonly<{ kind: 'updatedAtMs'; updatedAtMs: number }>;
    }>) => {
      const anchor = options.cursor?.updatedAtMs;
      const visible = anchor === undefined
        ? sessions
        : sessions.filter((session) => session.time.updated < anchor);
      return { items: visible.slice(0, options.limit), nextCursor: null };
    });
    openCodeClientMock.dispose.mockResolvedValue(undefined);
    const request = {
      source: { kind: 'opencodeServer' as const, baseUrl: 'http://127.0.0.1:49196/' },
      dialect: 'v1' as const,
      limit: 50,
    };

    const first = await listOpenCodeSessionCandidates(request);
    if (!first.nextCursor) throw new Error('expected equal-timestamp continuation');
    const second = await listOpenCodeSessionCandidates({ ...request, cursor: first.nextCursor });

    expect(second).toMatchObject({
      candidates: [expect.objectContaining({ remoteSessionId: 'same-time-session-051' })],
      nextCursor: null,
    });
    expect(openCodeClientMock.sessionList).toHaveBeenCalledWith(expect.objectContaining({
      cursor: { kind: 'updatedAtMs', updatedAtMs: 10_001 },
      limit: 101,
    }));
  });

  it('serves one bounded full-search chunk per call and resumes without duplicates or skips', async () => {
    const sessions = [
      { id: 'noise-session-a', title: 'A title without the query', time: { updated: 5 } },
      { id: 'needle-session-1', title: 'A title without the query', time: { updated: 4 } },
      { id: 'noise-session-b', title: 'A title without the query', time: { updated: 3 } },
      { id: 'needle-session-2', title: 'A title without the query', time: { updated: 2 } },
      { id: 'noise-session-c', title: 'A title without the query', time: { updated: 1 } },
    ];
    openCodeClientMock.sessionList.mockImplementation(async (options: Readonly<{
      limit: number;
      search?: string;
      cursor?: Readonly<{ kind: 'updatedAtMs'; updatedAtMs: number }>;
    }>) => {
      if (options.search) return { items: [], nextCursor: null };
      const anchor = options.cursor?.updatedAtMs;
      const visible = anchor === undefined
        ? sessions
        : sessions.filter((session) => session.time.updated < anchor);
      return { items: visible.slice(0, options.limit), nextCursor: null };
    });
    openCodeClientMock.dispose.mockResolvedValue(undefined);
    const request = {
      source: { kind: 'opencodeServer' as const, baseUrl: 'http://127.0.0.1:49196/' },
      dialect: 'v1' as const,
      limit: 2,
      searchTerm: 'needle-session',
      searchMode: 'full' as const,
    };

    // The matches trail non-matching rows, so a draining first call would have
    // fetched later source chunks to fill its page; it must read exactly one.
    const first = await listOpenCodeSessionCandidates(request);
    expect(openCodeClientMock.sessionList).toHaveBeenCalledTimes(1);
    expect(first.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['needle-session-1']);
    expect(first.searchIncomplete).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    if (!first.nextCursor) throw new Error('expected candidate continuation');

    const second = await listOpenCodeSessionCandidates({ ...request, cursor: first.nextCursor });
    expect(openCodeClientMock.sessionList).toHaveBeenCalledTimes(2);
    expect(second.candidates.map((candidate) => candidate.remoteSessionId)).toEqual(['needle-session-2']);
    expect(second.searchIncomplete).toBe(true);
    if (!second.nextCursor) throw new Error('expected terminal continuation');

    const third = await listOpenCodeSessionCandidates({ ...request, cursor: second.nextCursor });
    expect(openCodeClientMock.sessionList).toHaveBeenCalledTimes(3);
    expect(third.candidates).toEqual([]);
    expect(third.nextCursor).toBeNull();
    expect(third.searchIncomplete).toBeUndefined();
    // Full search scans session ids client-side; the server title search stays unused.
    for (const call of openCodeClientMock.sessionList.mock.calls) {
      expect(call[0]).not.toHaveProperty('search');
    }
  });

  it('replaces the private V1 candidate carrier with the bounded OpenCode runtime descriptor model', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-24T00:00:00.000Z'));
    openCodeClientMock.sessionList.mockResolvedValueOnce({
      items: [
        {
          id: 'oc-session-1',
          title: 'OpenCode session',
          updatedAtMs: 123,
        },
      ],
      nextCursor: null,
    });
    openCodeClientMock.sessionStatusList.mockResolvedValueOnce({});
    openCodeClientMock.dispose.mockResolvedValueOnce(undefined);

    const result = await listOpenCodeSessionCandidates({
      source: {
        kind: 'opencodeServer',
        baseUrl: 'http://127.0.0.1:49196/',
      },
      dialect: 'v1' as const,
      limit: 10,
    });

    expect(result.candidates).toEqual([
      {
        remoteSessionId: 'oc-session-1',
        title: 'OpenCode session',
        updatedAtMs: 123,
        runtimeDescriptor: {
          v: 1,
          agentId: 'opencode',
          agent: {
            backendMode: 'server',
            providerSessionId: 'oc-session-1',
            serverBaseUrl: 'http://127.0.0.1:49196/',
            serverBaseUrlExplicit: true,
            agentExtra: {
              owner: 'opencode',
              schemaId: 'opencode.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: {
                backendMode: 'server',
                providerSessionId: 'oc-session-1',
                serverBaseUrl: 'http://127.0.0.1:49196/',
                serverBaseUrlExplicit: true,
              },
            },
          },
        },
      },
    ]);
  });
});

/**
 * Bytes OpenCode minted. A candidate's `remoteSessionId` becomes the link the
 * host resumes with, so the parser decides presence and nothing else.
 */
const PROVIDER_MINTED_SESSION_ID = '  provider\nses/AB+cd==  ';

describe('parseOpenCodeSessionCandidate provider identity', () => {
  it('keeps the candidate remote session id byte-exact', () => {
    expect(parseOpenCodeSessionCandidate({
      id: PROVIDER_MINTED_SESSION_ID,
      title: 'Exact identity',
      updatedAtMs: 1_000,
    })).toEqual({
      remoteSessionId: PROVIDER_MINTED_SESSION_ID,
      title: 'Exact identity',
      updatedAtMs: 1_000,
    });
  });

  it('rejects a whitespace-only candidate id instead of admitting a blank identity', () => {
    expect(parseOpenCodeSessionCandidate({
      id: '  \n ',
      updatedAtMs: 1_000,
    })).toBeNull();
  });
});
