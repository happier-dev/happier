import { afterEach, describe, expect, it, vi } from 'vitest';

import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('daemonControlPostJson diagnostics', () => {
  it('wraps network errors with endpoint context', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('boom');
      }),
    );

    await expect(
      daemonControlPostJson({
        port: 47001,
        path: '/stop',
        body: {},
        timeoutMs: 5,
      }),
    ).rejects.toThrow(/port=47001.*path=\/stop/i);
  });

  it.each([undefined, 60_000])('lets a slow daemon finish once with nonce budget %s', async timeoutMs => {
    vi.useFakeTimers();
    const data = { success: true, sessionId: 'session-1', approvedNewDirectoryCreation: true };
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      // Signed enrollment and native preparation took 171.7 s in the affected journey.
      setTimeout(() => resolve(Response.json(data)), 171_700);
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = daemonControlPostJson({ port: 47002, path: '/spawn-session', timeoutMs })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(171_700);
    await expect(result).resolves.toEqual({ status: 200, data });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['/spawn-session', '/spawn-session/resolve'])('cancels the in-flight %s fetch with the caller reason', async path => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reason = new Error('test caller stopped');
    const aborted: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const current = new URL(String(input)).pathname;
      if (current !== path) {
        return Response.json({ success: false, status: 'pending', errorCode: 'SESSION_WEBHOOK_TIMEOUT' }, { status: 202 });
      }
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted.push(current);
          reject(init.signal?.reason);
        }, { once: true });
        setTimeout(() => resolve(Response.json({ success: true, status: 'success', sessionId: 'too-late' })), 1);
      });
    });

    const result = daemonControlPostJson({
      port: 47002, path: '/spawn-session', body: { spawnNonce: 'request-1' }, signal: controller.signal,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(1);
    expect(aborted).toEqual([path]);
    await expect(result).resolves.toBe(reason);
  });

  it('keeps the ordinary control deadline when the caller also supplies a signal', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      setTimeout(() => resolve(Response.json({ success: true })), 30_001);
    }));
    const result = daemonControlPostJson({ port: 47002, path: '/stop', signal: controller.signal });
    const check = expect(result).rejects.toThrow(/port=47002.*path=\/stop/i);
    await vi.advanceTimersByTimeAsync(30_001);
    await check;
    expect(controller.signal.aborted).toBe(false);
  });

  it('returns a settled 200 with placement when the daemon finishes its nonce wait', async () => {
    vi.useFakeTimers();
    const sessionCreationOutcome = { disposition: 'rejoined', organizationPlacement: { folderId: null, tagIds: [] } };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/spawn-session')) {
        return Response.json({ success: false, status: 'pending', errorCode: 'SESSION_WEBHOOK_TIMEOUT' }, { status: 202 });
      }
      const { timeoutMs } = JSON.parse(String(init?.body));
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        setTimeout(() => resolve(Response.json({
          success: true, status: 'success', sessionId: 'session-1', sessionCreationOutcome,
        })), timeoutMs);
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = daemonControlPostJson({
      port: 47002, path: '/spawn-session', body: { spawnNonce: 'request-1' }, timeoutMs: 200,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toEqual({ status: 200, data: { success: true, sessionId: 'session-1', sessionCreationOutcome } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ spawnNonce: 'request-1', timeoutMs: 200 });
  });

  it('reports the terminal daemon refusal from a pending start without polling it again', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: false, status: 'pending', errorCode: 'SESSION_WEBHOOK_TIMEOUT' }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ success: true, status: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'child exited' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(daemonControlPostJson({
      port: 47002, path: '/spawn-session', body: { spawnNonce: 'request-1' },
    })).rejects.toMatchObject({ errorCode: 'SPAWN_FAILED', errorMessage: 'child exited' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('settles accepted asynchronous spawn responses before returning to test callers', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/spawn-session')) {
        return new Response(JSON.stringify({
          success: true,
          status: 'pending',
          sessionIdStatus: 'pending',
          spawnNonce: 'spawn-nonce-1',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/spawn-session/resolve')) {
        return new Response(JSON.stringify({
          success: true,
          status: 'success',
          sessionId: 'session-1',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected test URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await daemonControlPostJson<{
      success: true;
      status?: string;
      sessionId?: string;
      spawnNonce?: string;
    }>({
      port: 47003,
      path: '/spawn-session',
      body: { directory: '/tmp/project' },
    });

    expect(response).toEqual({
      status: 200,
      data: expect.objectContaining({
        success: true,
        status: 'success',
        sessionId: 'session-1',
        spawnNonce: 'spawn-nonce-1',
      }),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
