import { afterEach, describe, expect, it, vi } from 'vitest';

import axios from 'axios';

import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';

describe('sessionControl.sessionsHttp in-flight session detail coalescing', () => {
  const envKeys = ['HAPPIER_SERVER_URL'] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('preserves the Home retry interval when the Session detail read is rate limited', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    const { fetchSessionById } = await import('./sessionsHttp');
    const { classifyServerEndpointError } = await import('@/api/client/classifyServerEndpointError');
    vi.spyOn(axios, 'get').mockResolvedValue({
      status: 429,
      data: { error: 'rate-limited' },
      headers: { 'retry-after': '5' },
    });

    try {
      await fetchSessionById({ token: 'token-1', sessionId: 'sess-1', reason: 'waitForMetadataUpdate' });
      throw new Error('Expected the Home to refuse the read');
    } catch (error) {
      expect(classifyServerEndpointError(error)).toMatchObject({ kind: 'rate_limited', retryAfterMs: 5000 });
    }
  });

  it('shares concurrent fetchSessionById requests for the same token and session', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    const { fetchSessionById } = await import('./sessionsHttp');

    let resolveResponse: ((value: unknown) => void) | undefined;
    const responsePromise = new Promise((resolve) => {
      resolveResponse = resolve;
    });
    const getSpy = vi.spyOn(axios, 'get').mockReturnValue(responsePromise as any);

    const first = fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' });
    const second = fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' });

    await vi.waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));

    resolveResponse?.({
      status: 200,
      data: { session: createSessionRecordFixture({ id: 'sess-1', metadataVersion: 0, agentStateVersion: 0 }) },
    });

    await expect(first).resolves.toMatchObject({ id: 'sess-1' });
    await expect(second).resolves.toMatchObject({ id: 'sess-1' });

    getSpy.mockResolvedValueOnce({
      status: 200,
      data: { session: createSessionRecordFixture({ id: 'sess-1', metadataVersion: 0, agentStateVersion: 0 }) },
    } as any);

    await expect(fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' })).resolves.toMatchObject({ id: 'sess-1' });
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('starts a new detail request for recovery even if a pre-gap read is in flight', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    const { fetchSessionSnapshotUpdateFromServer } = await import('@/api/session/snapshotSync');
    const { createDeferred } = await import('@/testkit/async/deferred');
    const old = createDeferred<Awaited<ReturnType<typeof axios.get>>>();
    const row = createSessionRecordFixture({ id: 'sess-1', encryptionMode: 'plain', metadata: '{}', seq: 11 });
    const get = vi.spyOn(axios, 'get').mockReturnValueOnce(old.promise).mockResolvedValueOnce({
      status: 200, data: { session: { ...row, seq: 13, latestTurnStatus: 'cancelled' } },
    });
    const request = { reason: 'reconnect', token: 'token-1', sessionId: 'sess-1',
      mode: 'plain', ctx: null, accountEncryptionCurrentness: null,
      currentMetadataVersion: -1, currentAgentStateVersion: -1 } as const;
    const oldRead = fetchSessionSnapshotUpdateFromServer(request);
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const observeTranscriptSeq = vi.fn();
    const reconnect = fetchSessionSnapshotUpdateFromServer({ ...request, observeTranscriptSeq });
    try {
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    } finally {
      old.resolve({ status: 200, data: { session: row } } as Awaited<ReturnType<typeof axios.get>>);
    }
    await oldRead;
    await expect(reconnect).resolves.toMatchObject({ latestTurnStatus: 'cancelled' });
    expect(observeTranscriptSeq).toHaveBeenCalledExactlyOnceWith(13);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('lets a cancelled observer leave a shared GET without cancelling the other observer', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    const { fetchSessionById } = await import('./sessionsHttp');
    const { createDeferred } = await import('@/testkit/async/deferred');
    const response = createDeferred<Awaited<ReturnType<typeof axios.get>>>();
    const get = vi.spyOn(axios, 'get').mockReturnValue(response.promise);
    const controller = new AbortController();
    const request = { reason: 'session-query', token: 'token-1', sessionId: 'sess-1' } as const;

    const first = fetchSessionById({ ...request, signal: controller.signal });
    const firstResult = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const second = fetchSessionById(request);
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(get.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    controller.abort();
    await firstResult;
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    response.resolve({
      status: 200,
      data: { session: createSessionRecordFixture({ id: 'sess-1' }) },
    } as Awaited<ReturnType<typeof axios.get>>);
    await expect(second).resolves.toMatchObject({ id: 'sess-1' });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh GET when the last observer cancels and immediately retries', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';
    const { fetchSessionById } = await import('./sessionsHttp');
    const { createDeferred } = await import('@/testkit/async/deferred');
    const abandoned = createDeferred<Awaited<ReturnType<typeof axios.get>>>();
    const request = { reason: 'session-query', token: 'token-1', sessionId: 'sess-1' } as const;
    const get = vi.spyOn(axios, 'get').mockReturnValueOnce(abandoned.promise).mockResolvedValueOnce({
      status: 200, data: { session: createSessionRecordFixture({ id: request.sessionId, metadataVersion: 2 }) },
    });
    const controller = new AbortController();
    const cancelled = expect(fetchSessionById({ ...request, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    controller.abort('superseded');
    const retry = fetchSessionById(request);
    await cancelled;
    // The old HTTP request may finish after the retry has already started.
    abandoned.resolve({ status: 404, data: {} } as Awaited<ReturnType<typeof axios.get>>);
    await expect(retry).resolves.toMatchObject({ id: request.sessionId, metadataVersion: 2 });
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('never shares a runtime snapshot read with a concurrent full read of the same Session', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    const { fetchSessionById } = await import('./sessionsHttp');
    const response = { status: 200, data: { session: createSessionRecordFixture({ id: 'sess-1', metadataVersion: 0, agentStateVersion: 0 }) } };
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue(response as any);

    await Promise.all([
      fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' }),
      fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1', projection: 'runtime-snapshot' }),
    ]);

    expect(getSpy.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('projection'))).toEqual([null, 'runtime-snapshot']);
  });

  it('shares requests only when concurrent hosted Sessions have the same HTTP timeout policy', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    const [{ fetchSessionById }, { runInHostedSessionScope }] = await Promise.all([
      import('./sessionsHttp'),
      import('@/agent/runtime/lifecycle/hostedSessionScope'),
    ]);
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    const responsePromise = responseGate.then(() => ({
      status: 200,
      data: { session: createSessionRecordFixture({ id: 'sess-1', metadataVersion: 0, agentStateVersion: 0 }) },
    }));
    // Axios is the network boundary; retain the real request policy and coalescing path.
    const getSpy = vi.spyOn(axios, 'get').mockReturnValue(responsePromise as ReturnType<typeof axios.get>);
    const fetchWithTimeout = (timeout: string) => runInHostedSessionScope({
      environment: { NODE_ENV: 'test', HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS: timeout },
    }, () => fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' }));

    const requests = [fetchWithTimeout('1100'), fetchWithTimeout('2200'), fetchWithTimeout('1100')];
    try {
      await vi.waitFor(() => expect(getSpy.mock.calls.map(([, options]) => options?.timeout)).toEqual([1100, 2200]));
    } finally {
      releaseResponse();
    }
    await expect(Promise.all(requests)).resolves.toEqual([
      expect.objectContaining({ id: 'sess-1' }),
      expect.objectContaining({ id: 'sess-1' }),
      expect.objectContaining({ id: 'sess-1' }),
    ]);
  });

  it('keeps requester binding separate from legacy reads while newly named queries share the legacy request', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://server.example.test';

    vi.resetModules();
    const { fetchSessionById } = await import('./sessionsHttp');

    let releaseResponse: (() => void) | undefined;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const responsePromise = responseGate.then(() => ({
      status: 200,
      data: { session: createSessionRecordFixture({ id: 'sess-1', metadataVersion: 0, agentStateVersion: 0 }) },
    }));
    const getSpy = vi.spyOn(axios, 'get').mockReturnValue(responsePromise);

    const requester = fetchSessionById({ reason: 'requester-binding', token: 'token-1', sessionId: 'sess-1' });
    const legacy = fetchSessionById({ reason: 'legacy-compat-proof', token: 'token-1', sessionId: 'sess-1' });
    const query = fetchSessionById({ reason: 'session-query', token: 'token-1', sessionId: 'sess-1' });

    try {
      await vi.waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));
      expect(getSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        headers: expect.objectContaining({ 'X-Happier-Request-Purpose': 'session-detail:requester-binding' }),
      }));
      expect(getSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        headers: expect.objectContaining({ 'X-Happier-Request-Purpose': 'session-detail:legacy-compat-proof' }),
      }));
    } finally {
      releaseResponse?.();
    }

    await expect(Promise.all([requester, legacy, query])).resolves.toEqual([
      expect.objectContaining({ id: 'sess-1' }),
      expect.objectContaining({ id: 'sess-1' }),
      expect.objectContaining({ id: 'sess-1' }),
    ]);
  });
});
