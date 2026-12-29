import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startFakeGitHubOAuthServer, type StopFn } from '../../src/testkit/oauth/fakeGithubOAuthServer';

const run = createRunDirs({ runLabel: 'ui-e2e' });

function resolveServerLightSqliteDbPath(params: { server: StartedServer }): string {
  return resolve(join(params.server.dataDir, 'happier-server-light.sqlite'));
}

function gitHubWay(page: Page) {
  return page.getByTestId(/^welcome-(primary-start|provider-primary|login-provider-github)$/).filter({ visible: true }).first();
}

async function expectSignedIn(page: Page) {
  await expect(page.getByTestId('home-hub').or(page.getByTestId('session-getting-started-kind-connect_machine'))
    .filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
}

function querySqliteJson(dbPath: string, sql: string): unknown {
  const raw = execFileSync('sqlite3', ['-json', dbPath, sql], { encoding: 'utf8' });
  return JSON.parse(raw) as unknown;
}

test.describe('ui e2e: OAuth provisioning choice (optional → plain) (GitHub)', () => {
  test.describe.configure({ mode: 'default' });

  const suiteDir = run.testDir('auth-oauth-provisioning-choice-optional-plain-github-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let oauthBaseUrl: string | null = null;
  let oauthStop: StopFn | null = null;
  let gitHubAnswers: Awaited<ReturnType<typeof startFakeGitHubOAuthServer>>['answer'];

  test.beforeAll(async () => {
    test.setTimeout(600_000);
    await mkdir(suiteDir, { recursive: true });

    const oauth = await startFakeGitHubOAuthServer();
    oauthBaseUrl = oauth.baseUrl;
    oauthStop = oauth.stop;
    gitHubAnswers = oauth.answer;

    const uiPort = await reserveAvailablePort();
    const uiReturnBaseUrl = `http://127.0.0.1:${uiPort}`;

    const serverPort = await reserveAvailablePort();
    const serverBaseUrl = `http://127.0.0.1:${serverPort}`;

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      __portAllocator: async () => serverPort,
      extraEnv: {
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
        AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
        AUTH_SIGNUP_PROVIDERS: 'github',

        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',

        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '1',
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: 'github',
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: '1',

        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',

        GITHUB_CLIENT_ID: 'gh_client',
        GITHUB_CLIENT_SECRET: 'gh_secret',
        GITHUB_REDIRECT_URL: `${serverBaseUrl}/v1/oauth/github/callback`,
        HAPPIER_WEBAPP_URL: uiReturnBaseUrl,

        GITHUB_OAUTH_AUTHORIZE_URL: `${oauth.baseUrl}/login/oauth/authorize`,
        GITHUB_OAUTH_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
        GITHUB_API_USER_URL: `${oauth.baseUrl}/user`,
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      port: uiPort,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    await oauthStop?.().catch(() => {});
  });

  test('provisions a keyless plaintext account and re-enables E2EE through fresh OAuth proof', async ({ page }) => {
    test.setTimeout(480_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!server) throw new Error('missing server');
    if (!oauthBaseUrl) throw new Error('missing oauth base url');

    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
    await gitHubWay(page).click({ timeout: 120_000 });

    await expect(page.getByTestId('oauth-provisioning-choice-plain')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId('oauth-provisioning-choice-e2ee')).toHaveCount(1, { timeout: 120_000 });
    await page.getByTestId('oauth-provisioning-choice-plain').click();

    await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/');
    await expectSignedIn(page);

    const dbPath = resolveServerLightSqliteDbPath({ server });
    const identityRows = querySqliteJson(
      dbPath,
      "select count(1) as n from AccountIdentity where provider = 'github';",
    ) as Array<{ n?: unknown }>;
    expect(identityRows?.[0]?.n === 1 || identityRows?.[0]?.n === '1').toBe(true);

    const keylessRows = querySqliteJson(
      dbPath,
      "select count(1) as n from Account where publicKey is null and encryptionMode = 'plain';",
    ) as Array<{ n?: unknown }>;
    expect(keylessRows?.[0]?.n === 1 || keylessRows?.[0]?.n === '1').toBe(true);

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/account/security`);
    await expect(page.getByTestId('settings-account-encryption-mode-switch')).toHaveCount(1, {
      timeout: 120_000,
    });
    const migrationSucceeded = page.waitForResponse(
      (response) =>
        response.url().endsWith('/v1/account/encryption/migrate')
        && response.request().method() === 'POST'
        && response.status() === 200,
      { timeout: 180_000 },
    );
    await page.getByTestId('settings-account-encryption-mode').click();
    await page.getByTestId('actions.confirmation-review.decision-approve').click();
    const migrationResponse = await migrationSucceeded;
    const migrationJson = (await migrationResponse.json()) as unknown;
    expect(migrationJson).toMatchObject({
      success: true,
      mode: 'e2ee',
    });

    await expect.poll(
      () => {
        const rows = querySqliteJson(
          dbPath,
          "select count(1) as n from Account where publicKey is not null and contentPublicKey is not null and encryptionMode = 'e2ee';",
        ) as Array<{ n?: unknown }>;
        return Number(rows?.[0]?.n ?? 0);
      },
      { timeout: 30_000 },
    ).toBe(1);
  });

  test('firstOpen.03.F5 leaves a way on after cancelling at GitHub and after GitHub fails, then gets in', async ({ page }) => {
    test.setTimeout(480_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);

    gitHubAnswers('cancel', { id: 124, login: 'hubot' });
    await gitHubWay(page).click({ timeout: 120_000 });
    await expect(page.getByTestId('current-session-presentation-notice')).toBeVisible({ timeout: 120_000 });
    await expect(gitHubWay(page)).toBeVisible();

    gitHubAnswers('unavailable');
    await gitHubWay(page).click();
    await expect(page.getByTestId('oauth-external-failure')).toBeVisible({ timeout: 120_000 });
    gitHubAnswers('approve');
    await page.getByTestId('oauth-external-start-again').click();

    // Starting again goes straight back to GitHub or offers the ways in once more.
    const plain = page.getByTestId('oauth-provisioning-choice-plain').filter({ visible: true });
    await expect(plain.or(gitHubWay(page)).first()).toBeVisible({ timeout: 120_000 });
    if (!await plain.isVisible()) await gitHubWay(page).click();
    await plain.click({ timeout: 120_000 });
    await expectSignedIn(page);
    await expect(page.getByTestId('welcome-decision-panel')).toBeHidden();
  });
});
