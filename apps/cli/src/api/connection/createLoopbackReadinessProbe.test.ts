import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:https';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosHeaders } from 'axios';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { IrohError } from '@happier-dev/iroh-native/node';
import { FEATURES_RESPONSE_MAX_UTF8_BYTES_V1 } from '@happier-dev/protocol';

const axiosGet = vi.hoisted(() => vi.fn());

// Keep the real AxiosHeaders alongside the plain record accepted by Axios response types.
vi.mock('axios', async (importOriginal) => {
  const original = await importOriginal<typeof import('axios')>();
  return { ...original, default: { ...original.default, get: axiosGet } };
});

import { reloadConfiguration } from '@/configuration';
import { formatPublishedDaemonHomeRoute, readDaemonHomeGatewayRefusal, readPublishedDaemonHomeRoute } from '@/daemon/homeRouteStatus';
import { prepareDaemonHomeIrohTransport } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createLoopbackHomeIdentityProbe, createLoopbackReadinessProbe } from './createLoopbackReadinessProbe';

describe('createLoopbackReadinessProbe', () => {
  beforeEach(() => {
    axiosGet.mockReset();
    vi.unstubAllGlobals();
  });

  it.each([200, 400, 401, 403, 404, 405])('distinguishes an unreadable page from an HTTP %s refusal before sending sign-in', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Request refused by gateway', { status })));
    const readiness = await createLoopbackReadinessProbe({
      serverUrl: 'https://gateway.example.test/home',
      token: 'account-token',
      expectedServerIdentityId: 'srv_expected',
    })();
    expect(readiness).toMatchObject({ status: 'server_unreachable' });
    expect(readiness).not.toHaveProperty('failure');
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it('explains an unreadable saved Home answer and keeps waiting for a usable one', async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => Response.json({ features: 'later-shape', capabilities: {} }))
      .mockImplementationOnce(async () => Response.json({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } },
      }));
    vi.stubGlobal('fetch', fetch);
    const probe = createLoopbackHomeIdentityProbe({
      serverUrl: 'http://127.0.0.1:39741', savedServerIdentityIds: ['srv_expected'],
    });
    await expect(probe()).resolves.toEqual({
      status: 'server_unreachable',
      errorMessage: 'The selected Home reports features this CLI cannot read. Update the CLI/daemon and retry.',
    });
    await expect(probe()).resolves.toEqual({ status: 'ready' });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("ends on the Home's own refusal of its features", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'forbidden' }, { status: 403 })));
    await expect(createLoopbackReadinessProbe({ serverUrl: 'https://home.example.test', token: 'account-token' })())
      .resolves.toMatchObject({ status: 'server_unreachable', failure: { code: 'home_readiness_refused', status: 403, retryable: false } });
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it.each([
    { status: 401, data: 'Gateway refused', retryable: undefined },
    { status: 403, data: 'Gateway refused', retryable: undefined },
    { status: 404, data: 'Gateway refused', retryable: undefined },
    { status: 404, data: { error: 'Not found' }, retryable: false },
  ])('preserves the HTTP $status sign-in refusal with retryability $retryable', async ({ status, data, retryable }) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } } })));
    axiosGet.mockResolvedValue({ status, headers: new AxiosHeaders(), data });
    const readiness = await createLoopbackReadinessProbe({ serverUrl: 'https://home.example.test', token: 'account-token' })();
    expect(readiness).toMatchObject({ status: 'server_unreachable' });
    if (retryable === undefined) expect(readiness).not.toHaveProperty('failure');
    else expect(readiness).toMatchObject({ failure: { code: 'home_readiness_refused', status, retryable } });
  });

  it.each([
    { status: 400, configured: true }, { status: 401, configured: true }, { status: 403, configured: true },
    { status: 400, configured: false }, { status: 401, configured: false }, { status: 403, configured: false },
    { status: 404, configured: false }, { status: 405, configured: true },
    { status: 400, configured: true, addressOnly: true },
    { status: 200, configured: true, addressOnly: true },
    { status: 'TLS 1.3', configured: false },
    { status: 'TLS 1.3', configured: false, standardOnly: true },
    { status: 'TLS 1.3', configured: false, untrustedServer: true },
    { status: 'TLS 1.3', configured: false, redirected: true },
    { status: 'TLS 1.3', configured: true, redirected: true },
    { status: 200, configured: false, trustedSuccess: true },
  ] as const)('selects the Home route after $status (certificate=$configured, standard-only=$standardOnly, untrusted=$untrustedServer, redirected=$redirected, published=$trustedSuccess, address-only=$addressOnly)', async (scenario) => {
    const { status, configured } = scenario;
    const addressOnly = 'addressOnly' in scenario;
    const standardOnly = 'standardOnly' in scenario;
    const untrustedServer = 'untrustedServer' in scenario;
    const handshake = status === 'TLS 1.3';
    const redirected = 'redirected' in scenario;
    const trustedSuccess = 'trustedSuccess' in scenario;
    const staysOnHttps = standardOnly || untrustedServer || redirected || trustedSuccess || (configured && status !== 200 && status !== 405);
    const alternate = createHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_expected' } },
      }));
    });
    const [serverIdentity, accepted] = await Promise.all([
      createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
    const [key, cert, ca, serverCa] = await Promise.all([readFile(serverIdentity.privateKeyPath), readFile(serverIdentity.leafCertificatePath),
      readFile(accepted.caCertificatePath), readFile(serverIdentity.caCertificatePath, 'utf8')]);
    let gatewayRequests = 0;
    let verifiedRequests = 0;
    const gateway = createServer({
      key, cert, ca,
      requestCert: true, rejectUnauthorized: configured || handshake,
      ...(handshake ? { minVersion: 'TLSv1.3' as const, maxVersion: 'TLSv1.3' as const } : {}),
    }, (request, response) => {
      gatewayRequests++;
      if ((request.socket as TLSSocket).authorized) verifiedRequests++;
      if (status === 200) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          features: {}, capabilities: trustedSuccess ? { serverIdentity: { serverIdentityId: 'srv_expected' } } : {},
        }));
      } else {
        response.writeHead(typeof status === 'number' ? status : 500).end('Gateway refused');
      }
    });
    const redirector = redirected ? createServer({
      key, cert, ca, requestCert: configured, rejectUnauthorized: configured,
    }, (request, response) => {
      if ((request.socket as TLSSocket).authorized) verifiedRequests++;
      response.writeHead(302, { location: `https://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1/features` }).end();
    }) : undefined;
    const servers = [gateway, alternate, ...(redirector ? [redirector] : [])];
    const trusted = getCACertificates('default');
    try {
      await withTempDir('happier-gateway-refusal-', async homeDir => {
        await Promise.all(servers.map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))));
        const origin = `https://127.0.0.1:${((redirector ?? gateway).address() as AddressInfo).port}`;
        if (!untrustedServer) {
          setDefaultCACertificates([...trusted, serverCa]);
          if (process.versions.bun) {
            // Bun Fetch reads extra CAs at process start. Supply this test's ephemeral CA to the real Fetch.
            const nativeFetch = fetch;
            vi.stubGlobal('fetch', ((input, init: (RequestInit & { tls?: object }) | undefined) => nativeFetch(input, {
              ...init, tls: { ...init?.tls, ca: [...trusted, serverCa] },
            } as RequestInit)) satisfies typeof fetch);
          }
        }
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
        reloadConfiguration();
        const saved = await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
          ...(configured ? { clientCertificate: { origin, certificatePath: accepted.leafCertificatePath, keyPath: accepted.privateKeyPath } } : {}) });
        if (!addressOnly) await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: saved.id, observation: 'exact', descriptor: {
          v: 1, revision: 1, homeServerIdentityId: 'srv_expected', canonicalServerUrl: origin,
          endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: origin }],
        } });
        reloadConfiguration();
        const profile = await getServerProfile(saved.id);
        if (!profile) throw new Error('Expected the saved Home');

        const runtimeOrigin = `http://127.0.0.1:${(alternate.address() as AddressInfo).port}`;
        const ensureHomeTunnel = vi.fn(async () => {
          if (staysOnHttps) throw new IrohError('unavailable', 'Unexpected alternate route');
          return { runtimeOrigin, observedPath: 'relay' as const, release: async () => undefined };
        });
        const cancellation = new AbortController();
        const publishRuntimeOrigin = vi.fn(() => () => undefined);
        let result: ReadinessProbeResult | undefined;
        try {
          const selection = prepareDaemonHomeIrohTransport({ runtime: { ensureHomeTunnel }, profile,
            applicationCarrierEligibility: standardOnly ? 'standard_only' : 'automatic',
            publishRuntimeOrigin, signal: cancellation.signal,
            ...(addressOnly ? { token: 'fixture-account-token' } : {}),
            observeUnavailable: readiness => {
              result ??= readiness;
              cancellation.abort();
            },
          });
          if (addressOnly) {
            const outcome = await selection.then(async transport => {
              try {
                return await transport.verifyAuthenticated('fixture-account-token');
              } finally {
                await transport.release();
              }
            }, () => result);
            expect(outcome).toMatchObject(status === 200
              ? { status: 'ready' }
              : { status: 'server_unreachable', failure: { code: 'home_readiness_refused', status: 400, retryable: true } });
            expect(verifiedRequests).toBeGreaterThan(0);
            expect(verifiedRequests).toBe(gatewayRequests);
            expect(ensureHomeTunnel).not.toHaveBeenCalled();
            return;
          }
          if (trustedSuccess) {
            const transport = await selection;
            try {
              expect(transport.carrier).toBe('standard');
              expect(ensureHomeTunnel).not.toHaveBeenCalled();
              expect(gatewayRequests).toBe(1);
            } finally {
              await transport.release();
            }
            return;
          }
          if (!staysOnHttps) {
            const transport = await selection;
            try {
              expect(transport.carrier).toBe('iroh');
              expect(ensureHomeTunnel).toHaveBeenCalledTimes(1);
              expect(gatewayRequests).toBe(handshake ? 0 : 1);
              expect(verifiedRequests).toBe(configured ? 1 : 0);
            } finally {
              await transport.release();
            }
            return;
          }
          await expect(selection).rejects.toThrow();
          if (handshake) {
            expect(gatewayRequests).toBe(0);
            if (redirected && configured) expect(verifiedRequests).toBe(1);
            expect(ensureHomeTunnel).not.toHaveBeenCalled();
            expect(publishRuntimeOrigin).not.toHaveBeenCalled();
            expect(result).toMatchObject({ status: 'server_unreachable', failure: untrustedServer || redirected
              ? { code: 'home_tls_failed', retryable: false }
              : { code: 'client_certificate_unavailable', reason: 'missing' } });
            if (untrustedServer) {
              expect(result).toMatchObject({
                errorMessage: expect.stringContaining(`This computer doesn’t trust the Home’s own certificate at ${origin}. Ask the person who runs it.`),
              });
            }
            return;
          }
          expect(verifiedRequests).toBe(1);
          expect(ensureHomeTunnel).not.toHaveBeenCalled();
          expect(publishRuntimeOrigin).not.toHaveBeenCalled();
          expect(result).toMatchObject({ status: 'server_unreachable',
            failure: { code: 'home_readiness_refused', status, retryable: true } });
          const published = readPublishedDaemonHomeRoute(readDaemonHomeGatewayRefusal(result!));
          expect(published).toEqual({ carrier: null, readinessRefusal: { status, retryable: true } });
          const message = await formatPublishedDaemonHomeRoute(published!);
          expect(message).toContain(`HTTP ${status}`);
          expect(message).toContain('The reason is unknown');
          expect(message).toContain('Check this computer’s client certificate');
          expect(message).toContain('keeps trying this address');
        } finally {
          cancellation.abort();
        }
      });
    } finally {
      vi.unstubAllGlobals();
      setDefaultCACertificates(trusted);
      env.restore();
      reloadConfiguration();
      await Promise.all(servers.map(server => new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })));
      await Promise.all([serverIdentity.cleanup(), accepted.cleanup()]);
    }
  });

  it('keeps a plaintext certificate-required alert outside a verified Home connection', async () => {
    const server = createTcpServer(socket => {
      // TLS alert record: fatal, certificate_required. This peer never presents a certificate.
      socket.once('data', () => socket.end(Buffer.from([21, 3, 3, 0, 2, 2, 116])));
    });
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const serverUrl = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await expect(createLoopbackReadinessProbe({ serverUrl, token: 'account-token' })())
        .resolves.toMatchObject({ status: 'server_unreachable', failure: { code: 'home_tls_failed' } });
      expect(axiosGet).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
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
