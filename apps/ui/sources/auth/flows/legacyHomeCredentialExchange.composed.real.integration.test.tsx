import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import React from 'react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import { createReleasedTokenGenerator } from '../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { encodePasswordCredentialFieldV1, PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { installProductionPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { HomeSettingsProjectionV1Schema } from '@happier-dev/protocol/home/governance';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';
import { createPendingMachineContentRootState } from '@/dev/testkit/fixtures/pendingMachineContentRoot';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '../../../../server/sources/testkit/lightSqliteHarness';
import { authRoutes } from '../../../../server/sources/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { sessionPendingRoutes } from '../../../../server/sources/app/api/routes/session/pendingRoutes';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { registerHomeSettingsRoutes } from '../../../../server/sources/app/api/routes/home/homeSettingsRoutes';
import { registerTeamRoutes } from '../../../../server/sources/app/teams/registerTeamRoutes';
import { homeDomainActionPathForMethod } from '../../../../server/sources/app/api/routes/actions/homeDomainActionRoute';
import { createInferredTailscaleAddress } from '../../../../server/sources/testkit/inferredTailscaleAddress';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { enableMonitoring } from '../../../../server/sources/app/api/utils/enableMonitoring';
import type { Fastify as HomeApp } from '../../../../server/sources/app/api/types';
import { db as homeDb } from '../../../../server/sources/storage/db';
import { hashPasswordMaterial } from '../../../../server/sources/app/auth/password/passwordMaterialVerifier';
import { persistTerminalEnrollmentCredential } from '../../../../cli/src/auth/persistTerminalEnrollmentCredential';
import { renewStoredCredentialsForActiveHome } from '../../../../cli/src/auth/refreshStoredCredentials';
import { applyTerminalAuthRequestExpiry, createTerminalPairingAuthentication, openTerminalProvisioningResponse } from '../../../../cli/src/auth/terminalProvisioningResponse';
import { claimTerminalAuthRequest, createTerminalAuthRequest } from '../../../../cli/src/auth/terminalAuthEnrollmentClient';
import { fetchAccountEncryptionCurrentnessFromServer } from '../../../../cli/src/api/client/accountEncryptionCurrentness';
import { encodeBase64 as encodeCliBase64, encryptLegacy } from '../../../../cli/src/api/encryption';
import { configuration as cliConfiguration } from '../../../../cli/src/configuration';
import { upgradeOwnMachineContentRoot } from '../../../../cli/src/daemon/identity/upgradeMachineContentRoot';
import { withConfiguredDaemonTestHome } from '../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readStoredCredentials, saveHttpHomeIdentityId, writeCredentialsDataKey } from '../../../../cli/src/persistence';

installTokenStorageWebPlatformMocks();
const { renderScreen } = await import('@/dev/testkit');
const { initializeAuthRouteRuntimeForTests } =
  await import('@/dev/testkit/harness/authRouteRuntimeHarness');
await initializeAuthRouteRuntimeForTests();
const { AuthProvider, getCurrentAuth } =
  await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { adoptHomeProfile, setActiveServerId } =
  await import('@/sync/domains/server/serverProfiles');
const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
const { approveTerminalPairing } = await import('@/auth/terminal/approveTerminalPairing');
const { buildEstablishedHomeTransportDescriptor, resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
const { Modal } = await import('@/modal');
const { createServerFetchAtEndpoint, serverFetch } =
  await import('@/sync/http/client');
const { decodeBase64, encodeBase64 } = await import('@/encryption/base64');
const { Encryption } = await import('@/sync/encryption/encryption');
const { parseToken, parseTokenPayload } =
  await import('@/utils/auth/parseToken');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { disconnectActiveServerConnection, isAppliedActiveServerCredentialAdmitted, restoreConnectionToActiveServer, retryActiveServerConnection, switchConnectionToActiveServer } =
  await import('@/sync/runtime/orchestration/connectionManager');
const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
const { executeOriginalAccountMachineAction, readOriginalAccountActionAuthentication } = await import('@/sync/api/externalActionAccountTransport');
const { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
const { ensureRecoveryAccountPqRecipientAtHome } = await import('./enrollCreatedAccountPq');
const { exchangeLegacyHomeCredentialOnce } =
  await import('./legacyHomeCredentialExchange');
const { fetchAccountEncryptionCurrentness } =
  await import('@/sync/api/account/apiAccountEncryptionMode');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { deliverSessionMessageToAccountPending } = await import('@/sync/ops/actions/sessionMessageDelivery');
const { captureHomeCredentialReadSuccessor } = await import('@/sync/runtime/orchestration/homeAccountChange');

type StoredCredentials = Awaited<
  ReturnType<typeof TokenStorage.getCredentialsForServerUrl>
>;

const homeUrl = 'https://legacy-exchange-home.test';
const homeIdentity = 'srv_legacy_exchange_home';
const otherUrl = 'https://legacy-exchange-other.test';
/** A second address served by the same Home process. */
const movedUrl = 'https://legacy-exchange-moved.test';
const teamsListPath = homeDomainActionPathForMethod('teams.list', 'POST');
const integrationTimeout = 120_000;

let database: LightSqliteHarness;
let app: HomeApp;
/** The same Home over a real socket, for the CLI. */
let listeningUrl: string;
let storage: ReturnType<typeof installLocalStorageMock> | undefined;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let releasedTokenGenerator: Awaited<
  ReturnType<typeof createReleasedTokenGenerator>
>;
const requests: Array<{ path: string; status: number }> = [];
/** Lets a case act at the exact network boundary (refuse, fail, or race a request). */
let intercept:
  | ((path: string, url: URL, init: RequestInit | undefined) => Promise<Response | null> | Response | null)
  | null = null;
/** Sync enrolls the Account's post-quantum proof key once it applies a sign-in. Null: this Home can't enroll now. */
let enrollment: (() => Promise<void>) | null = null;
let otherDeviceToken: string | null = null;

beforeAll(async () => {
  database = await createLightSqliteHarness({
    tempDirPrefix: 'happier-legacy-cred-exchange-',
    initAuth: true,
    initEncrypt: true,
    env: {
      AUTH_REQUIRED_LOGIN_PROVIDERS: '',
      // Policy changes apply at the next sign-in, not after a cached eligibility answer.
      AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_PUBLIC_SERVER_URL: homeUrl,
      HAPPIER_SERVER_IDENTITY_ID: homeIdentity,
      HAPPIER_FEATURE_TEAMS__ENABLED: '1',
    },
  });
  app = createAuthenticatedTestApp({ authentication: 'real' });
  enableMonitoring(app);
  authRoutes(app);
  featuresRoutes(app);
  accountRoutes(app);
  registerHomeSettingsRoutes(app, { authEmailDelivery: {
    async isReady() { return false; },
    async deliver() { return { status: 'failed', reason: 'not_configured', detail: 'No mail transport in this fixture' }; },
  } });
  registerTeamRoutes(app, process.env);
  machinesRoutes(app);
  sessionRoutes(app);
  sessionPendingRoutes(app);
  listeningUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  // The exact released 0.2 signer shape: `createToken(accountId)` without a provenance marker.
  releasedTokenGenerator = await createReleasedTokenGenerator({
    service: 'handy',
    seed: process.env.HANDY_MASTER_SECRET!,
  });
}, integrationTimeout);

beforeEach(() => {
  storage = installLocalStorageMock();
  requests.length = 0;
  intercept = null;
  enrollment = null;
  otherDeviceToken = null;
  setRuntimeFetch(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== homeUrl && url.origin !== movedUrl && url.origin !== listeningUrl) {
      requests.push({ path: `${url.origin}${url.pathname}`, status: 503 });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    }
    if (url.pathname === '/v1/account/encryption' && init?.method === 'PATCH'
      && new Headers(init.headers).get('authorization') !== `Bearer ${otherDeviceToken}`) {
      if (!enrollment) return Response.json({ error: 'unavailable' }, { status: 503 });
      await enrollment();
    }
    const intercepted = await intercept?.(url.pathname, url, init);
    if (intercepted) {
      requests.push({ path: url.pathname, status: intercepted.status });
      return intercepted;
    }
    const result = await app.inject({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      url: url.pathname + url.search,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), host: url.host },
      ...(init?.body ? { payload: String(init.body) } : {}),
    });
    requests.push({ path: url.pathname, status: result.statusCode });
    return new Response(result.body, {
      status: result.statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  });
});

afterEach(async () => {
  await screen?.unmount();
  screen = undefined;
  await disconnectActiveServerConnection();
  setRuntimeFetch(async () => new Response('{}', { status: 404 }));
  database.resetEnv();
  storage?.restore();
  storage = undefined;
});

afterAll(async () => {
  await app?.close();
  await database?.close();
});

async function focusHome(identity = homeIdentity, url = homeUrl) {
  const home = await adoptHomeProfile({
    descriptor: {
      v: 1,
      homeServerIdentityId: identity,
      canonicalServerUrl: url,
      revision: 1,
      endpoints: [{ kind: 'https', url }],
    },
    source: 'manual',
    descriptorAuthority: 'current_connection_observation',
  });
  await setActiveServerId(home.id, { scope: 'device' });
  return home;
}

/** A real sign-in with a stored bearer signed without a provenance marker. */
async function seedReleasedAccount(homeId: string) {
  const secret = nacl.randomBytes(32);
  const current = await authGetTokenAtEndpoint({
    endpointUrl: homeUrl,
    serverId: homeId,
    serverIdentityId: homeIdentity,
    secret,
  });
  const accountId = parseToken(current.token);
  // The Account is from before the upgrade: this Home still accepts its unrecorded sign-ins.
  await homeDb.account.update({ where: { id: accountId }, data: { legacySignInsRevoked: false } });
  const legacyToken = await releasedTokenGenerator.new({
    user: accountId,
    extras: { tokenEpoch: 0 },
  });
  const credentials = {
    token: legacyToken,
    secret: encodeBase64(secret, 'base64url'),
  };
  expect(
    await TokenStorage.setCredentialsForServerUrl(
      homeUrl,
      { serverId: homeId },
      credentials,
    ),
  ).toBe(true);
  requests.length = 0;
  return { accountId, secret, credentials, currentToken: current.token };
}

/** The same person's second device: its own sign-in, the same recovery key. */
async function enrollFromAnotherDevice(homeId: string, released: Awaited<ReturnType<typeof seedReleasedAccount>>) {
  otherDeviceToken = released.currentToken;
  const request = createServerFetchAtEndpoint({
    endpointUrl: homeUrl, serverId: homeId,
    credentials: { token: released.currentToken, secret: released.credentials.secret },
  });
  await ensureRecoveryAccountPqRecipientAtHome(
    (path, init, consume) => request(path, init, { retry: 'none' }, consume),
    { homeId: homeIdentity, accountId: released.accountId, recoverySecret: released.secret, credentialIsCurrent: async () => true },
  );
}

async function isEnrolled(accountId: string) {
  const { pqSigningPublicKey } = await homeDb.account.findUniqueOrThrow({
    where: { id: accountId }, select: { pqSigningPublicKey: true },
  });
  return pqSigningPublicKey !== null;
}

async function readAccountIssuance(accountId: string) {
  const [signIns, notices] = await Promise.all([
    homeDb.accountSignIn.findMany({
      where: { accountId }, select: { id: true, kind: true, method: true }, orderBy: { id: 'asc' },
    }),
    homeDb.artifact.findMany({
      where: { accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
      select: { id: true }, orderBy: { id: 'asc' },
    }),
  ]);
  return { signIns, notices };
}

async function waitForFixtureSignupIssuance(accountId: string) {
  // The fixture uses an ordinary current signup before seeding its unrecorded predecessor bearer.
  return await vi.waitFor(async () => {
    const issuance = await readAccountIssuance(accountId);
    expect(issuance.signIns).toEqual([expect.objectContaining({ kind: 'account', method: 'key_challenge' })]);
    expect(issuance.notices).toHaveLength(1);
    return issuance;
  }, { timeout: integrationTimeout });
}

function readLegacy(token: string) {
  return readAuthTokenProvenance(parseTokenPayload(token), {
    allowLegacyHome: true,
  });
}

async function teamsListStatus(
  homeId: string,
  credentials: NonNullable<StoredCredentials>,
) {
  const request = createServerFetchAtEndpoint({
    endpointUrl: homeUrl,
    serverId: homeId,
    credentials,
  });
  const response = await request(
    teamsListPath,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, scope: 'member', archived: 'active' }),
    },
    { retry: 'none' },
  );
  return {
    status: response.status,
    error: response.ok
      ? null
      : ((await response.json()) as { error?: string }).error,
  };
}

async function ordinaryHomeStatus(
  homeId: string,
  credentials: NonNullable<StoredCredentials>,
) {
  const request = createServerFetchAtEndpoint({
    endpointUrl: homeUrl,
    serverId: homeId,
    credentials,
  });
  return (
    await request(
      '/v1/account/encryption',
      { method: 'GET' },
      { retry: 'none' },
    )
  ).status;
}

/**
 * The connection owner applies the focused Home's stored credential. A successful apply is its
 * positive admission (Account currentness read with these credentials); a refused one is not.
 */
async function admitStoredCredential(options: Readonly<{ mayRefuse?: true }> = {}) {
  requests.length = 0;
  const applied = switchConnectionToActiveServer();
  if (options.mayRefuse) await applied.catch(() => null);
  else await applied;
}

const authPaths = () =>
  requests.filter(
    (row) => row.path === '/v1/auth/challenge' || row.path === '/v1/auth',
  );

// This fixture creates an Account without enrolling a post-quantum verifier.
const classicalExchange = [
  { path: '/v1/auth/challenge', status: 200 },
  { path: '/v1/auth', status: 401 },
  { path: '/v1/auth/challenge', status: 200 },
  { path: '/v1/auth', status: 200 },
];

async function captureMachineRead(homeId: string, accountId: string, credentials: NonNullable<StoredCredentials>) {
  const { resolveScopedMachineTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
  const transport = await resolveScopedMachineTransport({
    serverId: homeId, serverUrl: homeUrl, credentials, accountId,
    expectedAccountMode: 'e2ee', machineId: 'renewal-machine',
    // The test Home owns issuance and renewal. The selected Machine row is the remote fixture.
    observedMachine: {
      id: 'renewal-machine', managedMachineRef: null, metadata: null, metadataVersion: 1,
      daemonState: null, daemonStateVersion: 1, dataEncryptionKey: null, storageMode: 'e2ee',
    },
  });
  const context = transport?.context;
  if (!context) throw new Error('Expected to admit the current Machine transport');
  expect(context.isCurrent()).toBe(true);
  return context;
}

describe('stored sign-ins through public address changes', () => {
  beforeEach(() => {
    database.resetEnv({ HAPPIER_CANONICAL_SERVER_URL: listeningUrl, HAPPIER_PUBLIC_SERVER_URL: '' });
  });

  async function changePublicAddress(token: string, address: string | null) {
    const post = (action: 'home.settings.get' | 'home.settings.set', payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: homeDomainActionPathForMethod(action, 'POST'),
        headers: { authorization: `Bearer ${token}` }, payload });
    const read = await post('home.settings.get', {});
    expect(read.statusCode, 'read Home settings').toBe(200);
    const { revision } = HomeSettingsProjectionV1Schema.parse(read.json());
    const changed = await post('home.settings.set', { expectedRevision: revision, values: { HAPPIER_PUBLIC_SERVER_URL: address } });
    expect(changed.statusCode, 'save the Home public address').toBe(200);
    expect(HomeSettingsProjectionV1Schema.parse(changed.json()).entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'HAPPIER_CANONICAL_SERVER_URL', value: listeningUrl, fixed: true }),
      expect.objectContaining({ key: 'HAPPIER_PUBLIC_SERVER_URL', value: address }),
    ]));
  }

  async function signInFromAddress(serverId: string, endpointUrl: string, secret: Uint8Array, requireExistingAccount = false) {
    const issued = await authGetTokenAtEndpoint({ endpointUrl, serverId, serverIdentityId: homeIdentity, secret, requireExistingAccount });
    const credentials = { token: issued.token, secret: encodeBase64(secret, 'base64url') };
    expect(await TokenStorage.setCredentialsForServerUrl(endpointUrl, { serverId }, credentials)).toBe(true);
    return credentials;
  }

  async function verifyAppRenewal(
    serverId: string, endpointUrl: string, control: { sub: string; sid: string }, runtimeOrigin = endpointUrl,
  ) {
    const current = await TokenStorage.getCredentialsForServerUrl(endpointUrl, { serverId });
    if (!current) throw new Error('The App lost the stored sign-in');
    const renewed = await refreshStoredCredentialsForServer({ serverUrl: endpointUrl, serverId, credentials: current, runtimeOrigin, force: true });
    const reopened = await TokenStorage.getCredentialsForServerUrl(endpointUrl, { serverId });
    if (!renewed || !reopened) throw new Error('The App did not reopen its renewed sign-in');
    expect(reopened.token === renewed.token && renewed.token !== current.token, 'the App persisted a new bearer').toBe(true);
    expect({ sub: parseToken(renewed.token), sid: parseTokenPayload(renewed.token).sid }).toEqual(control);
    const request = createServerFetchAtEndpoint({ endpointUrl, serverId, credentials: reopened, runtimeOrigin });
    expect((await request('/v1/account/encryption', { method: 'GET' }, { retry: 'none' })).status).toBe(200);
  }

  async function connectToKnownLoopbackHome() {
    const descriptor = buildEstablishedHomeTransportDescriptor({ canonicalServerUrl: listeningUrl, homeServerIdentityId: homeIdentity });
    if (!descriptor) throw new Error('The local Home had no established transport descriptor');
    const selected = await resolveHomeEnrollmentTransport(descriptor);
    if (!selected.ok) throw new Error(`The App could not reach the local Home: ${selected.reason}`);
    return selected.transport;
  }

  it('renews the App and paired computer at loopback after a save, change and removal', async () => {
    const home = await focusHome(homeIdentity, listeningUrl);
    const secret = nacl.randomBytes(32);
    const credentials = await signInFromAddress(home.id, listeningUrl, secret);
    const accountId = parseToken(credentials.token);
    const appSignInId = parseTokenPayload(credentials.token).sid;
    if (typeof appSignInId !== 'string') throw new Error('Expected the App to have a sign-in');
    await homeDb.account.update({ where: { id: accountId }, data: { homeRole: 'owner' } });

    await withConfiguredDaemonTestHome({ prefix: 'public-address-renewal-cli-',
      env: { HAPPIER_SERVER_URL: listeningUrl, HAPPIER_WEBAPP_URL: listeningUrl } }, async () => {
      const runtime = { runtimeOrigin: listeningUrl, carrier: 'https', authenticatedCredentialDestination: null } as const;
      const keys = nacl.box.keyPair();
      const publicKey = encodeBase64(keys.publicKey, 'base64');
      const started = createTerminalPairingAuthentication({ nowMs: Date.now(), randomBytes: nacl.randomBytes });
      const claimSecret = encodeBase64(started.secret, 'base64url');
      const claimSecretHash = createHash('sha256').update(started.secret).digest('base64url');
      const pending = await createTerminalAuthRequest({ runtime, publicKey, supportsV2: true, claimSecretHash })
        .catch(() => { throw new Error('Computer could not request pairing'); });
      const pairing = applyTerminalAuthRequestExpiry(started, pending);
      const transport = await connectToKnownLoopbackHome();
      try {
        expect(await approveTerminalPairing({ target: transport, requesterPublicKey: keys.publicKey,
          pairingContext: pairing, targetCredentials: credentials, supportsTokenOnly: true })).toBe('approved');
      } finally {
        await transport.close();
      }
      const claim = await claimTerminalAuthRequest({ runtime, publicKey, claimSecret })
        .catch(() => { throw new Error('Computer could not claim pairing'); });
      if (typeof claim !== 'object' || claim === null || !('state' in claim) || claim.state !== 'authorized'
        || !('token' in claim) || typeof claim.token !== 'string' || !('response' in claim) || typeof claim.response !== 'string') {
        throw new Error('The Home did not authorize the paired computer');
      }
      const opened = openTerminalProvisioningResponse({ payload: decodeBase64(claim.response, 'base64'),
        terminalSecretKey: keys.secretKey, terminalPublicKey: keys.publicKey, pairing, nowMs: Date.now() });
      if (opened.type === 'failure') throw new Error(opened.code);
      const { credentials: terminal } = await persistTerminalEnrollmentCredential({
        token: claim.token, opened, runtimeOrigin: listeningUrl, httpHomeIdentityId: homeIdentity,
      });
      const terminalSignInId = parseTokenPayload(terminal.token).sid;
      expect(typeof terminalSignInId === 'string' && terminalSignInId !== appSignInId).toBe(true);
      expect(Boolean(terminal.refreshCredential), 'terminal pairing left a renewable sign-in').toBe(true);

      const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
      try {
        for (const address of [homeUrl, movedUrl, null]) {
          const owner = await TokenStorage.getCredentialsForServerUrl(listeningUrl, { serverId: home.id });
          if (!owner) throw new Error('Expected the Home owner to stay signed in');
          await changePublicAddress(owner.token, address);
          await verifyAppRenewal(home.id, listeningUrl, { sub: accountId, sid: appSignInId });

          const before = await readStoredCredentials();
          if (!before) throw new Error('The computer lost its stored sign-in');
          const expiration = parseTokenPayload(before.token).exp;
          if (typeof expiration !== 'number') throw new Error('Expected a renewable computer bearer');
          vi.useFakeTimers({ toFake: ['Date'] });
          try {
            vi.setSystemTime(new Date((expiration + 60) * 1_000));
            const renewed = await renewStoredCredentialsForActiveHome({ throwOnSignInRefusal: true });
            const reopened = await readStoredCredentials();
            if (!renewed || !reopened) throw new Error('The computer did not reopen its renewed sign-in');
            expect(reopened.token === renewed.token && renewed.token !== before.token, 'the computer persisted a new bearer').toBe(true);
            expect({ sub: parseToken(renewed.token), sid: parseTokenPayload(renewed.token).sid }).toEqual({ sub: accountId, sid: terminalSignInId });
            await expect(fetchAccountEncryptionCurrentnessFromServer({ token: reopened.token, serverBaseUrl: listeningUrl }))
              .resolves.toMatchObject({ mode: 'e2ee' });
          } finally {
            vi.useRealTimers();
          }
        }
        expect(confirm).not.toHaveBeenCalled();
      } finally {
        confirm.mockRestore();
      }
    });
  }, integrationTimeout);

  it('renews a sign-in first made at the public address after the address changes or is removed', async () => {
    const secret = nacl.randomBytes(32);
    const owner = await authGetTokenAtEndpoint({ endpointUrl: listeningUrl, serverIdentityId: homeIdentity, secret });
    const accountId = parseToken(owner.token);
    await homeDb.account.update({ where: { id: accountId }, data: { homeRole: 'owner' } });
    await changePublicAddress(owner.token, homeUrl);
    // The local owner authenticated without writing this device's credential vault.
    const home = await focusHome();
    expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id }) === null).toBe(true);
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    try {
      const credentials = await signInFromAddress(home.id, homeUrl, secret, true);
      // Let the unchanged Home's confirmation complete so its later renewal behavior is also checked.
      expect.soft(confirm.mock.calls.length, 'first sign-in at the configured public address').toBe(0);
      confirm.mockClear();
      const sid = parseTokenPayload(credentials.token).sid;
      if (typeof sid !== 'string') throw new Error('Expected the App to have a sign-in');
      expect(sid !== parseTokenPayload(owner.token).sid).toBe(true);
      await changePublicAddress(owner.token, movedUrl);
      // The former ingress continues serving this Home after its advertised address changes.
      await verifyAppRenewal(home.id, homeUrl, { sub: accountId, sid });
      await changePublicAddress(owner.token, null);
      const transport = await connectToKnownLoopbackHome();
      try {
        expect(transport.runtimeOrigin).toBe(listeningUrl);
        // Reach the same Home locally while reopening the original saved sign-in.
        await verifyAppRenewal(home.id, homeUrl, { sub: accountId, sid }, listeningUrl);
      } finally {
        await transport.close();
      }
      expect(confirm.mock.calls.length, 'renewal after an address change must ask no new question').toBe(0);
    } finally {
      confirm.mockRestore();
    }
  }, integrationTimeout);
});

it.each(['on', 'off'] as const)('renews an unenrolled Account without replacing its sign-in with key sign-in %s', async (keySignIn) => {
  const home = await focusHome();
  const secret = new Uint8Array(32).fill(44);
  const target = { serverId: home.id, serverIdentityId: homeIdentity };
  const current = await authGetTokenAtEndpoint({
    ...target, endpointUrl: homeUrl, secret,
  });
  const credentials = { token: current.token, secret: encodeBase64(secret, 'base64url') };
  expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: home.id }, credentials)).toBe(true);
  const held = await captureMachineRead(home.id, parseToken(current.token), credentials);
  if (keySignIn === 'off') database.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0' });
  const readSuccessor = captureHomeCredentialReadSuccessor(home.id);
  requests.length = 0;
  const renewed = await refreshStoredCredentialsForServer({ ...target, serverUrl: homeUrl, credentials, force: true });
  expect(authPaths()).toEqual(classicalExchange);
  if (!renewed) throw new Error('Expected the same sign-in to renew');
  const sid = parseTokenPayload(current.token).sid;
  expect(typeof sid).toBe('string');
  expect(parseTokenPayload(renewed.token).sid === sid).toBe(true);
  expect(renewed.token !== current.token).toBe(true);
  const reopened = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
  if (!reopened) throw new Error('Expected the renewed sign-in in storage');
  expect(reopened.token === renewed.token).toBe(true);
  expect(await ordinaryHomeStatus(home.id, reopened)).toBe(200);
  expect(readSuccessor(), 'a renewal keeps the Account signed in').toMatchObject({ credentials: { token: renewed.token }, accountLeft: false });
  expect(held.isCurrent(), 'the real renewal should preserve the admitted Machine read').toBe(true);
  await TokenStorage.removeCredentialsForServerUrl(homeUrl, { serverId: home.id });
  expect(held.isCurrent(), 'sign-out must retire the admitted Machine read').toBe(false);
}, integrationTimeout);

it('renews an encrypted password sign-in on a Home with key sign-in off', async () => {
  const home = await focusHome();
  const { accountId, secret } = await seedReleasedAccount(home.id);
  const email = 'password-renewal@example.test';
  const password = 'a fixture password for the Home';
  const { derivePasswordKeys, sealPasswordEnvelope } = await import('@/auth/password/passwordEnvelope');
  const { loginEmailPassword } = await import('@/auth/password/loginEmailPassword');
  await installProductionPasswordKdfWorkerBoundary();
  try {
    const kdf = { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: encodePasswordCredentialFieldV1(nacl.randomBytes(16)) };
    const { authKey, wrapKey } = await derivePasswordKeys(password, kdf);
    const envelope = await sealPasswordEnvelope({ secret, wrapKey, kdf, nonce: nacl.randomBytes(12) });
    await homeDb.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email, profile: {} } });
    await homeDb.accountPasswordCredential.create({ data: { accountId, credential: {
      v: 1, kind: 'e2ee_password_envelope', envelope, authVerifier: { v: 1, hash: await hashPasswordMaterial(authKey) },
    } } });
    database.resetEnv({
      HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
      HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
    });
    const target = { serverId: home.id, serverIdentityId: homeIdentity, endpointUrl: homeUrl,
      canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl };
    const credentials = await loginEmailPassword({ target, email, password });
    const before = parseTokenPayload(credentials.token);
    expect(typeof before.sid).toBe('string');
    expect(readLegacy(credentials.token)?.provenance).toMatchObject({
      evidence: [{ kind: 'home_method', methodId: 'email_password' }],
    });
    expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: home.id }, credentials)).toBe(true);
    await restoreConnectionToActiveServer(credentials);
    const renewable = await vi.waitFor(async () => {
      const current = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(current?.refreshCredential).toBeDefined();
      return current!;
    });
    const renewed = await refreshStoredCredentialsForServer({
      serverUrl: homeUrl, serverId: home.id, credentials: renewable, force: true,
    });
    expect(renewed).toMatchObject({ secret: encodeBase64(secret, 'base64url') });
    expect(renewed?.refreshCredential).not.toBe(renewable.refreshCredential);
    expect(parseTokenPayload(renewed!.token).sid).toBe(before.sid);
    expect(readLegacy(renewed!.token)?.provenance).toMatchObject({
      evidence: [{ kind: 'home_method', methodId: 'email_password' }],
    });
    expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id })).toEqual(renewed);
    expect(await ordinaryHomeStatus(home.id, renewed!)).toBe(200);
    expect(requests).toContainEqual({ path: ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, status: 200 });
    expect(requests).toContainEqual({ path: ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, status: 200 });
  } finally {
    vi.unstubAllGlobals();
  }
}, integrationTimeout);

describe('one-time exchange of a released 0.2 Home credential (real Home routes)', () => {
  it(
    'exchanges once through key-challenge v2, keeps the Account key, and opens Team routes',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      expect(readLegacy(released.credentials.token)).toMatchObject({
        legacy: true,
        provenance: { kind: 'account' },
      });

      // Before: ordinary Home routes accept the 0.2 bearer; Team routes refuse it as a permission answer.
      expect(await ordinaryHomeStatus(home.id, released.credentials)).toBe(200);
      expect(await teamsListStatus(home.id, released.credentials)).toEqual({
        status: 403,
        error: 'team_forbidden',
      });
      const before = await waitForFixtureSignupIssuance(released.accountId);
      await admitStoredCredential();

      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          released.credentials,
        ),
      ).toBe(true);
      expect(authPaths()).toEqual(classicalExchange);

      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, {
        serverId: home.id,
      });
      expect(stored).toEqual({
        token: stored!.token,
        secret: released.credentials.secret,
      });
      expect(stored!.token).not.toBe(released.credentials.token);
      expect(parseToken(stored!.token)).toBe(released.accountId);
      expect(readLegacy(stored!.token)).toMatchObject({
        legacy: false,
        provenance: { kind: 'account' },
      });

      // After: the exact same Team route answers 200 for the exchanged credential.
      expect(await teamsListStatus(home.id, stored!)).toEqual({
        status: 200,
        error: null,
      });

      const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: home.id, credentials: stored! });
      const list = await request(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }, { retry: 'none' });
      expect(list.status).toBe(200);
      expect(AccountSignInsListOutputSchema.parse(await list.json()).signIns.filter(signIn => signIn.current))
        .toEqual([expect.objectContaining({ method: 'upgraded', kind: 'account' })]);
      const after = await readAccountIssuance(released.accountId);
      expect(after.signIns).toHaveLength(before.signIns.length + 1);
      expect(after.signIns).toEqual(expect.arrayContaining([...before.signIns, {
        id: parseTokenPayload(stored!.token).sid, kind: 'account', method: 'upgraded',
      }]));
      expect(after.notices).toEqual(before.notices);

      // The applied authority has moved to the successor. Neither credential can exchange again.
      requests.length = 0;
      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          released.credentials,
        ),
      ).toBe(false);
      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          stored!,
        ),
      ).toBe(false);
      expect(requests).toEqual([]);
      expect(await readAccountIssuance(released.accountId)).toEqual(after);
    },
    integrationTimeout,
  );

  describe('a Home without a configured address', () => {
    /** The person's saved Home: an address and an identity, no published description. */
    async function focusHomeWithoutAddress() {
      database.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: '' });
      const home = await adoptHomeProfile({ descriptor: { serverUrl: homeUrl, homeServerIdentityId: homeIdentity }, source: 'manual' });
      await setActiveServerId(home.id, { scope: 'device' });
      const { capabilities } = (await app.inject({ method: 'GET', url: '/v1/features' })).json();
      expect(capabilities.server?.canonicalServerUrl).toBeUndefined();
      return home;
    }
    const loseContentKey = (accountId: string) => homeDb.account.update({
      where: { id: accountId }, data: { contentPublicKey: null, contentPublicKeySig: null },
    });
    const hasContentKey = async (accountId: string) => (await homeDb.account.findUniqueOrThrow({
      where: { id: accountId }, select: { contentPublicKey: true } })).contentPublicKey !== null;

    it('repairs, exchanges and renews an encrypted 0.2 Account in the App, then repairs and upgrades its computer', async () => {
      const home = await focusHomeWithoutAddress();
      const released = await seedReleasedAccount(home.id);
      const { accountId } = released;
      // The App restores the content key a 0.2 Account may never have registered on first open.
      await loseContentKey(accountId);
      await admitStoredCredential();
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id }, released.credentials)).toBe(true);
      expect(await hasContentKey(accountId)).toBe(true);
      const exchanged = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      const renewed = await refreshStoredCredentialsForServer({ serverUrl: homeUrl, serverId: home.id, credentials: exchanged!, force: true });
      expect(renewed!.token === exchanged!.token).toBe(false);
      expect(parseTokenPayload(renewed!.token).sid === parseTokenPayload(exchanged!.token).sid).toBe(true);
      expect(await ordinaryHomeStatus(home.id, renewed!)).toBe(200);

      // The same Account's computer still holds its 0.2 sign-in, key and installation, and reaches the Home by its own address.
      const machineId = randomUUID();
      const installationKey = installationKeyPairFixture();
      const identity = { version: 1 as const, installationId: randomUUID(), createdAt: 1,
        publicKey: encodeBase64(installationKey.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installationKey.secretKey, 'base64url') };
      await homeDb.machine.create({ data: { id: machineId, accountId, active: false,
        // 0.2 sealed a computer's details with the Account's secret.
        metadata: encodeCliBase64(encryptLegacy({ host: 'predecessor-host', platform: 'linux', happyCliVersion: '0.2.28', homeDir: '/home/predecessor', happyHomeDir: '/home/predecessor/.happier' }, released.secret)),
        installationKeyIsPredecessor: true, installationId: identity.installationId,
        // The computer registered its ML-DSA-65 key when it connected, before it asks for its content key.
        installationPublicKey: new Uint8Array(installationKey.ed25519PublicKey),
        installationMlDsa65PublicKey: new Uint8Array(installationKey.publicKey) } });
      const terminalToken = await releasedTokenGenerator.new({ user: accountId, extras: { session: randomUUID() } });
      await withConfiguredDaemonTestHome({ prefix: 'home-without-address-cli-', machineId,
        env: { HAPPIER_SERVER_URL: listeningUrl, HAPPIER_WEBAPP_URL: listeningUrl } }, async () => {
        const { activeServerId, serversDir, installationIdentityFile } = cliConfiguration;
        await mkdir(join(serversDir, activeServerId), { recursive: true });
        await writeFile(join(serversDir, activeServerId, 'access.key'),
          JSON.stringify({ token: terminalToken, secret: encodeBase64(released.secret) }), { mode: 0o600 });
        await writeFile(installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
        const credentials = (await readStoredCredentials())!;

        await loseContentKey(accountId);
        await expect(fetchAccountEncryptionCurrentnessFromServer({ token: terminalToken, serverBaseUrl: listeningUrl }))
          .resolves.toMatchObject({ mode: 'e2ee' });
        expect(await hasContentKey(accountId)).toBe(true);

        // Another device enrolls the Account; the computer then moves to a sign-in and content key of its own.
        await enrollFromAnotherDevice(home.id, released);
        await expect(upgradeOwnMachineContentRoot({ serverId: activeServerId, serverHttpBaseUrl: listeningUrl, homeId: homeIdentity,
          credentials, signal: new AbortController().signal, installation: { machineId, identity } })).resolves.toBe(true);
        expect(await homeDb.machine.findUniqueOrThrow({ where: { id: machineId }, select: { signInId: true, contentRootUpgradeV1: true } }))
          .toEqual({ signInId: expect.any(String), contentRootUpgradeV1: expect.objectContaining({ phase: 'ready' }) });
        expect((await readStoredCredentials())!.token === terminalToken).toBe(false);

        // The Home this computer saved with its sign-in counts, not the one the address names now.
        await loseContentKey(accountId);
        await saveHttpHomeIdentityId({ serverId: activeServerId, serverUrl: listeningUrl, homeServerIdentityId: 'srv_saved_home', replace: true });
        await writeFile(join(serversDir, activeServerId, 'access.key'),
          JSON.stringify({ token: terminalToken, secret: encodeBase64(released.secret) }), { mode: 0o600 });
        await expect(fetchAccountEncryptionCurrentnessFromServer({ token: terminalToken, serverBaseUrl: listeningUrl })).rejects.toThrow();
        expect(await hasContentKey(accountId)).toBe(false);
      });
    }, integrationTimeout);

    it('keeps renewing while an inferred Tailscale address comes and goes, and after the Home gets an address', async () => {
      const home = await focusHomeWithoutAddress();
      const released = await seedReleasedAccount(home.id);
      // Once the Account is enrolled, its first proof signs in, so a refusal of that proof is about the address.
      await enrollFromAnotherDevice(home.id, released);
      await admitStoredCredential();
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id }, released.credentials)).toBe(true);
      const renew = async () => {
        const stored = (await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id }))!;
        const renewed = await refreshStoredCredentialsForServer({ serverUrl: homeUrl, serverId: home.id, credentials: stored, force: true });
        expect(renewed!.token === stored.token).toBe(false);
      };
      const tailscale = await createInferredTailscaleAddress();
      try {
        database.resetEnv({ ...tailscale.env, HAPPIER_PUBLIC_SERVER_URL: '' });
        for (const address of [null, 'https://first.tailnet.ts.net', 'https://second.tailnet.ts.net', null]) {
          await tailscale.infer(address);
          await renew();
        }
        // The Home gets its address after it issued a challenge without one: that proof no longer counts.
        requests.length = 0;
        intercept = (path) => {
          if (path === '/v1/auth') database.resetEnv({ ...tailscale.env, HAPPIER_PUBLIC_SERVER_URL: homeUrl });
          return requests.some((row) => row.path === '/v1/auth') ? Response.json({ error: 'unavailable' }, { status: 503 }) : null;
        };
        await expect(renew()).rejects.toThrow();
        expect(requests.find((row) => row.path === '/v1/auth')?.status).toBe(401);
        intercept = null;
        await renew();
      } finally {
        await tailscale.close();
      }
    }, integrationTimeout);

    it('signs up and signs in with the recovery key', async () => {
      const home = await focusHomeWithoutAddress();
      const target = { endpointUrl: homeUrl, serverId: home.id, serverIdentityId: homeIdentity, secret: nacl.randomBytes(32) };
      const signedUp = parseToken((await authGetTokenAtEndpoint(target)).token);
      expect(parseToken((await authGetTokenAtEndpoint({ ...target, requireExistingAccount: true })).token)).toBe(signedUp);
    }, integrationTimeout);

    it.each([
      { name: 'another Home answers at the saved address',
        change: (capabilities: Record<string, any>) => { capabilities.serverIdentity = { serverIdentityId: 'srv_another_home' }; } },
      { name: 'the Home reports a configured address while its challenge names none',
        change: (capabilities: Record<string, any>) => { capabilities.server = { ...capabilities.server, canonicalServerUrl: homeUrl }; } },
    ])('renews and repairs nothing when $name', async ({ change }) => {
      const home = await focusHomeWithoutAddress();
      const released = await seedReleasedAccount(home.id);
      await admitStoredCredential();
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id }, released.credentials)).toBe(true);
      await loseContentKey(released.accountId);
      intercept = async (path) => {
        if (path !== '/v1/features' && path !== '/v1/features/authenticated') return null;
        const features = (await app.inject({ method: 'GET', url: '/v1/features' })).json();
        change(features.capabilities);
        return Response.json(features);
      };
      requests.length = 0;
      await expect(fetchAccountEncryptionCurrentness(released.credentials)).rejects.toThrow();
      const current = { token: released.currentToken, secret: released.credentials.secret };
      expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: home.id }, current)).toBe(true);
      await expect(refreshStoredCredentialsForServer({ serverUrl: homeUrl, serverId: home.id, credentials: current, force: true }))
        .rejects.toThrow();
      expect(requests.map(({ path }) => path)).not.toContain('/v1/auth');
      expect(await hasContentKey(released.accountId)).toBe(false);
    }, integrationTimeout);
  });

  it.each(['this device', 'another device'] as const)(
    'upgrades the 0.2 credential when %s enrolls its Account between the two proofs',
    async (enroller) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const refused = () => requests.filter((row) => row.path === '/v1/auth' && row.status === 401).length;
      if (enroller === 'this device') enrollment = async () => {
        await vi.waitFor(() => expect(refused()).toBeGreaterThan(0), { timeout: integrationTimeout });
      };
      intercept = async (path) => {
        if (path === '/v1/auth/challenge' && refused() === 1) {
          if (enroller === 'another device') await enrollFromAnotherDevice(home.id, released);
          await vi.waitFor(async () => expect(await isEnrolled(released.accountId)).toBe(true), { timeout: integrationTimeout });
        }
        return null;
      };
      await admitStoredCredential();
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
        released.credentials)).toBe(true);
      expect(authPaths().filter((row) => row.path === '/v1/auth').map((row) => row.status)).toEqual([401, 401, 200]);
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(readLegacy(stored!.token)?.legacy).toBe(false);
      expect(await teamsListStatus(home.id, stored!)).toEqual({ status: 200, error: null });
    },
    integrationTimeout,
  );

  it(
    'upgrades a still released credential with its first proof once its Account is enrolled',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      await enrollFromAnotherDevice(home.id, released);
      expect(await isEnrolled(released.accountId)).toBe(true);
      await admitStoredCredential();
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
        released.credentials)).toBe(true);
      expect(authPaths()).toEqual([{ path: '/v1/auth/challenge', status: 200 }, { path: '/v1/auth', status: 200 }]);
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(await teamsListStatus(home.id, stored!)).toEqual({ status: 200, error: null });
    },
    integrationTimeout,
  );

  it(
    'makes no request for current, terminal, token-only, data-key or malformed credentials',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const terminalToken = await releasedTokenGenerator.new({
        user: released.accountId,
        extras: { tokenEpoch: 0, session: 'released-terminal-request' },
      });
      const encryption = await Encryption.create(released.secret);
      const candidates = [
        { token: released.currentToken, secret: released.credentials.secret },
        { token: terminalToken, secret: released.credentials.secret },
        { token: released.credentials.token },
        {
          token: released.credentials.token,
          encryption: {
            machineKey: encodeBase64(encryption.getContentPrivateKey()),
            publicKey: encodeBase64(encryption.contentDataKey),
          },
        },
        { token: 'not-a-credential', secret: released.credentials.secret },
      ];
      for (const credentials of candidates) {
        expect(
          await exchangeLegacyHomeCredentialOnce(
            { serverUrl: homeUrl, serverId: home.id },
            credentials,
          ),
        ).toBe(false);
      }
      expect(requests).toEqual([]);
      expect(
        await TokenStorage.getCredentialsForServerUrl(homeUrl, {
          serverId: home.id,
        }),
      ).toEqual(released.credentials);
    },
    integrationTimeout,
  );

  it.each([
    [
      'a 0.2 Home, which offers no sign-in challenge',
      { offersNoChallenge: true },
    ],
    [
      'an older Home that disables key-challenge sign-in',
      { env: { HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0' }, offersNoChallenge: true },
    ],
    [
      'a Home that requires another sign-in method',
      { env: { AUTH_REQUIRED_LOGIN_PROVIDERS: 'github' } },
    ],
    ['a 500 answer', { status: 500 }],
    ['an unreachable Home', { offline: true }],
  ] as const)(
    'keeps the 0.2 credential and signs nobody out, on every attempt, on %s',
    async (_label, failure) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      if ('env' in failure && 'offersNoChallenge' in failure) database.resetEnv(failure.env);
      else if ('env' in failure)
        intercept = (path) => {
          // A login policy change after the Home admitted the App can still refuse the new sign-in.
          if (path === '/v1/auth/challenge') database.resetEnv(failure.env);
          return null;
        };
      if ('status' in failure)
        intercept = (path) =>
          path === '/v1/auth'
            ? Response.json({ error: 'internal' }, { status: 500 })
            : null;
      if ('offersNoChallenge' in failure)
        intercept = async (path) => {
          if (path !== '/v1/features') return null;
          const features = (await app.inject({ method: 'GET', url: path })).json();
          features.capabilities.auth.keyChallenge.v2 = false;
          return Response.json(features);
        };
      if ('offline' in failure)
        intercept = (path) => {
          if (path === '/v1/auth/challenge') throw new TypeError('Failed to fetch');
          return null;
        };
      await admitStoredCredential();

      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          released.credentials,
        ),
      ).toBe(false);
      expect(
        await TokenStorage.getCredentialsForServerUrl(homeUrl, {
          serverId: home.id,
        }),
      ).toEqual(released.credentials);
      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          released.credentials,
        ),
      ).toBe(false);
      expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id })).toEqual(released.credentials);
      if ('offersNoChallenge' in failure) expect(authPaths()).toEqual([]);

      // The retained 0.2 credential still serves ordinary Home routes.
      database.resetEnv();
      intercept = null;
      expect(await ordinaryHomeStatus(home.id, released.credentials)).toBe(200);
    },
    integrationTimeout,
  );

  it.each(['sign-out', 'another Account sign-in', 'a Home switch'] as const)(
    'never overwrites a newer state after %s during the exchange',
    async (race) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const other = await seedReleasedAccount(home.id);
      await TokenStorage.setCredentialsForServerUrl(
        homeUrl,
        { serverId: home.id },
        released.credentials,
      );
      let otherHomeId: string | null = null;
      intercept = async (path) => {
        if (path !== '/v1/auth') return null;
        intercept = null;
        if (race === 'sign-out')
          await TokenStorage.removeCredentialsForServerUrl(homeUrl, {
            serverId: home.id,
          });
        if (race === 'another Account sign-in') {
          await TokenStorage.setCredentialsForServerUrl(
            homeUrl,
            { serverId: home.id },
            other.credentials,
          );
        }
        if (race === 'a Home switch') {
          const next = await adoptHomeProfile({
            descriptor: {
              v: 1,
              homeServerIdentityId: 'srv_legacy_exchange_other',
              canonicalServerUrl: otherUrl,
              revision: 1,
              endpoints: [{ kind: 'https', url: otherUrl }],
            },
            source: 'manual',
            descriptorAuthority: 'current_connection_observation',
          });
          otherHomeId = next.id;
          await setActiveServerId(next.id, { scope: 'device' });
        }
        return null;
      };

      await admitStoredCredential();
      const exchanged = await exchangeLegacyHomeCredentialOnce(
        { serverUrl: homeUrl, serverId: home.id },
        released.credentials,
      );
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, {
        serverId: home.id,
      });
      if (race === 'sign-out') {
        expect(exchanged).toBe(false);
        expect(stored).toBeNull();
      } else if (race === 'another Account sign-in') {
        expect(exchanged).toBe(false);
        expect(stored).toEqual(other.credentials);
      } else {
        // The initiating Home still holds the credential it started from, so it alone is upgraded.
        expect(exchanged).toBe(true);
        expect(parseToken(stored!.token)).toBe(released.accountId);
        expect(readLegacy(stored!.token)?.legacy).toBe(false);
        expect(
          await TokenStorage.getCredentialsForServerUrl(otherUrl, {
            serverId: otherHomeId!,
          }),
        ).toBeNull();
      }
    },
    integrationTimeout,
  );

  it(
    'refuses persistence when the Home identity or the Account key does not match the stored credential',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const movedReleased = await seedReleasedAccount(home.id);
      // Account key mismatch: the stored 0.2 bearer names one Account, the stored key proves another.
      const mismatchedKey = {
        token: released.credentials.token,
        secret: encodeBase64(nacl.randomBytes(32), 'base64url'),
      };
      await TokenStorage.setCredentialsForServerUrl(
        homeUrl,
        { serverId: home.id },
        mismatchedKey,
      );
      await admitStoredCredential({ mayRefuse: true });
      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: homeUrl, serverId: home.id },
          mismatchedKey,
        ),
      ).toBe(false);
      expect(
        await TokenStorage.getCredentialsForServerUrl(homeUrl, {
          serverId: home.id,
        }),
      ).toEqual(mismatchedKey);
      expect(
        requests.filter((row) => row.path === '/v1/auth' && row.status === 200),
      ).toEqual([]);

      // Home identity mismatch: this address now answers as another Home than the saved profile names.
      const moved = await focusHome('srv_legacy_exchange_previous_identity', movedUrl);
      expect(await TokenStorage.setCredentialsForServerUrl(movedUrl, { serverId: moved.id },
        movedReleased.credentials)).toBe(true);
      await admitStoredCredential({ mayRefuse: true });
      expect(
        await exchangeLegacyHomeCredentialOnce(
          { serverUrl: movedUrl, serverId: moved.id },
          movedReleased.credentials,
        ),
      ).toBe(false);
      expect(authPaths()).toEqual([]);
      expect(
        await TokenStorage.getCredentialsForServerUrl(movedUrl, {
          serverId: moved.id,
        }),
      ).toEqual(movedReleased.credentials);
    },
    integrationTimeout,
  );

  it(
    'does not renew a revoked released credential when an ordinary Home read returns 401',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      await homeDb.account.update({ where: { id: released.accountId }, data: { tokenEpoch: { increment: 1 } } });
      const request = createServerFetchAtEndpoint({
        endpointUrl: homeUrl, serverId: home.id, credentials: released.credentials, recoverStoredCredentials: true,
      });
      const response = await request('/v1/account/encryption', { method: 'GET' }, { retry: 'none' });
      expect(response.status).toBe(401);
      // The App proves the Account key; the Home refuses it for a revoked bearer, and nothing is renewed.
      expect(requests.filter((row) => row.path === '/v1/auth' || row.path === '/v1/auth/challenge').map((row) => [row.path, row.status])).toEqual([
        ['/v1/auth/challenge', 200], ['/v1/auth', 401], ['/v1/auth/challenge', 200], ['/v1/auth', 401],
      ]);
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(stored === null || stored.token === released.credentials.token).toBe(true);
    },
    integrationTimeout,
  );

  it.each(['revoked', 'unverified'] as const)(
    'never exchanges a %s 0.2 bearer the connection owner has not admitted',
    async (state) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      if (state === 'revoked') {
        // Sign out everywhere: every bearer issued before this epoch is retired at the Home.
        await homeDb.account.update({ where: { id: released.accountId }, data: { tokenEpoch: { increment: 1 } } });
      }
      // The currentness read cannot answer (transient), while key-challenge sign-in still would.
      intercept = (path) => path === '/v1/account/encryption/currentness'
        ? Response.json({ error: 'unavailable' }, { status: 503 }) : null;

      // A direct call without the owner's admission makes no request at all.
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
        released.credentials)).toBe(false);
      expect(requests).toEqual([]);

      // The real restore: the currentness read fails, so nothing is admitted and nothing exchanged.
      screen = await renderScreen(<AuthProvider initialCredentials={released.credentials}><></></AuthProvider>);
      await vi.waitFor(() => expect(requests.some((row) =>
        row.path === '/v1/account/encryption/currentness' && row.status === 503)).toBe(true),
      { timeout: integrationTimeout });
      await switchConnectionToActiveServer().catch(() => null);
      expect(authPaths()).toEqual([]);
      expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id }))
        .toEqual(released.credentials);
    },
    integrationTimeout,
  );

  it(
    'stores nothing and does not loop when the Home re-issues a pre-marker bearer',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const reissued = await releasedTokenGenerator.new({ user: released.accountId, extras: { tokenEpoch: 0 } });
      intercept = (path) => path === '/v1/auth' ? Response.json({ token: reissued }) : null;
      await admitStoredCredential();

      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
        released.credentials)).toBe(false);
      expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id }))
        .toEqual(released.credentials);
      const attempted = requests.length;
      expect(await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
        released.credentials)).toBe(false);
      expect(requests.length).toBe(attempted);
    },
    integrationTimeout,
  );

  it.each(['automatic recovery', 'Retry', 'Home switch'] as const)(
    'exchanges once and delivers the waiting computer key after %s',
    async (recovery) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const machineId = randomUUID();
      const { slot } = await createPendingMachineContentRootState({
        homeId: homeIdentity, accountId: released.accountId, machineId, recoverySecret: released.secret,
      });
      await homeDb.machine.create({ data: {
        id: machineId, accountId: released.accountId, metadata: 'waiting-computer',
        installationId: slot.request.request.installationId,
        installationPublicKey: Buffer.from(slot.request.request.installationEd25519Pk, 'base64url'),
        installationKeyIsPredecessor: true, contentRootUpgradeV1: slot,
      } });
      await enrollFromAnotherDevice(home.id, released);
      expect(await isEnrolled(released.accountId)).toBe(true);
      requests.length = 0;

      let offline = true;
      const deliveryPath = buildMachineContentRootUpgradePathV1(machineId);
      let deliveries = 0;
      intercept = (path, _url, init) => {
        if (offline) return Response.json({ error: 'unavailable' }, { status: 503 });
        // The minimal Fastify harness mounts Home routes without the process health endpoint.
        if (path === '/health') return Response.json({ status: 'ok' });
        if (path === deliveryPath && init?.method === 'POST') deliveries += 1;
        return null;
      };
      await expect(restoreConnectionToActiveServer(released.credentials)).rejects.toThrow();
      expect(authPaths()).toEqual([]);
      expect(deliveries).toBe(0);

      if (recovery === 'Home switch') await focusHome('srv_legacy_exchange_other', otherUrl);
      offline = false;
      if (recovery === 'Home switch') {
        await setActiveServerId(home.id, { scope: 'device' });
        await switchConnectionToActiveServer();
      } else if (recovery === 'Retry') {
        await retryActiveServerConnection();
      } else {
        await invalidateAllServerReachabilitySupervisors();
      }
      await vi.waitFor(() => expect(isAppliedActiveServerRuntimeAvailable()).toBe(true), { timeout: 10_000 });
      await vi.waitFor(async () => {
        const current = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
        expect(Boolean(current && !readLegacy(current.token)?.legacy)).toBe(true);
      }, { timeout: 10_000 });
      await vi.waitFor(async () => {
        const { contentRootUpgradeV1 } = await homeDb.machine.findUniqueOrThrow({ where: { id: machineId } });
        expect(contentRootUpgradeV1).toMatchObject({ phase: 'delivered' });
      }, { timeout: 10_000 });
      expect(authPaths()).toEqual([{ path: '/v1/auth/challenge', status: 200 }, { path: '/v1/auth', status: 200 }]);
      expect(deliveries).toBe(1);
    },
    integrationTimeout,
  );

  it(
    'keeps the previous credential when a compatibility storage read fails at exchange commit',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const deviceStorage = storage;
      if (!deviceStorage) throw new Error('Missing device storage fixture');
      const primary = [...deviceStorage.store].find(([key, value]) =>
        key.startsWith('auth_credentials') && value.includes(released.credentials.token))?.[0];
      expect(typeof primary).toBe('string');
      let failedRead = false;
      intercept = (path) => {
        if (path === '/v1/auth') {
          deviceStorage.getItemMock.mockImplementation(key => {
            if (key.startsWith('auth_credentials') && key !== primary) {
              failedRead = true;
              throw new Error('Lost compatibility storage access during the commit');
            }
            return deviceStorage.store.get(key) ?? null;
          });
        }
        return null;
      };
      try {
        await admitStoredCredential();
        const exchanged = await exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id },
          released.credentials);
        expect(failedRead).toBe(true);
        expect.soft(exchanged).toBe(false);
        expect(authPaths()).toEqual(classicalExchange);
      } finally {
        deviceStorage.getItemMock.mockImplementation(key => deviceStorage.store.get(key) ?? null);
      }
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(stored?.token === released.credentials.token).toBe(true);
    },
    integrationTimeout,
  );

  it.each([{ mode: 'e2ee' }, { mode: 'plain' }] as const)(
    'preserves a live $mode Action through the focused pre-marker key exchange',
    async ({ mode }) => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      let credentials = released.credentials;
      if (mode === 'plain') {
        // This device kept the historical key when the Home Account changed mode.
        await homeDb.account.update({ where: { id: released.accountId }, data: { encryptionMode: mode } });
        const historical = { ...credentials, custody: 'historical' as const };
        expect(await TokenStorage.setCredentialsForServerUrl(homeUrl,
          { serverId: home.id, expectedCredentials: credentials }, historical)).toBe(true);
        credentials = historical;
      }
      const action = await captureLazyActionAccountContext(home.id);
      try {
        expect(await action.resolveAccountMode()).toBe(mode);
        screen = await renderScreen(<AuthProvider initialCredentials={credentials}><></></AuthProvider>);
        await vi.waitFor(() => expect(authPaths()).toEqual(classicalExchange), { timeout: integrationTimeout });
        await vi.waitFor(() => {
          const live = getCurrentAuth()?.credentials;
          expect(Boolean(live && live.token !== credentials.token)).toBe(true);
          expect(live && readLegacy(live.token)?.legacy).toBe(false);
        }, { timeout: integrationTimeout });
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
        // Only the bearer changes: a Plain Account keeps its old key as history.
        expect(stored).toEqual({ ...credentials, token: stored!.token });
        expect(stored!.token !== credentials.token).toBe(true);
        expect.soft(action.accountLifetime.isCurrent()).toBe(true);
        const issued: string[] = [];
        const unrelated = 'Bearer unrelated-explicit-proof';
        intercept = (_path, url, init) => {
          if (url.searchParams.get('action-continuation') === '1') {
            const authorization = new Headers(init?.headers).get('authorization');
            issued.push(authorization === `Bearer ${credentials.token}` ? 'original'
              : stored && authorization === `Bearer ${stored.token}` ? 'successor'
                : authorization === unrelated ? 'unrelated' : 'unexpected');
            if (authorization === unrelated) return Response.json({ error: 'invalid_token' }, { status: 401 });
          }
          return null;
        };
        const path = '/v1/account/encryption?action-continuation=1';
        const inherited = { headers: { Authorization: `Bearer ${credentials.token}` } };
        const options = { includeAuth: false, retry: 'none' } as const;
        await expect.soft(action.request(path, undefined, { retry: 'none' })).resolves.toMatchObject({ status: 200 });
        await expect.soft(action.request(path, inherited, options)).resolves.toMatchObject({ status: 200 });
        await expect.soft(action.requestHomeAction(path, inherited, options, async response => response.status)).resolves.toBe(200);
        await expect.soft(action.request(path, { headers: { Authorization: unrelated } }, options)).resolves.toMatchObject({ status: 401 });
        expect(issued).toEqual(['successor', 'successor', 'original', 'unrelated']);
        expect(authPaths()).toEqual(classicalExchange);
      } finally {
        action.dispose();
      }
    },
    integrationTimeout,
  );

  it(
    'renews the released 0.2 sign-in of an Account without a key when the App opens',
    async () => {
      const home = await focusHome();
      // Released 0.2 provider and certificate sign-ins without a key: no public key, Plain, a bearer and nothing else.
      const account = await homeDb.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
      const credentials = { token: await releasedTokenGenerator.new({ user: account.id }) };
      expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: home.id }, credentials)).toBe(true);
      expect(readOriginalAccountActionAuthentication(credentials.token)).toBeNull();

      await restoreConnectionToActiveServer(credentials);
      screen = await renderScreen(<AuthProvider initialCredentials={credentials}><></></AuthProvider>);
      await vi.waitFor(() => {
        const live = getCurrentAuth()?.credentials;
        // Sending a message and every other Action start from this proof.
        expect(live && readOriginalAccountActionAuthentication(live.token), JSON.stringify(requests.slice(-20)))
          .toEqual({ kind: 'account', tokenEpoch: 0 });
        expect(isAppliedActiveServerCredentialAdmitted(home.id, live!)).toBe(true);
      }, { timeout: integrationTimeout });

      expect(authPaths()).toEqual([]);
      const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      expect(stored).toEqual(getCurrentAuth()?.credentials);
      expect(parseToken(stored!.token)).toBe(account.id);
      expect(readHomeAdmission({ serverId: home.id, serverUrl: homeUrl })).toBeNull();
      expect(await teamsListStatus(home.id, stored!)).toEqual({ status: 200, error: null });
    },
    integrationTimeout,
  );

  it.each(['missing', 'expired'] as const)('sends no key challenge or proof with a %s sign-in when key login is disabled', async (signIn) => {
    const home = await focusHome();
    const released = await seedReleasedAccount(home.id);
    const credentials = { ...released.credentials, token: released.currentToken };
    if (signIn === 'expired') {
      await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: home.id }, credentials);
      await admitStoredCredential();
    } else {
      await TokenStorage.removeCredentialsForServerUrl(homeUrl, { serverId: home.id });
    }
    database.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0' });
    if (signIn === 'expired') {
      const expiration = parseTokenPayload(credentials.token).exp;
      if (typeof expiration !== 'number') throw new Error('Expected an expiring sign-in');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date((expiration + 60) * 1000));
    }
    try {
      await expect(authGetTokenAtEndpoint({
        endpointUrl: homeUrl, serverId: home.id, serverIdentityId: homeIdentity,
        expectedAccountId: released.accountId, requireExistingAccount: true, secret: released.secret,
        ...(signIn === 'expired' ? { replacesBearer: credentials.token } : {}),
      })).rejects.toMatchObject({ code: 'key-sign-in-unavailable' });
      expect(authPaths()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  }, integrationTimeout);

  describe('a message sent while the App still holds the 0.2 sign-in', () => {
    /** The Home with one ready computer. `held` keeps the exchange open; `sent` names the sign-in each send went out with. */
    async function prepareFirstMessage(answerChallenge: () => Promise<Response | null>, queueOffline = false) {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const installationMlDsa65PublicKey = installationKeyPairFixture().publicKey;
      const machine = {
        ...createPlainMachineRowFixture({ id: queueOffline ? randomUUID() : 'machine-1', accountId: released.accountId }),
        installationId: 'installation-1',
        installationMlDsa65PublicKey: encodeBase64(installationMlDsa65PublicKey, 'base64url'),
        access: { custodian: { accountId: released.accountId, displayName: 'Owner' }, role: 'manage' as const,
          resourceMode: 'e2ee' as const, accessState: 'ready' as const },
      };
      const sent: Array<string | null> = [];
      intercept = async (path, _url, init) => {
        if (path === '/v1/auth/challenge') return await answerChallenge();
        if (path === '/v1/machines/read-batch') {
          return await createMachineReadBatchResponseFixture(JSON.parse(String(init?.body)), id => id === machine.id ? machine : null);
        }
        if (path === `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}/execution-authorization`) {
          sent.push(new Headers(init?.headers).get('authorization'));
          return Response.json({ error: 'invalid_request', code: 'target_unavailable',
            diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }, { status: 409 });
        }
        return null;
      };
      const sessionId = queueOffline ? randomUUID() : 'session-1';
      if (queueOffline) {
        await homeDb.machine.create({ data: {
          id: machine.id, accountId: released.accountId, active: false, metadata: 'offline',
          installationId: machine.installationId, installationMlDsa65PublicKey,
          operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
          operationProtocolCapabilitiesRevision: 1,
        } });
        await homeDb.session.create({ data: {
          id: sessionId, accountId: released.accountId, tag: randomUUID(), active: true,
          metadata: encodeCliBase64(encryptLegacy({ machineId: machine.id, path: '/project' }, released.secret)),
          runtimeMachineTarget: { homeId: homeIdentity, accountId: released.accountId, sessionId,
            machineId: machine.id, installationId: machine.installationId },
        } });
        await homeDb.accessKey.create({ data: {
          accountId: released.accountId, sessionId, machineId: machine.id, data: 'opaque',
        } });
      }
      const send = async (signal?: AbortSignal) => {
        const account = await captureLazyActionAccountContext(home.id);
        try {
          const execution = await executeOriginalAccountMachineAction({
            account, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, requestId: 'first-message', machineId: machine.id,
            sessionTarget: { kind: 'session', sessionId },
            input: { sessionId, message: 'hello' }, authority: 'present_user', ...(signal ? { signal } : {}),
          });
          if (!queueOffline || execution.ok || execution.errorCode !== 'target_unavailable') return execution;
          return await deliverSessionMessageToAccountPending({
            sessionId, serverId: home.id, message: 'hello', localId: 'first-message',
            authoredInput: { sessionId, message: 'hello' }, requestedAction: { v: 1, kind: 'enqueue' },
            context: { surface: 'ui', authority: 'present_user' }, signal,
          });
        } finally { account.dispose(); }
      };
      const readBearer = async () => {
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
        return stored && { bearer: `Bearer ${stored.token}`, renewed: stored.token !== released.credentials.token };
      };
      return { home, released, sent, send, readBearer, sessionId };
    }
    const waitForSend = () => vi.waitFor(() => expect(requests.map(row => row.path)).toContain('/v1/machines/read-batch'));

    it('goes out with the new sign-in once the running exchange finishes', async () => {
      const held = Promise.withResolvers<null>();
      const { home, released, sent, send, readBearer } = await prepareFirstMessage(() => held.promise);
      await admitStoredCredential();
      const exchange = exchangeLegacyHomeCredentialOnce({ serverUrl: homeUrl, serverId: home.id }, released.credentials);
      const sending = send();
      await waitForSend();
      held.resolve(null);
      const result = await sending;
      expect(await exchange).toBe(true);
      const stored = await readBearer();
      expect(stored?.renewed).toBe(true);
      expect(sent, JSON.stringify(result)).toEqual([stored!.bearer]);
    }, integrationTimeout);

    it('sends with the renewed sign-in and delivers the waiting computer its key with key login disabled', async () => {
      const { home, released, sent, send, readBearer, sessionId } = await prepareFirstMessage(async () => null, true);
      const machineId = randomUUID();
      const installation = installationKeyPairFixture();
      const identity = { version: 1 as const, installationId: randomUUID(), createdAt: 1,
        publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url') };
      await homeDb.machine.create({ data: { id: machineId, accountId: released.accountId, active: false, metadata: 'predecessor',
        installationKeyIsPredecessor: true, installationId: identity.installationId, installationPublicKey: installation.ed25519PublicKey,
        installationMlDsa65PublicKey: new Uint8Array(installation.publicKey) } });
      await enrollFromAnotherDevice(home.id, released);
      database.resetEnv({ HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0' });
      await withConfiguredDaemonTestHome({ prefix: 'key-login-off-cli-', machineId,
        env: { HAPPIER_SERVER_URL: listeningUrl, HAPPIER_WEBAPP_URL: listeningUrl } }, async () => {
        const { activeServerId, installationIdentityFile } = cliConfiguration;
        const token = await releasedTokenGenerator.new({ user: released.accountId, extras: { session: randomUUID() } });
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(released.secret);
        await writeCredentialsDataKey({ token, machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey });
        await writeFile(installationIdentityFile, JSON.stringify(identity), { mode: 0o600 });
        const credentials = (await readStoredCredentials())!;
        const upgrade = () => upgradeOwnMachineContentRoot({ credentials, serverId: activeServerId, serverHttpBaseUrl: listeningUrl,
          homeId: homeIdentity, installation: { machineId, identity }, signal: new AbortController().signal });
        const phase = async () => (await homeDb.machine.findUniqueOrThrow({ where: { id: machineId } })).contentRootUpgradeV1;
        await expect(upgrade()).resolves.toBe(false);
        expect(await phase()).toMatchObject({ phase: 'pending' });
        await admitStoredCredential();
        const result = await send();
        const stored = await readBearer();
        expect(stored?.renewed, JSON.stringify({ result, requests })).toBe(true);
        expect(sent.map(token => token === stored?.bearer)).toEqual([true]);
        expect(result).toMatchObject({ status: 'accepted', localId: 'first-message' });
        await expect(homeDb.sessionPendingMessage.findUnique({
          where: { sessionId_localId: { sessionId, localId: 'first-message' } }, select: { status: true },
        })).resolves.toEqual({ status: 'queued' });
        await vi.waitFor(async () => expect(await phase()).toMatchObject({ phase: 'delivered' }), { timeout: integrationTimeout });
        await upgrade();
        const upgraded = (await readStoredCredentials())?.encryption;
        expect(upgraded?.type === 'dataKey' && upgraded.contentRoot).toEqual(deriveAccountContentRootV2(released.secret));
      });
    }, integrationTimeout);

    it('is refused when the exchange fails, and the next one tries the exchange again', async () => {
      let answer: Response | null = Response.json({ error: 'unavailable' }, { status: 503 });
      const { sent, send, readBearer } = await prepareFirstMessage(async () => answer);
      await admitStoredCredential();
      // Nothing is sent with the 0.2 sign-in.
      await expect(send()).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
      expect(sent).toEqual([]);
      answer = null;
      await send();
      const stored = await readBearer();
      expect(stored?.renewed).toBe(true);
      expect(sent).toEqual([stored!.bearer]);
    }, integrationTimeout);

    it('can send again in the same App after a failed credential save', async () => {
      const held = Promise.withResolvers<null>();
      const { released, sent, send, readBearer } = await prepareFirstMessage(() => held.promise);
      await admitStoredCredential();
      const deviceStorage = storage;
      if (!deviceStorage) throw new Error('Missing device storage fixture');
      const primary = [...deviceStorage.store].find(([key, value]) =>
        key.startsWith('auth_credentials') && value.includes(released.credentials.token))?.[0];
      if (!primary) throw new Error('Missing primary credential storage');

      let failedWrite = false;
      deviceStorage.setItemMock.mockImplementation((key, value) => {
        if (key === primary) {
          failedWrite = true;
          throw new Error('Credential storage unavailable');
        }
        deviceStorage.store.set(key, value);
      });
      try {
        held.resolve(null);
        await expect(send()).resolves.toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
        expect(failedWrite).toBe(true);
        expect((await readBearer())?.renewed).toBe(false);
        expect(sent).toEqual([]);
      } finally {
        deviceStorage.setItemMock.mockImplementation((key, value) => { deviceStorage.store.set(key, value); });
      }

      await send();
      const stored = await readBearer();
      expect(stored?.renewed).toBe(true);
      expect(sent.length).toBe(1);
      expect(sent[0] === stored?.bearer).toBe(true);
    }, integrationTimeout);

    it.each(['Cancel', 'signing out'] as const)('stops waiting on %s, whatever the exchange does', async (end) => {
      const held = Promise.withResolvers<null>();
      const { home, sent, send } = await prepareFirstMessage(() => held.promise);
      await admitStoredCredential();
      const cancel = new AbortController();
      const outcome = send(cancel.signal).then(() => 'answered', () => 'ended');
      try {
        await waitForSend();
        await new Promise<void>(resolve => setTimeout(resolve, 50));
        if (end === 'Cancel') cancel.abort();
        else await TokenStorage.removeCredentialsForServerUrl(homeUrl, { serverId: home.id });
        await expect(Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('still waiting'), 2_000))])).resolves.toBe('ended');
        expect(sent).toEqual([]);
      } finally { held.resolve(null); await outcome; }
    }, integrationTimeout);
  });

  it(
    'upgrades the live runtime once and restores a current credential without minting or creating rows or feed items',
    async () => {
      const home = await focusHome();
      const released = await seedReleasedAccount(home.id);
      const before = await waitForFixtureSignupIssuance(released.accountId);
      expect(parseTokenPayload(released.credentials.token).sid).toBeUndefined();
      const held = await captureMachineRead(home.id, released.accountId, released.credentials);
      // As in the App: enrollment and the upgrade run side by side, in whichever order they land.
      enrollment = async () => {};
      screen = await renderScreen(
        <AuthProvider initialCredentials={released.credentials}>
          <></>
        </AuthProvider>,
      );
      await vi.waitFor(
        async () => {
          const live = getCurrentAuth()?.credentials;
          expect(live?.token, JSON.stringify(requests.slice(-20))).not.toBe(
            released.credentials.token,
          );
          expect(readLegacy(live!.token)?.legacy).toBe(false);
        },
        { timeout: integrationTimeout },
      );
      expect(authPaths().at(-1)).toEqual({ path: '/v1/auth', status: 200 });
      const exchanged = await TokenStorage.getCredentialsForServerUrl(homeUrl, {
        serverId: home.id,
      });
      expect(getCurrentAuth()?.credentials).toEqual(exchanged);
      expect(getCurrentAuth()?.isAuthenticated).toBe(true);
      expect(exchanged).toEqual({
        token: exchanged!.token,
        secret: released.credentials.secret,
      });

      // The focused Home's own transport reads the exchanged credential: Team routes work without a reload.
      const teams = await serverFetch(
        teamsListPath,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ v: 1, scope: 'member', archived: 'active' }),
        },
        { retry: 'none' },
      );
      expect(teams.status).toBe(200);
      expect(held.isCurrent(), 'the first 0.2 exchange should preserve the admitted Machine read').toBe(true);

      await screen.unmount();
      screen = undefined;
      await disconnectActiveServerConnection();
      const after = await readAccountIssuance(released.accountId);
      expect(after.signIns).toHaveLength(before.signIns.length + 1);
      expect(after.signIns).toEqual(expect.arrayContaining([...before.signIns, {
        id: parseTokenPayload(exchanged!.token).sid, kind: 'account', method: 'upgraded',
      }]));
      expect(after.notices).toEqual(before.notices);
      const readFeedCount = () => homeDb.userFeedItem.count({ where: { userId: released.accountId } });
      const feedCount = await readFeedCount();
      requests.length = 0;
      const current = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: home.id });
      if (!current) throw new Error('Exchanged credential missing from device storage');
      await restoreConnectionToActiveServer(current);
      screen = await renderScreen(
        <AuthProvider initialCredentials={current}>
          <></>
        </AuthProvider>,
      );
      await getCurrentAuth()?.refreshFromActiveServer();
      expect(requests.length).toBeGreaterThan(0);
      expect(authPaths()).toEqual([]);
      expect(getCurrentAuth()?.credentials).toEqual(exchanged);
      expect(await readAccountIssuance(released.accountId)).toEqual(after);
      expect(await readFeedCount()).toBe(feedCount);
    },
    integrationTimeout,
  );
});
