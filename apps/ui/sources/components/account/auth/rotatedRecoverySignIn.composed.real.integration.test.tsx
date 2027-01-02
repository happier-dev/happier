import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import {
  formatRecoveryKey,
  parseRecoveryKey,
} from '@happier-dev/protocol/auth/recoveryKey';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { sealConnectedServiceCredentialCiphertext } from '@happier-dev/protocol/connect/connectedServiceCipher';
import { ConnectedServiceQuotaGetResultV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import {
  AccountPqEnrollmentMutationResponseV1Schema,
  enrollAccountFromRecoverySecretV1,
} from '@happier-dev/protocol/crypto/accountPqEnrollment';
import {
  admitAccountWritePolicy,
  deriveAccountMachineKeyFromRecoverySecret,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  projectSessionDisplayV1,
  sealSessionOwnerDisplayEnvelopeV1,
  sealSessionSharedDisplayEnvelopeV1Sync,
} from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import {
  encodeSessionOwnerMetadataEnvelopeV1,
  sealSessionOwnerMetadataEnvelopeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

import { installRestoreRouteCommonModuleMocks } from '@/__tests__/routes/(app)/restore/restoreRouteTestHelpers';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import {
  installLocalStorageMock,
  installWebLockManagerMock,
} from '@/auth/storage/tokenStorage.web.testHelpers';
import {
  configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
  installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createBrowserResponse } from '@/dev/testkit/fixtures/browserResponse';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { t } from '@/text';

import {
  createProviderAccountUsageRecordKey,
  createUsageSnapshot,
} from '../../../../../server/sources/app/api/routes/connect/providerAccountUsageTestkit';
import { registerApiRoutes } from '../../../../../server/sources/app/api/api';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createHomeConnectionDescriptorContinuityStoreForServer } from '../../../../../server/sources/app/features/homeConnectionDescriptorContinuity';
import { auth as serverAuth } from '../../../../../server/sources/app/auth/auth';
import type { AuthEmailDelivery } from '../../../../../server/sources/app/auth/email/authEmailDelivery';
import { db } from '../../../../../server/sources/storage/db';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '../../../../../server/sources/testkit/lightSqliteHarness';

const navigation = vi.hoisted(() => ({
  dismissTo: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));
installTokenStorageWebPlatformMocks();
installRestoreRouteCommonModuleMocks({
  router: async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      router: navigation,
    }).module,
  modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
});
installDisconnectedServerSocketBoundary();

const { renderScreen } = await import('@/dev/testkit');
const { initializeAuthRouteRuntimeForTests } =
  await import('@/dev/testkit/harness/authRouteRuntimeHarness');
await initializeAuthRouteRuntimeForTests();
const { installRealActionExecutorModuleLoader } =
  await import('@/dev/testkit/harness/actionHomesHttpHarness');
const { restoreServerAccountForTest } =
  await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { AuthProvider, useAuth } = await import('@/auth/context/AuthContext');
const { accountDirectoryAuthClient, createVerifiedAccountServiceAuthority } =
  await import('@/auth/accountDirectory/accountDirectoryAuthClient');
const { authenticateSelectedAccountServiceWithGeneratedKey, authenticateSelectedAccountServiceWithKey } =
  await import('@/auth/accountDirectory/accountDirectoryKeyAuth');
const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
const { resolveHomeAuthenticationTarget } =
  await import('@/auth/flows/resolveHomeAuthenticationTarget');
const { withPasswordRecoveryEnvelope } =
  await import('@/auth/password/recoverPasswordEnvelopeSecret');
const { captureAccountDirectoryCredentialCustody, subscribeHomeCredentialMutations, TokenStorage } = await import('@/auth/storage/tokenStorage');
const { commitAccountServiceCreation } = await import('@/auth/accountDirectory/commitAccountServiceCreation');
const { provisionEmailPasswordAccount } = await import('@/auth/password/provisionEmailPasswordAccount');
const { requestNativeEmailVerification } = await import('@/sync/api/auth/nativeAuthEmail');
const { createAccountDirectoryClient } = await import('@/sync/api/accountDirectory/accountDirectoryClient');
const { prepareAccountRecoveryKeyRotation } =
  await import('@/components/settings/account/prepareAccountRecoveryKeyRotation');
const { decodeBase64, encodeBase64 } = await import('@/encryption/base64');
const { enrollAccountPassword, prepareE2eeAccountPasswordEnroll } =
  await import('@/sync/api/auth/accountSecurity');
const { resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { resolveAccountScopedCryptoMaterialFromCredentials } =
  await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
const { adoptHomeProfile, setActiveServerId } =
  await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storage');
const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
const { completeAccountServicePostAuth, resumeAccountServicePostAuth } =
  await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth');
const { createFrontDoorActionExecute } =
  await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
const { disconnectActiveServerConnection, switchConnectionToActiveServer } =
  await import('@/sync/runtime/orchestration/connectionManager');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const RestoreScreen = (await import('@/app/(app)/restore/manual')).default;
const { AccountDirectoryKeyLoginForm } =
  await import('./AccountDirectoryKeyLoginForm');
const { AccountServiceContinuation } =
  await import('./AccountServiceContinuation');
const { completeEmailPasswordAuthentication } =
  await import('./emailPassword/completeEmailPasswordAuthentication');
const { E2eePasswordRecoveryScreen } =
  await import('./emailPassword/E2eePasswordRecoveryScreen');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { EmailPasswordAuthPanel } =
  await import('./emailPassword/EmailPasswordAuthPanel');

const homeUrl = 'https://rotated-sign-in.test';
const homeId = 'srv_rotated_sign_in';
const password = 'a genuinely long account password';
const replacementPassword = 'another genuinely long account password';
const oldSessionTitle = 'Session from before the key was replaced';
// Below the lane's 120 s test timeout, so a stopped sign-in reports what the Home answered.
const integrationTimeout = 60_000;
const refusals: string[] = [];
const mailLinks: string[] = [];

let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let disposeExecutor: (() => void) | undefined;
let disposeDevice: (() => void) | undefined;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;

beforeAll(async () => {
  database = await createLightSqliteHarness({
    tempDirPrefix: 'happier-rotated-sign-in-',
    initAuth: true,
    initEncrypt: true,
    initFiles: true,
    env: {
      AUTH_REQUIRED_LOGIN_PROVIDERS: '',
      AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
      HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
      HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      HAPPIER_PUBLIC_SERVER_URL: homeUrl,
      HAPPIER_CANONICAL_SERVER_URL: homeUrl,
      HAPPIER_SERVER_IDENTITY_ID: homeId,
    },
  });
  app = createAuthenticatedTestApp({ authentication: 'real' });
  // Every route a Home serves, wired as startServer does, so no reader meets a route only this test lacks.
  registerApiRoutes(app, {
    homeConnectionDescriptorContinuityStore: createHomeConnectionDescriptorContinuityStoreForServer(process.env),
    authEmailDelivery: {
      isReady: async () => true,
      deliver: async message => {
        if (message.kind === 'native_email_verification') mailLinks.push(message.verifyUrl);
        return { status: 'sent' };
      },
    } satisfies AuthEmailDelivery,
    resolveAuthEmailApplicationLinkTarget: async () => ({
      applicationOrigin: 'https://app.example.test', homeTarget: 'directory-mail-home', serverId: homeId,
    }),
  });
  await app.ready();
  disposeExecutor = await installRealActionExecutorModuleLoader();
});

afterEach(async () => {
  await screen?.unmount();
  screen = undefined;
  await disconnectActiveServerConnection();
  disposeDevice?.();
  disposeDevice = undefined;
});
afterAll(async () => {
  disposeExecutor?.();
  await app?.close();
  await database?.close();
});

// Only HTTP and device storage are adapted: routes, proofs, SQLite, Auth and Sync are the real ones.
const requestRealHome: NonNullable<
  Parameters<typeof setRuntimeFetch>[0]
> = async (input, init) => {
  init?.signal?.throwIfAborted();
  const url = new URL(String(input));
  if (url.origin !== homeUrl)
    return Response.json({ error: 'unavailable' }, { status: 503 });
  const result = await app.inject({
    method: (init?.method ?? 'GET') as
      | 'GET'
      | 'HEAD'
      | 'POST'
      | 'PATCH'
      | 'PUT'
      | 'DELETE',
    url: url.pathname + url.search,
    headers: Object.fromEntries(new Headers(init?.headers)),
    ...(init?.body ? { payload: String(init.body) } : {}),
  });
  if (result.statusCode >= 400) refusals.push(`${init?.method ?? 'GET'} ${url.pathname} ${result.statusCode} ${result.body.slice(0, 200)}`);
  init?.signal?.throwIfAborted();
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers)) {
    for (const field of Array.isArray(value) ? value : [value])
      if (field !== undefined) headers.append(name, String(field));
  }
  return createBrowserResponse(
    new Uint8Array(result.rawPayload),
    result.statusCode,
    headers,
  );
};

/** A device that has never seen this Account: empty storage, with only the Home saved. */
async function openNewDevice() {
  disposeDevice?.();
  const localStorage = installLocalStorageMock();
  const locks = installWebLockManagerMock();
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { origin: homeUrl, hostname: new URL(homeUrl).hostname },
  }));
  vi.stubGlobal('document', {
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: () => {} },
  });
  installPasswordKdfWorkerBoundary();
  disposeDevice = () => {
    locks.restore();
    localStorage.restore();
    vi.unstubAllGlobals();
  };
  resetServerFeaturesClientForTests();
  setRuntimeFetch(requestRealHome);
  const home = await adoptHomeProfile({
    descriptor: {
      v: 1,
      homeServerIdentityId: homeId,
      canonicalServerUrl: homeUrl,
      revision: 1,
      endpoints: [{ kind: 'https', url: homeUrl }],
    },
    source: 'manual',
    suggestedName: 'Personal test Home',
    descriptorAuthority: 'current_connection_observation',
  });
  await setActiveServerId(home.id, { scope: 'device' });
  expect(
    await TokenStorage.getCredentialsForServerUrl(homeUrl, {
      serverId: homeId,
    }),
  ).toBeNull();
}

const requestFor = (credentials: AuthCredentials | null) =>
  createServerFetchAtEndpoint({
    endpointUrl: homeUrl,
    serverId: homeId,
    credentials,
  });

/** Content a person stored before their Account had post-quantum keys: only the original content key opens it. */
async function storeOlderContent(
  accountId: string,
  credentials: AuthCredentials,
) {
  const writePolicy = admitAccountWritePolicy({
    mode: 'e2ee',
    accountScopedWriteV2At: null,
  });
  const material =
    resolveAccountScopedCryptoMaterialFromCredentials(credentials);

  const ownerMetadata = {
    v: 1 as const,
    workspace: { name: oldSessionTitle, path: '/workspace/older' },
  };
  const sharedMetadata = {
    v: 1 as const,
    summary: { text: 'Shared title', updatedAt: 1 },
  };
  const display = projectSessionDisplayV1({ ownerMetadata, sharedMetadata });
  const shared = sealSessionSharedDisplayEnvelopeV1Sync({
    sessionMode: 'plain',
    display: display.shared,
  });
  const owner = sealSessionOwnerDisplayEnvelopeV1({
    accountMode: 'e2ee',
    display: display.owner!,
    material,
    writePolicy,
    randomBytes,
  });
  if (!shared.ok || !owner.ok)
    throw new Error('Expected Session display envelopes');
  const { id: sessionId } = await db.session.create({
    data: {
      accountId,
      tag: randomUUID(),
      encryptionMode: 'plain',
      metadata: JSON.stringify(sharedMetadata),
      metadataVersion: 1,
      metadataLayoutVersion: 1,
      ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(
        sealSessionOwnerMetadataEnvelopeV1({
          ownerMetadata,
          material,
          writePolicy,
          randomBytes,
        }),
      ),
      displayProjectionV1: JSON.stringify({
        v: 1,
        metadataLayoutVersion: 1,
        sourceMetadataVersion: 1,
        shared: shared.envelope,
        owner: owner.envelope,
      }),
    },
  });

  const post = async (path: string, value: unknown) => {
    const response = await requestFor(credentials)(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as unknown;
  };
  const connectedAccountId = randomUUID();
  const ref = {
    service: {
      pluginId: 'example.connected-accounts',
      localId: 'novel-service',
    },
    accountId: connectedAccountId,
  };
  const now = Date.now();
  const snapshot = createUsageSnapshot({
    fetchedAt: now - 20,
    recordKey: createProviderAccountUsageRecordKey({
      accountSubjectId: connectedAccountId,
    }),
  });
  const { credentialRevision } =
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(
      await post('/v4/connect/qualified/credential', {
        ref,
        authenticationModeId: 'api-key',
        expectedCredentialRevision: null,
        content: {
          t: 'encrypted',
          c: sealConnectedServiceCredentialCiphertext({
            writePolicy,
            material,
            randomBytes,
            payload: { token: 'older credential' },
          }),
        },
        metadata: {
          scopes: [],
          providerIdentity: { accountId: connectedAccountId },
        },
      }),
    );
  const source = { ref, bindingKind: 'account' as const };
  await post('/v4/connect/qualified/provider-account-usage', {
    source,
    expectedCredentialRevision: credentialRevision,
    expectedConfigurationRevision: null,
    recordId: snapshot.recordId,
    recordKey: snapshot.recordKey,
    payloadMode: 'sealed_account_scoped_v1',
    status: 'ok',
    sealedPayload: sealProviderAccountUsageSnapshot({
      snapshot,
      material,
      randomBytes,
      writePolicy,
    }),
    fetchedAt: snapshot.fetchedAtMs,
    staleAfterMs: snapshot.staleAfterMs,
  });
  return {
    sessionId,
    observedAtMs: snapshot.observedAtMs,
    usage: {
      source,
      projection: {
        range: { startAtMs: now - 25, endAtMs: now },
        resolution: 'accepted_observations' as const,
      },
    },
  };
}

/** Create an Account, store content, connect a password, then replace the recovery key as Settings does. */
async function createAccountWithReplacedKey() {
  refusals.length = 0;
  await openNewDevice();
  const secret = randomBytes(32);
  const originalContentKey = encodeBase64(
    deriveAccountMachineKeyFromRecoverySecret(secret),
    'base64url',
  );
  const bearer = await authGetTokenAtEndpoint({
    endpointUrl: homeUrl,
    serverId: homeId,
    serverIdentityId: homeId,
    secret,
  });
  const credentials: AuthCredentials = {
    token: bearer.token,
    secret: encodeBase64(secret, 'base64url'),
  };
  const accountId = (await serverAuth.verifyToken(credentials.token))!.userId;
  const request = requestFor(credentials);
  const older = await storeOlderContent(accountId, credentials);
  await enrollAccountFromRecoverySecretV1({
    homeId,
    accountId,
    recoverySecret: secret,
    randomBytes,
    credentialIsCurrent: async () => true,
    mutate: async (body) => {
      const response = await request('/v1/account/encryption', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status, 'signed Account enrollment').toBe(200);
      return AccountPqEnrollmentMutationResponseV1Schema.parse(
        await response.json(),
      );
    },
  });

  // Mail delivery is the one external step: the mailbox is already verified for this Account.
  const email = `${accountId.toLowerCase()}@example.test`;
  await db.accountEmail.create({
    data: { accountId, address: email, normalizedEmail: email },
  });
  await enrollAccountPassword(
    request,
    await prepareE2eeAccountPasswordEnroll(request, {
      accountId,
      email,
      normalizedNativeEmail: email,
      secret,
      newPassword: password,
      expectedAudience: { origin: homeUrl, serverIdentityId: homeId },
    }),
  );

  let oldRecoveryKey = "";
  const replacement = await withPasswordRecoveryEnvelope(
    { request: requestFor(null), readAddress: () => null, email, password },
    async (unlocked) => {
      oldRecoveryKey = formatRecoveryKey(unlocked.secret, unlocked.locator);
      const prepared = await prepareAccountRecoveryKeyRotation({
        request,
        accountId,
        homeId,
        homeOrigin: homeUrl,
        currentBackup: oldRecoveryKey,
        password: {
          authKey: unlocked.authKey,
          wrappingKey: unlocked.wrappingKey,
          kdf: unlocked.kdf,
        },
      });
      expect(await prepared.commit()).toBe(true);
      return prepared.backup;
    },
  );
  expect(
    await serverAuth.verifyToken(credentials.token),
    'replacing the key signs every device out',
  ).toBeNull();
  return {
    accountId,
    email,
    oldRecoveryKey,
    newRecoveryKey: replacement,
    originalContentKey,
    older,
  };
}
type ReplacedKeyAccount = Awaited<
  ReturnType<typeof createAccountWithReplacedKey>
>;

const describeScreen = () => JSON.stringify({ text: screen?.getTextContent(), refusals });

async function typeRecoveryKey(recoveryKey: string) {
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        screen!.findByTestId('restore-manual-secret-input'),
        describeScreen(),
      ).not.toBeNull();
    },
    { timeout: integrationTimeout },
  );
  await act(async () => {
    screen!.changeTextByTestId('restore-manual-secret-input', recoveryKey);
  });
  await screen!.pressByTestIdAsync('restore-manual-submit');
}

async function signInAtHomeWithKey(account: ReplacedKeyAccount) {
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <RestoreScreen />
    </AuthProvider>,
  );
  await typeRecoveryKey(account.newRecoveryKey);
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        navigation.dismissTo,
        describeScreen(),
      ).toHaveBeenCalledWith('/');
    },
    { timeout: integrationTimeout },
  );
}

async function signInAtHomeWithPassword(account: ReplacedKeyAccount) {
  const target = resolveHomeAuthenticationTarget({
    kind: 'saved_profile',
    profileRef: homeId,
  })!;
  const completed = vi.fn();
  const HomePasswordSignIn = () => {
    const auth = useAuth();
    return (
      <EmailPasswordAuthPanel
        target={target}
        recoveryTarget={homeId}
        action="login"
        mode="keyed"
        onBack={() => {}}
        onAuthenticated={async (outcome) => {
          await completeEmailPasswordAuthentication({
            outcome,
            target: { serverUrl: homeUrl, serverId: target.serverId },
            loginWithCredentials: auth.loginWithCredentials,
            onCompleted: completed,
          });
        }}
      />
    );
  };
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <HomePasswordSignIn />
    </AuthProvider>,
  );
  await act(async () => {
    screen!.changeTextByTestId('email-password-email', account.email);
  });
  await act(async () => {
    screen!.changeTextByTestId('email-password-password', password);
  });
  await screen.pressByTestIdAsync('email-password-submit');
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(completed, describeScreen()).toHaveBeenCalled();
    },
    { timeout: integrationTimeout },
  );
}

async function discoverService() {
  const discovered =
    await accountDirectoryAuthClient.discoverAuthenticationMethods({
      endpointUrl: homeUrl,
      expectedServerIdentityId: homeId,
    });
  if (discovered.kind !== 'supported_account_service')
    throw new Error(
      `Expected an Account Service: ${JSON.stringify(discovered.kind)}`,
    );
  return createVerifiedAccountServiceAuthority(discovered);
}
const enterOwnHome: AccountContinuationIntent = {
  kind: 'enter',
  target: { kind: 'automatic' },
};

async function expectHomeEntered(onResult: ReturnType<typeof vi.fn>) {
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        onResult.mock.lastCall?.[0],
        JSON.stringify({ result: onResult.mock.lastCall?.[0], refusals }),
      ).toMatchObject({ kind: 'home_entered', homeServerIdentityId: homeId });
    },
    { timeout: integrationTimeout },
  );
}

async function mountSameServiceKeyLogin(signal?: AbortSignal) {
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountDirectoryKeyLoginForm
        service={await discoverService()}
        serviceName="Service"
        intent={enterOwnHome}
        signal={signal}
        onBack={() => {}}
        onResult={onResult}
      />
    </AuthProvider>,
  );
  return onResult;
}

async function prepareSameDeviceServiceReturn() {
  database.resetEnv({
    HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
  });
  await openNewDevice();
  const secret = new Uint8Array(randomBytes(32));
  const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret });
  const credentials = { token: bearer.token, secret: encodeBase64(secret, 'base64url') };
  const accountId = (await serverAuth.verifyToken(credentials.token))!.userId;
  expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, credentials)).toBe(true);
  expect((await authenticateSelectedAccountServiceWithKey({ service: await discoverService(), secret })).kind).toBe('authenticated');
  return { secret, credentials, accountId };
}

async function signOutOfSameHome(credentials: AuthCredentials) {
  let auth: ReturnType<typeof useAuth> | undefined;
  function CaptureAuth() {
    auth = useAuth();
    return null;
  }
  const mounted = await renderScreen(<AuthProvider initialCredentials={credentials}><CaptureAuth /></AuthProvider>);
  try {
    await act(async () => { expect(await auth!.logout()).toMatchObject({ kind: 'completed' }); });
    expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId })).toBeNull();
    expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: homeUrl, serverIdentityId: homeId })).not.toBeNull();
  } finally {
    await mounted.unmount();
  }
}

async function signInAtServiceWithKey(account: ReplacedKeyAccount) {
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountDirectoryKeyLoginForm
        service={await discoverService()}
        serviceName="Service"
        intent={enterOwnHome}
        onBack={() => {}}
        onResult={onResult}
      />
    </AuthProvider>,
  );
  await typeRecoveryKey(account.newRecoveryKey);
  await expectHomeEntered(onResult);
}

async function signInAtServiceWithPassword(account: ReplacedKeyAccount) {
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountDirectoryKeyLoginForm
        service={await discoverService()}
        serviceName="Service"
        mode="password"
        password={{ login: null, view: 'sign_in' }}
        intent={enterOwnHome}
        onBack={() => {}}
        onResult={onResult}
      />
    </AuthProvider>,
  );
  await act(async () => {
    screen!.changeTextByTestId('account-service-password-email', account.email);
  });
  await act(async () => {
    screen!.changeTextByTestId('account-service-password-password', password);
  });
  await screen.pressByTestIdAsync('account-service-password-submit');
  await expectHomeEntered(onResult);
}

/** A service sign-in that holds no key (for example through a provider) asks for the recovery key to open the Home. */
async function signInAtServiceThenEnterKey(account: ReplacedKeyAccount) {
  const parsed = parseRecoveryKey(account.newRecoveryKey);
  if (!parsed.ok) throw new Error('Expected the replacement recovery key');
  const service = await discoverService();
  const outcome = await authenticateSelectedAccountServiceWithKey({
    service,
    secret: parsed.bytes,
    locator: parsed.locator,
  });
  if (outcome.kind !== 'authenticated')
    throw new Error(`Expected a service session: ${outcome.kind}`);
  outcome.session.takeKeyAuthSecret()?.fill(0);
  const input = {
    service,
    session: outcome.session,
    credentialTokenDigest: outcome.credentialTokenDigest,
    intent: enterOwnHome,
  };
  const asked = await completeAccountServicePostAuth(input);
  expect(asked, JSON.stringify({ asked, refusals })).toMatchObject({
    kind: 'home_material_required',
    reason: 'missing_material',
  });
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountServiceContinuation
        input={input}
        result={asked}
        onResult={onResult}
        onBack={() => {}}
      />
    </AuthProvider>,
  );
  await typeRecoveryKey(account.newRecoveryKey);
  await expectHomeEntered(onResult);
}

async function recoverPasswordWithKey(account: ReplacedKeyAccount) {
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <E2eePasswordRecoveryScreen homeTarget={homeId} />
    </AuthProvider>,
  );
  await typeRecoveryKey(account.newRecoveryKey);
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        screen!.findByTestId('e2ee-password-recovery-password'),
        describeScreen(),
      ).not.toBeNull();
    },
    { timeout: integrationTimeout },
  );
  await act(async () => {
    screen!.changeTextByTestId(
      'e2ee-password-recovery-password',
      replacementPassword,
    );
  });
  await act(async () => {
    screen!.changeTextByTestId(
      'e2ee-password-recovery-confirm',
      replacementPassword,
    );
  });
  await act(async () => {
    await screen!.findAllByType(RoundButton).find(button => button.props.title === 'settingsAccount.nativePassword.setNewPassword')!.props.action();
  });
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        await TokenStorage.getCredentialsForServerUrl(homeUrl, {
          serverId: homeId,
        }),
        describeScreen(),
      ).not.toBeNull();
    },
    { timeout: integrationTimeout },
  );
}

const shownSessionTitle = (account: ReplacedKeyAccount) =>
  storage.getState().sessionListRowsByServerId[homeId]?.[
    account.older.sessionId
  ]?.metadata?.name;

/** The list shows a Session before its encrypted title is open; wait for the title as a person would. */
async function readSessionTitle(account: ReplacedKeyAccount) {
  await vi
    .waitFor(
      async () => {
        await act(async () => {});
        expect(shownSessionTitle(account)).toBeDefined();
      },
      { timeout: 10_000 },
    )
    .catch(() => undefined);
  return shownSessionTitle(account);
}

/** Reopen the app with exactly what the sign-in saved, and read what the person stored before. */
async function readOlderContent(
  account: ReplacedKeyAccount,
  credentials: AuthCredentials,
) {
  await screen?.unmount();
  screen = undefined;
  const mounted = await restoreServerAccountForTest({
    serverUrl: homeUrl,
    serverIdentityId: homeId,
    credentials,
    configureSocket:
      configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
    request: requestRealHome,
  });
  try {
    await getSyncSingleton().refreshSessions({
      awaitSessionListHydration: true,
    });
    const sessionTitle = await readSessionTitle(account);
    const execute = createFrontDoorActionExecute(undefined, {
      connectedServiceQuotaReadOptions: { includePendingWork: false },
    });
    const usage = await execute(
      'connectedServices.quota.get',
      account.older.usage,
      { surface: 'ui', serverId: homeId, expectedAccountId: account.accountId },
    );
    return {
      sessionTitle,
      usageObservedAtMs: usage.ok
        ? ConnectedServiceQuotaGetResultV1Schema.parse(usage.result).pageFacts
            ?.resetWitness?.observedAtMs
        : usage.errorCode,
    };
  } finally {
    await mounted.dispose();
    setRuntimeFetch(requestRealHome);
  }
}

it('finishes a same-device encrypted Home return from one Account Service key entry', async () => {
  const { secret, credentials } = await prepareSameDeviceServiceReturn();
  await signOutOfSameHome(credentials);
  const controller = new AbortController();
  const onResult = await mountSameServiceKeyLogin(controller.signal);
  const publishedMaterial: string[] = [];
  const unsubscribe = subscribeHomeCredentialMutations(event => {
    if (event.kind === 'credentials_set') {
      publishedMaterial.push(event.credentials && 'secret' in event.credentials ? 'keyed' : 'token-only');
    }
  });
  let sawModeResponse = false;
  let challenges = 0;
  setRuntimeFetch(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const response = await requestRealHome(input, init);
    if (path === '/v1/auth/challenge') challenges++;
    if (path === '/v1/account/encryption/currentness' && !sawModeResponse) {
      sawModeResponse = true;
      if (publishedMaterial[0] === 'token-only') {
        // Recreate the observed order: the shell can retire this surface
        // after a token-only publication while the mode response is in flight.
        controller.abort();
      }
    }
    return response;
  });
  try {
    await typeRecoveryKey(formatRecoveryKey(secret));
    await vi.waitFor(() => expect(onResult.mock.calls.length > 0
      || screen!.findByTestId('restore-manual-secret-error') !== null).toBe(true), { timeout: integrationTimeout });
    const result = onResult.mock.lastCall?.[0];
    const reason = result && 'reason' in result ? result.reason : undefined;
    expect(result, JSON.stringify({ result: result?.kind, reason, challenges, publishedMaterial })).toMatchObject({
      kind: 'home_entered', homeServerIdentityId: homeId,
    });
    expect(publishedMaterial.length).toBeGreaterThan(0);
    expect(publishedMaterial).not.toContain('token-only');
    expect(challenges).toBeGreaterThan(0);
  } finally {
    unsubscribe();
    secret.fill(0);
  }
});

async function beginServiceReturn(secret: Uint8Array) {
  const service = await discoverService();
  const outcome = await authenticateSelectedAccountServiceWithKey({ service, secret });
  if (outcome.kind !== 'authenticated') throw new Error(`Expected a service session: ${outcome.kind}`);
  return { service, session: outcome.session, credentialTokenDigest: outcome.credentialTokenDigest, intent: enterOwnHome };
}

it('asks for the Home key when the Account Service key does not match the Home Account', async () => {
  const { secret, credentials } = await prepareSameDeviceServiceReturn();
  const otherKey = new Uint8Array(randomBytes(32));
  await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret: otherKey });
  await signOutOfSameHome(credentials);
  const input = await beginServiceReturn(secret);
  const { createAccountDirectorySession } = await import('@/sync/domains/accountDirectory/accountDirectorySession');
  // Model an authenticated Directory session whose supplied key belongs to a different Account.
  input.session.takeKeyAuthSecret()?.fill(0);
  input.session = createAccountDirectorySession({ endpoint: homeUrl, serverIdentityId: homeId }, {
    capability: input.service.capability, keyAuthSecret: otherKey,
  });
  const result = await completeAccountServicePostAuth(input);
  expect(result).toMatchObject({ kind: 'home_material_required', reason: 'missing_material' });
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountServiceContinuation input={input} result={result} onResult={onResult} onBack={() => {}} />
    </AuthProvider>,
  );
  await typeRecoveryKey(formatRecoveryKey(secret));
  await expectHomeEntered(onResult);
});

it('keeps the Home sign-in and offers retry when the early key proof hits a network failure', async () => {
  const { secret, credentials } = await prepareSameDeviceServiceReturn();
  await signOutOfSameHome(credentials);
  const input = await beginServiceReturn(secret);
  setRuntimeFetch(async (url, init) => new URL(String(url)).pathname === '/v1/account/encryption/currentness'
    ? Response.json({ error: 'unavailable' }, { status: 503 }) : requestRealHome(url, init));
  const result = await completeAccountServicePostAuth(input);
  expect(result).toMatchObject({ kind: 'failure', stage: 'material', recovery: 'retry_stage', homeCredentialCommitted: true });
  const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
  expect(stored !== null && !('secret' in stored)).toBe(true);
  setRuntimeFetch(requestRealHome);
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountServiceContinuation input={input} result={result} onResult={onResult} onBack={() => {}} />
    </AuthProvider>,
  );
  await screen.pressByTestIdAsync('account-service-continuation-failure-action');
  await vi.waitFor(() => expect(onResult.mock.lastCall?.[0]).toMatchObject({
    kind: 'home_material_required', reason: 'missing_material',
  }), { timeout: integrationTimeout });
});

const directoryTarget = { endpoint: homeUrl, serverIdentityId: homeId };
const returnTarget = { serverUrl: homeUrl, serverId: homeId };

async function convertReturnAccount(credentials: AuthCredentials, fromMode: 'e2ee' | 'plain') {
  const { convertAccountEncryptionMode } = await import('@/sync/ops/account/convertAccountEncryptionMode');
  await switchConnectionToActiveServer();
  const scope = storage.getState().settingsScope;
  expect(scope).not.toBeNull();
  const toMode = fromMode === 'e2ee' ? 'plain' : 'e2ee';
  expect(await convertAccountEncryptionMode({
    credentials,
    profile: { connectedServicesV2: [], connectedAccountsV4: [], linkedProviders: [] },
    settingsScope: scope!,
    accountEncryptionMode: fromMode,
    toMode,
    admitSettings: async () => {},
    persistCredentials: async (next, options) => {
      expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId, expectedCredentials: options?.expectedCredentials }, next)).toBe(true);
      return { kind: 'completed' };
    },
  }), JSON.stringify(refusals)).toEqual({ mode: toMode });
  const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
  if (!stored) throw new Error('Expected the Home credential after conversion');
  return stored;
}

it('returns after turning encryption off and forgetting the historical key', async () => {
  const { secret, credentials } = await prepareSameDeviceServiceReturn();
  const historical = await convertReturnAccount(credentials, 'e2ee');
  expect(historical).toMatchObject({ custody: 'historical' });
  const restored = await restoreServerAccountForTest({
    serverUrl: homeUrl, serverIdentityId: homeId, credentials: historical, credentialsFromStorage: true,
    configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness, request: requestRealHome,
  });
  const { Modal } = await import('@/modal');
  const { forgetHistoricalEncryptionKey } = await import('@/sync/ops/account/forgetHistoricalEncryptionKey');
  const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
  screen = await renderScreen(<AuthProvider initialCredentials={historical}><></></AuthProvider>);
  try {
    await act(async () => {
      await forgetHistoricalEncryptionKey({ settingsScope: storage.getState().settingsScope! });
      expect(confirm).toHaveBeenCalledOnce();
    });
  } finally {
    confirm.mockRestore();
    await screen.unmount();
    screen = undefined;
    await restored.dispose();
    setRuntimeFetch(requestRealHome);
  }
  const tokenOnly = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
  expect(tokenOnly !== null && !('secret' in tokenOnly) && !('encryption' in tokenOnly)).toBe(true);
  await signOutOfSameHome(tokenOnly!);
  const onResult = await mountSameServiceKeyLogin();
  await typeRecoveryKey(formatRecoveryKey(secret));
  await expectHomeEntered(onResult);
  const directoryKey = await captureAccountDirectoryCredentialCustody(directoryTarget).readXWingPublicKey?.();
  expect(directoryKey === null).toBe(true);
});

it.each(['off', 'back on'] as const)('returns through the service after following encryption %s from another device', async (direction) => {
  const { secret, credentials } = await prepareSameDeviceServiceReturn();
  const directoryBearer = await TokenStorage.accountDirectoryAuthCredentials.get(directoryTarget);
  if (!directoryBearer) throw new Error('Expected a restricted Directory bearer');
  const historical = await convertReturnAccount(credentials, 'e2ee');
  if (direction === 'back on') await convertReturnAccount(historical, 'plain');

  // Open the other device with the credentials it held before the signed change.
  await disconnectActiveServerConnection();
  await openNewDevice();
  const { deriveAccountDirectoryCredentialRetention } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
  const { readAccountSignInCustody } = await import('@/auth/storage/tokenStorage');
  const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
  const { resolveScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
  const before = direction === 'off' ? credentials : historical;
  const retention = deriveAccountDirectoryCredentialRetention(before)?.retainedContentKey;
  if (!retention) throw new Error('Expected the other device to hold the Directory key');
  expect(await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, before)).toBe(true);
  expect(await TokenStorage.accountDirectoryAuthCredentials.set(directoryTarget, directoryBearer, {
    retainedContentKey: { ...retention, ...(direction === 'back on' ? { custody: 'historical' as const } : {}) },
  })).toBe(true);

  if (direction === 'off') {
    await expect(fetchAccountEncryptionCurrentness(before, { request: requestFor(before) })).rejects.toMatchObject({
      code: 'account_mode_downgrade_unverified',
    });
  } else {
    await expect(resolveScopedAccountEncryption({ ...returnTarget, credentials: before })).resolves.not.toBeNull();
  }
  const expectedCustody = direction === 'off' ? 'historical' : 'active';
  const readStored = () => TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: homeId });
  const { readAccountE2eeCustody } = await import('@/auth/storage/tokenStorage');
  await vi.waitFor(async () => {
    const current = await readStored();
    expect(current && readAccountE2eeCustody(current)).toBe(expectedCustody);
  }, { timeout: integrationTimeout });
  const current = await readStored();
  if (!current) throw new Error('Expected the second device Home credential');
  await signOutOfSameHome(current);
  expect(await readAccountSignInCustody({
    endpointUrl: homeUrl, canonicalServerUrl: homeUrl, serverIdentityId: homeId, credentialTarget: 'account_directory',
  })).toBe(expectedCustody);
  const onResult = await mountSameServiceKeyLogin();
  await typeRecoveryKey(formatRecoveryKey(secret));
  await expectHomeEntered(onResult);
});

it.each([
  ['the recovery key at their Home', 'disabled', signInAtHomeWithKey],
  ['a password at their Home', 'disabled', signInAtHomeWithPassword],
  [
    'a forgotten password and the recovery key',
    'disabled',
    recoverPasswordWithKey,
  ],
  [
    'the recovery key on a server that is both Account Service and Home',
    'self',
    signInAtServiceWithKey,
  ],
  [
    'a password on a server that is both Account Service and Home',
    'self',
    signInAtServiceWithPassword,
  ],
  [
    'the recovery key asked for after a keyless Account Service sign-in',
    'self',
    signInAtServiceThenEnterKey,
  ],
] as const)(
  'opens content from before the key was replaced after signing in on another device with %s',
  async (_label, serviceMode, signIn) => {
    database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: serviceMode });
    navigation.dismissTo.mockClear();
    const account = await createAccountWithReplacedKey();
    const accounts = await db.account.count();
    await openNewDevice();

    await signIn(account);

    const saved = await TokenStorage.getCredentialsForServerUrl(homeUrl, {
      serverId: homeId,
    });
    expect(await serverAuth.verifyToken(saved!.token)).toMatchObject({
      userId: account.accountId,
    });
    expect(await db.account.count(), 'no second Account').toBe(accounts);
    // Session titles and usage can also open through the Home's recovery history. Other readers,
    // such as an encryption mode change, have only this saved key.
    expect(saved).toMatchObject({
      legacyContentKey: account.originalContentKey,
    });
    expect(await readOlderContent(account, saved!)).toEqual({
      sessionTitle: oldSessionTitle,
      usageObservedAtMs: account.older.observedAtMs,
    });
  },
);

it('explains why a replaced recovery key cannot sign in and accepts the current key', async () => {
  database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'disabled' });
  navigation.dismissTo.mockClear();
  const account = await createAccountWithReplacedKey();
  await openNewDevice();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <RestoreScreen />
    </AuthProvider>,
  );
  await typeRecoveryKey(account.oldRecoveryKey);
  await vi.waitFor(() => {
    expect(screen!.findByTestId('restore-manual-secret-error'), describeScreen()).not.toBeNull();
  }, { timeout: integrationTimeout });
  expect(screen!.getTextContent()).toContain(t('errors.recoveryKeyDoesNotOpenAccount'));
  expect(navigation.dismissTo).not.toHaveBeenCalled();
  await typeRecoveryKey(account.newRecoveryKey);
  await vi.waitFor(() => expect(navigation.dismissTo).toHaveBeenCalledWith('/'), { timeout: integrationTimeout });
});

it('signing in again restores the original content key on a device that saved the new key without it', async () => {
  database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'disabled' });
  navigation.dismissTo.mockClear();
  const account = await createAccountWithReplacedKey();
  await openNewDevice();
  await signInAtHomeWithKey(account);
  const { legacyContentKey: _original, ...damaged } =
    (await TokenStorage.getCredentialsForServerUrl(homeUrl, {
      serverId: homeId,
    })) as Extract<AuthCredentials, { secret: string }>;

  navigation.dismissTo.mockClear();
  await openNewDevice();
  await TokenStorage.setCredentialsForServerUrl(
    homeUrl,
    { serverId: homeId },
    damaged,
  );
  await signInAtHomeWithKey(account);
  const repaired = await TokenStorage.getCredentialsForServerUrl(homeUrl, {
    serverId: homeId,
  });
  expect(repaired).toMatchObject({
    legacyContentKey: account.originalContentKey,
  });
  expect(await readOlderContent(account, repaired!)).toEqual({
    sessionTitle: oldSessionTitle,
    usageObservedAtMs: account.older.observedAtMs,
  });
});

it('refuses an unknown Account Service key without creating an Account', async () => {
  database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self' });
  await openNewDevice();
  const service = await discoverService();
  const before = await db.account.count();
  const onResult = vi.fn();
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <AccountDirectoryKeyLoginForm
        service={service}
        serviceName="Service"
        intent={enterOwnHome}
        onBack={() => {}}
        onResult={onResult}
      />
    </AuthProvider>,
  );
  await typeRecoveryKey(formatRecoveryKey(randomBytes(32)));
  await vi.waitFor(() => {
    expect(screen!.findByTestId('restore-manual-secret-error'), describeScreen()).not.toBeNull();
  }, { timeout: integrationTimeout });
  expect(await db.account.count()).toBe(before);
  // The refusal stays on the key form; its host sees no finished sign-in.
  expect(onResult).not.toHaveBeenCalled();
  expect(screen!.getTextContent()).toContain(t('errors.recoveryKeyAccountNotFound', { home: homeUrl }));
  expect(screen!.findByTestId('restore-manual-create-account')).toBeNull();
});

it('publishes the Home label after a generated Account Service sign-up and opens it on another device', async () => {
  database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self' });
  await openNewDevice();
  refusals.length = 0;
  const service = await discoverService();
  const auth = await authenticateSelectedAccountServiceWithGeneratedKey({ service });
  expect(auth.kind, JSON.stringify(refusals)).toBe('authenticated');
  if (auth.kind !== 'authenticated') throw new Error('Expected generated Account Service sign-up');
  try {
    const { accountId } = await auth.session.readAccountSummary();
    const previousHomeSignIn = await authGetTokenAtEndpoint({
      endpointUrl: homeUrl,
      serverId: homeId,
      serverIdentityId: homeId,
      secret: randomBytes(32),
    });
    await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, previousHomeSignIn);
    const input = {
      ...auth,
      intent: { kind: 'link' as const, homeServerIdentityId: homeId },
    };
    expect(await completeAccountServicePostAuth(input), JSON.stringify(refusals))
      .toEqual({ kind: 'home_linked', homeServerIdentityId: homeId });
    const [linkedHome] = auth.session.snapshot.homes;
    expect(linkedHome).toMatchObject({ homeServerIdentityId: homeId });
    expect(linkedHome?.label).toBe('Personal test Home');
    const selfLink = await db.accountDirectoryLink.findUniqueOrThrow({
      where: { issuerServerIdentityId_issuerSubjectId: { issuerServerIdentityId: homeId, issuerSubjectId: accountId } },
    });
    expect(selfLink.accountId).toBe(accountId);

    await openNewDevice();
    const again = await authenticateSelectedAccountServiceWithKey({
      service: await discoverService(),
      secret: auth.recoverySecret,
    });
    expect(again.kind).toBe('authenticated');
    if (again.kind !== 'authenticated') throw new Error('Expected saved-key sign-in');
    await again.session.refresh();
    expect(again.session.snapshot.homes).toEqual([linkedHome]);
  } finally {
    auth.recoverySecret.fill(0);
  }
});

it.each(['e2ee', 'plain'] as const)('opens a named Home from saved Directory custody after %s email sign-up', async (accountMode) => {
  database.resetEnv({
    HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
  });
  await openNewDevice();
  const target = {
    endpointUrl: homeUrl, canonicalServerUrl: homeUrl, addressAnchorUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
  };
  const request = createServerFetchAtEndpoint({ ...target, credentials: null });
  const email = `directory-${accountMode}@example.test`;
  mailLinks.length = 0;
  await requestNativeEmailVerification(request, { email });
  expect(mailLinks).toHaveLength(1);
  const token = new URL(mailLinks[0]!).pathname.split('/').at(-1)!;
  const created = await provisionEmailPasswordAccount({
    target, accountMode, email, password, credentialTarget: 'account_directory',
    admission: { kind: 'native_email_verification', token },
  });
  const directoryTarget = { endpoint: homeUrl, serverIdentityId: homeId };
  // The mail landing commits these credentials while it still has the sign-up outcome.
  try {
    expect(await commitAccountServiceCreation({
      endpointUrl: homeUrl, serverIdentityId: homeId, credentials: created.credentials,
    })).toBe(true);
    // Complete the recipient's setup at the real service before testing a later label write.
    if (created.recoverySecret) {
      await createAccountDirectoryClient(directoryTarget).ensureRecoveryRecipient({
        accountId: created.accountId, recoverySecret: created.recoverySecret, isCurrent: () => true,
      });
    }
  } finally {
    created.recoverySecret?.fill(0);
  }
  const custody = captureAccountDirectoryCredentialCustody(directoryTarget);
  expect(await custody.readXWingPublicKey?.() !== null).toBe(accountMode === 'e2ee');
  await expectSavedDirectoryHomeLabel(directoryTarget, 'Mail sign-up Home');
});

it('opens a named Home from saved Directory custody after a fresh keyed OAuth sign-up', async ({ onTestFinished }) => {
  const provider = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST' && request.url === '/token') {
      response.end(JSON.stringify({ access_token: 'test-provider-token' }));
    } else if (request.method === 'GET' && request.url === '/user') {
      response.end(JSON.stringify({ id: 789, login: 'directoryoauthtest' }));
    } else {
      response.writeHead(404).end();
    }
  });
  const listening = once(provider, 'listening');
  provider.listen(0, '127.0.0.1');
  await listening;
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    provider.close(error => error ? reject(error) : resolve());
  }));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Expected the provider fixture to listen on TCP');
  const providerOrigin = 'http://127.0.0.1:' + address.port;
  database.resetEnv({
    HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
    GITHUB_CLIENT_ID: 'test-client',
    GITHUB_CLIENT_SECRET: 'test-secret',
    GITHUB_REDIRECT_URL: homeUrl + '/v1/oauth/github/callback',
    HAPPIER_WEBAPP_URL: 'https://app.example.test',
    AUTH_SIGNUP_PROVIDERS: 'github',
    GITHUB_OAUTH_TOKEN_URL: providerOrigin + '/token',
    GITHUB_API_USER_URL: providerOrigin + '/user',
  });
  await openNewDevice();
  const { url, pending } = await accountDirectoryAuthClient.startOAuth({
    endpointUrl: homeUrl, endpointServerIdentityId: homeId, canonicalServerUrl: homeUrl,
    providerId: 'github', mode: 'keyed', entryIntent: enterOwnHome, returnTo: '/',
  });
  const state = new URL(url).searchParams.get('state');
  if (!state || !pending.secret) throw new Error('Expected a keyed OAuth attempt');
  const callback = await app.inject({
    method: 'GET', url: '/v1/oauth/github/callback?code=test-code&state=' + encodeURIComponent(state),
  });
  expect(callback.statusCode).toBe(302);
  const callbackQuery = new URL(callback.headers.location!).searchParams;
  expect(callbackQuery.get('error')).toBeNull();
  const pendingKey = callbackQuery.get('pending');
  if (!pendingKey) throw new Error('Expected an OAuth return from the Account Service');
  const { ModalProvider } = await import('@/modal');
  screen = await renderScreen(<ModalProvider />);
  const exchange = accountDirectoryAuthClient.exchangeOAuth({
    endpointUrl: homeUrl, serverIdentityId: homeId, canonicalServerUrl: homeUrl,
    providerId: 'github', purpose: 'account_directory', credentialTarget: 'account_directory',
    mode: 'keyed', pending, pendingKey,
  });
  await vi.waitFor(() => {
    expect(screen!.findByTestId('recovery-key-saved')).not.toBeNull();
  }, { timeout: integrationTimeout });
  await screen.pressByTestIdAsync('recovery-key-saved');
  const exchanged = await exchange;
  expect(exchanged.kind === 'failed' ? exchanged.code : exchanged.kind).toBe('authenticated');
  const directoryTarget = { endpoint: homeUrl, serverIdentityId: homeId };
  const directory = createAccountDirectoryClient(directoryTarget);
  const account = await directory.getMe();
  expect(account.encryptionMode).toBe('e2ee');
  const recoverySecret = decodeBase64(pending.secret, 'base64url');
  try {
    await directory.ensureRecoveryRecipient({ accountId: account.accountId, recoverySecret, isCurrent: () => true });
  } finally {
    recoverySecret.fill(0);
  }
  await expectSavedDirectoryHomeLabel(directoryTarget, 'Provider sign-up Home');
});

async function expectSavedDirectoryHomeLabel(
  directoryTarget: { endpoint: string; serverIdentityId: string },
  label: string,
) {
  const home = {
    homeServerIdentityId: homeId,
    label,
    connectionDescriptor: {
      v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: homeUrl, revision: 1,
      endpoints: [{ kind: 'https' as const, url: homeUrl }],
    },
  };
  // Each client opens a new custody snapshot from device storage, with no one-shot sign-up key.
  const named = await createAccountDirectoryClient(directoryTarget).putHome(home);
  expect(named).toMatchObject(home);
  expect((await createAccountDirectoryClient(directoryTarget).listHomes()).homes).toEqual([named]);
}

it('retries a failed first recipient enrollment before writing trust to a different Home', async () => {
  database.resetEnv({ HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'disabled' });
  await openNewDevice();
  const externalUrl = 'https://other-home.test';
  const descriptor = {
    v: 1 as const,
    homeServerIdentityId: 'srv_other_home',
    canonicalServerUrl: externalUrl,
    revision: 1,
    endpoints: [{ kind: 'https' as const, url: externalUrl }],
  };
  const home = await adoptHomeProfile({
    descriptor, source: 'manual', suggestedName: 'Other test Home',
    descriptorAuthority: 'current_connection_observation',
  });
  const homeSignIn = await authGetTokenAtEndpoint({
    endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret: randomBytes(32),
  });
  await TokenStorage.setCredentialsForServerUrl(externalUrl, { serverId: home.id }, homeSignIn);
  let link: unknown;
  let unavailable = true;
  setRuntimeFetch(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === externalUrl) {
      // The service and completing App are real. This is the other Home's HTTP boundary.
      if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
        return Response.json({
          features: {}, capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
          homeConnectionDescriptor: descriptor,
        });
      }
      if (init?.method !== 'PUT' || url.pathname !== '/v1/account/directory-links/' + homeId) {
        return Response.json({ error: 'invalid_request' }, { status: 400 });
      }
      if (new Headers(init.headers).get('authorization') !== 'Bearer ' + homeSignIn.token) {
        return Response.json({ error: 'invalid_token' }, { status: 401 });
      }
      const { relink: _relink, ...binding } = JSON.parse(String(init.body));
      link = binding;
      return Response.json(binding);
    }
    if (unavailable && url.pathname === '/v1/account/encryption' && init?.method === 'PATCH') {
      return Response.json({ error: 'internal' }, { status: 503 });
    }
    return await requestRealHome(input, init);
  });
  const recoverySecret = new Uint8Array(randomBytes(32));
  try {
    const service = await discoverService();
    // Model an existing Account created before sign-up enrolled recipients.
    await authGetTokenAtEndpoint({
      endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
      credentialTarget: 'account_directory', secret: recoverySecret,
      verifiedServerFeaturesSnapshot: service.snapshot,
    });
    const auth = await authenticateSelectedAccountServiceWithKey({ service, secret: recoverySecret });
    if (auth.kind !== 'authenticated') throw new Error('Expected Account Service sign-in');
    const input = {
      ...auth,
      intent: { kind: 'link' as const, homeServerIdentityId: descriptor.homeServerIdentityId },
    };
    const refusal = await completeAccountServicePostAuth(input);
    expect(link, JSON.stringify(refusals)).toBeUndefined();
    expect(refusal).toMatchObject({ kind: 'failure', stage: 'link', recovery: 'retry_stage' });
    expect((await auth.session.refresh()).homes).toEqual([]);

    unavailable = false;
    expect(await resumeAccountServicePostAuth(input, refusal), JSON.stringify(refusals))
      .toEqual({ kind: 'home_linked', homeServerIdentityId: descriptor.homeServerIdentityId });
    const { accountId } = await auth.session.readAccountSummary();
    expect(link).toMatchObject({ issuerServerIdentityId: homeId, issuerSubjectId: accountId });
    expect(auth.session.snapshot.homes).toMatchObject([
      { homeServerIdentityId: descriptor.homeServerIdentityId, label: 'Other test Home' },
    ]);
  } finally {
    recoverySecret.fill(0);
  }
});
