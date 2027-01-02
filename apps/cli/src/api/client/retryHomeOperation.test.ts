import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { parseAccountEncryptionCurrentnessResponse } from '@/api/client/accountEncryptionCurrentness';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { exchangeAfterHomeReconnect, readAfterHomeReconnect, retryHomeOperation, type HomeReadConnection } from './retryHomeOperation';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function homeConnection({ replayCurrent = true } = {}) {
  type State = ReturnType<HomeReadConnection['read']>;
  let state: State = { phase: 'online', lastConnectedAt: 1 };
  const listeners = new Set<(state: State) => void>();
  const connection: HomeReadConnection = {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (replayCurrent) listener(state);
      return () => listeners.delete(listener);
    },
  };
  return {
    connection,
    change(next: State) {
      state = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe('startup Home read recovery', () => {
  const backoffMs = DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs;
  const reset = Object.assign(new Error('HTTP connection reset'), { code: 'ECONNRESET' });

  it('retries a reset after the existing backoff when the socket stays online', async () => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const read = vi.fn().mockRejectedValueOnce(reset).mockResolvedValue('ready');
    const result = readAfterHomeReconnect(home.connection, controller.signal, read);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(backoffMs - 1);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toBe('ready');
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });

  it('backs off persistent HTTP resets, waits through an offline transition, and stops on cancellation', async () => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const read = vi.fn().mockRejectedValue(reset);
    const result = readAfterHomeReconnect(home.connection, controller.signal, read);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(3);
      home.change({ phase: 'offline' });
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(3);
      home.change({ phase: 'online', lastConnectedAt: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(4);
      controller.abort();
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(4);
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });
});

describe.each([
  { name: 'startup read', exchange: readAfterHomeReconnect },
  { name: 'exact exchange', exchange: exchangeAfterHomeReconnect },
])('$name during HTTP interruption', ({ exchange }) => {
  function currentnessError(data: unknown, status: number): unknown {
    try {
      parseAccountEncryptionCurrentnessResponse({ status, data });
    } catch (error) {
      return error;
    }
    throw new Error('Expected the Home response to fail currentness');
  }

  it('repeats when Home reconnects before the interrupted response is read', async () => {
    const home = homeConnection({ replayCurrent: false });
    const firstResponse = Promise.withResolvers<string>();
    const controller = new AbortController();
    const request = vi.fn().mockReturnValueOnce(firstResponse.promise).mockResolvedValue('recorded');
    const result = exchange(home.connection, controller.signal, request);
    void result.catch(() => {});
    try {
      home.change({ phase: 'offline' });
      home.change({ phase: 'online', lastConnectedAt: 2 });
      firstResponse.reject(createHttpStatusError(503, 'Home unavailable'));

      await new Promise<void>(resolve => setImmediate(resolve));
      expect(request).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toBe('recorded');
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });

  it.each([
    { name: 'saved Home reported that it was restarting', error: new SavedHttpHomeUnavailableError({
      status: 'retry_later', reason: 'server_restarting',
    }) },
    { name: 'named Home restart', error: createHttpStatusError(503, 'Home unavailable', undefined, 'server_restarting') },
    { name: 'Account currentness during a proxy restart', error: currentnessError('Home restarting', 503) },
    { name: 'retryable requester Home failure', error: new PluginError({
      code: 'project_requester_home_unavailable', message: 'Requester Home unavailable', retryable: true,
    }) },
    { name: 'connection reset', error: Object.assign(new Error('HTTP connection reset'), { code: 'ECONNRESET' }) },
    { name: 'timeout', error: Object.assign(new Error('HTTP request timed out'), { code: 'ETIMEDOUT' }) },
    ...[502, 503, 504].map(status => ({ name: `proxy HTTP ${status}`, error: createHttpStatusError(status, 'Home unavailable') })),
  ])('repeats after $name with the managed connection still online', async ({ error }) => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('recorded');
    const result = exchange(home.connection, controller.signal, request);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs);
      expect(request).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toBe('recorded');
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });

  it.each([
    { name: 'named Account currentness refusal', error: currentnessError({ error: 'transaction_unavailable' }, 503) },
    { name: 'invalid Account currentness', error: currentnessError({}, 200) },
    { name: 'unrelated retryable error', error: new PluginError({
      code: 'item_unavailable', message: 'Item unavailable', retryable: true,
    }) },
    { name: 'plain HTTP 500', error: createHttpStatusError(500, 'Internal error') },
    { name: 'HTTP 503 with a carried refusal', error: createHttpStatusError(503, 'Home refused', 'transaction_unavailable') },
    { name: 'HTTP 503 with a JSON refusal', error: new AxiosError('Home refused', 'ERR_BAD_RESPONSE', undefined, undefined, {
      status: 503, statusText: 'Service Unavailable', data: { error: 'transaction_unavailable' },
      headers: {}, config: { headers: new AxiosHeaders() },
    }) },
  ])('propagates $name immediately', async ({ error }) => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('should not run');
    const rejection = vi.fn();
    const result = exchange(home.connection, controller.signal, request).catch(rejection);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(rejection).toHaveBeenCalledWith(error);
      expect(request).toHaveBeenCalledOnce();
    } finally {
      controller.abort();
      await result;
    }
  });
});

it.each([['server_restarting', 2], ['database_connection_unavailable', 2], ['artifact_content_unavailable', 1]] as const)(
  'reads an Artifact again after HTTP 503 %s only when that passes', async (refusal, calls) => {
    const home = homeConnection();
    const controller = new AbortController();
    const request = vi.spyOn(axios, 'get').mockImplementationOnce(async () => {
      home.change({ phase: 'offline' });
      return { status: 503, data: { error: refusal, statusCode: 503 }, headers: {} };
    }).mockResolvedValue({ status: 404, data: { error: 'Artifact not found' }, headers: {} });
    const store = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const settled = vi.fn();
    const result = readAfterHomeReconnect(home.connection, controller.signal,
      () => store.read('artifact', { includeSharedAudience: false })).catch((error: unknown) => error).finally(settled);
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toHaveBeenCalledTimes(calls === 1 ? 1 : 0);
      home.change({ phase: 'online', lastConnectedAt: 2 });
      await result;
      expect(request).toHaveBeenCalledTimes(calls);
    } finally { controller.abort(); }
  });

describe('post-claim Home recovery', () => {
  it('redelivers repeatable work until success within a cancellable operation without a separate deadline', async () => {
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(createHttpStatusError(503, 'Home unavailable')).mockResolvedValue('recorded');
    await expect(retryHomeOperation({ signal: controller.signal, pollIntervalMs: 0 }, request)).resolves.toBe('recorded');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 409])('does not replay an authoritative refusal (HTTP %s)', async status => {
    const refusal = createHttpStatusError(status, 'Home refused enrollment');
    // Substitute only the Home request boundary; the retry policy is real.
    const request = vi.fn(async () => { throw refusal; });
    await expect(retryHomeOperation({ deadlineMs: Date.now() + 60_000, pollIntervalMs: 1000 }, request))
      .rejects.toBe(refusal);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses the remaining lifetime and preserves the last Home failure when it expires', async () => {
    // Vitest's global fake timers do not advance node:timers/promises. Keep
    // that real boundary and control only the clock observed by the owner.
    let nowMs = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const unavailable = createHttpStatusError(503, 'Home unavailable');
    const request = vi.fn(async () => { nowMs += 2; throw unavailable; });
    await expect(retryHomeOperation({ deadlineMs: 3, pollIntervalMs: 1000 }, request))
      .rejects.toBe(unavailable);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('cancels recovery without dispatching another Home request', async () => {
    const controller = new AbortController();
    const request = vi.fn(async () => {
      controller.abort();
      throw createHttpStatusError(503, 'Home unavailable');
    });
    await expect(retryHomeOperation({ deadlineMs: Date.now() + 60_000,
      pollIntervalMs: 1000, signal: controller.signal }, request)).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('saved plain-http Home identity through an ordinary proxy', () => {
  it.each([502, 503, 504])('waits after its identity request receives %s', async status => {
    const { createServer } = await import('node:http');
    const { createLoopbackHomeIdentityProbe } = await import('@/api/connection/createLoopbackReadinessProbe');
    const { connection, change } = homeConnection();
    let away = true;
    const server = createServer((_request, response) => {
      response.writeHead(away ? status : 200, { 'content-type': away ? 'text/html' : 'application/json' });
      response.end(away ? '<h1>Bad gateway</h1>' : JSON.stringify({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } },
      }));
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test Home address');
      const probe = createLoopbackHomeIdentityProbe({
        serverUrl: `http://127.0.0.1:${address.port}`, savedServerIdentityIds: ['srv_home'],
      });
      change({ phase: 'offline' });
      const result = exchangeAfterHomeReconnect(connection, new AbortController().signal, async () => {
        const readiness = await probe();
        if (readiness.status === 'ready') return readiness;
        expect(readiness).toMatchObject({ status: 'retry_later' });
        expect(readiness).not.toHaveProperty('reason');
        away = false;
        setImmediate(() => change({ phase: 'online', lastConnectedAt: 2 }));
        throw new SavedHttpHomeUnavailableError(readiness);
      });
      await expect(result).resolves.toEqual({ status: 'ready' });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('surfaces a non-retryable Home identity refusal', async () => {
    const { createServer } = await import('node:http');
    const { createLoopbackHomeIdentityProbe } = await import('@/api/connection/createLoopbackReadinessProbe');
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_other_home' } },
      }));
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test Home address');
      const probe = createLoopbackHomeIdentityProbe({
        serverUrl: `http://127.0.0.1:${address.port}`, expectedServerIdentityId: 'srv_home',
      });
      const readiness = await probe();
      if (readiness.status === 'ready') throw new Error('Expected the Home identity probe to refuse the other Home');
      const refused = new SavedHttpHomeUnavailableError(readiness);
      expect(refused.readiness).toMatchObject({ status: 'auth_failed', reasonCode: 'home_identity_mismatch' });
      const { connection } = homeConnection();
      const request = vi.fn(async () => { throw refused; });
      await expect(exchangeAfterHomeReconnect(connection, new AbortController().signal, request)).rejects.toBe(refused);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
