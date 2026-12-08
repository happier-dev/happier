import { expect, test } from '@playwright/test';

import { createTestAuthMtls } from '../../src/testkit/auth';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { startForwardedHeaderProxy } from '../../src/testkit/uiE2e/forwardedHeaderProxy';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { createPlainSession } from '../../src/testkit/uiE2e/sessionFoldersDrag';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

const run = createRunDirs({ runLabel: 'ui-e2e-session-header-rename' });
const initialTitle = 'Investigate the header';
const identity = {
    email: 'session-header-rename@example.com',
    issuer: 'happier-ui-e2e-session-header-rename',
    fingerprint: 'session-header-rename',
};
let server: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let proxy: Awaited<ReturnType<typeof startForwardedHeaderProxy>> | undefined;
let sessionId: string;

test.beforeAll(async () => {
    const env = {
        ...process.env,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-header-rename-${run.runId}`,
        HAPPIER_E2E_UI_WEB_MODE: 'metro',
        HAPPIER_E2E_UI_WEB_NO_DEV: '0',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(env));
    const testDir = run.testDir('header-rename');
    server = await startServerLight({
        testDir,
        dbProvider: 'sqlite',
        extraEnv: {
            HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '0',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
            HAPPIER_FEATURE_AUTH_MTLS__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_MTLS__MODE: 'forwarded',
            HAPPIER_FEATURE_AUTH_MTLS__TRUST_FORWARDED_HEADERS: '1',
            HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION: '1',
            HAPPIER_FEATURE_AUTH_MTLS__IDENTITY_SOURCE: 'san_email',
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_EMAIL_DOMAINS: 'example.com',
            HAPPIER_FEATURE_AUTH_MTLS__ALLOWED_ISSUERS: identity.issuer,
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_EMAIL_HEADER: 'x-happier-client-cert-email',
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_ISSUER_HEADER: 'x-happier-client-cert-issuer',
            HAPPIER_FEATURE_AUTH_MTLS__FORWARDED_FINGERPRINT_HEADER: 'x-happier-client-cert-sha256',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_PROVIDER_ID: 'mtls',
        },
    });
    proxy = await startForwardedHeaderProxy({
        targetBaseUrl: server.baseUrl,
        identityHeaders: {
            'x-happier-client-cert-email': identity.email,
            'x-happier-client-cert-issuer': identity.issuer,
            'x-happier-client-cert-sha256': identity.fingerprint,
        },
    });
    const { token } = await createTestAuthMtls(server.baseUrl, identity);
    const machineId = 'session-header-rename-machine';
    await registerMachineIdentity({ baseUrl: server.baseUrl, token, machineId, metadata: machineId });
    sessionId = await createPlainSession({
        baseUrl: server.baseUrl,
        token,
        title: initialTitle,
        rootPath: '/tmp/header-rename',
        machineId,
        tagPrefix: 'header-rename',
    });
    ui = await startUiWeb({ testDir, env: { ...env, EXPO_PUBLIC_HAPPY_SERVER_URL: proxy.baseUrl } });
});

test.afterAll(async () => {
    test.setTimeout(120_000);
    try {
        await ui?.stop();
    } finally {
        try {
            await proxy?.stop();
        } finally {
            await server?.stop();
        }
    }
});

test('renames the open session from its title and updates the session list', async ({ page }) => {
    test.setTimeout(180_000);
    if (!ui) throw new Error('Missing owned UI fixture');
    const uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    const diagnostics = collectBrowserDiagnostics({ page });
    try {
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`);
        await waitForInitialAppUi({ page, browserDiagnostics: diagnostics });
        const nextTitle = 'Confirm the rename';
        const row = page.getByTestId(`session-list-item-${sessionId}`);
        await expect(row).toContainText(initialTitle, { timeout: 60_000 });
        await row.click();

        const title = page.getByTestId('session-header-rename-title');
        const input = page.getByTestId('web-prompt-input');
        await expect(title).toHaveText(initialTitle);
        await title.click();
        await expect(input).toHaveValue(initialTitle);
        await input.fill('Discard this title');
        await page.getByTestId('web-prompt-cancel').click();
        await expect(title).toHaveText(initialTitle);

        await title.focus();
        await title.press('Enter');
        await expect(input).toHaveValue(initialTitle);
        await input.fill(nextTitle);
        const save = page.getByTestId('web-prompt-confirm');
        await expect(save).toBeEnabled();
        await save.click();
        await expect(title).toHaveText(nextTitle);

        await page.getByTestId('session-header-back').click();
        await expect(row).toContainText(nextTitle);
    } catch (error) {
        throw appendBrowserDiagnostics(error, diagnostics());
    }
});
