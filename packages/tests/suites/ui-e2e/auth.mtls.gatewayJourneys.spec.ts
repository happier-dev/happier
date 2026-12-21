import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
  expect, test, type Browser, type BrowserContext, type BrowserContextOptions, type Page, type Request,
} from '@playwright/test';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createTestAccountRecoveryAuth, createTestAuth, type TestAuth, type TestSigningAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { fetchJson } from '../../src/testkit/http';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { createStrictHomeGatewayFixture } from '../../src/testkit/tls/strictHomeGateway';
import { connectToStrictHomeGateway } from '../../src/testkit/tls/strictHomeGatewayClient';
import { buildAuthBootstrapStorageSnapshot, buildCredentialsAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot, readLegacyAuthSecretFromLocalStorage } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

test.use(secretBearingBrowserCapturePolicy);

const run = createRunDirs({ runLabel: 'ui-e2e' });
const suiteDir = run.testDir('auth-mtls-strict-gateway');
const storageScope = `e2e-${run.runId}`;
const profilePath = '/v1/account/profile';
const directPath = '/v1/auth/mtls';
const startPath = '/v1/auth/mtls/start';
const completePath = '/v1/auth/mtls/complete';
const claimPath = '/v1/auth/mtls/claim';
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
    }).then(started => { gateway = started; }),
    startUiWeb({
      testDir: join(suiteDir, 'web'), port: webPort,
      env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: endpoint },
    }).then(started => { renderer = started; }),
    startServerLight({
      testDir: join(suiteDir, 'ordinary'), dbProvider: 'sqlite', port: controlPort,
    }).then(started => { ordinary = started; }),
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
  await page.goto(`${origin}${path}`, { waitUntil: 'commit' });
}

async function expectSignedIn(page: Page) {
  const ready = page.getByTestId('home-hub')
    .or(page.getByTestId('session-getting-started-kind-connect_machine'))
    .filter({ visible: true });
  await expect(ready.first()).toBeVisible({ timeout: 120_000 });
}

async function gatewayBrowser(
  browser: Browser,
  identity: 'A' | 'B' | 'rejected' = 'A',
  storageState?: BrowserContextOptions['storageState'],
) {
  if (!gateway) throw new Error('The certificate browser gateway is unavailable');
  const { chainPath, keyPath } = gateway.identities[identity];
  return await browser.newContext({
    // The test CA is disposable. The TLS gateway still verifies the client chain.
    ignoreHTTPSErrors: true,
    clientCertificates: [{ origin, certPath: chainPath, keyPath }],
    storageState,
    viewport: { width: 1440, height: 900 },
  });
}

async function startHome(name: string, config: Record<string, string> = {}, reuse = false) {
  const testDir = join(suiteDir, name);
  await mkdir(testDir, { recursive: true });
  return startServerLight({
    testDir, dbProvider: 'sqlite', port: homePort,
    ...(reuse ? { dataDirMode: 'reuse-existing' } as const : {}),
    extraEnv: {
      HAPPIER_PUBLIC_SERVER_URL: endpoint,
      HAPPIER_CANONICAL_SERVER_URL: endpoint,
      HAPPIER_WEBAPP_URL: origin,
      ...config,
    },
  });
}

async function useIndependentAccount(page: Page, auth: TestSigningAuth | TestAuth, serverIdentityId: string) {
  const credentials = 'accountMachineKey' in auth
    ? buildTestAccountCliAuthCredentials({ auth, mode: 'legacy' })
    : buildTestAccountCliAuthCredentials({ auth, mode: 'tokenOnly' });
  await installAuthBootstrapStorageSnapshot(page, buildCredentialsAuthBootstrapStorageSnapshot({
    serverUrl: endpoint, credentials, storageScope, serverIdentityId,
  }));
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

async function previewCertificateConnection(page: Page, intent: 'connect' | 'replace', identity: 'A' | 'B') {
  const action = intent === 'connect' ? page.getByTestId('settings-account-identity-mtls-connect')
    : page.getByRole('button', { name: 'Replace certificate' });
  await action.click();
  const confirmation = page.getByRole('dialog');
  await expect(confirmation.getByText(identity, { exact: true })).toBeVisible();
  return confirmation;
}

async function confirmCertificateConnection(page: Page, intent: 'connect' | 'replace') {
  const button = intent === 'connect' ? /confirm|connect certificate/i : /confirm|replace certificate/i;
  await page.getByRole('dialog').getByRole('button', { name: button }).click();
}

async function confirmCertificateSignIn(page: Page, trigger: () => Promise<void>, navigationTimeout?: number) {
  const requests = certificateSignInRequests(page);
  const signInResponse = page.waitForResponse(response =>
    [directPath, claimPath].some(path => isHomeRequest(response.request(), path, 'POST')),
  { timeout: navigationTimeout });
  const [, response] = await Promise.all([trigger(), signInResponse]);
  console.info(`[mtls-qa] Certificate sign-in returned HTTP ${response.status()}`);
  expect(response.ok()).toBe(true);
  const usedBrowserReturn = isHomeRequest(response.request(), claimPath, 'POST');
  if (usedBrowserReturn) {
    expect(requests.map(request => new URL(request.url()).pathname)).toEqual(
      [startPath, completePath, claimPath].map(path => `/home${path}`),
    );
    expect(new URL(requests[0]!.url()).searchParams.has('proofHash')).toBe(true);
    const payload = response.request().postDataJSON() as { code?: unknown; proof?: unknown };
    expect(typeof payload.code, 'browser claim carries its returned code').toBe('string');
    expect(typeof payload.proof, 'browser claim carries the initiator proof').toBe('string');
  } else {
    expect(requests.map(request => new URL(request.url()).pathname)).toEqual([`/home${directPath}`]);
  }
  expect([...new Set(requests.map(request => new URL(request.url()).origin))]).toEqual([origin]);
  const { token } = await response.json() as { token?: string };
  if (!token) throw new Error('Certificate claim did not return an Account credential');
  const accountId = readAccountIdFromToken(token);
  expect(accountId, 'certificate continuation authenticates an Account on this Home').toBeTruthy();
  await expectSignedIn(page);
  return accountId;
}

test('Plan 2 F3 | same-origin automatic entry once, explicit sign-out survives reload, and manual return is scoped', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const home = await startHome('automatic', {
    ...configuredCertificateHome,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
    HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '1',
    HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: 'mtls',
  });
  const client = await gatewayBrowser(browser);
  try {
    if (!gateway || !ordinary) throw new Error('The ordinary Home control is unavailable');
    const control = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const unrelatedAccount = await createTestAuth(ordinary.baseUrl);
      const controlPage = await control.newPage();
      const ordinaryEndpoint = gateway.origins.ordinary;
      await installAuthBootstrapStorageSnapshot(controlPage, buildAuthBootstrapStorageSnapshot({
        serverUrl: ordinaryEndpoint, auth: unrelatedAccount, mode: 'legacy', storageScope,
        serverIdentityId: await resolveCanonicalServerIdForUi(ordinary.baseUrl),
      }));
      await gotoDomContentLoadedWithRetries(controlPage, ordinaryEndpoint);
      await expectSignedIn(controlPage);

      const page = await client.newPage();
      const discovery = await client.request.get(`${endpoint}/v1/features`);
      expect(discovery.status(), 'the browser credential reaches the protected Home').toBe(200);
      console.info('[mtls-qa F3] Ordinary Home opened and protected discovery returned HTTP 200');
      test.fail(true, 'MTLS-ACCOUNT U2 owns automatic entry and deliberate sign-out; U1 admits the gateway proof');
      const accountId = await confirmCertificateSignIn(page, () => open(page), testInfo.project.use.navigationTimeout);
      console.info('[mtls-qa F3] Automatic entry opened the certificate Account');
      const afterSignIn = certificateSignInRequests(page);
      await open(page);
      await expectSignedIn(page);
      expect(afterSignIn).toHaveLength(0);

      await open(page, '/settings/account');
      await page.getByTestId('settings-account-logout').click();
      await expect(certificateChoice(page)).toBeVisible();
      await open(page);
      await expect(certificateChoice(page)).toBeVisible();
      expect(afterSignIn).toHaveLength(0);
      console.info('[mtls-qa F3] Explicit sign-out persisted without starting certificate sign-in');
      expect(await confirmCertificateSignIn(page, () => certificateChoice(page).click())).toBe(accountId);
      await controlPage.reload();
      await expectSignedIn(controlPage);
      expect(certificateAccountState(home)).toMatchObject({
        identities: [{ accountId, providerUserId: 'A' }],
      });
    } finally {
      await control.close();
    }
  } finally {
    await Promise.all([client.close(), home.stop()]);
  }
});

test('Plan 2 F4 | cancel, connect, replace and disconnect a certificate on the same Account', async ({ browser }) => {
  test.setTimeout(300_000);
  const home = await startHome('account-security', {
    ...configuredCertificateHome,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '0',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
  });
  const firstBrowser = await gatewayBrowser(browser, 'A');
  const replacementBrowser = await gatewayBrowser(browser, 'B');
  try {
    const account = await createTestAuth(home.baseUrl, { allowPlain: true });
    if ('accountMachineKey' in account) throw new Error('The plain Account fixture unexpectedly requires a content key');
    const accountId = readAccountIdFromToken(account.token);
    if (!accountId) throw new Error('The independent credential has no Account identity');
    const serverId = await resolveCanonicalServerIdForUi(home.baseUrl);
    const securityPath = '/settings/account/security';
    const page = await firstBrowser.newPage();
    await useIndependentAccount(page, account, serverId);
    await open(page, securityPath);
    await expect(page.getByTestId('settings-account-recovery-key-not-applicable')).toBeVisible({ timeout: 120_000 });
    const original = certificateAccountState(home);
    const expectRetiredCertificate = async (browserContext: BrowserContext) => {
      const refused = await browserContext.request.post(`${endpoint}${directPath}`, { data: {} });
      expect(refused.status(), 'the formerly linked certificate no longer signs in').toBe(403);
      expect(await refused.json()).toMatchObject({ error: 'not-eligible' });
    };
    test.fail(true, 'MTLS-ACCOUNT U3 owns certificate-specific Account security operations and confirmation');
    console.info('[mtls-qa F4] Plain Account Security loaded');
    const preview = await previewCertificateConnection(page, 'connect', 'A');
    await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(certificateAccountState(home)).toEqual(original);

    await previewCertificateConnection(page, 'connect', 'A');
    expect(certificateAccountState(home)).toEqual(original);
    await confirmCertificateConnection(page, 'connect');
    await expect.poll(() => certificateAccountState(home)).toEqual({
      accounts: original.accounts, identities: [{ accountId, providerUserId: 'A' }],
    });

    const replacement = await replacementBrowser.newPage();
    await useIndependentAccount(replacement, account, serverId);
    await open(replacement, securityPath);
    await previewCertificateConnection(replacement, 'replace', 'B');
    expect(certificateAccountState(home).identities).toEqual([{ accountId, providerUserId: 'A' }]);
    await confirmCertificateConnection(replacement, 'replace');
    await expect.poll(() => certificateAccountState(home)).toEqual({
      accounts: original.accounts, identities: [{ accountId, providerUserId: 'B' }],
    });
    await expectRetiredCertificate(firstBrowser);

    const freshCertificateBrowser = await gatewayBrowser(browser, 'B');
    try {
      const signedOut = await freshCertificateBrowser.newPage();
      await open(signedOut);
      expect(await confirmCertificateSignIn(signedOut, () => certificateChoice(signedOut).click())).toBe(accountId);
    } finally {
      await freshCertificateBrowser.close();
    }

    await test.step('refuse connecting B to a separate Account without changing either Account', async () => {
      const separate = await createTestAuth(home.baseUrl, { allowPlain: true });
      expect(readAccountIdFromToken(separate.token)).not.toBe(accountId);
      const separateBrowser = await gatewayBrowser(browser, 'B');
      try {
        const separatePage = await separateBrowser.newPage();
        await useIndependentAccount(separatePage, separate, serverId);
        await open(separatePage, securityPath);
        const beforeConflict = certificateAccountState(home);
        await previewCertificateConnection(separatePage, 'connect', 'B');
        const refused = separatePage.waitForResponse(response => isHomeRequest(response.request(), claimPath, 'POST'));
        await confirmCertificateConnection(separatePage, 'connect');
        const response = await refused;
        expect(response.status()).toBe(409);
        expect(await response.json()).toMatchObject({ error: 'identity-unavailable' });
        expect(certificateAccountState(home)).toEqual(beforeConflict);
      } finally {
        await separateBrowser.close();
      }
    });

    const accountsBeforeDisconnect = certificateAccountState(home).accounts;
    await replacement.getByTestId('settings-account-identity-mtls-disconnect').click();
    await replacement.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect.poll(() => certificateAccountState(home)).toEqual({ accounts: accountsBeforeDisconnect, identities: [] });
    await expectRetiredCertificate(replacementBrowser);
    if (!gateway) throw new Error('The certificate browser gateway is unavailable');
    const independentRoute = await connectToStrictHomeGateway(gateway, 'protected', 'B');
    const recovered = await createTestAccountRecoveryAuth(endpoint, account, 'ed25519', independentRoute.requestJson);
    const profile = await fetchJson<unknown>(`${home.baseUrl}${profilePath}`, {
      headers: { authorization: `Bearer ${recovered.token}` },
    });
    expect(profile.status).toBe(200);
    expect(profile.data).toMatchObject({ id: accountId });
  } finally {
    await Promise.all([firstBrowser.close(), replacementBrowser.close(), home.stop()]);
  }
});

test('Plan 2 F5 | new certificate Account is encrypted, and a fresh browser needs its independent recovery key', async ({ browser }, testInfo) => {
  test.setTimeout(300_000);
  const home = await startHome('encrypted-enrollment', {
    ...configuredCertificateHome,
    HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
  });
  const enrollment = await gatewayBrowser(browser);
  const fresh = await gatewayBrowser(browser);
  try {
    const page = await enrollment.newPage();
    const discovery = page.waitForResponse(response => isHomeRequest(response.request(), '/v1/features', 'GET'),
      { timeout: testInfo.project.use.navigationTimeout });
    const [, discovered] = await Promise.all([open(page), discovery]);
    expect(discovered.status()).toBe(200);
    await waitForInitialAppUi({ page, reloadOnFailure: false });

    test.fail(true, 'MTLS-ACCOUNT U3 owns keyed certificate enrollment and restore refusal');
    console.info('[mtls-qa F5] Protected discovery and signed-out UI loaded');
    const witness = 'Certificate enrollment encrypted witness';
    const { accountId, recoveryKey, sessionId } = await test.step('enroll with A and save the independent recovery key', async () => {
      const requests: string[] = [];
      const challengePath = '/v1/auth/challenge';
      page.on('request', request => {
        const matched = [directPath, challengePath, claimPath].find(path => isHomeRequest(request, path, 'POST'));
        if (matched) requests.push(matched);
      });
      const choice = certificateChoice(page);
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
      await expect(page.getByTestId('secret-key-backup-modal')).toBeVisible();
      await page.getByTestId('recovery-key-saved').click();
      await expectSignedIn(page);

      const encryption = await fetchJson<unknown>(`${home.baseUrl}/v1/account/encryption`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(encryption.status).toBe(200);
      expect(encryption.data).toMatchObject({ mode: 'e2ee' });
      const recovery = parseRecoveryKey(await readLegacyAuthSecretFromLocalStorage(page));
      if (!recovery.ok) throw new Error('No usable recovery key was persisted for the encrypted Account');
      try {
        const { sessionId } = await createSessionWithCiphertexts({
          baseUrl: home.baseUrl, token,
          metadataCiphertextBase64: encryptLegacyBase64({
            name: witness, path: '/work/mtls-enrollment', homeDir: '/work', flavor: 'claude',
          }, recovery.bytes),
        });
        return { accountId, recoveryKey: formatRecoveryKey(recovery.bytes), sessionId };
      } finally {
        recovery.bytes.fill(0);
      }
    });
    const enrolled = certificateAccountState(home);
    expect(enrolled.identities).toEqual([{ accountId, providerUserId: 'A' }]);

    const restored = await fresh.newPage();
    await test.step('refuse certificate-only sign-in and a different recovery key', async () => {
      await open(restored);
      const choice = certificateChoice(restored);
      await expect(choice).toBeVisible({ timeout: 120_000 });
      const refusal = restored.waitForResponse(response =>
        [directPath, claimPath].some(path => isHomeRequest(response.request(), path, 'POST')));
      const [, denied] = await Promise.all([choice.click(), refusal]);
      expect(denied.status()).toBe(409);
      expect(await denied.json()).toEqual({ error: 'restore-required' });
      const input = restored.getByTestId('restore-manual-secret-input');
      const manual = restored.getByTestId('restore-open-manual');
      await expect(input.or(manual).first()).toBeVisible();
      if (await manual.isVisible()) await manual.click();
      const wrongKey = randomBytes(32);
      const rejected = restored.waitForResponse(response => isHomeRequest(response.request(), '/v1/auth', 'POST'));
      try {
        await input.fill(formatRecoveryKey(wrongKey));
      } finally {
        wrongKey.fill(0);
      }
      await restored.getByTestId('restore-manual-submit').click();
      const response = await rejected;
      expect(response.status()).toBe(401);
      expect(await response.json()).toMatchObject({ error: 'account-not-found' });
      await expect(input).toBeVisible();
      expect(certificateAccountState(home)).toEqual(enrolled);
    });

    await test.step('restore the same Account and decrypt its saved session', async () => {
      const accepted = restored.waitForResponse(response => isHomeRequest(response.request(), '/v1/auth', 'POST'));
      await restored.getByTestId('restore-manual-secret-input').fill(recoveryKey);
      await restored.getByTestId('restore-manual-submit').click();
      const response = await accepted;
      expect(response.status()).toBe(200);
      const { token } = await response.json() as { token?: string };
      expect(token ? readAccountIdFromToken(token) : null).toBe(accountId);
      await expectSignedIn(restored);
      await open(restored, `/session/${sessionId}`);
      await expect(restored.getByText(witness, { exact: true }).first()).toBeVisible();
      expect(certificateAccountState(home)).toEqual(enrolled);
    });
  } finally {
    await Promise.all([enrollment.close(), fresh.close(), home.stop()]);
  }
});
