import { prepareNativeEmailPasswordSignInKey } from '../../../../apps/cli/src/auth/nativeEmailPasswordCrypto';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { FeaturesResponseSchema, ServerAddEnvelopeSchema } from '@happier-dev/protocol';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import { AccountMtlsIdentityConnectChallengeV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import {
  NATIVE_AUTH_EMAIL_LOGIN_PATH_V1,
  NATIVE_AUTH_EMAIL_PROVISION_PATH_V1,
  NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
  NativeEmailPasswordLoginResponseV1Schema,
  NativeEmailPasswordProvisionResponseV1Schema,
} from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { HomeSettingsProjectionV1Schema } from '@happier-dev/protocol/home/governance/settings';
import {
  expect, test, type Browser, type BrowserContext, type Locator, type Page, type Request, type WebSocket,
} from '@playwright/test';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAccountRecoveryAuth, createTestAuth, type TestSigningAuth } from '../../src/testkit/auth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { startLoopbackAuthEmailSmtp } from '../../src/testkit/network/loopbackAuthEmailSmtp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { createSession, createSessionWithCiphertexts, fetchMessagesSince } from '../../src/testkit/sessions';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { createSessionFromNewSessionComposer } from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { gotoCommittedWithRetries, gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { openAccountSettingsFromHome } from '../../src/testkit/uiE2e/openAccountSettingsFromHome';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { normalizeUiStorageScope, scopedUiStorageId } from '../../src/testkit/uiE2e/uiWebStorageContract';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

test.use(secretBearingBrowserCapturePolicy);

const run = createRunDirs({ runLabel: 'ui-e2e' });
const suiteDir = run.testDir('auth-mtls-strict-gateway');
const storageScope = `e2e-${run.runId}`;
const storedProfilesKey = `${scopedUiStorageId('server-profiles', normalizeUiStorageScope(storageScope))}:server-state-v1`;
const profilePath = '/v1/account/profile';
const settingsGet = '/v1/home/settings/get';
const settingsSet = '/v1/home/settings/set';
const policySet = '/v1/home/policy/set';
const certificateTest = '/v1/home/mtls/test';
const directPath = '/v1/auth/mtls';
const startPath = '/v1/auth/mtls/start';
const completePath = '/v1/auth/mtls/complete';
const claimPath = '/v1/auth/mtls/claim';
const setupId = 'home-certificate-setup';
const certificateId = 'home-sign-in-platform:certificate';
const accountSettingsPath = '/settings/account';
const certificateDisconnectPath = '/v1/connect/external/mtls';
const disposablePlainAccountPolicy = {
  HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
  HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
};
const configuredCertificateHome = {
  ...disposablePlainAccountPolicy,
  HAPPIER_SERVER_TRUST_PROXY: '127.0.0.1',
  HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
  HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
  HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
  HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'subject_cn',
};

let gateway: Awaited<ReturnType<typeof createStrictHomeGatewayFixture>> | undefined;
let renderer: StartedUiWeb | undefined;
let ordinary: StartedServer | undefined;
let homePort: number;
let ordinaryHomePort: number;
let origin: string;
let endpoint: string;

const uiEnv = {
  ...process.env,
  EXPO_PUBLIC_DEBUG: '1',
  EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
  HAPPIER_E2E_UI_WEB_MODE: 'metro',
};

test.beforeAll(async () => {
  test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
  const [protectedPort, controlPort, webPort, apiPort] = await Promise.all([
    reserveAvailablePort(), reserveAvailablePort(), reserveAvailablePort(), reserveAvailablePort(),
  ]);
  homePort = apiPort;
  ordinaryHomePort = controlPort;
  // The web storage fixture normalizes loopback addresses to localhost.
  const host = 'localhost';
  origin = `https://${host}:${protectedPort}`;
  endpoint = `${origin}/home`;
  const toLoopback = (port: number) => `http://127.0.0.1:${port}`;
  const results = await Promise.allSettled([
    createStrictHomeGatewayFixture({
      host, protectedPort,
      homeUrl: toLoopback(homePort),
      ordinaryHomeUrl: toLoopback(controlPort),
      webUrl: toLoopback(webPort),
      ordinaryWebUrl: toLoopback(webPort),
      nginxForwardedFormat: 'legacy_headers',
      ordinaryHomeBrowserHandoff: true,
    }).then(async started => {
      gateway = started;
      ordinary = await startServerLight({
        testDir: join(suiteDir, 'ordinary'), dbProvider: 'sqlite', port: controlPort,
        extraEnv: {
          HAPPIER_CANONICAL_SERVER_URL: started.origins.ordinary,
          HAPPIER_PUBLIC_SERVER_URL: started.origins.ordinary,
        },
      });
    }),
    startUiWeb({
      testDir: join(suiteDir, 'web'), port: webPort,
      env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: endpoint },
    }).then(started => { renderer = started; }),
  ]);
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, 'Certificate browser fixtures failed to start');
});

test.afterAll(async () => {
  await Promise.all([renderer?.stop(), gateway?.stop(), ordinary?.stop()]);
});

function isHomeRequest(request: Request, path: string, method?: string) {
  const url = new URL(request.url());
  return url.origin === origin && url.pathname === `/home${path}` && (!method || request.method() === method);
}

async function open(page: Page, path = '/') {
  await gotoCommittedWithRetries(page, `${origin}${path}`, undefined, { exactOrigin: true });
}

function signedInHome(page: Page) {
  return page.getByTestId('home-hub')
    .or(page.getByTestId('session-getting-started-kind-connect_machine'))
    .filter({ visible: true }).first();
}

async function expectSignedIn(page: Page) {
  await expect(signedInHome(page)).toBeVisible({ timeout: 120_000 });
}

async function gatewayBrowser(
  browser: Browser,
  identity: 'A' | 'B' | 'rejected' = 'A',
) {
  if (!gateway) throw new Error('The certificate browser gateway is unavailable');
  const { chainPath, keyPath } = gateway.identities[identity];
  return await browser.newContext({
    // The test CA is disposable. The TLS gateway still verifies the client chain.
    ignoreHTTPSErrors: true,
    clientCertificates: [{ origin, certPath: chainPath, keyPath }],
    viewport: { width: 1440, height: 900 },
  });
}

async function startHome(name: string, config: Record<string, string> = {}, reuse = false, port = homePort) {
  const testDir = join(suiteDir, name);
  await mkdir(testDir, { recursive: true });
  return startServerLight({
    testDir, dbProvider: 'sqlite', port,
    ...(reuse ? { dataDirMode: 'reuse-existing' } as const : {}),
    extraEnv: {
      HAPPIER_PUBLIC_SERVER_URL: endpoint,
      HAPPIER_CANONICAL_SERVER_URL: endpoint,
      HAPPIER_WEBAPP_URL: origin,
      ...config,
    },
  });
}

async function startPasswordAccountFixture(appOrigin = origin) {
  if (!gateway) throw new Error('The certificate browser gateway is unavailable');
  const protectedGateway = gateway;
  const mailbox = await startLoopbackAuthEmailSmtp();
  async function receiveVerificationLink(email: string) {
    await expect.poll(() => mailbox.findVerificationUrl(email) !== undefined).toBe(true);
    const link = mailbox.findVerificationUrl(email);
    if (!link) throw new Error('The Account verification mail omitted its link');
    const target = new URL(link);
    expect(target.origin).toBe(appOrigin);
    return target;
  }
  const signIn = async (
    page: Page,
    { email, password, accountId }: { email: string; password: string; accountId: string },
  ) => {
    const certificateRequests = certificateSignInRequests(page);
    await chooseExistingAccountWay(page, page.getByTestId('welcome-email-password-login'));
    await page.getByTestId('email-password-email').fill(email);
    await page.getByTestId('email-password-password').fill(password);
    const [login] = await Promise.all([
      page.waitForResponse(response => isHomeRequest(response.request(), NATIVE_AUTH_EMAIL_LOGIN_PATH_V1, 'POST')),
      page.getByTestId('email-password-submit').click(),
    ]);
    expect(login.status()).toBe(200);
    const { token } = NativeEmailPasswordLoginResponseV1Schema.parse(await login.json());
    expect(readAccountIdFromToken(token)).toBe(accountId);
    await expectSignedIn(page);
    expect(certificateRequests).toHaveLength(0);
    return token;
  };
  return {
    receiveVerificationLink,
    signIn,
    config: {
      HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
      HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: '1',
      HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
      HAPPIER_AUTH_EMAIL_SMTP_PORT: String(mailbox.port),
      HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'home@example.test',
    },
    stop: () => mailbox.stop(),
    async createAccount(email: string) {
      const password = `Test Account password ${randomBytes(12).toString('hex')}`;
      const route = await connectToStrictHomeGateway(protectedGateway, 'protected', 'B');
      const post = (path: string, data: object) => route.requestJson<unknown>(`${endpoint}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      });
      expect((await post(NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1, { v: 1, email })).status).toBe(200);
      await receiveVerificationLink(email);
      const verification = mailbox.findVerificationToken(email);
      if (!verification) throw new Error('The password Account verification mail omitted its token');
      const passwordKey = await prepareNativeEmailPasswordSignInKey(password);
      const provisioned = await post(NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, {
        v: 1, email,
        admission: { kind: 'native_email_verification', token: verification },
        account: { mode: 'plain', ...passwordKey },
      });
      expect(provisioned.status).toBe(200);
      const { accountId } = NativeEmailPasswordProvisionResponseV1Schema.parse(provisioned.data);
      return {
        accountId,
        async signIn(page: Page) {
          await gotoCommittedWithRetries(page, `${appOrigin}/`, undefined, { exactOrigin: true });
          return await signIn(page, { email, password, accountId });
        },
      };
    },
  };
}

async function readSettings(home: StartedServer, token: string) {
  const response = await fetchJson<unknown>(`${home.baseUrl}${settingsGet}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
  });
  expect(response.status).toBe(200);
  return HomeSettingsProjectionV1Schema.parse(response.data);
}

function certificateAccountState(home: StartedServer) {
  const database = new DatabaseSync(join(home.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    return readCertificateAccountRows(database);
  } finally {
    database.close();
  }
}

function readCertificateAccountRows(database: DatabaseSync) {
  return {
    accounts: database.prepare('SELECT id FROM Account ORDER BY id').all(),
    identities: database.prepare("SELECT accountId, providerUserId FROM AccountIdentity WHERE provider = 'mtls' ORDER BY accountId").all(),
  };
}

function diagnosticSideEffects(home: StartedServer) {
  const database = new DatabaseSync(join(home.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    return {
      ...readCertificateAccountRows(database),
      sessions: database.prepare('SELECT id, seq FROM Session ORDER BY id').all(),
      signIns: database.prepare('SELECT id FROM AccountSignIn ORDER BY id').all(),
      replays: database.prepare('SELECT key FROM RepeatKey ORDER BY key').all(),
      policy: database.prepare('SELECT id, revision FROM HomeGovernancePolicy ORDER BY id').all(),
      audit: database.prepare('SELECT id FROM HomeAdministrationEvent ORDER BY id').all(),
    };
  } finally {
    database.close();
  }
}

function certificateSignInRequests(page: Page): Request[] {
  const requests: Request[] = [];
  page.on('request', request => {
    if ([directPath, startPath, completePath, claimPath].some(path => new URL(request.url()).pathname.endsWith(path))) {
      requests.push(request);
    }
  });
  return requests;
}

function certificateChoice(page: Page) {
  return page.getByTestId('welcome-mtls-primary').or(page.getByTestId('welcome-mtls-login')).filter({ visible: true });
}

/** A first visit asks whether the person already uses Happier before it lists the Home's other ways in. */
async function showExistingAccountWay(page: Page, way: Locator) {
  const { navigationTimeout: timeout } = test.info().project.use;
  const existing = page.getByTestId('welcome-scan-existing-home').filter({ visible: true });
  await expect(way.or(existing).first()).toBeVisible({ timeout });
  if (!await way.isVisible()) await existing.click();
  await expect(way).toBeVisible({ timeout });
}

async function chooseExistingAccountWay(page: Page, way: Locator) {
  await showExistingAccountWay(page, way);
  await way.click({ timeout: test.info().project.use.navigationTimeout });
}

async function openCertificateOptions(page: Page, timeout?: number) {
  await page.getByTestId('settings-account-identity-mtls-options').click({ timeout });
}

async function previewCertificateConnection(page: Page, intent: 'connect' | 'replace', identity: 'A' | 'B', timeout?: number) {
  if (intent === 'replace') await openCertificateOptions(page, timeout);
  const action = page.getByTestId(intent === 'connect' ? 'settings-account-identity-mtls-connect' : 'replace');
  const [proof] = await Promise.all([
    page.waitForResponse(response => isHomeRequest(response.request(), directPath, 'POST'), { timeout }),
    action.click({ timeout }),
  ]);
  expect(proof.status()).toBe(200);
  const { intent: verifiedIntent, identity: verifiedIdentity } = AccountMtlsIdentityConnectChallengeV1Schema.parse(await proof.json());
  const subject = `CN=${identity}`;
  expect(verifiedIntent).toBe(intent);
  expect(verifiedIdentity.displayName).toBe(subject);
  const confirmation = page.getByRole('dialog');
  await expect(confirmation.getByText(subject, { exact: true })).toBeVisible({ timeout });
  return confirmation;
}

async function confirmCertificateConnection(page: Page) {
  await page.getByTestId('settings-account-certificate-review.confirm').click();
}

async function confirmCertificateSignIn(
  page: Page, { trigger = () => chooseExistingAccountWay(page, certificateChoice(page)), createPlain = false } = {},
) {
  const { navigationTimeout } = test.info().project.use;
  const requests = certificateSignInRequests(page);
  const signInResponse = page.waitForResponse(response =>
    [directPath, claimPath].some(path => isHomeRequest(response.request(), path, 'POST')),
  { timeout: navigationTimeout });
  const [, firstResponse] = await Promise.all([trigger(), signInResponse]);
  const usedBrowserReturn = isHomeRequest(firstResponse.request(), claimPath, 'POST');
  const finishPath = usedBrowserReturn ? claimPath : directPath;
  let response = firstResponse;
  if (createPlain) {
    expect(firstResponse.status()).toBe(403);
    expect(await firstResponse.json()).toMatchObject({ error: 'keyed-authentication-required' });
    const admitted = page.waitForResponse(candidate =>
      isHomeRequest(candidate.request(), finishPath, 'POST'), { timeout: navigationTimeout });
    const choice = page.getByRole('dialog').filter({
      hasText: 'New here? This makes an Account without end-to-end encryption.',
    });
    [, response] = await Promise.all([choice.getByRole('button', { name: 'Create account', exact: true }).click(), admitted]);
    expect(response.request().postDataJSON()).toMatchObject({ provisionPlain: true });
  }
  console.info(`[mtls-qa] Certificate sign-in returned HTTP ${response.status()}`);
  expect(response.ok()).toBe(true);
  const paths = usedBrowserReturn ? [startPath, completePath, claimPath] : [directPath];
  if (createPlain) paths.push(finishPath);
  expect(requests.map(request => new URL(request.url()).pathname)).toEqual(paths.map(path => `/home${path}`));
  if (usedBrowserReturn) {
    expect(new URL(requests[0]!.url()).searchParams.has('proofHash')).toBe(true);
    const payload = response.request().postDataJSON() as { code?: unknown; proof?: unknown };
    expect(typeof payload.code, 'browser claim carries its returned code').toBe('string');
    expect(typeof payload.proof, 'browser claim carries the initiator proof').toBe('string');
  }
  expect([...new Set(requests.map(request => new URL(request.url()).origin))]).toEqual([origin]);
  const { token } = await response.json() as { token?: string };
  if (!token) throw new Error('Certificate claim did not return an Account credential');
  const accountId = readAccountIdFromToken(token);
  expect(accountId, 'certificate continuation authenticates an Account on this Home').toBeTruthy();
  await expectSignedIn(page);
  return accountId;
}

async function readSavedBrowserHomes(page: Page) {
  return page.evaluate(key => {
    const state = JSON.parse(localStorage.getItem(key) ?? '{}') as { servers?: Record<string, { serverUrl: string }> };
    return Object.entries(state.servers ?? {}).map(([id, profile]) => ({ id, url: profile.serverUrl }));
  }, storedProfilesKey);
}

async function requireSavedBrowserHomeId(page: Page, url: string) {
  let id: string | undefined;
  await expect.poll(async () => {
    id = (await readSavedBrowserHomes(page)).find(home => home.url === url)?.id;
    return id;
  }, { message: 'the browser saved the exact Home after sign-in' }).toBeTruthy();
  if (!id) throw new Error('The saved browser Home has no profile id');
  return id;
}

async function operatorCheckpoint<T>(name: string, runCheckpoint: () => Promise<T>): Promise<T> {
  console.info(`[mtls-qa operator] Starting ${name}`);
  const result = await test.step(name, runCheckpoint);
  console.info(`[mtls-qa operator] Completed ${name}`);
  return result;
}

test('Plan 2 F1 | save certificate setup once, test saved evidence, enable and disable in Policies', async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const navigationTimeout = testInfo.project.use.navigationTimeout;
  const passwordFixture = await startPasswordAccountFixture();
  const accountConfig = { ...disposablePlainAccountPolicy, ...passwordFixture.config };
  let home = await startHome('operator', accountConfig).catch(async (error: unknown) => {
    await passwordFixture.stop();
    throw error;
  });
  const operatorBrowser = await gatewayBrowser(browser);
  const loginBrowser = await gatewayBrowser(browser);
  let operatorDiagnostics: (() => string) | undefined;
  try {
    const operator = await createTestAuth(home.baseUrl, { allowPlain: true });
    if ('accountMachineKey' in operator) throw new Error('The Plain operator Account fixture unexpectedly requires a content key');
    const accountId = readAccountIdFromToken(operator.token);
    if (!accountId) throw new Error('The fixture owner credential has no Account identity');
    const claimed = await claimTestHomeOwner({ server: home, accountId, dbProvider: 'sqlite', env: process.env });
    expect(claimed.result.status).toBe('claimed');
    const before = await readSettings(home, operator.token);
    const page = await operatorBrowser.newPage();
    operatorDiagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
    await operatorCheckpoint('restore the Plain owner through the protected Home', () =>
      restoreFixtureAccountThroughBrowser(page, operator, accountId, navigationTimeout));
    const providersRail = page.getByTestId('home-console-rail:sign-in-providers');
    const consoleMenu = page.getByTestId('home-console-menu.trigger');
    const visibleConsole = providersRail.or(consoleMenu).filter({ visible: true }).first();
    const openSignInProviders = async () => {
      if (await consoleMenu.isVisible()) {
        await consoleMenu.click();
        await page.getByTestId('home-console-menu:sign-in-providers').click();
      } else {
        await providersRail.click();
      }
    };
    const adminPath = await operatorCheckpoint('open Sign-in providers as the Home owner', async () => {
      await requireSavedBrowserHomeId(page, endpoint);
      const homeId = await resolveCanonicalServerIdForUi(home.baseUrl);
      const ownerHome = page.getByTestId(`home-admin-home:${homeId}`);
      await open(page, '/settings/home?entry=settings');
      await expect(ownerHome.or(visibleConsole).filter({ visible: true }).first(),
        'the signed-in owner can choose the protected Home or enter its console').toBeVisible({ timeout: navigationTimeout });
      if (await ownerHome.isVisible()) await ownerHome.click();
      await expect(visibleConsole).toBeVisible({ timeout: navigationTimeout });
      const path = new URL(page.url()).pathname;
      expect(path).toBe(`/settings/home/${encodeURIComponent(homeId)}`);
      await openSignInProviders();
      return path;
    });
    const providersPath = `${adminPath}/sign-in-providers`;
    const writes: Request[] = [];
    page.on('request', request => {
      if ([settingsSet, policySet].some(path => isHomeRequest(request, path, 'POST'))) writes.push(request);
    });

    const part = (suffix: string) => page.getByTestId(`${setupId}.${suffix}`);
    const certificateHeader = page.getByTestId(`${certificateId}.header`);
    const startSetup = () => page.getByTestId(`${certificateId}.set-up`).click();
    const next = () => part('continue').click();
    const stageGatewayTrust = async () => {
      await part('trust.proxies.add').click();
      await part('trust.proxies.item.0').fill('127.0.0.1');
      // Naming the first gateway turns trust on by itself.
      await expect(page.getByRole('switch').filter({ has: part('trust.forwarded-trust') })).toBeChecked();
    };
    await operatorCheckpoint('discard an unsaved gateway change without writing settings', async () => {
      await certificateHeader.click();
      await startSetup();
      await next();
      await stageGatewayTrust();
      await part('back').click();
      await part('cancel').click();
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(part('ready')).toBeHidden();
      expect(writes).toHaveLength(0);
      expect((await readSettings(home, operator.token)).revision).toBe(before.revision);
    });
    await operatorCheckpoint('open the Certificate card and stage the trust, identity and opening choices', async () => {
      await startSetup();
      await expect(part('ready')).toBeVisible();
      await next();
      await stageGatewayTrust();
      await next();
      await part('recognise.source:subject_cn').click();
      await part('back').click();
      await expect(part('trust.proxies.item.0')).toHaveValue('127.0.0.1');
      await next();
      await next();
      await expect(part('opening')).toBeVisible();
      expect(writes).toHaveLength(0);
      expect((await readSettings(home, operator.token)).revision).toBe(before.revision);
    });

    const saved = await operatorCheckpoint('save exactly once at step 4 and observe the saved summary', async () => {
      const saveResponse = page.waitForResponse(response => isHomeRequest(response.request(), settingsSet, 'POST'));
      await part('save').click();
      const savedResponse = await saveResponse;
      expect(savedResponse.status()).toBe(200);
      const projection = HomeSettingsProjectionV1Schema.parse(await savedResponse.json());
      expect(projection.revision).toBe(before.revision + 1);
      expect(projection.entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'HAPPIER_SERVER_TRUST_PROXY', value: '127.0.0.1' }),
        expect.objectContaining({ key: 'HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE', value: 'subject_cn' }),
        expect.objectContaining({ key: 'HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS', value: true }),
      ]));
      expect(writes.map(request => new URL(request.url()).pathname)).toEqual([`/home${settingsSet}`]);
      await expect(part('summary.proxies')).toHaveText('127.0.0.1');
      return projection;
    });
    const testButton = page.getByTestId(`${certificateId}.test`);
    await operatorCheckpoint('make the declared proxy trust active', async () => {
      const peer = saved.entries.find(entry => entry.key === 'HAPPIER_SERVER_TRUST_PROXY');
      expect(peer, 'saved settings include the exact nginx peer boundary').toBeDefined();
      if (peer?.applied?.pending) {
        if (await testButton.isVisible()) await expect(testButton).toBeDisabled();
        await home.stop();
        home = await startHome('operator', accountConfig, true);
        await open(page, providersPath);
        const effectivePeer = (await readSettings(home, operator.token)).entries.find(entry => entry.key === peer.key);
        expect(effectivePeer?.applied?.pending).toBe(false);
      } else {
        await part('finish').click();
      }
      const gatewaySection = page.getByTestId(`${certificateId}.section:gateway.header`);
      await expect(certificateHeader).toBeVisible({ timeout: navigationTimeout });
      if (!await gatewaySection.isVisible()) await certificateHeader.click();
    });

    await operatorCheckpoint('Test the verified certificate without changing any Home or Account state', async () => {
      const beforeTest = diagnosticSideEffects(home);
      await expect(testButton).toBeVisible({ timeout: navigationTimeout });
      await expect(testButton).toBeEnabled({ timeout: navigationTimeout });
      const requestPaths: string[] = [];
      const observeTestRequest = (request: Request) => {
        const path = [certificateTest, '/health', '/v1/features', settingsGet, settingsSet, policySet]
          .find(candidate => isHomeRequest(request, candidate));
        if (path) requestPaths.push(path);
      };
      page.on('request', observeTestRequest);
      const diagnostic = page.waitForResponse(response => isHomeRequest(response.request(), certificateTest, 'POST'));
      try {
        const [, diagnosticResponse] = await Promise.all([testButton.click(), diagnostic]);
        console.info(`[mtls-qa operator] The Test action returned HTTP ${diagnosticResponse.status()}`);
        expect(diagnosticResponse.status()).toBe(200);
        expect(await diagnosticResponse.json()).toMatchObject({
          status: 'recognized', identity: { displayName: 'A' }, eligibility: 'not_connected',
        });
        await expect(page.getByTestId(`${certificateId}.answer`)).toBeVisible();
        // A Home the App has not checked at this exact address yet is identified once, without a sign-in, before Test.
        expect([[certificateTest], ['/v1/features', certificateTest]],
          'Test sends one request, after at most one identity check, without a discovery or settings wave').toContainEqual(requestPaths);
      } finally {
        page.off('request', observeTestRequest);
      }
      await expect.poll(() => gateway?.observations()).toEqual(expect.arrayContaining([
        expect.objectContaining({ peer: 'A', route: 'prefixed_certificate_test', status: 200 }),
      ]));
      expect(diagnosticSideEffects(home)).toEqual(beforeTest);
      expect((await readSettings(home, operator.token)).revision).toBe(saved.revision);
      expect(writes).toHaveLength(1);
    });

    if (await part('finish').isVisible()) await part('finish').click();
    await open(page, `${adminPath}/policies`);
    // Certificate sign-in for existing Accounts lets no stranger in, so Save asks nothing more.
    const changePolicy = async (certificateSignIn: 'on' | 'off') => {
      // Only a drawn picture while the page loads or saves, a control again afterwards.
      const choice = page.getByRole('switch').and(page.getByTestId('home-policy-auth-method:mtls-switch'));
      await expect(choice).toBeChecked({ checked: certificateSignIn === 'off', timeout: navigationTimeout });
      await page.getByTestId('home-policy-auth-method:mtls').click();
      const beforePress = writes.length;
      const [response] = await Promise.all([
        page.waitForResponse(candidate => isHomeRequest(candidate.request(), policySet, 'POST')),
        page.getByTestId('home-policy-auth-save').click(),
      ]);
      expect(writes.slice(beforePress).map(request => new URL(request.url()).pathname)).toEqual([`/home${policySet}`]);
      // A refused choice goes back to what the Home still does.
      await expect(choice).toBeChecked({ checked: (certificateSignIn === 'on') === response.ok(), timeout: navigationTimeout });
      return response;
    };
    expect((await changePolicy('on')).status()).toBe(200);

    // The existing member can still use their key after certificate sign-in is disabled.
    const member = await createTestAuth(home.baseUrl, { allowPlain: true });
    if ('accountMachineKey' in member) throw new Error('The plain certificate login fixture requires a content key');
    const memberId = readAccountIdFromToken(member.token);
    if (!memberId) throw new Error('The member credential has no Account identity');
    const security = await loginBrowser.newPage();
    await restoreFixtureAccountThroughBrowser(security, member, memberId, navigationTimeout);
    await open(security, accountSettingsPath);
    await expect(security.getByTestId('settings-account-email-password')).toBeVisible({ timeout: navigationTimeout });
    await expect(security.getByTestId('settings-account-identity-mtls-connect')).toBeVisible({ timeout: navigationTimeout });
    await previewCertificateConnection(security, 'connect', 'A');
    await confirmCertificateConnection(security);
    await expect.poll(() => certificateAccountState(home).identities).toEqual([{ accountId: memberId, providerUserId: 'A' }]);

    const fresh = await gatewayBrowser(browser);
    try {
      const login = await fresh.newPage();
      await open(login);
      expect(await confirmCertificateSignIn(login)).toBe(memberId);
    } finally {
      await fresh.close();
    }

    await openSignInProviders();
    await certificateHeader.click();
    const newAccounts = page.getByTestId(`${certificateId}.section:newAccounts.header`);
    await newAccounts.click();
    await page.getByTestId(`${certificateId}.section:newAccounts.body.create`).click();
    const enrollmentPolicy = page.waitForResponse(response => isHomeRequest(response.request(), settingsSet, 'POST'));
    await page.getByTestId(`${certificateId}.save`).click();
    const enrollmentSaved = await enrollmentPolicy;
    expect(enrollmentSaved.status()).toBe(200);
    const enrollmentProjection = HomeSettingsProjectionV1Schema.parse(await enrollmentSaved.json());
    expect(enrollmentProjection.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION', value: true }),
    ]));
    const certificateOnlyBrowser = await gatewayBrowser(browser, 'B');
    const credential = {
      email: 'certificate-f1-member@example.test',
      password: `Test Account password ${randomBytes(12).toString('hex')}`,
    };
    let fallbackAccountId: string;
    try {
      const certificateOnly = await certificateOnlyBrowser.newPage();
      const enrolledAccountId = await operatorCheckpoint('enroll a certificate-only member through the protected Home', async () => {
        await open(certificateOnly);
        const enrolled = await confirmCertificateSignIn(certificateOnly, { createPlain: true });
        if (!enrolled) throw new Error('The certificate enrollment did not return an Account identity');
        expect(enrolled).not.toBe(memberId);
        const database = new DatabaseSync(join(home.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
        try {
          expect(database.prepare('SELECT encryptionMode, publicKey IS NULL AS lacksKey FROM Account WHERE id = ?').get(enrolled))
            .toMatchObject({ encryptionMode: 'plain', lacksKey: 1 });
        } finally {
          database.close();
        }
        return enrolled;
      });
      fallbackAccountId = enrolledAccountId;
      await open(page, `${adminPath}/policies`);
      await operatorCheckpoint('leave certificate sign-in enabled when a member would lose their last route', async () => {
        const beforeDisable = diagnosticSideEffects(home).policy;
        const refused = await changePolicy('off');
        expect(refused.status()).toBe(409);
        expect(await refused.json()).toMatchObject({ error: 'account_would_lose_all_login_routes' });
        expect(diagnosticSideEffects(home).policy).toEqual(beforeDisable);
        const retry = await gatewayBrowser(browser, 'B');
        try {
          const returning = await retry.newPage();
          await open(returning);
          expect(await confirmCertificateSignIn(returning))
            .toBe(enrolledAccountId);
        } finally {
          await retry.close();
        }
      });
      await operatorCheckpoint('add a viable password on the linked Account', async () => {
        await openAccountSettingsFromHome(certificateOnly);
        await certificateOnly.getByTestId('settings-account-email-password-manage').click();
        await certificateOnly.getByTestId('settings-account-sign-in-email').click();
        await certificateOnly.getByTestId('settings-account-password-enroll-email').fill(credential.email);
        await certificateOnly.getByTestId('settings-account-change-password-submit').click();
        const verification = await passwordFixture.receiveVerificationLink(credential.email);
        const continueEnrollment = certificateOnly.getByTestId('native-auth-verify-password-enrollment');
        try {
          await gotoCommittedWithRetries(certificateOnly, verification.href, undefined, { exactOrigin: true });
          await expect(continueEnrollment).toBeVisible({ timeout: navigationTimeout });
        } catch {
          throw new Error('The issued password enrollment link did not open on the protected Home');
        }
        await continueEnrollment.click({ noWaitAfter: true });
        await expect(certificateOnly).toHaveURL(
          url => url.origin === origin && url.pathname === '/settings/account/security',
          { timeout: navigationTimeout },
        );
        // The link opens a new page, which knows only the masked address, so the person types it once more.
        await certificateOnly.getByTestId('settings-account-password-enroll-email').fill(credential.email);
        await certificateOnly.getByTestId('settings-account-new-password').fill(credential.password);
        await certificateOnly.getByTestId('settings-account-confirm-password').fill(credential.password);
        await certificateOnly.getByTestId('settings-account-change-password-submit').click();
        await expect(certificateOnly.getByTestId('settings-account-password-outcome')).toBeVisible({ timeout: navigationTimeout });
      });
    } finally {
      await certificateOnlyBrowser.close();
    }
    await open(page, `${adminPath}/policies`);
    expect((await changePolicy('off')).status()).toBe(200);
    const linked = certificateAccountState(home).identities;
    expect(linked).toHaveLength(2);
    expect(linked).toEqual(expect.arrayContaining([
      { accountId: memberId, providerUserId: 'A' }, { accountId: fallbackAccountId, providerUserId: 'B' },
    ]));
    if (!gateway) throw new Error('The certificate browser gateway is unavailable');
    const independentRoute = await connectToStrictHomeGateway(gateway, 'protected', 'A');
    const recovered = await createTestAccountRecoveryAuth(endpoint, member, 'ed25519', independentRoute.requestJson);
    expect(readAccountIdFromToken(recovered.token)).toBe(memberId);
    const afterDisable = await gatewayBrowser(browser);
    try {
      const signedOut = await afterDisable.newPage();
      let discoveredHome = false;
      signedOut.on('response', response => {
        if (isHomeRequest(response.request(), '/v1/features', 'GET') && response.status() === 200) discoveredHome = true;
      });
      await open(signedOut);
      await waitForInitialAppUi({ page: signedOut, reloadOnFailure: false });
      await showExistingAccountWay(signedOut, signedOut.getByTestId('welcome-email-password-login'));
      expect(discoveredHome, 'the signed-out App discovered this Home').toBe(true);
      await expect(certificateChoice(signedOut)).toHaveCount(0);
      await passwordFixture.signIn(signedOut, { ...credential, accountId: fallbackAccountId });
    } finally {
      await afterDisable.close();
    }
    const control = await fetchJson<unknown>(`${home.baseUrl}${profilePath}`, {
      headers: { authorization: `Bearer ${operator.token}` },
    });
    expect(control.status).toBe(200);
    expect(control.data).toMatchObject({ id: accountId });
  } catch (error) {
    throw operatorDiagnostics ? appendBrowserDiagnostics(error, operatorDiagnostics()) : error;
  } finally {
    await Promise.all([operatorBrowser.close(), loginBrowser.close(), home.stop(), passwordFixture.stop()]);
  }
});

const automaticCertificateHome = {
  ...configuredCertificateHome,
  HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
  HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '1',
  HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: 'mtls',
};

test('Plan 2 F3 | same-origin automatic entry once, explicit sign-out survives reload, and manual return is scoped', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  // A Home opens the certificate by itself only while nobody can create an Account with a new key.
  let home = await startHome('automatic', configuredCertificateHome);
  const existing = await createTestAuth(home.baseUrl, { allowPlain: true }).finally(() => home.stop());
  home = await startHome('automatic', { ...automaticCertificateHome, AUTH_ANONYMOUS_SIGNUP_ENABLED: '0' }, true);
  const client = await gatewayBrowser(browser);
  const diagnostics: Array<() => string> = [];
  try {
    if (!gateway || !ordinary) throw new Error('The ordinary Home control is unavailable');
    const control = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const unrelatedAccount = await createTestAuth(ordinary.baseUrl);
      const unrelatedAccountId = readAccountIdFromToken(unrelatedAccount.token);
      if (!unrelatedAccountId) throw new Error('The ordinary Home credential has no Account identity');
      const controlPage = await control.newPage();
      diagnostics.push(collectBrowserDiagnostics({ page: controlPage, metadataOnly: true }));
      const unrelatedCertificateRequests = certificateSignInRequests(controlPage);
      await restoreFixtureAccountThroughBrowser(controlPage, unrelatedAccount, unrelatedAccountId,
        testInfo.project.use.navigationTimeout, gateway.origins.ordinary);
      expect(unrelatedCertificateRequests).toHaveLength(0);

      const signedInControl = await gatewayBrowser(browser);
      try {
        const existingAccountId = readAccountIdFromToken(existing.token);
        if (!existingAccountId) throw new Error('The independent credential has no Account identity');
        const before = certificateAccountState(home);
        const existingPage = await signedInControl.newPage();
        diagnostics.push(collectBrowserDiagnostics({ page: existingPage, metadataOnly: true }));
        const existingCertificateRequests = certificateSignInRequests(existingPage);
        await restoreFixtureAccountThroughBrowser(existingPage, existing, existingAccountId, testInfo.project.use.navigationTimeout);
        await open(existingPage);
        await expectSignedIn(existingPage);
        await open(existingPage, accountSettingsPath);
        await expect(existingPage.getByTestId('settings-account-id')).toContainText(existingAccountId, { timeout: 120_000 });
        expect(existingCertificateRequests, 'an existing independent sign-in does not start certificate entry').toHaveLength(0);
        expect(certificateAccountState(home)).toEqual(before);
      } finally {
        await signedInControl.close();
      }

      const page = await client.newPage();
      diagnostics.push(collectBrowserDiagnostics({ page, metadataOnly: true }));
      const discovery = await client.request.get(`${endpoint}/v1/features`);
      expect(discovery.status(), 'the browser credential reaches the protected Home').toBe(200);
      console.info('[mtls-qa F3] Ordinary Home opened and protected discovery returned HTTP 200');
      const claimed = page.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST'),
        { timeout: testInfo.project.use.navigationTimeout });
      const [, claim] = await Promise.all([open(page), claimed]);
      expect(claim.status()).toBe(200);
      const { token } = await claim.json() as { token?: string };
      const accountId = token ? readAccountIdFromToken(token) : null;
      if (!accountId) throw new Error('The automatic certificate sign-in returned no Account');
      const recoveryKey = await saveNewRecoveryKey(page);
      await expectSignedIn(page);
      console.info('[mtls-qa F3] Automatic entry opened a new encrypted certificate Account');
      const afterSignIn = certificateSignInRequests(page);
      await open(page);
      await expectSignedIn(page);
      expect(afterSignIn).toHaveLength(0);

      await openAccountSettingsFromHome(page);
      await page.getByTestId('settings-account-logout').click();
      await page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true }).click();
      const choice = certificateChoice(page).or(page.getByTestId('welcome-mtls-provision').filter({ visible: true })).first();
      await showExistingAccountWay(page, choice);
      await open(page);
      await showExistingAccountWay(page, choice);
      expect(afterSignIn).toHaveLength(0);
      console.info('[mtls-qa F3] Explicit sign-out persisted without starting certificate sign-in');
      // The certificate names the Account, and its own key opens it.
      const refused = page.waitForResponse(response => isHomeRequest(response.request(), directPath, 'POST'),
        { timeout: testInfo.project.use.navigationTimeout });
      const [, refusal] = await Promise.all([choice.click(), refused]);
      expect(refusal.status()).toBe(409);
      expect(await refusal.json()).toEqual({ error: 'restore-required' });
      await page.getByTestId('home-auth-certificate-retry').click();
      await openManualRecovery(page);
      await restoreWithIndependentKey(page, recoveryKey, accountId);
      expect(afterSignIn.map(request => new URL(request.url()).pathname)).toEqual([`/home${directPath}`]);
      await controlPage.reload();
      await expectSignedIn(controlPage);
      expect(unrelatedCertificateRequests).toHaveLength(0);
      expect(certificateAccountState(home)).toMatchObject({
        identities: [{ accountId, providerUserId: 'A' }],
      });
    } finally {
      await control.close();
    }
  } catch (error) {
    throw appendBrowserDiagnostics(error, diagnostics.map(read => read()).join('\n'));
  } finally {
    await Promise.all([client.close(), home.stop()]);
  }
});

test('Plan 2 F3 | certificate-only Home automatically opens the certificate Account', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const home = await startHome('automatic-certificate-only', {
    ...automaticCertificateHome,
    HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '0',
    AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
    AUTH_SIGNUP_PROVIDERS: '',
  });
  const client = await gatewayBrowser(browser);
  try {
    const discovery = await client.request.get(`${endpoint}/v1/features`);
    expect(discovery.status()).toBe(200);
    const { capabilities } = FeaturesResponseSchema.parse(await discovery.json());
    const availableMethods = capabilities.auth.methods?.filter(method => method.actions.some(action =>
      action.enabled && (action.id === 'login' || action.id === 'provision'))).map(method => method.id);
    expect(availableMethods).toEqual(['mtls']);
    const page = await client.newPage();
    const enrollment = await client.request.post(`${endpoint}${directPath}`, { data: { provisionPlain: true } });
    expect(enrollment.status()).toBe(200);
    const accountId = await confirmCertificateSignIn(page, { trigger: () => open(page) });
    await expect(page.getByTestId('welcome-create-account')).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/`);
    expect(certificateAccountState(home)).toEqual({
      accounts: [{ id: accountId }], identities: [{ accountId, providerUserId: 'A' }],
    });
  } finally {
    await Promise.all([client.close(), home.stop()]);
  }
});

test('Plan 2 review finding 4 | cross-origin browser Connect and Replace return to the originating Account Action', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const timeout = testInfo.project.use.navigationTimeout;
  if (!gateway) throw new Error('The certificate browser gateway is unavailable');
  const appOrigin = gateway.origins.optional;
  const passwordFixture = await startPasswordAccountFixture(appOrigin);
  const home = await startHome('account-security-browser-handoff', {
    ...configuredCertificateHome,
    ...passwordFixture.config,
    HAPPIER_WEBAPP_URL: appOrigin,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '0',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
  });
  const clients = await Promise.all([gatewayBrowser(browser, 'A'), gatewayBrowser(browser, 'B')]);
  try {
    const account = await passwordFixture.createAccount('cross-origin-certificate-account@example.test');
    const { accountId } = account;
    const initial = certificateAccountState(home);
    expect(initial.identities).toEqual([]);
    expect(appOrigin).not.toBe(origin);
    const openAccount = async (client: BrowserContext) => {
      const page = await client.newPage();
      await account.signIn(page);
      await gotoCommittedWithRetries(page, `${appOrigin}${accountSettingsPath}`, undefined, { exactOrigin: true });
      return page;
    };
    const review = async (page: Page, intent: 'connect' | 'replace', identity: 'A' | 'B') => {
      if (intent === 'replace') await openCertificateOptions(page, timeout);
      const action = page.getByTestId(intent === 'connect' ? 'settings-account-identity-mtls-connect' : 'replace');
      const popup = page.waitForEvent('popup', { timeout });
      const completed = page.context().waitForEvent('response', {
        predicate: response => isHomeRequest(response.request(), completePath, 'GET'), timeout,
      });
      const loaded = page.waitForResponse(response => isHomeRequest(response.request(), directPath, 'POST'), { timeout });
      // The press itself opens the browser's certificate window, without a second question.
      await action.click({ timeout });
      const [proof, preview] = await Promise.all([completed, loaded, popup]);
      expect(proof.status()).toBe(302);
      // The popup may already be closed, so read the headers recorded with the request.
      expect(proof.request().headers()).not.toHaveProperty('authorization');
      expect(new URL(proof.headers().location!).origin).toBe(appOrigin);
      expect(preview.status()).toBe(200);
      const prepared = AccountMtlsIdentityConnectChallengeV1Schema.parse(await preview.json());
      expect(prepared.intent).toBe(intent);
      expect(prepared.identity.displayName).toBe(`CN=${identity}`);
      await expect(page).toHaveURL(`${appOrigin}${accountSettingsPath}`);
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText(`CN=${identity}`, { exact: true })).toBeVisible({ timeout });
      return dialog;
    };
    const confirm = async (page: Page) => {
      const [claim] = await Promise.all([
        page.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST'), { timeout }),
        confirmCertificateConnection(page),
      ]);
      expect(claim.status()).toBe(200);
      expect(await claim.json()).toEqual({ success: true, connected: true });
    };

    const first = await openAccount(clients[0]);
    const requests = certificateSignInRequests(first);
    const reviewA = await review(first, 'connect', 'A');
    await reviewA.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(first.getByTestId('settings-account-identity-mtls-connect')).toBeEnabled();
    expect(requests.map(request => request.url())).toEqual([`${endpoint}${startPath}`, `${endpoint}${directPath}`]);
    expect(certificateAccountState(home)).toEqual(initial);

    await review(first, 'connect', 'A');
    expect(certificateAccountState(home)).toEqual(initial);
    await confirm(first);
    await expect.poll(() => certificateAccountState(home)).toEqual({
      accounts: initial.accounts, identities: [{ accountId, providerUserId: 'A' }],
    });

    expect(requests.map(request => request.url())).toEqual([
      `${endpoint}${startPath}`, `${endpoint}${directPath}`,
      `${endpoint}${startPath}`, `${endpoint}${directPath}`, `${endpoint}${claimPath}`,
    ]);

    const second = await openAccount(clients[1]);
    const replaceRequests = certificateSignInRequests(second);
    await review(second, 'replace', 'B');
    expect(certificateAccountState(home).identities).toEqual([{ accountId, providerUserId: 'A' }]);
    await confirm(second);
    await expect.poll(() => certificateAccountState(home)).toEqual({
      accounts: initial.accounts, identities: [{ accountId, providerUserId: 'B' }],
    });
    expect(replaceRequests.map(request => request.url())).toEqual([
      `${endpoint}${startPath}`, `${endpoint}${directPath}`, `${endpoint}${claimPath}`,
    ]);
  } finally {
    await Promise.all([...clients.map(client => client.close()), home.stop(), passwordFixture.stop()]);
  }
});

test('Plan 2 F4 | cancel, connect, replace and disconnect a certificate on the same Account', async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  const navigationTimeout = testInfo.project.use.navigationTimeout;
  const passwordFixture = await startPasswordAccountFixture();
  const home = await startHome('account-security', {
    ...configuredCertificateHome,
    ...passwordFixture.config,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '0',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
  }).catch(async error => {
    await passwordFixture.stop();
    throw error;
  });
  const firstBrowser = await gatewayBrowser(browser, 'A');
  const replacementBrowser = await gatewayBrowser(browser, 'B');
  const diagnostics: Array<() => string> = [];
  try {
    const account = await passwordFixture.createAccount('certificate-account@example.test');
    const { accountId } = account;
    const page = await firstBrowser.newPage();
    const signInIndependently = async (target: Page) => {
      diagnostics.push(collectBrowserDiagnostics({ page: target, metadataOnly: true }));
      await account.signIn(target);
    };
    const original = certificateAccountState(home);
    const expectUnlinkedCertificateRefusal = async (browserContext: BrowserContext) => {
      const refused = await browserContext.request.post(`${endpoint}${directPath}`, { data: {} });
      expect(refused.status(), 'an unlinked certificate cannot sign in when provisioning is closed').toBe(403);
      expect(await refused.json()).toMatchObject({ error: 'not-eligible' });
    };
    await expectUnlinkedCertificateRefusal(firstBrowser);
    await signInIndependently(page);
    expect(certificateAccountState(home)).toEqual(original);
    console.info('[mtls-qa F4] Unlinked A was refused and password sign-in opened the original Account');
    await open(page, accountSettingsPath);
    await expect(page.getByTestId('settings-account-email-password')).toBeVisible({ timeout: navigationTimeout });
    const connect = page.getByTestId('settings-account-identity-mtls-connect');
    await expect(connect).toBeEnabled({ timeout: navigationTimeout });
    const confirm = async (target: Page) => {
      const [claim] = await Promise.all([
        target.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST')),
        confirmCertificateConnection(target),
      ]);
      expect(claim.status()).toBe(200);
      expect(await claim.json()).toMatchObject({ success: true, connected: true });
    };

    const requests = certificateSignInRequests(page);
    await test.step('cancel the verified Connect preview without claiming or changing the link', async () => {
      const dialog = await previewCertificateConnection(page, 'connect', 'A', navigationTimeout);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(connect).toBeEnabled();
      expect(requests.map(request => request.url())).toEqual([`${endpoint}${directPath}`]);
      expect(certificateAccountState(home)).toEqual(original);
    });

    await test.step('connect A to the existing Account', async () => {
      await previewCertificateConnection(page, 'connect', 'A', navigationTimeout);
      expect(certificateAccountState(home)).toEqual(original);
      await confirm(page);
      await expect.poll(() => certificateAccountState(home)).toEqual({
        accounts: original.accounts, identities: [{ accountId, providerUserId: 'A' }],
      });
      await expect(page.getByTestId('settings-account-identity-mtls-status')).toBeVisible();
      expect(requests.map(request => request.url())).toEqual([
        `${endpoint}${directPath}`, `${endpoint}${directPath}`, `${endpoint}${claimPath}`,
      ]);
    });

    const replacement = await replacementBrowser.newPage();
    await test.step('replace A with B from the linked Account options', async () => {
      await signInIndependently(replacement);
      await open(replacement, accountSettingsPath);
      const replacementRequests = certificateSignInRequests(replacement);
      await previewCertificateConnection(replacement, 'replace', 'B', navigationTimeout);
      expect(certificateAccountState(home).identities).toEqual([{ accountId, providerUserId: 'A' }]);
      await confirm(replacement);
      await expect.poll(() => certificateAccountState(home)).toEqual({
        accounts: original.accounts, identities: [{ accountId, providerUserId: 'B' }],
      });
      expect(replacementRequests.map(request => request.url())).toEqual([
        `${endpoint}${directPath}`, `${endpoint}${claimPath}`,
      ]);
      await expectUnlinkedCertificateRefusal(firstBrowser);
    });

    const freshCertificateBrowser = await gatewayBrowser(browser, 'B');
    try {
      const signedOut = await freshCertificateBrowser.newPage();
      await open(signedOut);
      expect(await confirmCertificateSignIn(signedOut)).toBe(accountId);
    } finally {
      await freshCertificateBrowser.close();
    }

    await test.step('refuse connecting B to a separate Account without changing either Account', async () => {
      const separate = await passwordFixture.createAccount('separate-certificate-account@example.test');
      expect(separate.accountId).not.toBe(accountId);
      const separateBrowser = await gatewayBrowser(browser, 'B');
      try {
        const separatePage = await separateBrowser.newPage();
        diagnostics.push(collectBrowserDiagnostics({ page: separatePage, metadataOnly: true }));
        await separate.signIn(separatePage);
        await open(separatePage, accountSettingsPath);
        const beforeConflict = certificateAccountState(home);
        await previewCertificateConnection(separatePage, 'connect', 'B', navigationTimeout);
        const refused = separatePage.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST'));
        await confirmCertificateConnection(separatePage);
        const response = await refused;
        expect(response.status()).toBe(409);
        expect(await response.json()).toMatchObject({ error: 'identity-unavailable' });
        expect(certificateAccountState(home)).toEqual(beforeConflict);
      } finally {
        await separateBrowser.close();
      }
    });

    await test.step('disconnect B and recover the same Account in a fresh browser', async () => {
      const protectedGateway = gateway;
      if (!protectedGateway) throw new Error('The certificate browser gateway is unavailable');
      const accountsBeforeDisconnect = certificateAccountState(home).accounts;
      await openCertificateOptions(replacement, navigationTimeout);
      await replacement.getByTestId('disconnect').click();
      const [disconnected] = await Promise.all([
        replacement.waitForResponse(response => isHomeRequest(response.request(), certificateDisconnectPath, 'DELETE')),
        replacement.getByRole('dialog').getByRole('button', { name: 'Disconnect', exact: true }).click(),
      ]);
      expect(disconnected.status()).toBe(200);
      await expect.poll(() => certificateAccountState(home)).toEqual({ accounts: accountsBeforeDisconnect, identities: [] });
      await expect(replacement.getByTestId('settings-account-identity-mtls-connect')).toBeEnabled();
      const recoveryBrowser = await gatewayBrowser(browser, 'B');
      try {
        const previousRequests = (await protectedGateway.observations()).length;
        await expectUnlinkedCertificateRefusal(recoveryBrowser);
        await signInIndependently(await recoveryBrowser.newPage());
        await expect.poll(async () => (await protectedGateway.observations()).slice(previousRequests))
          .toEqual(expect.arrayContaining([403, 200].map(status => expect.objectContaining({
            peer: 'B', verified: 'SUCCESS', method: 'POST', route: 'prefixed_auth', status,
          }))));
        expect(certificateAccountState(home)).toEqual({ accounts: accountsBeforeDisconnect, identities: [] });
      } finally {
        await recoveryBrowser.close();
      }
    });
  } catch (error) {
    throw appendBrowserDiagnostics(error, diagnostics.map(read => read()).join('\n'));
  } finally {
    await Promise.all([firstBrowser.close(), replacementBrowser.close(), home.stop(), passwordFixture.stop()]);
  }
});

test('Plan 2 F4 | keep the certificate when it is the last usable sign-in method', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const navigationTimeout = testInfo.project.use.navigationTimeout;
  const home = await startHome('account-security-last-route', {
    ...configuredCertificateHome,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
  });
  const client = await gatewayBrowser(browser, 'A');
  const page = await client.newPage();
  const diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
  try {
    if (!gateway) throw new Error('The certificate browser gateway is unavailable');
    const route = await connectToStrictHomeGateway(gateway, 'protected', 'A');
    const signIn = await route.requestJson<{ token?: string }>(`${endpoint}${directPath}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provisionPlain: true }),
    });
    expect(signIn.status, 'the strict gateway must provision a certificate-only Account').toBe(200);
    const { token } = signIn.data;
    if (!token) throw new Error('Certificate sign-in did not issue an Account credential');
    const accountId = readAccountIdFromToken(token);
    if (!accountId) throw new Error('The certificate Account credential has no Account identity');
    const original = certificateAccountState(home);
    expect(original.identities).toEqual([{ accountId, providerUserId: 'A' }]);
    await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
      serverUrl: endpoint, storageScope, credentials: { token },
      serverIdentityId: await resolveCanonicalServerIdForUi(home.baseUrl),
    }));
    await open(page, accountSettingsPath);
    await expect(page.getByTestId('settings-account-identity-mtls-status')).toContainText(
      'Add another usable sign-in method before disconnecting this certificate.', { timeout: navigationTimeout },
    );
    await openCertificateOptions(page, navigationTimeout);
    const disconnect = page.getByTestId('disconnect');
    await expect(disconnect).toBeVisible();
    await expect(disconnect).toHaveAttribute('aria-disabled', 'true');

    const refused = await client.request.delete(`${endpoint}${certificateDisconnectPath}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'identity-management-denied', reason: 'last_login_method' });
    expect(certificateAccountState(home)).toEqual(original);

    const recovery = await gatewayBrowser(browser, 'A');
    try {
      const returning = await recovery.newPage();
      await open(returning);
      const recoveredAccountId = await confirmCertificateSignIn(returning);
      expect(recoveredAccountId).toBe(accountId);
      expect(certificateAccountState(home)).toEqual(original);
    } finally {
      await recovery.close();
    }
  } catch (error) {
    throw appendBrowserDiagnostics(error, diagnostics());
  } finally {
    await Promise.all([client.close(), home.stop()]);
  }
});

const encryptedCertificateHome = {
  ...configuredCertificateHome,
  HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
  HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
  HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
};

async function openManualRecovery(page: Page): Promise<void> {
  const input = page.getByTestId('restore-manual-secret-input');
  const manual = page.getByTestId('restore-open-manual');
  await expect(input.or(manual).first()).toBeVisible();
  if (await manual.isVisible()) await manual.click();
  await expect(input).toBeVisible();
}

async function submitManualRecovery(
  page: Page, recoveryKey: string, homeEndpoint = endpoint, submit = page.getByTestId('restore-manual-submit'),
) {
  const { navigationTimeout: timeout } = test.info().project.use;
  const response = page.waitForResponse(async candidate => {
    if (candidate.url() !== `${homeEndpoint}/v1/auth` || candidate.request().method() !== 'POST') return false;
    if (candidate.status() !== 401) return true;
    // The discovery suite can retry an invalid signature with the existing Account's legacy proof.
    const body = await candidate.json() as { error?: string };
    return body.error !== 'Invalid signature';
  }, { timeout });
  await page.getByTestId('restore-manual-secret-input').fill(recoveryKey);
  await submit.click();
  return response;
}

async function refuseUnknownRecoveryKey(page: Page) {
  const wrongKey = randomBytes(32);
  try {
    const response = await submitManualRecovery(page, formatRecoveryKey(wrongKey));
    expect(response.status()).toBe(401);
    expect(await response.json()).toMatchObject({ error: 'account-not-found' });
  } finally {
    wrongKey.fill(0);
  }
  await expect(page.getByTestId('restore-manual-secret-input')).toBeVisible();
}

/** A new encrypted Account shows its recovery key once, over the page it opened. */
async function saveNewRecoveryKey(page: Page): Promise<string> {
  await expect(page.getByTestId('secret-key-backup-modal')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('recovery-key-download').click(),
  ]);
  const recoveryText = await download.path()
    .then(path => readFile(path, 'utf8'))
    .finally(() => download.delete());
  const recovery = parseRecoveryKey(recoveryText.trim());
  if (!recovery.ok) throw new Error('The Account backup did not produce a usable recovery key');
  const recoveryKey = formatRecoveryKey(recovery.bytes);
  recovery.bytes.fill(0);
  await page.getByTestId('recovery-key-saved').click();
  return recoveryKey;
}

async function restoreWithIndependentKey(page: Page, recoveryKey: string, accountId: string, homeEndpoint = endpoint) {
  const response = await submitManualRecovery(page, recoveryKey, homeEndpoint);
  expect(response.status()).toBe(200);
  const { token } = await response.json() as { token?: string };
  expect(token ? readAccountIdFromToken(token) : null).toBe(accountId);
  // The App asks before it accepts an Account that this Home keeps unencrypted.
  const plainAccount = page.getByTestId('web-modal-confirm').filter({ visible: true });
  await expect(signedInHome(page).or(plainAccount).first()).toBeVisible({ timeout: 120_000 });
  if (await plainAccount.isVisible()) {
    await expect(page.getByText('This account isn’t encrypted on this Home').first()).toBeVisible();
    await plainAccount.click();
  }
  await expectSignedIn(page);
}

async function restoreFixtureAccountThroughBrowser(
  page: Page, auth: TestSigningAuth, accountId: string, navigationTimeout: number | undefined, homeEndpoint = endpoint,
) {
  const manual = new URL('/restore/manual', homeEndpoint);
  if (homeEndpoint !== endpoint) manual.searchParams.set('server', homeEndpoint);
  await gotoDomContentLoadedWithRetries(page, manual.href, navigationTimeout, { exactOrigin: true });
  await expect(page.getByTestId('restore-manual-secret-input')).toBeVisible({ timeout: navigationTimeout });
  await restoreWithIndependentKey(page, formatRecoveryKey(auth.accountSigningSeed), accountId, homeEndpoint);
}

test('Plan 2 F5 recovery control | an unknown key cannot provision and the original key restores the Account', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const home = await startHome('encrypted-recovery', encryptedCertificateHome);
  const client = await gatewayBrowser(browser);
  let diagnostics: (() => string) | undefined;
  try {
    const independent = await createTestAuth(home.baseUrl);
    const accountId = readAccountIdFromToken(independent.token);
    if (!accountId) throw new Error('The encrypted recovery fixture omitted its Account ID');
    const before = certificateAccountState(home);
    const page = await client.newPage();
    diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });
    const certificateRequests = certificateSignInRequests(page);
    const navigationTimeout = testInfo.project.use.navigationTimeout;
    await gotoDomContentLoadedWithRetries(page, `${origin}/restore/manual`, navigationTimeout, { exactOrigin: true });
    expect(new URL(page.url()).origin).toBe(origin);
    await expect(page.getByTestId('restore-manual-secret-input')).toBeVisible({ timeout: navigationTimeout });
    await refuseUnknownRecoveryKey(page);
    expect(certificateAccountState(home)).toEqual(before);
    await restoreWithIndependentKey(page, formatRecoveryKey(independent.accountSigningSeed), accountId);
    expect(certificateAccountState(home)).toEqual(before);
    expect(certificateRequests).toHaveLength(0);
  } catch (error) {
    throw appendBrowserDiagnostics(error, diagnostics?.() ?? '');
  } finally {
    await Promise.all([client.close(), home.stop()]);
  }
});

async function writeProtectedRecoveryWitness(page: Page, recoveryKey: string, witness: string): Promise<string> {
  if (!gateway) throw new Error('The certificate browser gateway is unavailable');
  const testDir = join(suiteDir, 'encrypted-witness');
  const cliHomeDir = join(testDir, 'cli-home');
  await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
  const identity = gateway.identities.A;
  const cliEnv = {
    ...process.env,
    HOME: cliHomeDir,
    HAPPIER_HOME_DIR: cliHomeDir,
    HAPPIER_SERVER_URL: endpoint,
    HAPPIER_LOCAL_SERVER_URL: undefined,
    HAPPIER_PUBLIC_SERVER_URL: endpoint,
    HAPPIER_WEBAPP_URL: origin,
    HAPPIER_HOME_CARRIER_POLICY: 'standard_only',
    HAPPIER_NO_BROWSER_OPEN: '1',
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
    HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: `fake-claude-mtls-${run.runId}`,
    NODE_EXTRA_CA_CERTS: gateway.serverCaPath,
  };
  const cli = (label: string, args: string[], stdin?: string) => runCliJson({
    testDir, cliHomeDir, env: cliEnv, label, args: [...args, '--json'], stdin,
    serverUrl: endpoint, webappUrl: origin,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
  });
  const added = await cli('enroll-protected-home', [
    'server', 'add', '--name', 'Certificate recovery witness', '--server-url', endpoint,
    '--client-certificate', identity.chainPath, '--client-key', identity.keyPath, '--no-use',
  ]);
  expect(added).toMatchObject({ ok: true, kind: 'server_add' });
  const { created } = ServerAddEnvelopeSchema.parse(added).data;
  const selected = await cli('select-protected-home', ['server', 'use', created.id]);
  expect(selected).toMatchObject({ ok: true, kind: 'server_use', data: { active: { id: created.id } } });
  const login = await cli('sign-in-to-write', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
    JSON.stringify({ v: 1, secrets: { recoveryKey } }));
  expect(login.ok).toBe(true);
  const data = login.data;
  if (!data || typeof data !== 'object' || !('machineId' in data) || typeof data.machineId !== 'string' || !data.machineId) {
    throw new Error('The protected writer did not register a Machine');
  }
  const daemon = await startTestDaemon({
    testDir, happyHomeDir: cliHomeDir, env: cliEnv, requireMachineControlReady: true,
  });
  try {
    const { sessionId } = await createSessionFromNewSessionComposer({
      page, uiBaseUrl: origin, machineId: data.machineId, exactOrigin: true, agentId: 'claude',
      prompt: witness, readiness: 'first-turn-reload-safe',
    });
    return sessionId;
  } finally {
    await daemon.stop();
  }
}

test('Plan 2 F5 | new certificate Account is encrypted, and a fresh browser needs its independent recovery key', async ({ browser }, testInfo) => {
  test.setTimeout(900_000);
  const home = await startHome('encrypted-enrollment', encryptedCertificateHome);
  const enrollment = await gatewayBrowser(browser);
  let certificateOnly: BrowserContext | undefined;
  let replacement: BrowserContext | undefined;
  const diagnostics: Array<() => string> = [];
  try {
    const page = await enrollment.newPage();
    diagnostics.push(collectBrowserDiagnostics({ page, metadataOnly: true }));
    const discovery = page.waitForResponse(response => isHomeRequest(response.request(), '/v1/features', 'GET'),
      { timeout: testInfo.project.use.navigationTimeout });
    const entry = page.waitForResponse(response => isHomeRequest(response.request(), '/v1/auth/entry', 'POST'),
      { timeout: testInfo.project.use.navigationTimeout });
    const [, discovered, projected] = await Promise.all([open(page), discovery, entry]);
    expect(discovered.status()).toBe(200);
    expect(projected.status()).toBe(200);
    const catalog = AuthEntryProjectionV1Schema.parse(await projected.json());
    if (catalog.state !== 'ready' || catalog.scope.kind !== 'home') {
      throw new Error('The protected Home did not publish its signed-out authentication choices');
    }
    const authentication = catalog.actions
      .filter(action => action.kind === 'authenticate')
      .map(({ methodId, action, mode }) => ({ methodId, action, mode }));
    expect(authentication).toEqual(expect.arrayContaining([
      { methodId: 'mtls', action: 'provision', mode: 'keyed' },
      { methodId: 'key_challenge', action: 'login', mode: 'keyed' },
      { methodId: 'key_challenge', action: 'provision', mode: 'keyed' },
    ]));
    expect(authentication).not.toEqual(expect.arrayContaining([
      { methodId: 'mtls', action: 'login', mode: 'keyless' },
    ]));
    await waitForInitialAppUi({ page, reloadOnFailure: false });
    console.info('[mtls-qa F5] Protected discovery and keyed certificate enrollment projection loaded');
    const witness = 'Certificate enrollment encrypted witness';
    const { accountId, recoveryKey, token } = await test.step('enroll with A and save the independent recovery key', async () => {
      const requests: string[] = [];
      const challengePath = '/v1/auth/challenge';
      page.on('request', request => {
        const matched = [directPath, challengePath, claimPath].find(path => isHomeRequest(request, path, 'POST'));
        if (matched) requests.push(matched);
      });
      const choice = page.getByTestId('welcome-mtls-provision');
      await expect(choice, 'the signed-out Home offers certificate enrollment').toBeVisible();
      console.info('[mtls-qa F5] Certificate entry is visible');
      const completed = page.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST'));
      const [, response] = await Promise.all([choice.click(), completed]);
      console.info(`[mtls-qa F5] Enrollment claim returned HTTP ${response.status()}`);
      expect(response.status()).toBe(200);
      expect(requests).toEqual([directPath, challengePath, claimPath]);
      const { token } = await response.json() as { token?: string };
      if (!token) throw new Error('Encrypted certificate enrollment did not return an Account credential');
      const accountId = readAccountIdFromToken(token);
      if (!accountId) throw new Error('The enrollment credential has no Account identity');
      const recoveryKey = await saveNewRecoveryKey(page);
      await expectSignedIn(page);

      const encryption = await fetchJson<unknown>(`${home.baseUrl}/v1/account/encryption`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(encryption.status).toBe(200);
      expect(encryption.data).toMatchObject({ mode: 'e2ee' });
      return { accountId, recoveryKey, token };
    });
    const enrolled = certificateAccountState(home);
    expect(enrolled.accounts).toEqual([{ id: accountId }]);
    expect(enrolled.identities).toEqual([{ accountId, providerUserId: 'A' }]);

    const sessionId = await test.step('write the first encrypted Session turn through the protected Home', async () => {
      const id = await writeProtectedRecoveryWitness(page, recoveryKey, witness);
      const messages = await fetchMessagesSince({ baseUrl: home.baseUrl, token, sessionId: id, afterSeq: 0 });
      expect(messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ messageRole: 'user', content: { t: 'encrypted', c: expect.any(String) } }),
      ]));
      return id;
    });

    await enrollment.close();
    certificateOnly = await gatewayBrowser(browser, 'A');
    const returning = await certificateOnly.newPage();
    diagnostics.push(collectBrowserDiagnostics({ page: returning, metadataOnly: true }));
    await test.step('refuse certificate-only sign-in and offer independent Restore', async () => {
      await open(returning);
      const choice = returning.getByTestId('welcome-mtls-provision');
      await expect(choice).toBeVisible({ timeout: 120_000 });
      const refusal = returning.waitForResponse(response => isHomeRequest(response.request(), directPath, 'POST'));
      const [, denied] = await Promise.all([choice.click(), refusal]);
      expect(denied.status()).toBe(409);
      expect(await denied.json()).toEqual({ error: 'restore-required' });
      await expect(returning.getByTestId('home-auth-certificate-outcome')).toBeVisible();
      await returning.getByTestId('home-auth-certificate-retry').click();
      await openManualRecovery(returning);
      expect(certificateAccountState(home)).toEqual(enrolled);
    });
    await certificateOnly.close();

    replacement = await gatewayBrowser(browser, 'B');
    const restored = await replacement.newPage();
    diagnostics.push(collectBrowserDiagnostics({ page: restored, metadataOnly: true }));
    const certificateRequests = certificateSignInRequests(restored);
    await test.step('reestablish transport using the replacement certificate and refuse a different key', async () => {
      const navigationTimeout = testInfo.project.use.navigationTimeout;
      const discovery = restored.waitForResponse(response => isHomeRequest(response.request(), '/v1/features', 'GET'),
        { timeout: navigationTimeout });
      const [, response] = await Promise.all([
        gotoDomContentLoadedWithRetries(restored, new URL('/restore/manual', origin).href, navigationTimeout, { exactOrigin: true }),
        discovery,
      ]);
      expect(response.status(), 'the replacement browser completes protected Home discovery').toBe(200);
      expect(new URL(restored.url()).origin).toBe(origin);
      await openManualRecovery(restored);
      await refuseUnknownRecoveryKey(restored);
      expect(certificateAccountState(home)).toEqual(enrolled);
      console.info('[mtls-qa F5] The replacement certificate restored transport, and an unknown recovery key was refused');
    });

    await test.step('restore the same Account and decrypt its saved session', async () => {
      await restoreWithIndependentKey(restored, recoveryKey, accountId);
      expect(certificateRequests).toHaveLength(0);
      await open(restored, `/session/${sessionId}`);
      await expect(restored.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])')
        .filter({ hasText: witness })).toHaveCount(1, { timeout: 120_000 });
      expect(certificateAccountState(home)).toEqual(enrolled);
    });
  } catch (error) {
    throw appendBrowserDiagnostics(error, diagnostics.map(read => read()).join('\n'));
  } finally {
    await Promise.all([enrollment.close(), certificateOnly?.close(), replacement?.close(), home.stop()]);
  }
});

function observeHomeSockets(page: Page, endpointUrl: string, label: string) {
  const updateUrl = new URL(`${endpointUrl}/v1/updates/`);
  const matchesHome = (url: URL) => url.host === updateUrl.host && url.pathname === updateUrl.pathname;
  const acknowledged = (packet: string) => packet === '40' || packet.startsWith('40{');
  const pollingAcks = new Set<string>();
  const upgraded = new Map<WebSocket, string>();
  const directAcks = new Set<WebSocket>();
  const opened: WebSocket[] = [];
  const archivedSessions = new Map<string, Set<WebSocket>>();
  // Playwright never reports the sockets of a replaced document as closed, so only the current document's count.
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) opened.length = 0;
  });
  page.on('requestfinished', async request => {
    const url = new URL(request.url());
    const sid = url.searchParams.get('sid');
    if (!matchesHome(url) || request.method() !== 'GET' || url.searchParams.get('transport') !== 'polling' || !sid) return;
    const response = await request.response();
    if (!response?.ok()) return;
    const payload = await response.text().catch(() => null);
    if (payload?.split('\x1e').some(acknowledged)) {
      pollingAcks.add(sid);
      console.info(`[mtls-qa F2] ${label} acknowledged Socket.IO connect over polling`);
    }
  });
  page.on('websocket', socket => {
    const url = new URL(socket.url());
    if (!matchesHome(url)) return;
    opened.push(socket);
    const sid = url.searchParams.get('sid');
    if (sid) {
      socket.on('framesent', ({ payload }) => {
        // Engine.IO keeps the original session ID when the browser completes the upgrade.
        if (payload.toString() === '5') upgraded.set(socket, sid);
      });
    }
    socket.on('framereceived', ({ payload }) => {
      const frame = payload.toString();
      if (acknowledged(frame)) {
        directAcks.add(socket);
        console.info(`[mtls-qa F2] ${label} acknowledged Socket.IO connect over WebSocket`);
      }
      if (!frame.startsWith('42[')) return;
      const [event, update] = JSON.parse(frame.slice(2)) as [string, { body?: { t?: string; id?: string; archivedAt?: number | null } }?];
      const body = update?.body;
      if (event !== 'update' || body?.t !== 'update-session' || !body.id || typeof body.archivedAt !== 'number') return;
      const witnesses = archivedSessions.get(body.id) ?? new Set<WebSocket>();
      witnesses.add(socket);
      archivedSessions.set(body.id, witnesses);
    });
  });
  return {
    opened,
    async waitForTransport() {
      await expect.poll(() => opened.some(socket => {
        const sid = upgraded.get(socket);
        return !socket.isClosed() && (directAcks.has(socket) || (sid !== undefined && pollingAcks.has(sid)));
      }), { timeout: 120_000, message: `${label} authenticated Socket.IO connection` }).toBe(true);
    },
    /** The Home a tab has open connects by polling and upgrades; its other Homes connect by WebSocket directly. */
    async waitForOpenHome() {
      await expect.poll(() => opened.some(socket => !socket.isClosed() && pollingAcks.has(upgraded.get(socket) ?? '')),
        { timeout: 120_000, message: `${label} is the Home this tab has open` }).toBe(true);
    },
    archiveReceivedOn(sessionId: string) {
      return [...archivedSessions.get(sessionId) ?? []];
    },
  };
}

const forgetHomeTest = test.extend<{ protectedHome: StartedServer }>({
  protectedHome: [async ({}, use) => {
    const home = await startHome('forget-protected-home');
    try {
      await use(home);
    } finally {
      await home.stop();
    }
  }, { timeout: resolveUiWebBeforeAllTimeoutMs(uiEnv) }],
});

forgetHomeTest('Plan 1 F2 | web can forget the protected Home while the ordinary Home keeps its live socket', async ({ browser, protectedHome: home }, testInfo) => {
  test.setTimeout(300_000);
  const tlsGateway = gateway;
  if (!tlsGateway || !ordinary) throw new Error('The ordinary Home control is unavailable');
  let client: BrowserContext | undefined;
  try {
    const previousGatewayEvents = (await tlsGateway.observations()).length;
    const [protectedAuth, ordinaryAuth] = await Promise.all([
      createTestAuth(home.baseUrl), createTestAuth(ordinary.baseUrl),
    ]);
    // Written before the App signs in: that gives the Account a new key, and this helper's Session format is then refused.
    const [protectedWitness, ordinaryWitness, ordinaryWitnessAfterRemoval] = await Promise.all([
      createSession(home.baseUrl, protectedAuth.token),
      createSession(ordinary.baseUrl, ordinaryAuth.token), createSession(ordinary.baseUrl, ordinaryAuth.token),
    ]);
    const archive = async (server: StartedServer, token: string, sessionId: string) => {
      const response = await fetchJson<unknown>(`${server.baseUrl}/v2/sessions/${sessionId}/archive`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
      });
      expect(response.status).toBe(200);
    };
    const ordinaryEndpoint = tlsGateway.origins.ordinary;
    const protectedAccountId = readAccountIdFromToken(protectedAuth.token);
    const ordinaryAccountId = readAccountIdFromToken(ordinaryAuth.token);
    if (!protectedAccountId || !ordinaryAccountId) throw new Error('Either Home omitted its test Account ID');

    client = await gatewayBrowser(browser);
    const page = await client.newPage();
    const navigationTimeout = testInfo.project.use.navigationTimeout;
    const protectedSync = observeHomeSockets(page, endpoint, 'protected Home in its original tab');
    await test.step('sign in to the protected Home with its independent recovery key', () =>
      restoreFixtureAccountThroughBrowser(page, protectedAuth, protectedAccountId, navigationTimeout));

    const otherTab = await client.newPage();
    const ordinarySync = observeHomeSockets(otherTab, ordinaryEndpoint, 'ordinary Home in its original tab');
    const protectedInOtherTab = observeHomeSockets(otherTab, endpoint, 'protected Home in the ordinary tab');
    await test.step('add, sign in to, and open the ordinary Home in the second tab', async () => {
      await open(otherTab, '/settings/server');
      const addMenu = otherTab.getByTestId('settings.homes.addMenu.trigger');
      await expect(addMenu).toBeVisible({ timeout: navigationTimeout });
      await addMenu.click();
      await otherTab.getByTestId('dropdown-option-home').click();
      await otherTab.getByTestId('add-home-sheet.choice:direct').click();
      await otherTab.getByTestId('already-use-happier.home-address').fill(ordinaryEndpoint);
      const primary = otherTab.getByTestId('add-home-sheet.primary');
      await primary.click();
      const keyEntry = otherTab.getByTestId('welcome-way-key-entry');
      await expect(keyEntry, 'the saved ordinary Home offers recovery-key sign-in').toBeVisible({ timeout: navigationTimeout });
      await keyEntry.click();
      const response = await submitManualRecovery(
        otherTab, formatRecoveryKey(ordinaryAuth.accountSigningSeed), ordinaryEndpoint, primary,
      );
      expect(response.status()).toBe(200);
      const { token } = await response.json() as { token?: string };
      expect(token ? readAccountIdFromToken(token) : null).toBe(ordinaryAccountId);
      const openHome = otherTab.getByTestId('add-home.open-home');
      await openHome.click();
      await expect(openHome).toBeHidden({ timeout: navigationTimeout });
      // A reload during the switch can leave this tab on the protected Home.
      await ordinarySync.waitForOpenHome();
      await open(otherTab);
      await expectSignedIn(otherTab);
    });

    await test.step('open the protected Home from the saved Homes collection', async () => {
      const protectedId = await resolveCanonicalServerIdForUi(home.baseUrl);
      await open(page, '/settings/server');
      await page.getByTestId(`settings.homes.row.${protectedId}`).filter({ visible: true }).click({ timeout: navigationTimeout });
      await expect(page.getByTestId('settings.homes.home.header')).toContainText(endpoint);
    });
    await Promise.all([protectedSync.waitForTransport(), ordinarySync.waitForTransport()]);
    const readStoredHomePresence = async () => {
      const saved = await readSavedBrowserHomes(otherTab);
      return { protected: saved.some(home => home.url === endpoint), ordinary: saved.some(home => home.url === ordinaryEndpoint) };
    };
    await expect.poll(readStoredHomePresence).toEqual({ protected: true, ordinary: true });
    await Promise.all([
      archive(home, protectedAuth.token, protectedWitness.sessionId),
      archive(ordinary, ordinaryAuth.token, ordinaryWitness.sessionId),
    ]);
    const protectedLive = () => protectedSync.archiveReceivedOn(protectedWitness.sessionId).find(socket => !socket.isClosed());
    const ordinaryLive = () => ordinarySync.archiveReceivedOn(ordinaryWitness.sessionId).find(socket => !socket.isClosed());
    await Promise.all([
      expect.poll(() => Boolean(protectedLive()), 'the protected Home socket carries its session update').toBe(true),
      expect.poll(() => Boolean(ordinaryLive()), 'the ordinary Home socket carries its session update').toBe(true),
    ]);
    const protectedSocket = protectedLive();
    const ordinarySocket = ordinaryLive();
    if (!protectedSocket || !ordinarySocket) throw new Error('Either Home socket retired before the removal journey started');
    console.info('[mtls-qa Plan 1 F2] Protected and ordinary sockets received their own Home session updates');
    const protectedAttempts = () => [...protectedSync.opened, ...protectedInOtherTab.opened];
    const attemptsBefore = protectedAttempts().length;
    const verificationRequests: string[] = [];
    for (const tab of [page, otherTab]) {
      tab.on('request', request => {
        const path = ['/health', '/v1/features'].find(candidate => isHomeRequest(request, candidate));
        if (path) verificationRequests.push(path);
      });
    }

    await page.getByTestId('settings.homes.home.menu.trigger').click();
    await page.getByTestId('settings.homes.home.menu.remove').click();
    await page.getByTestId('web-modal-cancel').click();
    expect(protectedSocket.isClosed(), 'Cancel leaves the protected socket open').toBe(false);
    expect(ordinarySocket.isClosed(), 'Cancel leaves the ordinary socket open').toBe(false);
    expect(await readStoredHomePresence()).toEqual({ protected: true, ordinary: true });
    expect(protectedAttempts()).toHaveLength(attemptsBefore);
    expect(verificationRequests, 'Cancel does not verify the protected address again').toHaveLength(0);
    console.info('[mtls-qa Plan 1 F2] Cancel kept both original sockets and saved Homes');

    await page.getByTestId('settings.homes.home.menu.trigger').click();
    await page.getByTestId('settings.homes.home.menu.remove').click();
    await page.getByTestId('web-modal-confirm').click();
    await expect.poll(readStoredHomePresence).toEqual({ protected: false, ordinary: true });
    await expect.poll(() => ({
      originalTab: protectedSync.opened.filter(socket => !socket.isClosed()).length,
      ordinaryTab: protectedInOtherTab.opened.filter(socket => !socket.isClosed()).length,
    }), 'removing the protected Home closes its sockets in both tabs').toEqual({ originalTab: 0, ordinaryTab: 0 });
    await expect.poll(async () => (await tlsGateway.observations()).slice(previousGatewayEvents), {
      message: 'strict nginx recorded the protected Home upgrade for certificate A',
    }).toEqual(expect.arrayContaining([
      expect.objectContaining({ peer: 'A', route: 'prefixed_socket', transport: 'websocket', status: 101 }),
    ]));
    await archive(ordinary, ordinaryAuth.token, ordinaryWitnessAfterRemoval.sessionId);
    await expect.poll(() => ordinarySync.archiveReceivedOn(ordinaryWitnessAfterRemoval.sessionId).includes(ordinarySocket),
      'the ordinary Home publishes a later session change on its original socket').toBe(true);
    expect(protectedAttempts()).toHaveLength(attemptsBefore);
    expect(verificationRequests, 'Removal does not verify the protected address again').toHaveLength(0);
    expect(ordinarySocket.isClosed(), 'confirmed removal leaves the ordinary socket open').toBe(false);
  } finally {
    await client?.close();
  }
});

test.describe('Sign-in from the Home address', () => {
  test.beforeAll(async () => {
    await ordinary?.stop();
    ordinary = undefined;
  });

  for (const scenario of ['confirm and reopen', 'return with a refusal', 'check the address before continuing'] as const) {
    test(scenario, async ({ browser }, testInfo) => {
      test.setTimeout(300_000);
      if (!gateway) throw new Error('The browser fixture did not start');
      const tlsGateway = gateway;
      const homeAddress = tlsGateway.origins.ordinary;
      const otherHome = scenario === 'return with a refusal';
      const readable = scenario === 'check the address before continuing';
      const address = `${origin}/${otherHome ? 'browser-other' : readable ? 'browser-readable' : 'browser'}`;
      const config = {
        ...configuredCertificateHome,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: otherHome ? '0' : '1',
        HAPPIER_FEATURE_AUTH_MTLS__RETURN_TO_ALLOW_PREFIXES: homeAddress,
        HAPPIER_CANONICAL_SERVER_URL: `${homeAddress}/home`,
        HAPPIER_PUBLIC_SERVER_URL: address,
        HAPPIER_WEBAPP_URL: homeAddress,
      };
      const home = await startHome(`browser-entry-${scenario.replaceAll(' ', '-')}`, config, false, ordinaryHomePort);
      let destination: StartedServer | undefined;
      let client: BrowserContext | undefined;
      try {
        if (otherHome) {
          destination = await startHome('browser-entry-other', { ...config, HAPPIER_CANONICAL_SERVER_URL: endpoint });
        }
        const homeLink = await connectToStrictHomeGateway(tlsGateway, 'ordinary');
        const protectedLink = await connectToStrictHomeGateway(tlsGateway, 'protected', 'A');
        const noCertificate = await connectToStrictHomeGateway(tlsGateway, 'protected');
        const featurePath = '/v1/features';
        expect((await noCertificate.send(`${address}${featurePath}`)).status).toBe(400);
        const homeFeatures = await homeLink.requestJson<unknown>(`${homeAddress}${featurePath}`);
        expect(homeFeatures.status).toBe(200);
        const declaration = FeaturesResponseSchema.parse(homeFeatures.data);
        const homeId = declaration.capabilities.serverIdentity.serverIdentityId;
        if (!homeId) throw new Error('The ordinary address did not advertise its Home identity');
        const descriptor = declaration.homeConnectionDescriptor;
        expect(descriptor).toMatchObject({
          homeServerIdentityId: homeId,
          canonicalServerUrl: config.HAPPIER_CANONICAL_SERVER_URL,
          endpoints: expect.arrayContaining([expect.objectContaining({ kind: 'https', url: address })]),
        });
        if (!descriptor) throw new Error('The ordinary address did not declare a gateway');
        const gatewayFeatures = await protectedLink.requestJson<unknown>(`${address}${featurePath}`, {
          headers: { origin: homeAddress },
        });
        expect(gatewayFeatures.status).toBe(200);
        const gatewayId = FeaturesResponseSchema.parse(gatewayFeatures.data).capabilities.serverIdentity.serverIdentityId;
        if (!gatewayId) throw new Error('The gateway did not advertise its Home identity');
        expect(gatewayId === homeId).toBe(!otherHome);
        expect(gatewayFeatures.headers.get('access-control-allow-origin')).toBe(readable ? '*' : null);

        let expectedAccount: string | null = null;
        if (!otherHome) {
          const enrolled = await protectedLink.requestJson<{ token?: string }>(`${address}${directPath}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provisionPlain: true }),
          });
          expect(enrolled.status).toBe(200);
          expectedAccount = enrolled.data.token ? readAccountIdFromToken(enrolled.data.token) : null;
          expect(expectedAccount).toBeTruthy();
        }

        client = await gatewayBrowser(browser);
        const page = await client.newPage();
        // Begin with the disposable Home already verified and its ordinary address kept.
        // Persist only the descriptor that the real Home published, without Account credentials.
        await page.addInitScript(({ homeAddress, key, profile }) => {
          if (location.origin !== homeAddress || localStorage.getItem(key)) return;
          localStorage.setItem(key, JSON.stringify({
            activeServerId: profile.id,
            activeServerIdIsExplicit: true,
            servers: { [profile.id]: profile },
          }));
        }, {
          homeAddress,
          key: storedProfilesKey,
          profile: {
            id: homeId,
            name: 'Test Home',
            source: 'manual',
            serverUrl: descriptor.canonicalServerUrl,
            canonicalServerUrl: descriptor.canonicalServerUrl,
            serverIdentityId: homeId,
            homeConnectionDescriptor: descriptor,
            addressSelection: {
              serverIdentityId: homeId,
              enteredUrl: homeAddress,
              canonicalServerUrl: descriptor.canonicalServerUrl,
              useCanonical: false,
              selectedBy: 'person',
            },
          },
        });
        const timeout = testInfo.project.use.navigationTimeout;
        const openHome = (target: Page) =>
          gotoCommittedWithRetries(target, `${homeAddress}/`, timeout, { exactOrigin: true });
        const gatewayPort = Number(new URL(address).port);
        const gatewayRequests = async () => (await tlsGateway.observations()).filter(event =>
          typeof event === 'object' && event !== null && 'port' in event && event.port === gatewayPort);
        const baseline = (await gatewayRequests()).length;
        const requests: Request[] = [];
        client.on('request', request => requests.push(request));
        await openHome(page);
        const choice = certificateChoice(page).first();
        const question = page.getByRole('dialog').filter({ hasText: 'Use your certificate at this address?' });
        const ask = async () => {
          await chooseExistingAccountWay(page, choice);
          await expect(question.getByText(
            `This Home accepts certificates at ${address}. Your saved address stays the same.`, { exact: true },
          )).toBeVisible({ timeout });
        };
        await ask();
        if (!otherHome && !readable) {
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(question).toBeVisible();
          await question.getByRole('button', { name: 'Cancel', exact: true }).click();
          await expect(question).toBeHidden();
          await expect(choice).toBeEnabled();
          expect(await gatewayRequests()).toHaveLength(baseline);
          expect(requests.some(request => request.url().startsWith(`${address}/`))).toBe(false);
          await page.setViewportSize({ width: 1440, height: 900 });
          await ask();
        }

        const continuedAt = requests.length;
        const started = client.waitForEvent('response', {
          predicate: response => {
            const request = response.request();
            const url = new URL(request.url());
            return request.isNavigationRequest() && request.method() === 'GET'
              && `${url.origin}${url.pathname}` === `${address}${startPath}`;
          },
          timeout,
        });
        const claimed = otherHome ? undefined : page.waitForResponse(response =>
          response.url() === `${homeAddress}${claimPath}` && response.request().method() === 'POST', { timeout });
        // Retain a possible claim while checking what the browser sent and how the gateway replied.
        const claimOutcome = claimed?.then(response => ({ response }), (error: unknown) => ({ error }));
        const [, start] = await Promise.all([
          question.getByRole('button', { name: 'Continue', exact: true }).click(), started,
        ]);
        expect(start.status()).toBe(302);
        expect(new URL(start.url()).searchParams.get('expectedHomeServerIdentityId')).toBe(readable ? null : homeId);
        const startIndex = requests.indexOf(start.request());
        expect(startIndex).toBeGreaterThan(0);
        const probe = requests.slice(continuedAt, startIndex).find(request => {
          const url = new URL(request.url());
          return `${url.origin}${url.pathname}` === `${address}${featurePath}` && !request.isNavigationRequest();
        });
        expect(probe, 'the App checks the declared address before browser navigation').toBeDefined();
        const probeResponse = await probe?.response();
        if (readable) {
          expect(probeResponse?.ok()).toBe(true);
        } else {
          expect(probe?.failure()).toBeTruthy();
        }

        if (destination) {
          const redirect = start.headers().location;
          if (!redirect) throw new Error('The gateway omitted its browser return address');
          const location = new URL(redirect, start.url());
          expect(location.searchParams.get('error'), 'the gateway refuses before beginning sign-in').toBe('different-home');
          expect(location.origin).toBe(homeAddress);
          expect(location.pathname).toBe('/mtls');
          const refusal = page.getByTestId('mtls-callback-problem');
          await expect(refusal).toBeVisible({ timeout });
          await expect(refusal.getByTestId('mtls-callback-retry').or(refusal.getByTestId('mtls-callback-go-home')).first()).toBeVisible();
          await expect(signedInHome(page)).toHaveCount(0);
          expect(requests.some(request => [directPath, completePath, claimPath].some(path =>
            new URL(request.url()).pathname.endsWith(path)))).toBe(false);
          expect(diagnosticSideEffects(home)).toMatchObject({ accounts: [], signIns: [] });
          const refused = diagnosticSideEffects(destination);
          expect(refused).toMatchObject({ accounts: [], signIns: [] });
          expect(refused.replays).toHaveLength(0);
          const refusalText = (await refusal.innerText()).replace(/\s+/g, ' ');
          expect(refusalText).toMatch(/(?:different|another) Home/i);
          return;
        }

        const outcome = await claimOutcome;
        if (!outcome) throw new Error('The certificate return omitted its Account claim');
        if ('error' in outcome) throw outcome.error;
        const { response: claim } = outcome;
        expect(claim.status()).toBe(200);
        const { token } = await claim.json() as { token?: string };
        expect(token ? readAccountIdFromToken(token) : null).toBe(expectedAccount);
        await expectSignedIn(page);
        await expect(page).toHaveURL(`${homeAddress}/`);
        if (!readable) {
          requests.length = 0;
          await page.close();
          const reopened = await client.newPage();
          await openHome(reopened);
          await expectSignedIn(reopened);
          await expect(reopened).toHaveURL(`${homeAddress}/`);
          await expect(reopened.getByText('Use your certificate at this address?', { exact: true })).toHaveCount(0);
          expect(requests.some(request => request.url().startsWith(`${address}/`))).toBe(false);
        }
      } finally {
        await Promise.all([client?.close(), home.stop(), destination?.stop()]);
      }
    });
  }
});
