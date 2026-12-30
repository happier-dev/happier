import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import {
    NATIVE_AUTH_EMAIL_PROVISION_PATH_V1,
    NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1,
    NativeEmailPasswordProvisionResponseV1Schema,
} from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { expect, test, type Page } from '@playwright/test';

import { prepareNativeEmailPasswordSignInKey } from '../../../../apps/cli/src/auth/nativeEmailPasswordCrypto';
import { claimTestHomeOwner } from '../../src/testkit/homeOwner';
import { fetchJson } from '../../src/testkit/http';
import { startLoopbackAuthEmailSmtp } from '../../src/testkit/network/loopbackAuthEmailSmtp';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { openAccountSettingsFromHome } from '../../src/testkit/uiE2e/openAccountSettingsFromHome';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const suiteDir = run.testDir('first-open-sign-in');
const uiEnv = {
    ...process.env,
    EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-sign-in`,
};

test.use({ ...secretBearingBrowserCapturePolicy, viewport: { width: 1440, height: 900 } });
test.describe.configure({ timeout: 420_000 });

let ui: StartedUiWeb | undefined;
let home: StartedServer | undefined;
let mailbox: Awaited<ReturnType<typeof startLoopbackAuthEmailSmtp>>;
let appOrigin: string;
let homePort: number;

// One App build serves every test; each test starts its own empty Home on the port that build knows.
test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    const uiPort = await reserveAvailablePort();
    homePort = await reserveAvailablePort();
    appOrigin = `http://127.0.0.1:${uiPort}`;
    ui = await startUiWeb({
        testDir: join(suiteDir, 'web'), port: uiPort,
        env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: `http://127.0.0.1:${homePort}` },
    });
});

test.beforeEach(async () => { mailbox = await startLoopbackAuthEmailSmtp(); });

test.afterEach(async () => {
    await home?.stop();
    home = undefined;
    await mailbox.stop();
});

test.afterAll(async () => { await ui?.stop(); });

async function startEmailHome(name: string, config: Record<string, string> = {}) {
    const homeUrl = `http://127.0.0.1:${homePort}`;
    home = await startServerLight({
        testDir: join(suiteDir, name), dbProvider: 'sqlite', port: homePort,
        extraEnv: {
            HAPPIER_PUBLIC_SERVER_URL: homeUrl,
            HAPPIER_CANONICAL_SERVER_URL: homeUrl,
            HAPPIER_WEBAPP_URL: appOrigin,
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__PROVISION_ENABLED: '1',
            HAPPIER_AUTH_EMAIL_SMTP_HOST: '127.0.0.1',
            HAPPIER_AUTH_EMAIL_SMTP_PORT: String(mailbox.port),
            HAPPIER_AUTH_EMAIL_FROM_ADDRESS: 'home@example.test',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
            ...config,
        },
    });
    return home;
}

const newPassword = () => `Test Account password ${randomBytes(12).toString('hex')}`;

async function openApp(page: Page, url = `${appOrigin}/`) {
    await gotoCommittedWithRetries(page, url, undefined, { exactOrigin: true });
    // A new browser downloads the whole App first. That is not part of the next step's own time.
    await page.locator('#root [data-testid]').first().waitFor({ state: 'attached', timeout: 180_000 });
}

async function expectSignedIn(page: Page) {
    await expect(page.getByTestId('home-hub').or(page.getByTestId('session-getting-started-kind-connect_machine'))
        .filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('welcome-decision-panel')).toBeHidden();
}

async function readOwnAccountId(page: Page) {
    await openAccountSettingsFromHome(page);
    const id = page.getByTestId('settings-account-id').filter({ visible: true });
    await expect(id).toHaveText(/\S/, { timeout: 60_000 });
    return (await id.innerText()).trim();
}

/** The link the person finds in the newest mail; it must open this App. */
async function openMailLink(page: Page, find: () => string | undefined) {
    await expect.poll(() => find() !== undefined, { timeout: 60_000 }).toBe(true);
    const link = new URL(find()!);
    expect(link.origin).toBe(appOrigin);
    await openApp(page, link.href);
}

/** A first visit asks whether the person already uses Happier before it lists the Home's other ways in. */
async function openEmailSignIn(page: Page) {
    const email = page.getByTestId(/^(welcome-email-password-login|welcome-way-email-password-login)$/).filter({ visible: true }).first();
    const existing = page.getByTestId('welcome-scan-existing-home').filter({ visible: true });
    await expect(email.or(existing).first()).toBeVisible({ timeout: 60_000 });
    if (!await email.isVisible()) await existing.click();
    await email.click();
    await expect(page.getByTestId('email-password-password')).toBeVisible();
}

async function submitEmailSignIn(page: Page, email: string, password: string) {
    await page.getByTestId('email-password-email').fill(email);
    await page.getByTestId('email-password-password').fill(password);
    await page.getByTestId('email-password-submit').click();
}

async function signOut(page: Page) {
    await page.getByTestId('settings-account-logout').click();
    const welcome = page.getByTestId('welcome-decision-panel').filter({ visible: true });
    const approve = page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
    await expect(approve.or(welcome).first()).toBeVisible({ timeout: 60_000 });
    if (await approve.isVisible()) await approve.click();
    await expect(welcome).toBeVisible({ timeout: 60_000 });
}

test('firstOpen.03.F6 signs up by email, comes back with the password, and recovers a forgotten one by mail', async ({ page }) => {
    await startEmailHome('email');
    const email = 'new.person@example.test';
    const firstPassword = newPassword();
    const secondPassword = newPassword();

    await test.step('sign up and confirm by mail', async () => {
        await openApp(page);
        // The large door of a Home that also takes keys makes a key Account; email stands under the other ways in.
        await openEmailSignIn(page);
        await page.getByTestId('email-password-open-provision').click();
        await page.getByTestId('email-password-email').fill(email);
        await page.getByTestId('email-password-create').click();
        await openMailLink(page, () => mailbox.findVerificationUrl(email));
        await page.getByTestId('native-auth-verify-create-account').click({ timeout: 60_000 });
        const password = page.getByTestId('email-password-password');
        const way = page.getByTestId(/^home-auth-email_password-provision-/).filter({ visible: true }).first();
        await expect(password.or(way).first()).toBeVisible({ timeout: 60_000 });
        if (!await password.isVisible()) await way.click();
        // The mail opens a new page, which knows the address only with its letters hidden and asks for it once more.
        await page.getByTestId('email-password-email').fill(email);
        await password.fill(firstPassword);
        await page.getByTestId('email-password-confirm').fill(firstPassword);
        await page.getByTestId('email-password-protection-plain').click();
        await page.getByTestId('email-password-create').click();
        await expectSignedIn(page);
    });
    const accountId = await readOwnAccountId(page);

    await test.step('sign out, get the password wrong, then right', async () => {
        await signOut(page);
        await openEmailSignIn(page);
        await submitEmailSignIn(page, email, newPassword());
        await expect(page.getByTestId('email-password-form-error').or(page.getByTestId('email-password-password-error'))
            .filter({ visible: true }).first()).toHaveText(/\S/, { timeout: 60_000 });
        await submitEmailSignIn(page, email, firstPassword);
        await expectSignedIn(page);
        expect(await readOwnAccountId(page)).toBe(accountId);
    });

    await test.step('set a new password from the mail and sign in with it', async () => {
        await signOut(page);
        await openEmailSignIn(page);
        await page.getByTestId('email-password-forgot').click();
        await page.getByTestId('email-password-email').fill(email);
        await page.getByTestId('email-password-request-reset').click();
        await openMailLink(page, () => mailbox.findPasswordResetUrl(email));
        await page.getByTestId('native-auth-reset-password').fill(secondPassword, { timeout: 60_000 });
        await page.getByTestId('native-auth-reset-confirm').fill(secondPassword);
        await page.getByTestId('native-auth-reset-submit').click();
        await page.getByTestId('native-auth-reset-sign-in').click({ timeout: 60_000 });
        const password = page.getByTestId('email-password-password');
        const way = page.getByTestId(/^home-auth-email_password-login-/).filter({ visible: true }).first();
        await expect(password.or(way).first()).toBeVisible({ timeout: 60_000 });
        if (!await password.isVisible()) await way.click();
        await submitEmailSignIn(page, email, secondPassword);
        await expectSignedIn(page);
        expect(await readOwnAccountId(page)).toBe(accountId);
    });
});

async function createEmailAccount(homeUrl: string, email: string) {
    const password = newPassword();
    const post = (path: string, data: object) => fetchJson<unknown>(`${homeUrl}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    expect((await post(NATIVE_AUTH_EMAIL_VERIFY_REQUEST_PATH_V1, { v: 1, email })).status).toBe(200);
    await expect.poll(() => mailbox.findVerificationToken(email) !== undefined).toBe(true);
    const created = await post(NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, {
        v: 1, email,
        admission: { kind: 'native_email_verification', token: mailbox.findVerificationToken(email) },
        account: { mode: 'plain', ...await prepareNativeEmailPasswordSignInKey(password) },
    });
    expect(created.status).toBe(200);
    return { password, ...NativeEmailPasswordProvisionResponseV1Schema.parse(created.data) };
}

test('firstOpen.03.F7 shows only the one way a Home allows, and the person gets in with it', async ({ page, browser }) => {
    const { baseUrl } = await startEmailHome('one-way', {
        GITHUB_CLIENT_ID: 'gh_client',
        GITHUB_CLIENT_SECRET: 'gh_secret',
        GITHUB_REDIRECT_URL: `http://127.0.0.1:${homePort}/v1/oauth/github/callback`,
        AUTH_SIGNUP_PROVIDERS: 'github',
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '1',
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: 'github',
        HAPPIER_FEATURE_AUTH_OAUTH__KEYLESS_AUTO_PROVISION: '1',
        HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
    });
    const owner = await createEmailAccount(baseUrl, 'owner@example.test');
    const person = await createEmailAccount(baseUrl, 'member@example.test');
    const claimed = await claimTestHomeOwner({ server: home!, accountId: owner.accountId, dbProvider: 'sqlite', env: process.env });
    expect(claimed.result.status).toBe('claimed');
    const otherWay = (visitor: Page) => visitor
        .getByTestId(/^(welcome-(provider-primary|login-|way-(?!email)).*|restore-open-manual)$/).filter({ visible: true });

    const before = await browser.newContext();
    try {
        const visitor = await before.newPage();
        await openApp(visitor);
        await visitor.getByTestId('welcome-scan-existing-home').click({ timeout: 60_000 });
        await expect(otherWay(visitor).first()).toBeVisible({ timeout: 60_000 });
    } finally {
        await before.close();
    }

    const locked = await fetchJson<unknown>(`${baseUrl}/v1/home/policy/set`, {
        method: 'POST',
        headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedRevision: 0, authenticationPolicy: { v: 1, enabledMethodIds: ['email_password'] } }),
    });
    expect(locked.status, JSON.stringify(locked.data)).toBe(200);

    await openApp(page);
    await page.getByTestId('welcome-primary-start').click({ timeout: 60_000 });
    await expect(page.getByTestId('email-password-email')).toBeVisible();
    await openApp(page);
    await expect(page.getByTestId('welcome-primary-start')).toBeVisible({ timeout: 60_000 });
    await expect(otherWay(page)).toHaveCount(0);
    await openEmailSignIn(page);
    await expect(otherWay(page)).toHaveCount(0);
    await submitEmailSignIn(page, 'member@example.test', person.password);
    await expectSignedIn(page);
    expect(await readOwnAccountId(page)).toContain(person.accountId);
});
