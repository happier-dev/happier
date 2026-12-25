import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosHeaders } from 'axios';
import { FEATURES_RESPONSE_MAX_UTF8_BYTES_V1 } from '@happier-dev/protocol';

const axiosGet = vi.hoisted(() => vi.fn());

// Keep the real AxiosHeaders alongside the plain record accepted by Axios response types.
vi.mock('axios', async (importOriginal) => {
  const original = await importOriginal<typeof import('axios')>();
  return { ...original, default: { ...original.default, get: axiosGet } };
});

import { reloadConfiguration } from '@/configuration';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createLoopbackReadinessProbe } from './createLoopbackReadinessProbe';

describe('createLoopbackReadinessProbe', () => {
  beforeEach(() => {
    axiosGet.mockReset();
    vi.unstubAllGlobals();
  });

  it.each([200, 400, 401, 403, 404, 405])('takes a gateway page with %s for an outage, sends no sign-in and claims no missing certificate', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Request refused by gateway', { status })));
    const readiness = await createLoopbackReadinessProbe({
      serverUrl: 'https://gateway.example.test/home',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    })();
    expect(readiness).toMatchObject({ status: 'server_unreachable' });
    // Without a named failure the connection keeps asking at its own pace.
    expect(readiness).not.toHaveProperty('failure');
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("ends on the Home's own refusal of its features", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'forbidden' }, { status: 403 })));
    await expect(createLoopbackReadinessProbe({ serverUrl: 'https://home.example.test', token: 'account-token' })())
      .resolves.toMatchObject({ status: 'server_unreachable', failure: { code: 'home_readiness_refused', status: 403, retryable: false } });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it.each([
    { by: 'a gateway page', data: '404 page not found', final: false },
    { by: 'the Home', data: { error: 'Not found' }, final: true },
  ])('takes a 404 of $by on the sign-in check as final: $final', async ({ data, final }) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } } })));
    axiosGet.mockResolvedValue({ status: 404, headers: new AxiosHeaders(), data });
    const readiness = await createLoopbackReadinessProbe({ serverUrl: 'https://home.example.test', token: 'account-token' })();
    expect(readiness).toMatchObject({ status: 'server_unreachable' });
    expect('failure' in readiness).toBe(final);
  });

  it('names the configured certificate when the gateway refuses it with an answer instead of a TLS alert', async () => {
    const [serverIdentity, accepted, refused] = await Promise.all([
      createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture({ usage: 'client' }), createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
    const [key, cert, ca, serverCa] = await Promise.all([readFile(serverIdentity.privateKeyPath), readFile(serverIdentity.leafCertificatePath),
      readFile(accepted.caCertificatePath), readFile(serverIdentity.caCertificatePath, 'utf8')]);
    // A gateway such as nginx completes the handshake and answers every request without an accepted certificate with 400.
    const gateway = createServer({ key, cert, ca, requestCert: true, rejectUnauthorized: false }, (request, response) => {
      response.writeHead(request.socket instanceof TLSSocket && request.socket.authorized ? 500 : 400).end();
    });
    const trusted = getCACertificates('default');
    try {
      await withTempDir('happier-gateway-refusal-', async homeDir => {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
        setDefaultCACertificates([...trusted, serverCa]);
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
        reloadConfiguration();
        await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
          clientCertificate: { origin, certificatePath: refused.leafCertificatePath, keyPath: refused.privateKeyPath } });
        reloadConfiguration();
        // Retryable: a computer waits for replaced files instead of stopping.
        await expect(createLoopbackReadinessProbe({ serverUrl: origin, token: 'account-token', expectedServerIdentityId: 'srv_expected' })())
          .resolves.toMatchObject({ status: 'server_unreachable',
            failure: { code: 'client_certificate_unavailable', reason: 'rejected', retryable: true } });
      });
    } finally {
      setDefaultCACertificates(trusted);
      env.restore();
      reloadConfiguration();
      gateway.closeAllConnections();
      await new Promise(resolve => gateway.close(resolve));
      await Promise.all([serverIdentity.cleanup(), accepted.cleanup(), refused.cleanup()]);
    }
  });

  it('keeps a native TLS client-certificate alert closed when the Home has no local binding', async () => {
    const cause = Object.assign(new Error('Native TLS alert'), { code: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Fetch failed', { cause }); }));

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'https://gateway.example.test/home',
      token: 'account-token',
    })()).resolves.toMatchObject({
      status: 'server_unreachable',
      failure: { code: 'home_tls_failed', retryable: false },
    });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('keeps an authentication infrastructure failure retryable and accepts the same token after recovery', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    axiosGet.mockResolvedValueOnce({ status: 500, headers: new AxiosHeaders(), data: { error: 'Internal Server Error' } });
    axiosGet.mockResolvedValueOnce({ status: 200, headers: new AxiosHeaders() });
    const probe = createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    });

    await expect(probe()).resolves.toMatchObject({ status: 'retry_later' });
    await expect(probe()).resolves.toEqual({ status: 'ready' });
  });

  it('carries the server-announced maintenance window from the Home identity read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Server reload in progress', {
      status: 503,
      headers: { 'retry-after': '2', 'x-happier-retry-reason': 'server_restarting' },
    })));

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
    })()).resolves.toMatchObject({ status: 'retry_later', retryAfterMs: 2_000, reason: 'server_restarting' });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it.each(['Home identity', 'Authenticated'] as const)('carries the wait a busy Home names in a 429 to the %s probe', async (refused) => {
    vi.stubGlobal('fetch', vi.fn(async () => refused === 'Home identity'
      ? new Response('{}', { status: 429, headers: { 'retry-after': '59' } })
      : new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } } }),
        { status: 200, headers: { 'content-type': 'application/json' } })));
    axiosGet.mockResolvedValueOnce({ status: 429, headers: new AxiosHeaders({ 'Retry-After': '59' }) });

    await expect(createLoopbackReadinessProbe({ serverUrl: 'https://home.example.test', token: 'account-token' })())
      .resolves.toEqual({ status: 'retry_later', retryAfterMs: 59_000, errorMessage: `${refused} probe returned 429` });
  });

  it.each([
    new AxiosHeaders({ 'Retry-After': '3', 'X-Happier-Retry-Reason': 'server_restarting' }),
    { 'retry-after': '3', 'x-happier-retry-reason': 'server_restarting' },
  ])('carries the server-announced maintenance window from authenticated response headers %#', async (headers) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    axiosGet.mockResolvedValueOnce({
      status: 503,
      headers,
    });

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
    })()).resolves.toMatchObject({ status: 'retry_later', retryAfterMs: 3_000, reason: 'server_restarting' });
  });

  it('requires both the expected Home identity and authenticated account access', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      features: {},
      capabilities: {
        serverIdentity: { serverIdentityId: 'srv_expected' },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    axiosGet.mockResolvedValueOnce({ status: 401, data: { error: 'unauthorized' } });

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    })()).resolves.toMatchObject({ status: 'auth_failed', statusCode: 401 });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:48123/v1/features',
      expect.objectContaining({ method: 'GET', redirect: 'manual' }),
    );
    expect(axiosGet).toHaveBeenCalledWith(
      'http://127.0.0.1:48123/v1/auth/ping',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer account-token' }),
        validateStatus: expect.any(Function),
      }),
    );
  });

  it('checks authenticated Restricted readiness at the bearer’s exact Machine detail', async () => {
    const homeId = 'srv_expected';
    const machineId = 'installed-machine';
    const payload = { sub: 'account', sid: 'installed-sign-in', restrictedMachine: { v: 1, homeId, machineId, installationId: 'installation' },
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
    const token = `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    axiosGet.mockImplementation(async (url: string) => ({
      status: url.endsWith(`/v1/machines/${machineId}`) ? 200 : 403,
      data: { machine: { id: machineId } }, headers: new AxiosHeaders(),
    }));
    const probe = createLoopbackReadinessProbe({ serverUrl: 'http://127.0.0.1:48123', token, expectedServerIdentityId: homeId });
    await expect(probe()).resolves.toEqual({ status: 'ready' });
    expect(axiosGet).toHaveBeenCalledWith(`http://127.0.0.1:48123/v1/machines/${machineId}`, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: `Bearer ${token}` }),
    }));
  });

  it('fails closed when the public Home identity does not match', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      features: {},
      capabilities: {
        serverIdentity: { serverIdentityId: 'srv_other' },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    })()).resolves.toMatchObject({ status: 'auth_failed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('waits for a Home that leaves out its identity instead of reading that as a refused sign-in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: {} } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    const result = await createLoopbackReadinessProbe({
      serverUrl: 'https://home.example.test', token: 'account-token', expectedServerIdentityId: 'srv_expected',
    })();

    expect(result).toMatchObject({ status: 'server_unreachable' });
    expect(result).not.toHaveProperty('failure');
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it.each([
    [200, 'HOME_FEATURES_UNREADABLE', JSON.stringify({ features: 'private-response-content' })],
    [404, 'HOME_FEATURES_ENDPOINT_MISSING', JSON.stringify({ error: 'Not found', path: 'private-response-content' })],
  ] as const)('retains HTTP %s unsupported Home features as a non-retryable refusal before authentication', async (status, code, privateResponseBody) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(privateResponseBody, { status })));
    const result = await createLoopbackReadinessProbe({
      serverUrl: 'https://home.example.test', token: 'account-token', expectedServerIdentityId: 'srv_expected',
    })();

    expect(result).toMatchObject({ status: 'server_unreachable', failure: { code, retryable: false } });
    expect(JSON.stringify(result)).not.toContain('private-response-content');
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('accepts identity readiness beyond the old five-second phase cutoff', async () => {
    vi.useFakeTimers();
    try {
      let respond: (response: Response) => void = () => undefined;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => await new Promise<Response>((resolve, reject) => {
        respond = resolve;
        init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'AbortError')), { once: true });
      })));
      axiosGet.mockResolvedValue({ status: 200 });
      const readiness = createLoopbackReadinessProbe({
        serverUrl: 'https://home.example.test', token: 'account-token', expectedServerIdentityId: 'srv_expected',
      })();
      await vi.advanceTimersByTimeAsync(5_001);
      respond(new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }));
      await expect(readiness).resolves.toEqual({ status: 'ready' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts authenticated readiness beyond the old five-second phase cutoff', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })));
      axiosGet.mockImplementation(async (_url: string, options: { timeout?: number }) => await new Promise((resolve, reject) => {
        // Axios applies no deadline when timeout is omitted or zero.
        const timeout = options.timeout && options.timeout > 0
          ? setTimeout(() => reject(new Error('authentication probe timed out')), options.timeout)
          : undefined;
        setTimeout(() => {
          if (timeout !== undefined) clearTimeout(timeout);
          resolve({ status: 200 });
        }, 6_000);
      }));
      const readiness = createLoopbackReadinessProbe({
        serverUrl: 'http://127.0.0.1:48123', token: 'account-token', expectedServerIdentityId: 'srv_expected',
      })();
      await vi.advanceTimersByTimeAsync(6_000);
      await expect(readiness).resolves.toEqual({ status: 'ready' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('consumes only the bounded feature stream before rejecting an oversized Home identity payload', async () => {
    let chunksRead = 0;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksRead += 1;
        if (chunksRead === 1) {
          controller.enqueue(Buffer.alloc(FEATURES_RESPONSE_MAX_UTF8_BYTES_V1));
          return;
        }
        if (chunksRead === 2) {
          controller.enqueue(Buffer.from('x'));
          return;
        }
        controller.enqueue(Buffer.from('{"mustNotBeRead":true}'));
      },
      cancel,
    }, { highWaterMark: 0 });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })));

    await expect(createLoopbackReadinessProbe({
      serverUrl: 'http://127.0.0.1:48123',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    })()).resolves.toMatchObject({ status: 'server_unreachable' });

    expect(chunksRead).toBe(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(axiosGet).not.toHaveBeenCalled();
  });
});
