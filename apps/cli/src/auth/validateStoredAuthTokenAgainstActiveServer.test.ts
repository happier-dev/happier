import { createServer } from 'node:http';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolveLoopbackHttpUrlMock = vi.hoisted(() => vi.fn((url: string) => url));
const descriptorRuntimeMock = vi.hoisted(() => ({
  acquire: vi.fn(),
  resolveTarget: vi.fn(),
}));

vi.mock('@/api/client/loopbackUrl', () => ({
  resolveLoopbackHttpUrl: resolveLoopbackHttpUrlMock,
}));
vi.mock('@/auth/terminalAuthEnrollmentRuntime', () => ({
  acquireTerminalAuthEnrollmentRuntime: descriptorRuntimeMock.acquire,
}));
vi.mock('@/server/homeTarget', () => ({
  resolveCurrentCliHomeTargetWithProfile: async () => ({ target: await descriptorRuntimeMock.resolveTarget(), keptEnrollment: null }),
}));

describe('validateStoredAuthTokenAgainstActiveServer', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('HAPPIER_SERVER_URL', 'https://active.example.test');
    resolveLoopbackHttpUrlMock.mockClear();
    resolveLoopbackHttpUrlMock.mockImplementation((url: string) => url);
    descriptorRuntimeMock.acquire.mockReset();
    descriptorRuntimeMock.resolveTarget.mockResolvedValue({
      descriptor: null,
      applicationUrl: 'https://active.example.test',
    });
  });

  afterEach(() => {
    if (originalFetch === undefined) {
      Reflect.deleteProperty(globalThis, 'fetch');
    } else {
      global.fetch = originalFetch;
    }
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns invalid for 403 profile responses', async () => {
    global.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ code: 'forbidden' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    ) as typeof fetch;

    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstActiveServer('token-123')).resolves.toEqual({
      state: 'invalid',
      httpStatus: 403,
      reasonCode: 'not_authenticated',
    });
  });

  it.each([
    [403, 'invalid', 'not_authenticated'],
    [500, 'unknown', 'http_error'],
  ] as const)('never forwards a Home-supplied code string (HTTP %i)', async (status, state, reasonCode) => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ code: 'Bearer leaked-home-text' }), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstActiveServer('token-123')).resolves.toEqual({ state, httpStatus: status, reasonCode });
  });

  it('returns unknown for transport failures instead of forcing invalid auth', async () => {
    global.fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;

    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstActiveServer('token-123')).resolves.toEqual({
      state: 'unknown',
      httpStatus: null,
      reasonCode: 'request_error',
    });
  });

  it('preserves the identity mismatch when another Home answers at the saved address', async () => {
    const { SavedHttpHomeUnavailableError } = await import('@/api/client/savedHttpHomeAnswer');
    const { HOME_IDENTITY_MISMATCH_FAILURE_CODE } = await import('@/api/connection/createLoopbackReadinessProbe');
    const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    const failure = new SavedHttpHomeUnavailableError({
      status: 'server_unreachable',
      errorMessage: 'A different Home is answering at the address of the saved Home.',
      failure: { code: HOME_IDENTITY_MISMATCH_FAILURE_CODE, retryable: true },
    });

    await expect(validateStoredAuthTokenAgainstServer({
      token: 'fixture', baseUrl: 'https://home.example.test',
      fetchImpl: async () => { throw new Error('Profile request failed', { cause: failure }); },
    })).resolves.toEqual({ state: 'unknown', httpStatus: null, reasonCode: 'identity_mismatch' });
  });

  it.each(['proxy', 'certificate'] as const)('reports a protected Home %s failure', async kind => {
    const { InvalidHomeProxyConfigurationError } = await import('@/utils/proxy/resolveProxyForUrl');
    const { HomeClientCertificateUnavailableError } = await import('@/server/homeClientCertificateFiles');
    const failure = kind === 'proxy'
      ? new InvalidHomeProxyConfigurationError()
      : new HomeClientCertificateUnavailableError('missing');
    const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstServer({
      token: 'fixture', baseUrl: 'https://home.example.test', fetchImpl: async () => { throw failure; },
    })).resolves.toEqual({ state: 'unknown', httpStatus: null, reasonCode: failure.code });
  });

  it('preserves a typed redirect refusal for an injected profile transport', async () => {
    const transport: typeof fetch = async () => new Response(null, { status: 307, headers: { location: 'https://other.example.test/?token=hidden' } });
    const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstServer({ token: 'fixture', baseUrl: 'https://home.example.test', fetchImpl: transport }))
      .rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status: 307 });
  });

  it('propagates caller cancellation through the active Home profile request', async () => {
    const caller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    global.fetch = vi.fn(async (_url, init) => {
      requestSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true });
      });
    }) as typeof fetch;

    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    const pending = validateStoredAuthTokenAgainstActiveServer('token-123', caller.signal);
    await vi.waitFor(() => expect(requestSignal).toBeDefined());

    caller.abort(new DOMException('cancelled', 'AbortError'));

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('fails fast for missing tokens without calling fetch', async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as typeof fetch;

    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstActiveServer('   ')).resolves.toEqual({
      state: 'invalid',
      httpStatus: 401,
      reasonCode: 'missing-token',
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates an explicit profile without consulting the active-server URL', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ id: 'account-explicit' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as typeof fetch;

    const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    await expect(validateStoredAuthTokenAgainstServer({
      token: 'token-explicit',
      baseUrl: 'https://other.example.test/',
      fetchImpl: fetchMock,
    })).resolves.toMatchObject({ state: 'valid', httpStatus: 200 });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://other.example.test/v1/account/profile?projection=self',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer token-explicit' }),
      }),
    );
  });

  it('returns a readable account label from the same profile read (username, else display name, never email)', async () => {
    const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    const respond = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

    await expect(validateStoredAuthTokenAgainstServer({
      token: 't', baseUrl: 'https://h.example.test', fetchImpl: respond({ id: 'a1', username: 'alice', firstName: 'Alice', lastName: 'Liddell' }),
    })).resolves.toMatchObject({ state: 'valid', accountLabel: 'alice' });
    await expect(validateStoredAuthTokenAgainstServer({
      token: 't', baseUrl: 'https://h.example.test', fetchImpl: respond({ id: 'a1', username: null, firstName: ' Alice ', lastName: 'Liddell' }),
    })).resolves.toMatchObject({ state: 'valid', accountLabel: 'Alice Liddell' });
    await expect(validateStoredAuthTokenAgainstServer({
      token: 't', baseUrl: 'https://h.example.test', fetchImpl: respond({ id: 'a1', email: 'alice@example.test' }),
    })).resolves.toMatchObject({ state: 'valid', accountLabel: null });
  });

  it('recognizes a removed Machine sign-in when the verified Home rejects authenticated features', async () => {
    const { createHomeCredentialDestinationV1 } = await import('@happier-dev/protocol');
    const endpointId = 'e'.repeat(64);
    const descriptor = {
      v: 1 as const,
      homeServerIdentityId: 'srv_stored_iroh_home',
      canonicalServerUrl: 'http://localhost:3010',
      revision: 2,
      endpoints: [{ kind: 'iroh' as const, endpointId }],
    };
    descriptorRuntimeMock.resolveTarget.mockResolvedValue({
      descriptor,
      applicationUrl: descriptor.canonicalServerUrl,
      homeServerIdentityId: descriptor.homeServerIdentityId,
      credentialDestination: createHomeCredentialDestinationV1(descriptor),
      preferredTransport: 'iroh',
    });
    const close = vi.fn(async () => {});
    descriptorRuntimeMock.acquire.mockResolvedValue({
      ok: true,
      runtime: {
        runtimeOrigin: 'http://127.0.0.1:49123',
        carrier: 'iroh',
        authenticatedCredentialDestination: { kind: 'iroh', endpointId },
      },
      close,
    });
    let featuresStatus = 200;
    let answeredByHome = true;
    let homeServerIdentityId = descriptor.homeServerIdentityId;
    global.fetch = vi.fn<typeof fetch>(async url => {
      if (new URL(String(url)).pathname === '/v1/account/profile') return Response.json({ id: 'account-iroh' });
      if (!answeredByHome) return new Response('Gateway authentication required', { status: 401 });
      if (featuresStatus !== 200) return Response.json({ error: 'invalid_token' }, { status: featuresStatus });
      return Response.json({ features: {}, homeConnectionDescriptor: descriptor,
        capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } });
    });
    const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
    const validate = () => validateStoredAuthTokenAgainstActiveServer('token-iroh');

    await expect(validate()).resolves.toMatchObject({ state: 'valid', accountId: 'account-iroh' });
    expect(close).toHaveBeenCalledOnce();
    homeServerIdentityId = 'srv_replaced_home';
    await expect(validate()).resolves.toMatchObject({ state: 'unknown', reasonCode: 'HOME_AUTHORITY_MISMATCH' });
    featuresStatus = 403;
    await expect(validate()).resolves.toMatchObject({ state: 'unknown', reasonCode: 'HOME_FEATURES_HTTP_ERROR' });
    featuresStatus = 401;
    await expect(validate()).resolves.toEqual({ state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated' });
    answeredByHome = false;
    await expect(validate()).resolves.toEqual({ state: 'unknown', httpStatus: 401, reasonCode: 'HOME_FEATURES_HTTP_ERROR' });
  });

  it('accepts the sign-in of a Restricted computer at the one Machine it may read', async () => {
    const homeId = 'srv_restricted_home';
    const machineId = 'restricted-machine';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner', sid: 'restricted-sign-in',
      restrictedMachine: { v: 1, homeId, machineId, installationId: 'installation' },
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } })).toString('base64url')}.signature`;
    let registered = true;
    // The Home refuses this sign-in everywhere else, the profile and its authenticated features included.
    const server = createServer((req, res) => {
      const own = req.url === `/v1/machines/${machineId}`;
      const [status, body] = req.url === '/v1/features'
        ? [200, { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }]
        : !registered ? [401, { error: 'Invalid token', code: 'invalid-token' }]
          : own ? [200, { machine: { id: machineId } }] : [403, { error: 'present_user_required' }];
      res.writeHead(status as number, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const runtimeOrigin = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : '';
    descriptorRuntimeMock.resolveTarget.mockResolvedValue({ descriptor: { homeServerIdentityId: homeId },
      applicationUrl: runtimeOrigin, homeServerIdentityId: homeId, preferredTransport: 'https' });
    descriptorRuntimeMock.acquire.mockImplementation(async () => ({ ok: true, close: async () => {},
      runtime: { runtimeOrigin, carrier: 'https', authenticatedCredentialDestination: { kind: 'https', applicationUrl: runtimeOrigin } } }));
    try {
      const { validateStoredAuthTokenAgainstActiveServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
      await expect(validateStoredAuthTokenAgainstActiveServer(token)).resolves.toMatchObject({ state: 'valid', accountId: 'account-owner' });
      registered = false;
      await expect(validateStoredAuthTokenAgainstActiveServer(token)).resolves.toMatchObject({ state: 'invalid', httpStatus: 401 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('settles within its request deadline when the profile body never ends', async () => {
    // The Home sends response headers, then stalls the body forever.
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"id":');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const baseUrl = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : '';
    try {
      const { validateStoredAuthTokenAgainstServer } = await import('./validateStoredAuthTokenAgainstActiveServer');
      await expect(validateStoredAuthTokenAgainstServer({ token: 'token-stalled-body', baseUrl, timeoutMs: 1_000 }))
        .resolves.toMatchObject({ state: 'unknown', reasonCode: 'timeout' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);
});
