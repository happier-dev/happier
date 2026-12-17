import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StartedDaemon } from '../daemon/daemon';
import { spawnSessionFromDaemon } from './spawnSessionFromDaemon';

describe('spawnSessionFromDaemon', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('forwards additional spawn-session request fields to the daemon', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      JSON.stringify({ success: true, sessionId: 'session-123' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const daemon = {
      state: {
        httpPort: 4231,
        controlToken: 'daemon-token',
      },
    } as StartedDaemon;

    const params: Parameters<typeof spawnSessionFromDaemon>[0] & Readonly<{
      request: Readonly<{
        sessionId: string;
        terminal: Readonly<{ mode: 'plain' }>;
        environmentVariables: Readonly<{ FOO: string }>;
      }>;
    }> = {
      daemon,
      directory: '/tmp/workspace',
      agent: 'codex',
      request: {
        sessionId: 'explicit-session',
        terminal: { mode: 'plain' },
        environmentVariables: { FOO: 'bar' },
      },
    };

    await expect(spawnSessionFromDaemon(params)).resolves.toBe('session-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error('missing fetch call');
    const [url, init] = call;
    expect(url).toBe('http://127.0.0.1:4231/spawn-session');
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-happier-daemon-token': 'daemon-token',
      },
    });
    const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(parsedBody).toMatchObject({
      sessionId: 'explicit-session',
      terminal: { mode: 'plain' },
      environmentVariables: { FOO: 'bar' },
      directory: '/tmp/workspace',
      agent: 'codex',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    });
    expect(parsedBody.spawnNonce).toEqual(expect.any(String));
  });

  it('settles a pending 202 with the nonce actually sent by the browser fixture', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/spawn-session')) {
        return Response.json({
          success: false, status: 'pending', errorCode: 'SESSION_WEBHOOK_TIMEOUT',
        }, { status: 202 });
      }
      if (url.endsWith('/spawn-session/resolve')) {
        return new Response(JSON.stringify({
          success: true,
          status: 'success',
          sessionId: 'session-123',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected test URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const daemon = {
      state: {
        httpPort: 4231,
        controlToken: 'daemon-token',
      },
    } as StartedDaemon;

    await expect(spawnSessionFromDaemon({
      daemon,
      directory: '/tmp/workspace',
      agent: 'codex',
    })).resolves.toBe('session-123');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [request, probe] = fetchMock.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
    expect(request.spawnNonce).toEqual(expect.any(String));
    expect(probe.spawnNonce).toBe(request.spawnNonce);
  });

  it('does not start a Session after the caller cancelled', async () => {
    const fetchMock = vi.fn(async () => Response.json({ success: true, sessionId: 'unexpected' }));
    vi.stubGlobal('fetch', fetchMock);
    const reason = new Error('journey ended');
    await expect(spawnSessionFromDaemon({
      daemon: { state: { httpPort: 4231, controlToken: 'daemon-token' } } as StartedDaemon,
      directory: '/tmp/workspace',
      signal: AbortSignal.abort(reason),
    })).rejects.toBe(reason);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
