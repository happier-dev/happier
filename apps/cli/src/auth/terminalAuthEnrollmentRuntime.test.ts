import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol';
import { classifyIrohHomeCarrierFailure, createNodeIrohHomeTunnelSession, IrohError } from '@happier-dev/iroh-native/node';
import { join } from 'node:path';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';

import { acquireTerminalAuthEnrollmentRuntime } from './terminalAuthEnrollmentRuntime';

type NodeIrohNativeModule = NonNullable<Parameters<typeof createNodeIrohHomeTunnelSession>[0]['native']>;

const DESCRIPTOR = HomeConnectionDescriptorV1Schema.parse({
  v: 1,
  homeServerIdentityId: 'srv_home_runtime',
  canonicalServerUrl: 'https://home.example.test',
  revision: 1,
  endpoints: [
    { kind: 'https', url: 'https://home.example.test' },
    { kind: 'iroh', endpointId: 'a'.repeat(64) },
  ],
});

function nativeEnrollmentBoundary(failure?: IrohError): NodeIrohNativeModule {
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected native operation'); };
  return {
    getAvailability: () => { throw new Error('Unexpected availability read'); },
    startHomeAcceptor: unexpected, stopHomeAcceptor: unexpected,
    getEndpointStatus: unexpected, getTunnelStatus: unexpected,
    startMachineAcceptor: unexpected, stopMachineAcceptor: unexpected,
    getMachineAcceptorStatus: unexpected, startMachineTunnel: unexpected,
    startMachineHttpTunnel: unexpected, stopMachineTunnel: unexpected, getMachineTunnelStatus: unexpected,
    createEndpoint: vi.fn(async input => ({ endpointHandle: 'account-client', endpointId: 'b'.repeat(64),
      relayPolicy: input.relayPolicy, relayMode: input.relayUrls?.length ? 'custom' as const : 'disabled' as const,
      capProfile: 'homeInteractive' as const, relayUrls: input.relayUrls ?? [] })),
    ensureHomeTunnel: vi.fn(async () => {
      if (failure) throw failure;
      return { tunnelId: 'home-tunnel', endpointHandle: 'account-client',
        homeServerIdentityId: DESCRIPTOR.homeServerIdentityId, homeEndpointId: 'a'.repeat(64),
        runtimeOrigin: 'http://127.0.0.1:48123', observedPath: 'direct' as const,
        carrier: 'iroh' as const, startedAtMs: 1 };
    }),
    releaseHomeTunnel: vi.fn(async () => undefined), shutdownEndpoint: vi.fn(async () => undefined),
  };
}

const GUEST_DESCRIPTOR = HomeConnectionDescriptorV1Schema.parse({
  ...DESCRIPTOR,
  canonicalServerUrl: 'http://happier-agent-qa-l12-c.localhost:3039',
  endpoints: [
    { kind: 'https', url: 'http://happier-agent-qa-l12-c.localhost:3039' },
    { kind: 'iroh', endpointId: 'a'.repeat(64) },
  ],
});

/** The declared origin at the fetch boundary; real feature parsing and selection run above it. */
function serveHomeFeatures(identity: string | null = DESCRIPTOR.homeServerIdentityId) {
  const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => identity === null
    ? new Response('', { status: 503 })
    : new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: identity } } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('acquireTerminalAuthEnrollmentRuntime', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_HOME_CARRIER_POLICY',
    'HAPPIER_IROH_RELAY_POLICY', 'HAPPIER_IROH_RELAY_URLS'] as const);

  beforeEach(() => {
    envScope.patch({ HAPPIER_HOME_CARRIER_POLICY: 'automatic',
      HAPPIER_IROH_RELAY_POLICY: undefined, HAPPIER_IROH_RELAY_URLS: undefined });
    serveHomeFeatures();
  });

  afterEach(() => {
    envScope.restore();
    vi.unstubAllGlobals();
  });

  it('refuses remote HTTP as a kept sign-in route before any network request', async () => {
    const fetch = serveHomeFeatures();
    const target = resolveHomeTargetFromDescriptor({ descriptor: DESCRIPTOR, authority: 'saved_profile' });
    await expect(acquireTerminalAuthEnrollmentRuntime({
      target,
      keptEnrollment: { kind: 'public_only', applicationUrl: 'http://home.example.test', redirect: 'error', publicFeaturesRedirect: 'error' },
      credentialUse: 'stored_home_sign_in',
    })).resolves.toMatchObject({ ok: false, reason: 'fail_closed', carrierFailure: { attemptedCarrier: 'none' } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('signs in over the declared HTTPS Home without waiting for a native dial', async () => {
    const native = nativeEnrollmentBoundary(new IrohError('transport_timeout', 'private-native-detail'));

    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });

    expect(acquired).toMatchObject({ ok: true, runtime: { carrier: 'https', runtimeOrigin: DESCRIPTOR.canonicalServerUrl } });
    expect(native.createEndpoint).not.toHaveBeenCalled();
    expect(native.ensureHomeTunnel).not.toHaveBeenCalled();
  });

  it('stops enrollment on a protected Home identity mismatch before dialing', async () => {
    const fetchMock = serveHomeFeatures('srv_other_home');
    const native = nativeEnrollmentBoundary();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    try {
      expect(acquired).toMatchObject({ ok: false, reason: 'fail_closed',
        carrierFailure: { attemptedCarrier: 'https', reason: 'identity_mismatch' } });
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false);
      expect(native.ensureHomeTunnel).not.toHaveBeenCalled();
    } finally { if (acquired.ok) await acquired.close(); }
  });

  it.each(['missing', 'expired', 'key_mismatch', 'rejected'] as const)(
    'stops enrollment on a protected certificate failure (%s) before dialing', async reason => {
      const refusal = new HomeClientCertificateUnavailableError(reason);
      vi.stubGlobal('fetch', vi.fn(async () => { throw refusal; }));
      const native = nativeEnrollmentBoundary();
      const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
        createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
        classifyFailure: classifyIrohHomeCarrierFailure,
      });
      try {
        expect(acquired).toMatchObject({ ok: false, reason: 'fail_closed', error: refusal,
          carrierFailure: { attemptedCarrier: 'https' } });
        expect(native.ensureHomeTunnel).not.toHaveBeenCalled();
      } finally { if (acquired.ok) await acquired.close(); }
    },
  );

  it('uses Iroh when the enrollment probe gets a ready Home response without an identity', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {} })));
    const native = nativeEnrollmentBoundary();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    try {
      expect(acquired).toMatchObject({ ok: true, runtime: { carrier: 'iroh' } });
    } finally {
      if (acquired.ok) await acquired.close();
    }
  });

  it.each([408, 429])('uses Iroh when the enrollment probe gets a temporary Home response (%s)', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'temporarily_unavailable' }, { status })));
    const native = nativeEnrollmentBoundary();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    try {
      expect(acquired).toMatchObject({ ok: true, runtime: { carrier: 'iroh' } });
    } finally {
      if (acquired.ok) await acquired.close();
    }
  });

  it.each([
    {
      failure: 'TLS validation',
      fetch: async () => { throw Object.assign(new Error('Certificate not trusted'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }); },
      error: { code: 'HOME_FEATURES_NETWORK', authCategory: 'tls_error' },
      publicFeaturesFailure: { reason: 'network', transportCategory: 'tls_error' },
    },
    {
      failure: 'Home refusal',
      fetch: async () => Response.json({ error: 'account_access_revoked' }, { status: 403 }),
      error: { code: 'HOME_FEATURES_HTTP_ERROR', status: 403 },
      publicFeaturesFailure: { reason: 'response_status', httpStatus: 403, homeRefusalCode: 'account_access_revoked' },
    },
  ])('returns the typed enrollment failure under standard_only for $failure', async fixture => {
    vi.stubGlobal('fetch', vi.fn(fixture.fetch));
    const native = nativeEnrollmentBoundary();
    await expect(acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    }, undefined, 'standard_only')).resolves.toMatchObject({
      ok: false, reason: 'fail_closed', error: fixture.error,
      carrierFailure: { attemptedCarrier: 'https' },
      publicFeaturesFailure: fixture.publicFeaturesFailure,
    });
    expect(native.ensureHomeTunnel).not.toHaveBeenCalled();
  });

  it('never asks its own loopback for a Home that is reachable natively, even when that listener repeats the Home identity', async () => {
    const fetchMock = serveHomeFeatures(DESCRIPTOR.homeServerIdentityId);
    const native = nativeEnrollmentBoundary();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(HomeConnectionDescriptorV1Schema.parse({ ...DESCRIPTOR,
      canonicalServerUrl: 'http://127.0.0.1:3005',
      endpoints: [{ kind: 'https', url: 'http://127.0.0.1:3005' }, { kind: 'iroh', endpointId: 'a'.repeat(64) }],
    }), {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    expect(acquired).toMatchObject({ ok: true, runtime: { carrier: 'iroh', runtimeOrigin: 'http://127.0.0.1:48123' } });
    expect(fetchMock).not.toHaveBeenCalled();
    if (acquired.ok) await acquired.close();
  });

  it.each([
    ['reports another Home', 'srv_other_home', 'fail_closed', 'identity_mismatch'],
    ['cannot prove a Home', null, 'unavailable', 'unavailable'],
  ] as const)('refuses a declared HTTPS origin that %s before any credential can reach it', async (_name, identity, reason, code) => {
    const fetchMock = serveHomeFeatures(identity);
    const native = nativeEnrollmentBoundary(new IrohError('home_unreachable', 'private-native-detail'));

    const acquired = await acquireTerminalAuthEnrollmentRuntime(GUEST_DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });

    expect(acquired).toMatchObject({ ok: false, reason, carrierFailure: { attemptedCarrier: 'https', reason: code,
      irohAttempt: { outcome: 'unavailable', reason: 'home_unreachable' } } });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([`${GUEST_DESCRIPTOR.canonicalServerUrl}/v1/features`]);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).has('Authorization')).toBe(false);
    expect(native.shutdownEndpoint).toHaveBeenCalledOnce();
  });

  it('proves a Standard-only declared HTTPS origin from the same public read', async () => {
    envScope.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only' });
    const fetchMock = serveHomeFeatures('srv_other_home');
    const createSession = vi.fn();

    await expect(acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession, classifyFailure: () => ({ fallbackAllowed: false }),
    })).resolves.toMatchObject({ ok: false, reason: 'fail_closed' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(createSession).not.toHaveBeenCalled();
  });

  it.each([undefined, 'home_unreachable', 'transport_timeout', 'transport_closed', 'transport', 'unknown', 'invalid_preamble', 'unsupported_alpn', 'endpoint_config_conflict'] as const)(
    'acquires a Home without a reachable declared origin natively or names both failed routes (%s)', async code => {
      serveHomeFeatures(null);
      // Only the native OS boundary is substituted; selection, session and classifier stay real.
      const native = nativeEnrollmentBoundary(code ? new IrohError(code, 'private-native-detail') : undefined);
      const acquired = await acquireTerminalAuthEnrollmentRuntime(GUEST_DESCRIPTOR, {
        createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
        classifyFailure: classifyIrohHomeCarrierFailure,
      });
      expect(acquired).toMatchObject(code
        ? { ok: false, reason: 'unavailable', carrierFailure: { attemptedCarrier: 'https', reason: 'unavailable',
          irohAttempt: { outcome: 'unavailable', reason: code } } }
        : { ok: true, runtime: { carrier: 'iroh', runtimeOrigin: 'http://127.0.0.1:48123' } });
      expect(native.ensureHomeTunnel).toHaveBeenCalledOnce();
      if (acquired.ok) await acquired.close();
      expect(native.shutdownEndpoint).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['network', 'home_unreachable'],
    ['timeout', 'transport_timeout'],
  ] as const)('retains the declared HTTPS failure after a %s outcome', async (outcome, reason) => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (outcome === 'timeout') throw new DOMException('private request contents', 'AbortError');
      throw new TypeError('private request contents', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) });
    }));
    const origin = 'https://unavailable.example.test';
    const descriptor = HomeConnectionDescriptorV1Schema.parse({
      ...DESCRIPTOR, canonicalServerUrl: origin,
      endpoints: DESCRIPTOR.endpoints.map(endpoint => endpoint.kind === 'https' ? { ...endpoint, url: origin } : endpoint),
    });
    const native = nativeEnrollmentBoundary(new IrohError('transport_closed', 'private native details'));
    const acquired = await acquireTerminalAuthEnrollmentRuntime(descriptor, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });

    expect(acquired).toMatchObject({ ok: false, reason: 'unavailable', carrierFailure: {
      attemptedCarrier: 'https', reason, irohAttempt: { outcome: 'unavailable', reason: 'transport_closed' },
    } });
    if (!acquired.ok) expect(JSON.stringify(acquired.carrierFailure)).not.toContain('private');
  });

  it('configures the finite Account endpoint with the declared Home relay before dialing', async () => {
    serveHomeFeatures(null);
    const native = nativeEnrollmentBoundary();
    const relayed = HomeConnectionDescriptorV1Schema.parse({ ...GUEST_DESCRIPTOR, endpoints: [
      GUEST_DESCRIPTOR.endpoints[0], { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
    ] });
    const acquired = await acquireTerminalAuthEnrollmentRuntime(relayed, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    try {
      expect(acquired.ok).toBe(true);
      expect(native.createEndpoint).toHaveBeenCalledWith(expect.objectContaining({ relayUrls: ['https://relay.example.test/'] }));
      expect(native.ensureHomeTunnel).toHaveBeenCalledWith(expect.objectContaining({ relayUrls: ['https://relay.example.test/'] }));
    } finally { if (acquired.ok) await acquired.close(); }
  });

  it('honors an explicit direct-only relay policy even when Home advertises a relay', async () => {
    serveHomeFeatures(null);
    envScope.patch({ HAPPIER_IROH_RELAY_POLICY: 'disabled' });
    const native = nativeEnrollmentBoundary();
    const relayed = HomeConnectionDescriptorV1Schema.parse({ ...GUEST_DESCRIPTOR, endpoints: [
      GUEST_DESCRIPTOR.endpoints[0], { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
    ] });
    const acquired = await acquireTerminalAuthEnrollmentRuntime(relayed, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    try {
      expect(acquired.ok).toBe(true);
      expect(native.createEndpoint).toHaveBeenCalledWith({ relayPolicy: 'disabled', capProfile: 'homeInteractive' });
    } finally { if (acquired.ok) await acquired.close(); }
  });

  it.each([
    { HAPPIER_IROH_RELAY_POLICY: 'invalid' },
    { HAPPIER_IROH_RELAY_URLS: 'not-a-url' },
    { HAPPIER_IROH_RELAY_URLS: 'https://relay.example.test,,https://other.example.test' },
    { HAPPIER_IROH_RELAY_POLICY: 'disabled', HAPPIER_IROH_RELAY_URLS: 'https://relay.example.test' },
  ])('keeps invalid relay configuration out of native acquisition (%j)', async env => {
    envScope.patch(env);
    serveHomeFeatures(null);
    const native = nativeEnrollmentBoundary();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(GUEST_DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    });
    expect(acquired).toMatchObject({ ok: false, carrierFailure: { irohAttempt: { outcome: 'unavailable' } } });
    expect(native.createEndpoint).not.toHaveBeenCalled();
    expect(native.ensureHomeTunnel).not.toHaveBeenCalled();
  });

  it.each(['identity_mismatch', 'relay_auth_failed', 'invalid_descriptor'] as const)(
    'retains the attempted carrier and closed %s reason without retargeting', async code => {
      serveHomeFeatures(null);
      const native = nativeEnrollmentBoundary(new IrohError(code, 'private-native-detail'));
      const acquired = await acquireTerminalAuthEnrollmentRuntime(GUEST_DESCRIPTOR, {
        createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
        classifyFailure: classifyIrohHomeCarrierFailure,
      });
      expect(acquired).toMatchObject({ ok: false, reason: 'fail_closed',
        carrierFailure: { attemptedCarrier: 'iroh', reason: code } });
      expect(native.ensureHomeTunnel).toHaveBeenCalledOnce();
      expect(native.shutdownEndpoint).toHaveBeenCalledOnce();
    },
  );

  it('uses declared HTTPS when a previously proven daemon carrier is unavailable for enrollment', async () => {
    const native = nativeEnrollmentBoundary(new IrohError('home_unreachable', 'private-native-detail'));
    const session = await createNodeIrohHomeTunnelSession({ native, keylessEndpoint: 'account_client' });
    const unpublish = publishServerHttpRuntimeOrigin('http://127.0.0.1:48123', 'iroh', {
      descriptor: GUEST_DESCRIPTOR, acquire: async () => await session.ensureHomeTunnel({ descriptor: GUEST_DESCRIPTOR }),
    });
    try {
      const acquired = await acquireTerminalAuthEnrollmentRuntime(GUEST_DESCRIPTOR);
      expect(acquired).toMatchObject({ ok: true,
        runtime: { carrier: 'https', runtimeOrigin: GUEST_DESCRIPTOR.canonicalServerUrl } });
      if (acquired.ok) await acquired.close();
    } finally { unpublish(); await session.shutdown(); }
  });

  it('uses the standard Home application endpoint without creating an Iroh session when Standard only is configured', async () => {
    envScope.patch({ HAPPIER_HOME_CARRIER_POLICY: 'standard_only' });
    const createSession = vi.fn();
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession,
      classifyFailure: () => ({ fallbackAllowed: false }),
    });

    expect(acquired).toMatchObject({ ok: true, runtime: { carrier: 'https', runtimeOrigin: 'https://home.example.test' } });
    expect(createSession).not.toHaveBeenCalled();
  });

  it('uses fresh Account-client identities for independent terminal auth acquisitions', async () => {
    serveHomeFeatures(null);
    const homeDir = join(process.cwd(), '.tmp-terminal-auth-identity');
    envScope.patch({ HAPPIER_HOME_DIR: homeDir });
    // The native addon is the OS boundary; keep the real session owner underneath.
    // Like the native manager, keyed endpoints share identity; keyless ones do not.
    const origins = new Map<string, string>();
    const activeOrigins = new Set<string>();
    let nextEndpoint = 0;
    const unusedNativeOperation = async (): Promise<never> => { throw new Error('Unexpected native operation'); };
    const native = {
      getAvailability: (): never => { throw new Error('Unexpected availability read'); },
      startHomeAcceptor: unusedNativeOperation, stopHomeAcceptor: unusedNativeOperation,
      getEndpointStatus: unusedNativeOperation, getTunnelStatus: unusedNativeOperation,
      startMachineAcceptor: unusedNativeOperation, stopMachineAcceptor: unusedNativeOperation,
      getMachineAcceptorStatus: unusedNativeOperation, startMachineTunnel: unusedNativeOperation,
      startMachineHttpTunnel: unusedNativeOperation, stopMachineTunnel: unusedNativeOperation,
      getMachineTunnelStatus: unusedNativeOperation,
      createEndpoint: async ({ keyPath }: Readonly<{ keyPath?: string }>) => {
        const endpointHandle = keyPath ?? `helper-${++nextEndpoint}`;
        const runtimeOrigin = origins.get(endpointHandle) ?? `http://127.0.0.1:${48123 + origins.size}`;
        origins.set(endpointHandle, runtimeOrigin);
        activeOrigins.add(runtimeOrigin);
        return { endpointHandle, endpointId: 'b'.repeat(64), relayPolicy: 'automatic' as const,
          relayMode: 'custom' as const, capProfile: 'account_client', relayUrls: [] };
      },
      ensureHomeTunnel: async ({ endpointHandle }: Readonly<{ endpointHandle: string }>) => ({
        tunnelId: `tunnel-${endpointHandle}`, endpointHandle,
        homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
        homeEndpointId: 'a'.repeat(64), runtimeOrigin: origins.get(endpointHandle)!, observedPath: 'relay' as const,
        carrier: 'iroh' as const, startedAtMs: 1,
      }),
      releaseHomeTunnel: async () => undefined,
      shutdownEndpoint: async ({ endpointHandle }: Readonly<{ endpointHandle: string }>) => {
        activeOrigins.delete(origins.get(endpointHandle)!);
      },
    } satisfies NodeIrohNativeModule;
    const createSession = vi.fn(async (input: Readonly<{ keylessEndpoint: 'account_client' }>) =>
      await createNodeIrohHomeTunnelSession({ ...input, native }),
    );
    const deps = {
      createSession,
      classifyFailure: () => ({ fallbackAllowed: false }),
    };

    const first = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, deps);
    if (!first.ok) throw new Error('expected first acquired runtime');
    const second = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, deps);
    if (!second.ok) throw new Error('expected second acquired runtime');
    try {
      expect(first.runtime.runtimeOrigin).not.toBe(second.runtime.runtimeOrigin);
      await first.close();
      expect(activeOrigins.has(second.runtime.runtimeOrigin)).toBe(true);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('projects a native lease into an explicit authenticated enrollment runtime', async () => {
    serveHomeFeatures(null);
    const release = vi.fn(async () => {});
    const shutdown = vi.fn(async () => {});
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async () => ({
        ensureHomeTunnel: async () => ({
          homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
          endpointId: 'a'.repeat(64),
          runtimeOrigin: 'http://127.0.0.1:48123',
          observedPath: 'relay' as const,
          status: 'ready' as const,
          release,
        }),
        shutdown,
      }),
      classifyFailure: () => ({ fallbackAllowed: false }),
    });

    expect(acquired.ok && acquired.runtime).toEqual({
      runtimeOrigin: 'http://127.0.0.1:48123',
      carrier: 'iroh',
      authenticatedCredentialDestination: { kind: 'iroh', endpointId: 'a'.repeat(64) },
    });
    if (!acquired.ok) throw new Error('expected acquired runtime');
    await acquired.close();
    expect(release).toHaveBeenCalledOnce();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('threads caller cancellation into the native Home tunnel acquisition boundary', async () => {
    serveHomeFeatures(null);
    const controller = new AbortController();
    const shutdown = vi.fn(async () => undefined);
    const observedSignals: Array<AbortSignal | undefined> = [];
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async () => ({
        ensureHomeTunnel: async (input) => {
          observedSignals.push(input.signal);
          return {
            homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
            endpointId: 'a'.repeat(64),
            runtimeOrigin: 'http://127.0.0.1:48123',
            observedPath: 'relay' as const,
            status: 'ready' as const,
            release: async () => undefined,
          };
        },
        shutdown,
      }),
      classifyFailure: () => ({ fallbackAllowed: false }),
    }, controller.signal);

    expect(acquired.ok).toBe(true);
    expect(observedSignals).toEqual([controller.signal]);
    controller.abort();
    expect(shutdown).not.toHaveBeenCalled();
    if (acquired.ok) await acquired.close();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('cancels a pending dedicated dial by shutting down the native endpoint', async () => {
    serveHomeFeatures(null);
    const controller = new AbortController();
    const boundary = nativeEnrollmentBoundary();
    let dialStarted!: () => void;
    let rejectDial!: (error: Error) => void;
    const started = new Promise<void>(resolve => { dialStarted = resolve; });
    const dial = new Promise<never>((_, reject) => { rejectDial = reject; });
    const native: NodeIrohNativeModule = {
      ...boundary,
      ensureHomeTunnel: () => { dialStarted(); return dial; },
      shutdownEndpoint: vi.fn(async () => {
        rejectDial(new IrohError('transport_closed', 'Endpoint closed'));
      }),
    };
    const acquired = acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async input => await createNodeIrohHomeTunnelSession({ ...input, native }),
      classifyFailure: classifyIrohHomeCarrierFailure,
    }, controller.signal);

    try {
      await started;
      controller.abort();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(native.shutdownEndpoint).toHaveBeenCalledOnce();
      await expect(acquired).resolves.toMatchObject({ ok: false });
      expect(native.shutdownEndpoint).toHaveBeenCalledOnce();
    } finally {
      rejectDial(new IrohError('transport_closed', 'Fixture stopped'));
      const result = await acquired;
      if (result.ok) await result.close();
    }
  });

  it('releases a borrowed dial after cancellation while leaving its endpoint active', async () => {
    serveHomeFeatures(null);
    const controller = new AbortController();
    const boundary = nativeEnrollmentBoundary();
    let dialStarted!: () => void;
    let finishDial!: () => void;
    let leaseReleased!: () => void;
    const started = new Promise<void>(resolve => { dialStarted = resolve; });
    const finish = new Promise<void>(resolve => { finishDial = resolve; });
    const released = new Promise<void>(resolve => { leaseReleased = resolve; });
    const native: NodeIrohNativeModule = {
      ...boundary,
      ensureHomeTunnel: async input => {
        dialStarted();
        await finish;
        return await boundary.ensureHomeTunnel(input);
      },
      releaseHomeTunnel: async () => { leaseReleased(); },
    };
    const session = await createNodeIrohHomeTunnelSession({ native, keylessEndpoint: 'account_client' });
    const unpublish = publishServerHttpRuntimeOrigin('http://127.0.0.1:48123', 'iroh', {
      descriptor: DESCRIPTOR, acquire: () => session.ensureHomeTunnel({ descriptor: DESCRIPTOR }),
    });
    const createSession = vi.fn(async () => { throw new Error('Expected the published endpoint'); });
    const acquired = acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession,
      classifyFailure: classifyIrohHomeCarrierFailure,
    }, controller.signal);
    try {
      await started;
      controller.abort();
      await expect(acquired).resolves.toMatchObject({ ok: false });
      finishDial();
      await released;
      expect(createSession).not.toHaveBeenCalled();
      expect(native.shutdownEndpoint).not.toHaveBeenCalled();
    } finally {
      finishDial();
      unpublish();
      await session.shutdown();
    }
  });

  it('always shuts down the native session when lease release fails', async () => {
    serveHomeFeatures(null);
    const releaseFailure = new Error('release failed');
    const release = vi.fn(async () => { throw releaseFailure; });
    const shutdown = vi.fn(async () => {});
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async () => ({
        ensureHomeTunnel: async () => ({
          homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
          endpointId: 'a'.repeat(64),
          runtimeOrigin: 'http://127.0.0.1:48123',
          observedPath: 'relay' as const,
          status: 'ready' as const,
          release,
        }),
        shutdown,
      }),
      classifyFailure: () => ({ fallbackAllowed: false }),
    });

    if (!acquired.ok) throw new Error('expected acquired runtime');
    await expect(acquired.close()).rejects.toBe(releaseFailure);
    expect(release).toHaveBeenCalledOnce();
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('reports both lease release and session shutdown failures after settling both', async () => {
    serveHomeFeatures(null);
    const releaseFailure = new Error('release failed');
    const shutdownFailure = new Error('shutdown failed');
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async () => ({
        ensureHomeTunnel: async () => ({
          homeServerIdentityId: DESCRIPTOR.homeServerIdentityId,
          endpointId: 'a'.repeat(64),
          runtimeOrigin: 'http://127.0.0.1:48123',
          observedPath: 'relay' as const,
          status: 'ready' as const,
          release: async () => { throw releaseFailure; },
        }),
        shutdown: async () => { throw shutdownFailure; },
      }),
      classifyFailure: () => ({ fallbackAllowed: false }),
    });

    if (!acquired.ok) throw new Error('expected acquired runtime');
    const failure = await acquired.close().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([releaseFailure, shutdownFailure]);
  });

  it('returns fail-closed and shuts down the native session when policy refuses fallback', async () => {
    serveHomeFeatures(null);
    const shutdown = vi.fn(async () => {});
    const acquired = await acquireTerminalAuthEnrollmentRuntime(DESCRIPTOR, {
      createSession: async () => ({
        ensureHomeTunnel: async () => { throw new Error('identity mismatch'); },
        shutdown,
      }),
      classifyFailure: () => ({ fallbackAllowed: false }),
    });

    expect(acquired).toMatchObject({ ok: false, reason: 'fail_closed' });
    expect(shutdown).toHaveBeenCalledOnce();
  });
});
