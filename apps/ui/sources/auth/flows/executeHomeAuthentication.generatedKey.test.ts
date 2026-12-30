import { setImmediate } from 'node:timers/promises';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AuthEntryProjectionV1 } from '@happier-dev/protocol/auth/entry';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { acquireHomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { fetchHomeAuthEntry } from '@/auth/entry/authEntryClient';
import { probeServerFeaturesAtUrl } from '@/sync/api/capabilities/serverFeaturesClient';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { finishLaunchCurtain, holdLaunchCurtain } from '@/boot/launchCurtain';
import { projectSessionBlockedSurfacePresentation } from '@/components/sessions/shell/sessionBlockedSurfaceState';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import sodium from '@/encryption/libsodium.lib';
import { prepareAccountEncryptionMigrateToE2eeKey } from '@/sync/ops/account/prepareAccountEncryptionMigrateToE2eeKey';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import type { RuntimeFetch } from '@/utils/system/runtimeFetch';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { computeAccountPqEnrollmentPredecessorInstallationId, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { readAccountPqSelfEnrollment, waitForAccountPqSelfEnrollment } from './accountPqSelfEnrollment';
import { executeHomeAuthentication } from './executeHomeAuthentication';
import { scheduleCreatedAccountPqEnrollment } from './scheduleCreatedAccountPqEnrollment';

installTokenStorageWebPlatformMocks();
const browserStorage = await vi.hoisted(async () => {
  // Real Home persistence captures its browser backend while the owner loads.
  const { installLocalStorageMock } =
    await import('@/auth/storage/tokenStorage.web.testHelpers');
  return { ...installLocalStorageMock(), backend: globalThis.localStorage };
});
const boundary = vi.hoisted(() => ({
  request: vi.fn<RuntimeFetch>(),
}));
const certificateBoundary = vi.hoisted(() => ({ origin: '', listening: false, lease: 0, unavailable: false }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
  homeClientCertificateNative: {
    async prepareBinding(origin: string) {
      if (origin === certificateBoundary.origin && certificateBoundary.unavailable) {
        return { status: 'failed', code: 'client_certificate_unavailable' };
      }
      return origin === certificateBoundary.origin
        ? { status: 'ready', bindingId: 'approved' }
        : { status: 'unbound' };
    },
    async startEndpoint() {
      certificateBoundary.listening = true;
      return { handle: `ordinary-auth-cert-${++certificateBoundary.lease}`, port: 49152, capability: 'approved-local-route' };
    },
    async stopEndpoint() { certificateBoundary.listening = false; },
    async isEndpointListening() { return certificateBoundary.listening; },
  },
}));
vi.mock('@/utils/system/runtimeFetch', () => {
  // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
  const mocked = {
    runtimeFetch: boundary.request,
    get runtimeFetchManualResponse() {
      return this.runtimeFetch;
    },
  };
  return mocked;
});
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

const homeUrl = 'https://plain-home.example.test';
const homeId = 'srv_plain_home';
const newAccountId = 'generated-account';
const e2eeBearerFor = (accountId: string) =>
  `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
const target = {
  kind: 'descriptor' as const,
  authority: 'trusted_enrollment' as const,
  descriptor: {
    v: 1 as const,
    homeServerIdentityId: homeId,
    canonicalServerUrl: homeUrl,
    revision: 1,
    endpoints: [{ kind: 'https' as const, url: homeUrl }],
  },
};
const provision = { id: 'provision', mode: 'keyed' } as const;
const request = {
  method: { id: 'key_challenge', enabledActions: [provision] },
  action: provision,
  execution: { kind: 'generated_key' },
  authority: { purpose: 'home', target },
  intendedHome: target,
} satisfies WelcomeAuthenticationMethod;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/**
 * The Home is the boundary: it records the signing identity and content-key binding
 * the device registers at `/v1/auth`, and reports the provisioned Account mode.
 */
function installHome(mode: 'plain' | 'e2ee', accountId = newAccountId, changeCohortOnFirstProof = false, origin = homeUrl): {
  registered: () => { publicKey: string; contentPublicKey: string };
  enrolled: () => boolean;
} {
  let registered: { publicKey: string; contentPublicKey: string } | null = null;
  let enrolled = false;
  let cohortChanged = false;
  boundary.request.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/features') {
      const features = createRootLayoutFeaturesResponse();
      return json({
        ...features,
        capabilities: {
          ...features.capabilities,
          auth: { ...features.capabilities.auth, keyChallenge: { v2: true } },
          serverIdentity: { serverIdentityId: homeId },
        },
      });
    }
    if (path === '/v1/auth/challenge')
      return json({
        challengeId: 'challenge-plain',
        nonce: 'nonce-plain',
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        audience: { origin, serverIdentityId: homeId },
      });
    if (path === '/v1/auth') {
      const body = JSON.parse(String(init?.body)) as {
        publicKey: string;
        contentPublicKey?: string;
      };
      if (!body.contentPublicKey)
        throw new Error('Expected a content-key binding at provisioning');
      registered = {
        publicKey: body.publicKey,
        contentPublicKey: body.contentPublicKey,
      };
      return json({ token: mode === 'e2ee' ? e2eeBearerFor(accountId) : 'plain-account-token' });
    }
    if (path === '/v1/account/encryption' && init?.method === 'PATCH') {
      if (!registered) throw new Error('Enrollment precedes Account creation');
      const { operation, mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = JSON.parse(String(init.body));
      const expected = { homeId, accountId, ed25519Pk: encodeBase64(decodeBase64(registered.publicKey), 'base64url') };
      if (changeCohortOnFirstProof && operation === 'enroll_pq') cohortChanged = true;
      const predecessorInstallations = cohortChanged
        ? [computeAccountPqEnrollmentPredecessorInstallationId('machine-admitted-during-proof', new Uint8Array(32).fill(2))]
        : [];
      const facts = { ...expected, predecessorInstallations };
      if (operation === 'prepare_pq_enrollment') {
        return json({ status: 'ready', ...facts });
      }
      const enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      enrolled = operation === 'enroll_pq' && await verifyAccountPqEnrollmentV1(enrollment, expected) !== null;
      return enrolled ? json({ status: 'enrolled', enrollment }) : json({ error: 'account_pq_enrollment_conflict' }, 409);
    }
    if (path === '/v1/account/encryption') return json({ mode, updatedAt: 1 });
    return new Response('{}', { status: 404 });
  });
  return {
    enrolled: () => enrolled,
    registered: () => {
      if (!registered) throw new Error('The device registered no Account keys');
      return registered;
    },
  };
}

/** The fingerprints the Home's currentness reports for those registered bindings. */
function registeredFingerprints(registered: {
  publicKey: string;
  contentPublicKey: string;
}) {
  return {
    expectedSigningKeyFingerprint:
      computeAccountEncryptionMigrateKeyFingerprintV1(
        decodeBase64(registered.publicKey),
      ),
    expectedContentKeyFingerprint:
      computeAccountEncryptionMigrateKeyFingerprintV1(
        decodeBase64(registered.contentPublicKey),
      ),
  };
}

async function provisionAccount(mode: 'plain' | 'e2ee') {
  const home = installHome(mode);
  const loginWithCredentials = vi.fn(async (_credentials: AuthCredentials) => ({
    kind: 'completed' as const,
  }));
  await executeHomeAuthentication({
    request,
    loginWithCredentials: loginWithCredentials as never,
    returnTo: '/',
  });
  expect(loginWithCredentials).toHaveBeenCalledTimes(1);
  return {
    credentials: loginWithCredentials.mock.calls[0]![0],
    registered: home.registered(),
  };
}

describe('generated-key provisioning on a Plain Home', () => {
  beforeEach(() => {
    // Shared UI setup replaces this global; keep the originally captured backend.
    vi.stubGlobal('localStorage', browserStorage.backend);
    browserStorage.store.clear();
    boundary.request.mockReset();
  });

  it.each(['consume', 'cancel'] as const)('uses the admitted HTTPS certificate from ordinary discovery until sign-in body %s', async (finish) => {
    certificateBoundary.origin = homeUrl;
    installHome('plain');
    const gateway = boundary.request.getMockImplementation()!;
    const allowBody = createDeferred<void>();
    const bodyStarted = createDeferred<void>();
    const controller = new AbortController();
    const { signal } = controller;
    let cancelledAtNetwork = false;
    const issued: string[] = [];
    boundary.request.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== 'http://127.0.0.1:49152'
          || new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'approved-local-route') {
        return new Response(null, { status: 400 });
      }
      issued.push(url.pathname);
      if (url.pathname === '/v1/auth/entry') {
        return json({
          v: 1, scope: { kind: 'home' }, state: 'ready',
          actions: [{
            kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed', origin: 'home',
            presentation: { displayName: 'Security key' },
          }],
          autoRedirect: null,
        } satisfies AuthEntryProjectionV1);
      }
      const response = await gateway(input, init);
      if (url.pathname !== '/v1/auth') return response;
      const body = new Uint8Array(await response.arrayBuffer());
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) {
          const requestSignal = init?.signal;
          const abort = () => {
            cancelledAtNetwork = true;
            stream.error(requestSignal?.reason);
          };
          requestSignal?.addEventListener('abort', abort, { once: true });
          bodyStarted.resolve();
          void allowBody.promise.then(() => {
            requestSignal?.removeEventListener('abort', abort);
            if (requestSignal?.aborted) return;
            if (!certificateBoundary.listening) return stream.error(new Error('Certificate route was closed before the body finished'));
            stream.enqueue(body);
            stream.close();
          });
        },
      }), { status: response.status, headers: response.headers });
    });
    const target = { endpointUrl: homeUrl, canonicalServerUrl: homeUrl, serverId: homeId, serverIdentityId: homeId };
    const acquired = await acquireAccountServiceAuthTransport({ ...target, signal });
    try {
      const [features, entry] = await Promise.all([
        probeServerFeaturesAtUrl({ ...target, ...acquired.transport, signal }),
        fetchHomeAuthEntry({ ...target, ...acquired.transport, signal }),
      ]);
      expect({ features: features.status, entry: entry.kind }).toEqual({ features: 'ready', entry: 'ready' });
      const loginWithCredentials = vi.fn(async (_credentials: AuthCredentials) => ({ kind: 'completed' as const }));
      const completion = executeHomeAuthentication({
        request, loginWithCredentials, returnTo: '/', transport: acquired.transport, signal,
      });
      try {
        await Promise.race([bodyStarted.promise, completion]);
        expect(issued).toEqual(expect.arrayContaining(['/v1/features', '/v1/auth/entry', '/v1/auth/challenge', '/v1/auth']));
        expect(certificateBoundary.listening).toBe(true);
        expect(loginWithCredentials).not.toHaveBeenCalled();
        if (finish === 'cancel') {
          controller.abort();
          expect(cancelledAtNetwork).toBe(true);
        }
      } finally {
        allowBody.resolve();
        await completion;
      }
      if (finish === 'cancel') {
        expect(loginWithCredentials).not.toHaveBeenCalled();
      } else {
        expect(loginWithCredentials).toHaveBeenCalledWith(
          expect.objectContaining({ token: 'plain-account-token' }), expect.anything(),
        );
      }
    } finally {
      certificateBoundary.origin = '';
      await acquired.close();
    }
    expect(certificateBoundary.listening).toBe(false);
  });

  it.each([false, true])('submits enrollment with the renewed bearer of the same sign-in (renewed before scheduling: %s)', async (renewBeforeEnrollment) => {
    const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
    const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
    const { deriveEd25519KeyPair } = await import('@happier-dev/protocol/crypto/ed25519');
    const prepareReceived = createDeferred<void>();
    const replyToPrepare = createDeferred<void>();

    const bearer = (jti: string, exp: number) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({
      sub: newAccountId, sid: 'generated-sign-in', jti, exp, tokenEpoch: 0,
      provenance: { v: 2, kind: 'account', authority: 'present_user', evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] },
    })), 'base64url')}.signature`;
    const now = Math.floor(Date.now() / 1000);
    const initialBearer = bearer('initial', now + 30 * 24 * 60 * 60);
    const renewedBearer = bearer('renewed', now + 30 * 24 * 60 * 60 + 1);
    const secret = new Uint8Array(32).fill(5);
    const original = { token: initialBearer, secret: encodeBase64(secret, 'base64url') };
    const signing = deriveEd25519KeyPair(secret);
    const expected = { homeId, accountId: newAccountId, ed25519Pk: encodeBase64(signing.publicKey, 'base64url') };
    signing.secretKey.fill(0);
    const scope = { serverUrl: homeUrl, serverId: homeId };
    expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, scope, original)).toBe(true);

    installHome('e2ee');
    const working = boundary.request.getMockImplementation()!;
    const operations: string[] = [];
    let preparedWithRenewedBearer = false;
    let submittedWithRenewedBearer = false;
    boundary.request.mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const authorization = new Headers(init?.headers).get('Authorization');
      if (path === '/v1/auth') {
        const proof = JSON.parse(String(init?.body));
        const replacesOriginal = authorization === `Bearer ${initialBearer}`
          && proof.requireExistingAccount === true && proof.expectedAccountId === newAccountId;
        return replacesOriginal ? json({ token: renewedBearer }) : json({ error: 'Invalid token' }, 401);
      }
      if (path !== '/v1/account/encryption' || init?.method !== 'PATCH') return await working(input, init);
      const { operation, mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = JSON.parse(String(init.body));
      operations.push(operation);
      const facts = { ...expected, predecessorInstallations: [] };
      if (operation === 'prepare_pq_enrollment') {
        preparedWithRenewedBearer = authorization === `Bearer ${renewedBearer}`;
        prepareReceived.resolve();
        await replyToPrepare.promise;
        return json({ status: 'ready', ...facts });
      }
      submittedWithRenewedBearer = authorization === `Bearer ${renewedBearer}`;
      const enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
      if (!submittedWithRenewedBearer) return json({ error: 'Invalid token' }, 401);
      if (!await verifyAccountPqEnrollmentV1(enrollment, expected)) return json({ error: 'Invalid proof' }, 400);
      return json({ status: 'enrolled', enrollment });
    });

    const renew = async () => {
      const renewed = await refreshStoredCredentialsForServer({ ...scope, credentials: original, force: true });
      expect(renewed?.token === renewedBearer).toBe(true);
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, scope);
      expect(stored?.token === renewedBearer && 'secret' in stored && stored.secret === original.secret).toBe(true);
    };
    if (renewBeforeEnrollment) await renew();
    const enrollment = enrollCreatedAccountPq({
      canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
    }, initialBearer);
    try {
      await Promise.race([prepareReceived.promise, enrollment]);
      expect(operations).toEqual(['prepare_pq_enrollment']);
      expect(preparedWithRenewedBearer).toBe(renewBeforeEnrollment);
      if (!renewBeforeEnrollment) await renew();
      replyToPrepare.resolve();
      await enrollment;
      expect(operations).toEqual(['prepare_pq_enrollment', 'enroll_pq']);
      expect(submittedWithRenewedBearer).toBe(true);
    } finally {
      replyToPrepare.resolve();
      await enrollment.catch(() => undefined);
    }
  });

  it('retires prepared enrollment when another sign-in replaces the original on the same Home', async () => {
    const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
    const { deriveEd25519KeyPair } = await import('@happier-dev/protocol/crypto/ed25519');
    const { resolveAuthCredentialsScopeKey } = await import('@/auth/storage/resolveAuthCredentialsScopeKey');
    const bearer = (sid: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({
      sub: newAccountId, sid, tokenEpoch: 0,
      provenance: { v: 2, kind: 'account', authority: 'present_user', evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] },
    })), 'base64url')}.signature`;
    const secret = new Uint8Array(32).fill(5);
    const original = { token: bearer('first-sign-in'), secret: encodeBase64(secret, 'base64url') };
    const replacement = { ...original, token: bearer('second-sign-in') };
    expect(resolveAuthCredentialsScopeKey(original) !== resolveAuthCredentialsScopeKey(replacement)).toBe(true);
    const signing = deriveEd25519KeyPair(secret);
    const ed25519Pk = encodeBase64(signing.publicKey, 'base64url');
    signing.secretKey.fill(0);
    const scope = { serverId: homeId };
    expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, scope, original)).toBe(true);

    const operations: string[] = [];
    boundary.request.mockImplementation(async (_input, init) => {
      const { operation } = JSON.parse(String(init?.body));
      operations.push(operation);
      if (operation !== 'prepare_pq_enrollment') return json({ error: 'Unexpected enrollment' }, 400);
      expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { ...scope, expectedCredentials: original }, replacement)).toBe(true);
      return json({ status: 'ready', homeId, accountId: newAccountId, ed25519Pk, predecessorInstallations: [] });
    });

    await enrollCreatedAccountPq({
      canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
    }, original.token);
    expect(operations).toEqual(['prepare_pq_enrollment']);
  });

  it('keeps the key it registered as historical material, so a later Plain → E2EE conversion proves it instead of asking to restore', async () => {
    const { credentials, registered } = await provisionAccount('plain');

    // Plain mode stays authoritative: the material is retained, never active.
    expect(credentials).toEqual({
      token: 'plain-account-token',
      secret: expect.any(String),
      custody: 'historical',
    });

    const prepared = await prepareAccountEncryptionMigrateToE2eeKey({
      credentials,
      ...registeredFingerprints(registered),
    });
    // The proof carries the very bindings the Home registered: no replacement keys,
    // and no keyless first-key re-authentication.
    expect(prepared.keyProof.publicKey).toBe(registered.publicKey);
    expect(prepared.keyProof.contentPublicKey).toBe(
      registered.contentPublicKey,
    );
    expect(prepared.requiresExternalAuthProof).toBe(false);
  });

  it.each([
    { entry: 'descriptor', accepted: true },
    { entry: 'descriptor', accepted: false },
    { entry: 'saved_profile', accepted: true },
    { entry: 'saved_profile', accepted: false },
  ] as const)('only posts key provisioning with accepted hosted Terms ($entry, accepted: $accepted)', async ({ entry, accepted }) => {
    const origin = 'https://api.happier.dev';
    installHome('plain', newAccountId, false, origin);
    const descriptor = { ...target.descriptor,
      canonicalServerUrl: origin, endpoints: [{ kind: 'https' as const, url: origin }],
    };
    const hostedTarget = entry === 'descriptor'
      ? { ...target, descriptor }
      : { kind: 'saved_profile' as const, profileRef: (await adoptHomeProfile({
          descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation',
        })).id };
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockImplementationOnce(config => {
      const props = config.props as { onDecision: (accepted: boolean) => void };
      props.onDecision(accepted);
      return 'hosted-terms';
    });
    const signIn = vi.fn(async (_credentials: AuthCredentials) => ({ kind: 'completed' as const }));
    await executeHomeAuthentication({
      request: { ...request, authority: { purpose: 'home', target: hostedTarget }, intendedHome: hostedTarget },
      loginWithCredentials: signIn, returnTo: '/',
    });
    const registrations = boundary.request.mock.calls.filter(([url, init]) =>
      String(url) === `${origin}/v1/auth` && init?.method === 'POST');
    expect(registrations.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(accepted
      ? [expect.objectContaining({ termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } })] : []);
    expect(signIn).toHaveBeenCalledTimes(accepted ? 1 : 0);
  });

  it('lets the page that shows the wait try again with the same key, and never registers it twice', async () => {
    const home = installHome('plain');
    const working = boundary.request.getMockImplementation()!;
    const failures = new Set(['/v1/auth/challenge', '/v1/account/encryption']);
    boundary.request.mockImplementation(async (input, init) => {
      if (failures.delete(new URL(String(input)).pathname)) throw new TypeError('Failed to fetch');
      return await working(input, init);
    });
    const loginWithCredentials = vi.fn(async (_credentials: AuthCredentials) => ({ kind: 'completed' as const }));
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.alert).mockClear();
    const seen: Array<string | null> = [];
    await executeHomeAuthentication({
      request, loginWithCredentials: loginWithCredentials as never, returnTo: '/',
      progress: { started: () => seen.push('started'), failed: async (message) => { seen.push(message); return true; } },
    });
    expect(seen).toEqual(['started', null, null]);
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(loginWithCredentials).toHaveBeenCalledTimes(1);
    expect(boundary.request.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/auth')).toHaveLength(1);
    expect(home.registered().publicKey).toEqual(expect.any(String));
  });

  it('admits the certificate again for each try and keeps no listener once sign-up ends', async () => {
    installHome('plain');
    const working = boundary.request.getMockImplementation()!;
    let refused = false;
    certificateBoundary.origin = homeUrl;
    const firstLease = certificateBoundary.lease;
    boundary.request.mockImplementation(async (input, init) => {
      // Only the running listener answers; a try that kept the first one would reach a stopped endpoint.
      if (!certificateBoundary.listening || new URL(String(input)).origin !== 'http://127.0.0.1:49152') return json({}, 400);
      if (new URL(String(input)).pathname === '/v1/auth/challenge' && !refused) {
        refused = true;
        throw new TypeError('Failed to fetch');
      }
      return await working(input, init);
    });
    const loginWithCredentials = vi.fn(async (_credentials: AuthCredentials) => ({ kind: 'completed' as const }));
    try {
      await executeHomeAuthentication({
        request, loginWithCredentials: loginWithCredentials as never, returnTo: '/',
        progress: { started: () => {}, failed: async () => true },
      });
      expect(loginWithCredentials).toHaveBeenCalledTimes(1);
      expect(certificateBoundary.lease - firstLease).toBe(2);
      expect(certificateBoundary.listening).toBe(false);
    } finally {
      certificateBoundary.origin = '';
    }
  });

  it('signs nobody in when the person leaves a failed wait', async () => {
    installHome('plain');
    boundary.request.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    const loginWithCredentials = vi.fn();
    const failed = vi.fn(async () => false);
    await executeHomeAuthentication({
      request, loginWithCredentials: loginWithCredentials as never, returnTo: '/',
      progress: { started: () => {}, failed },
    });
    expect(failed).toHaveBeenCalledTimes(1);
    expect(loginWithCredentials).not.toHaveBeenCalled();
  });

  it.each(['declines Retry', 'leaves the page that shows the wait', 'closes the App screen'] as const)(
    'shows the only copy of the key of an Account the Home already made when the person %s', async (exit) => {
      const home = installHome('e2ee');
      const working = boundary.request.getMockImplementation()!;
      const controller = new AbortController();
      boundary.request.mockImplementation(async (input, init) => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption') return await working(input, init);
        if (exit === 'closes the App screen') controller.abort();
        throw new TypeError('Failed to fetch');
      });
      const { Modal } = await import('@/modal');
      const shown: Uint8Array[] = [];
      vi.mocked(Modal.show).mockImplementationOnce(((modal: { props: { secret: Uint8Array; onSaved: () => Promise<void> } }) => {
        shown.push(modal.props.secret.slice());
        void modal.props.onSaved();
        return 'recovery-key';
      }) as never);
      const loginWithCredentials = vi.fn();
      await executeHomeAuthentication({
        request, loginWithCredentials: loginWithCredentials as never, returnTo: '/', signal: controller.signal,
        ...(exit === 'leaves the page that shows the wait'
          ? { progress: { started: () => {}, failed: async () => false } } : {}),
      });
      expect(loginWithCredentials).not.toHaveBeenCalled();
      // The key shown is the one the Home registered for the new Account.
      expect(shown.map(secret => encodeBase64(sodium.crypto_sign_seed_keypair(secret).publicKey))).toEqual([home.registered().publicKey]);
    });

  it.each([
    { lost: 'no answer', afterwards: 'answers', member: true, wait: false },
    { lost: 'a cut answer', afterwards: 'answers', member: true, wait: false },
    { lost: 'a gateway error', afterwards: 'answers', member: true, wait: false },
    { lost: 'its proof counted as used', afterwards: 'answers', member: true, wait: false },
    { lost: 'its proof counted as used', afterwards: 'answers', member: false, wait: false },
    { lost: 'its proof counted as used', afterwards: 'stays silent', member: true, wait: false },
    { lost: 'no answer', afterwards: 'answers', member: true, wait: true },
    { lost: 'no answer', afterwards: 'stays silent', member: true, wait: false },
    { lost: 'no answer', afterwards: 'answers', member: false, wait: false },
  ] as const)(
    'keeps the new key when the answer to accepting an invitation is lost ($lost, Home afterwards $afterwards, member $member, page with a wait $wait)',
    async ({ lost, afterwards, member, wait }) => {
      const home = installHome('e2ee');
      const working = boundary.request.getMockImplementation()!;
      const redemptions: Array<Record<string, unknown>> = [];
      boundary.request.mockImplementation(async (input, init, onIssued?: () => void) => {
        onIssued?.();
        const path = new URL(String(input)).pathname;
        if (redemptions.length > 0 && afterwards === 'stays silent') throw new TypeError('Failed to fetch');
        if (path !== '/v1/auth') return await working(input, init);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        redemptions.push(body);
        if (redemptions.length > 1) {
          return member ? await working(input, init) : json({ error: 'account-not-found' }, 401);
        }
        if (member) await working(input, init);
        if (lost === 'a cut answer') return new Response('{"token":', { status: 200 });
        if (lost === 'a gateway error') return json({ error: 'bad gateway' }, 502);
        // The browser sent the same request again by itself after the connection closed; the App sees only this answer.
        if (lost === 'its proof counted as used') return json({ error: 'Invalid signature' }, 401);
        throw new TypeError('Failed to fetch');
      });
      const { Modal } = await import('@/modal');
      const shown: Uint8Array[] = [];
      vi.mocked(Modal.show).mockReset();
      vi.mocked(Modal.show).mockImplementation(((modal: { props: { secret: Uint8Array; onSaved: () => Promise<void> } }) => {
        shown.push(modal.props.secret.slice());
        void modal.props.onSaved();
        return 'recovery-key';
      }) as never);
      const loginWithCredentials = vi.fn(async (_credentials: AuthCredentials) => ({ kind: 'completed' as const }));
      const onAuthenticated = vi.fn();
      const failed = vi.fn(async () => false);
      const outcome = await executeHomeAuthentication({
        request, loginWithCredentials: loginWithCredentials as never, returnTo: '/', onAuthenticated,
        teamAdmission: { teamId: 'team-1', invitationToken: 'invitation-1' },
        ...(wait ? { progress: { started: () => {}, failed } } : {}),
      });

      expect(redemptions[0]).toMatchObject({ admission: { kind: 'team_invitation' } });
      // Looking for the key again never spends the invitation or makes another Account.
      for (const later of redemptions.slice(1)) {
        expect(later).toMatchObject({ publicKey: redemptions[0]!.publicKey, requireExistingAccount: true });
        expect(later).not.toHaveProperty('admission');
      }
      const signedIn = member && afterwards === 'answers';
      expect(loginWithCredentials).toHaveBeenCalledTimes(signedIn ? 1 : 0);
      if (signedIn) {
        const credentials = loginWithCredentials.mock.calls[0]?.[0];
        if (!credentials || !('secret' in credentials) || !credentials.secret) throw new Error('Expected the retained sign-in key');
        const kept = decodeBase64(credentials.secret, 'base64url');
        expect(encodeBase64(sodium.crypto_sign_seed_keypair(kept).publicKey)).toBe(home.registered().publicKey);
        // Whether the seat still waits for approval was in the lost answer; the Team's own page asks.
        expect(onAuthenticated.mock.calls[0]![0]).not.toHaveProperty('teamId');
        expect(failed).not.toHaveBeenCalled();
      } else {
        expect(outcome).toMatchObject({ kind: 'sign_in_failed' });
      }
      expect(shown.map(secret => encodeBase64(sodium.crypto_sign_seed_keypair(secret).publicKey)))
        .toEqual(afterwards === 'stays silent' ? [home.registered().publicKey] : []);
    });

  it('still fails closed with restore_required on a device that lacks the registered material', async () => {
    const { registered } = await provisionAccount('plain');

    // A token-only device (QR-joined, or one that converted to Plain and forgot its key).
    await expect(
      prepareAccountEncryptionMigrateToE2eeKey({
        credentials: { token: 'plain-account-token' },
        ...registeredFingerprints(registered),
      }),
    ).rejects.toMatchObject({ code: 'restore_required' });
  });

  it('registers the E2EE content binding without building a disposable Encryption runtime', async () => {
    const { Encryption } = await import('@/sync/encryption/encryption');
    const create = vi.spyOn(Encryption, 'create');
    try {
      const { credentials, registered } = await provisionAccount('e2ee');
      expect(credentials).toEqual({ token: e2eeBearerFor(newAccountId), secret: expect.any(String) });
      expect(registered.contentPublicKey).toEqual(expect.any(String));
      expect(create.mock.calls.length).toBe(0);
    } finally {
      create.mockRestore();
    }
  });

  it('offers setup again when the new Account enrollment transport is unavailable', async () => {
    const accountId = 'created-with-enrollment-retry';
    const home = installHome('e2ee', accountId);
    const loginWithCredentials = async (credentials: AuthCredentials) => {
      expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, credentials)).toBe(true);
      return { kind: 'completed' as const };
    };
    await executeHomeAuthentication({ request, loginWithCredentials, returnTo: '/' });
    const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
    if (!credentials) throw new Error('Expected the new Account to be signed in');

    const runEnrollment = () => scheduleCreatedAccountPqEnrollment({
      canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
    }, credentials.token, () => acquireHomeAuthenticationTransport({
      runtimeOrigin: homeUrl, certificateScope: 'home',
    }));
    const presentSetup = (viewerAccountId = accountId) => projectSessionBlockedSurfacePresentation(
      { kind: 'content_blocked', availability: 'recipient_encryption_setup_required' },
      { collaborationAvailable: true, selfEnrollment: readAccountPqSelfEnrollment({ serverId: homeId, accountId: viewerAccountId }) },
    );
    finishLaunchCurtain();
    certificateBoundary.origin = homeUrl;
    certificateBoundary.unavailable = true;
    try {
      const firstAttempt = runEnrollment();
      expect(presentSetup().action).toBeNull();
      expect(presentSetup('other-account').action?.intent).toBe('account_encryption_setup');
      await firstAttempt;
      expect(home.enrolled()).toBe(false);
      expect(presentSetup().action?.intent).toBe('account_encryption_setup');

      certificateBoundary.unavailable = false;
      await runEnrollment();
      expect(home.enrolled()).toBe(true);
      expect(readAccountPqSelfEnrollment({ serverId: homeId, accountId })).toEqual({ status: 'enrolled' });
      expect(presentSetup()).toMatchObject({ kind: 'unavailable', iconName: 'key' });
      expect(presentSetup('other-account').action?.intent).toBe('account_encryption_setup');
      expect(certificateBoundary.listening).toBe(false);
    } finally {
      certificateBoundary.origin = '';
      certificateBoundary.unavailable = false;
    }
  });

  it('follows the newest enrollment when either Account setup finishes first', async () => {
    finishLaunchCurtain();
    for (const firstFinisher of ['older', 'newer'] as const) {
      const accountId = `overlapping-setup-${firstFinisher}`;
      const home = installHome('e2ee', accountId);
      const loginWithCredentials = async (credentials: AuthCredentials) => {
        expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, credentials)).toBe(true);
        return { kind: 'completed' as const };
      };
      await executeHomeAuthentication({ request, loginWithCredentials, returnTo: '/' });
      const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
      if (!credentials) throw new Error('Expected the new Account to be signed in');

      const scope = { serverId: homeId, accountId };
      const target = { canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId };
      const olderHome = createDeferred<null>();
      const newerHome = createDeferred<typeof target>();
      const older = scheduleCreatedAccountPqEnrollment({ serverId: homeId, resolveHome: () => olderHome.promise }, credentials.token);
      expect(readAccountPqSelfEnrollment(scope)).toEqual({ status: 'enrolling' });
      let settled = false;
      const waiting = waitForAccountPqSelfEnrollment(scope).then(() => { settled = true; });
      const newer = scheduleCreatedAccountPqEnrollment({ serverId: homeId, resolveHome: () => newerHome.promise }, credentials.token);
      try {
        if (firstFinisher === 'older') {
          olderHome.resolve(null);
          await older;
          await setImmediate();
          expect.soft(settled, 'the retired run completed first').toBe(false);
          expect.soft(readAccountPqSelfEnrollment(scope)).toEqual({ status: 'enrolling' });
        }
        newerHome.resolve(target);
        await newer;
        await setImmediate();
        expect.soft(settled, 'the current run completed').toBe(true);
        expect(home.enrolled()).toBe(true);
      } finally {
        olderHome.resolve(null);
        newerHome.resolve(target);
        await Promise.all([older, newer, waiting]);
      }
      expect.soft(readAccountPqSelfEnrollment(scope)).toEqual({ status: 'enrolled' });
    }
  });

  it('re-prepares enrollment after launch if an installation joins during the first proof', async () => {
    const home = installHome('e2ee', 'created-after-launch', true);
    let curtainUp = true;
    vi.stubGlobal('document', { documentElement: { classList: {
      contains: (name: string) => curtainUp && name === 'launch-planet',
      remove: () => { curtainUp = false; },
    } } });
    const releaseLaunchHold = holdLaunchCurtain();
    const enrollmentRequests = () => boundary.request.mock.calls.filter(([url, init]) =>
      new URL(String(url)).pathname === '/v1/account/encryption' && init?.method === 'PATCH');
    try {
      const loginWithCredentials = async (credentials: AuthCredentials) => {
        expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, credentials)).toBe(true);
        expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId })).toMatchObject(credentials);
        scheduleCreatedAccountPqEnrollment({
          canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
        }, credentials.token);
        return { kind: 'completed' as const };
      };
      expect(enrollmentRequests()).toHaveLength(0);
      await executeHomeAuthentication({ request, loginWithCredentials, returnTo: '/' });
      expect(enrollmentRequests()).toHaveLength(0);
      finishLaunchCurtain();
      await vi.waitFor(() => expect(home.enrolled()).toBe(true));
      expect(enrollmentRequests().map(([, init]) => JSON.parse(String(init?.body)).operation)).toEqual([
        'prepare_pq_enrollment', 'enroll_pq', 'prepare_pq_enrollment', 'enroll_pq',
      ]);
    } finally {
      releaseLaunchHold();
      vi.unstubAllGlobals();
    }
  });

});
