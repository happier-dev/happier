import { test, expect, type Page } from '@playwright/test';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { mkdir } from 'node:fs/promises';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createAccountAndReachMachineAddDraftState, gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.use(secretBearingBrowserCapturePolicy);

test.describe('ui e2e: web onboarding wizard', () => {
    // Ensure this suite always starts unauthenticated and never wipes auth mid-test via ad-hoc storage clears.
    test.use({ storageState: { cookies: [], origins: [] } });

    const suiteDir = run.testDir('setup-onboarding-wizard-web-suite');

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    const liveApp = process.env.HAPPIER_QA_FIRST_OPEN_UI_URL;
    const liveHome = liveApp ? new URL(liveApp).searchParams.get('server') : null;

    const uiWebEnv = {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: '',
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
        HAPPIER_E2E_UI_WEB_MODE: 'export',
    };

    test.beforeAll(async () => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
        if (liveApp) {
            if (!liveHome) throw new Error('Specify the disposable Home in the live App URL');
            uiBaseUrl = liveApp;
            return;
        }
        await mkdir(suiteDir, { recursive: true });

        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                NODE_ENV: process.env.NODE_ENV ?? 'test',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                AUTH_SIGNUP_PROVIDERS: 'github',
                HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
                HAPPIER_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED: '1',
                GITHUB_CLIENT_ID: 'gh_client',
                GITHUB_CLIENT_SECRET: 'gh_secret',
                GITHUB_REDIRECT_URL: 'http://127.0.0.1:1/v1/oauth/github/callback',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...uiWebEnv,
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
        test.setTimeout(120_000);
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    async function openRoot(page: Page, viewport: 'mobile' | 'desktop' = 'mobile') {
        if (!uiBaseUrl) throw new Error('missing ui base url');

        // Clear per-tab browser storage once (per test page) so first-launch wizard state is deterministic,
        // without risking auth/session data being wiped on later navigations inside the same test.
        await page.addInitScript(() => {
            try {
                const marker = '__happier_e2e_storage_cleared__=1';
                const name = typeof window.name === 'string' ? window.name : '';
                if (!name.includes(marker)) {
                    try { localStorage.clear(); } catch {}
                    try { sessionStorage.clear(); } catch {}
                    window.name = name ? `${name};${marker}` : marker;
                }
            } catch {
                // Best-effort only; continue even if storage is unavailable.
            }
        });

        if (viewport === 'mobile') {
            // Keep the viewport in the phone-sized range so Expo web renders a single primary navigation stack.
            await page.setViewportSize({ width: 390, height: 844 });
        } else {
            await page.setViewportSize({ width: 1100, height: 820 });
        }
        const entry = new URL(uiBaseUrl);
        entry.searchParams.set('happier_hmr', '0');
        await gotoCommittedWithRetries(page, entry.href, 240_000);
        try {
            const brandGetStarted = page.locator('[data-testid="brand-hero-get-started"]:visible').first();
            const wizard = page.getByTestId('onboarding-wizard');
            await expect(wizard.or(brandGetStarted)).toBeVisible({ timeout: 180_000 });
            if (await brandGetStarted.isVisible().catch(() => false)) {
                await expect(brandGetStarted).toBeEnabled({ timeout: 120_000 });
                await brandGetStarted.click();
            }
            await expect(wizard).toBeVisible({ timeout: 180_000 });
            const size = page.viewportSize();
            if (size) {
                // Desktop viewports: wizard renders as a centered card within a modal (backdrop handled by BaseModal).
                // Phone-sized viewports may vary (safe areas, scroll host, embedded chrome), so avoid brittle geometry asserts.
                const box = await wizard.boundingBox();
                expect(box, 'expected onboarding wizard to have a bounding box').toBeTruthy();
                if (box) {
                    if (size.width > 430) {
                        expect(box.width).toBeLessThan(size.width - 40);
                        expect(box.height).toBeLessThanOrEqual(size.height);
                        expect(box.x).toBeGreaterThan(10);
                    }
                }
            }
        } catch (error) {
            const debugPath = `${suiteDir}/debug-openRoot-failure.png`;
            await page.screenshot({ path: debugPath, fullPage: true }).catch(() => {});
            const testIds = await page.evaluate(() => {
                return Array.from(document.querySelectorAll('[data-testid]'))
                    .map((node) => node.getAttribute('data-testid'))
                    .filter((value): value is string => Boolean(value))
                    .slice(0, 40);
            }).catch(() => []);
            // eslint-disable-next-line no-console
            console.error('[ui-e2e] openRoot failure', { url: page.url(), debugPath, testIds });
            throw error;
        }
    }

    async function advanceWizardToAuthEntry(page: Page, mode: 'guided' | 'skip', viewport: 'mobile' | 'desktop' = 'mobile') {
        await openRoot(page, viewport);

        void mode;
        await expect(page.getByTestId('welcome-primary-start')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('welcome-scan-existing-home')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('welcome-self-hosting')).toBeVisible({ timeout: 120_000 });
    }

    async function openRootAndOpenMachineDraft(page: Page, viewport: 'mobile' | 'desktop' = 'mobile') {
        await openRoot(page, viewport);
        await createAccountAndReachMachineAddDraftState({ page });
        await expect(page.getByTestId('settings.machines.draft.form')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('settings.machines.draft.form.pane.command')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('settings.machines.draft.form.pane.watch')).toBeVisible({ timeout: 120_000 });
    }

    async function openRootAndGoToRelaySelect(page: Page, viewport: 'mobile' | 'desktop' = 'mobile') {
        await openRoot(page, viewport);

        const changeRelay = page.getByTestId('welcome-self-hosting');
        await expect(changeRelay).toBeVisible({ timeout: 120_000 });
        await expect(changeRelay).toBeEnabled({ timeout: 120_000 });
        await changeRelay.click();

        await expect(page.getByTestId('onboarding-wizard-relay:thisComputer')).toHaveCount(1, { timeout: 120_000 });
    }

    test('web onboarding supports auth entry relay changes and back navigation', async ({ page }) => {
        test.setTimeout(300_000);
        await advanceWizardToAuthEntry(page, 'guided', 'mobile');
        const changeRelay = page.getByTestId('welcome-self-hosting');
        await expect(changeRelay).toHaveCount(1, { timeout: 120_000 });
        await expect(changeRelay).toBeEnabled({ timeout: 120_000 });
        await changeRelay.click();
        await expect(page.getByTestId('onboarding-wizard-relay:thisComputer')).toHaveCount(1, { timeout: 120_000 });
        await expect(page.getByTestId('unauth-shell-back-chevron')).toHaveCount(1, { timeout: 120_000 });
        await expect(page.getByTestId('unauth-shell-back-chevron')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('unauth-shell-back-chevron').click();

        await expect(page.getByTestId('welcome-primary-start')).toHaveCount(1, { timeout: 120_000 });
        await expect(changeRelay).toHaveCount(1, { timeout: 120_000 });
    });

    test('firstOpen.F10.fromWeb | firstOpen.03.F10 uses the browser handoff to connect and open Home', async ({ page }) => {
        test.setTimeout(300_000);
        const home = liveHome ?? server?.baseUrl;
        if (!home) throw new Error('Missing Home for the browser handoff');
        await openRootAndGoToRelaySelect(page, 'mobile');
        await expect(page.getByTestId('onboarding-wizard-relay:thisComputer')).toHaveCount(1, { timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-relay:thisComputer').click();
        await expect(page.getByTestId('onboarding-wizard-primary')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-primary').click();

        await expect(page.getByTestId('onboarding-wizard-desktop-handoff')).toHaveCount(1, { timeout: 120_000 });
        await expect(page.getByTestId('onboarding-wizard-desktop-handoff-terminal')).toHaveCount(1, { timeout: 120_000 });
        await expect(page.getByTestId('onboarding-wizard-desktop-handoff-download-desktop')).toHaveCount(1, { timeout: 120_000 });

        await expect(page.getByTestId('onboarding-wizard-primary')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-primary').click();
        await expect(page.getByTestId('onboarding-wizard-relay-url-input')).toHaveCount(1, { timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-relay-url-input').fill(home);
        await expect(page.getByTestId('onboarding-wizard-primary')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-primary').click();
        const handoff = page.getByTestId('onboarding-wizard-background-service-handoff');
        await expect(handoff).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('onboarding-wizard-background-service-arrival')).toBeVisible();
        await expect(page.getByTestId('onboarding-wizard-background-service-handoff-download-desktop')).toBeVisible();

        const connect = page.getByTestId('onboarding-wizard-primary');
        await expect(connect).toBeEnabled();
        await connect.click();
        const signup = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === new URL(home).origin
                && (url.pathname === '/v1/auth' || url.pathname === '/v2/auth/account/create')
                && response.request().method() === 'POST' && response.ok();
        }, { timeout: 120_000 });
        void signup.catch(() => {});
        let token: string | undefined;
        const errors: unknown[] = [];
        try {
            await page.getByTestId('welcome-primary-start').click();
            ({ token } = await (await signup).json() as { token?: string });
            expect(Boolean(token), 'Home returned the new Account bearer').toBe(true);
            await expect(page.getByTestId('home-hub')).toBeVisible({ timeout: 120_000 });
            const addMachine = page.getByTestId('hub-setup.addMachine.action');
            await expect(addMachine).toBeVisible();
            await addMachine.click();
            await expect(page.getByTestId('hub-setup.add-machine-panel')).toBeVisible();
        } catch (error) {
            errors.push(error);
        } finally {
            if (liveHome && token) {
                try {
                    const headers = { authorization: `Bearer ${token}` };
                    const deletion = await page.request.post(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home).href, {
                        headers, data: { confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 },
                    });
                    const readback = await page.request.get(new URL('/v1/account/profile', home).href, { headers });
                    if (deletion.status() !== 200 || readback.status() !== 401) {
                        errors.push(new Error(`Fixture Account erasure returned ${deletion.status()}, bearer readback returned ${readback.status()}`));
                    }
                } catch {
                    errors.push(new Error('Could not verify fixture Account erasure'));
                }
            }
        }
        if (errors.length > 0) throw new AggregateError(errors, errors.map(error => String(error)).join('\n'));
    });

    test('web onboarding renders a centered modal card on desktop viewports', async ({ page }) => {
        test.setTimeout(300_000);
        await openRoot(page, 'desktop');
        const wizard = page.getByTestId('onboarding-wizard');
        const viewport = page.viewportSize();
        const box = await wizard.boundingBox();
        expect(viewport).toBeTruthy();
        expect(box, 'expected onboarding wizard to render as a centered card on desktop').toBeTruthy();
        if (viewport && box) {
            expect(box.width).toBeLessThan(viewport.width - 40);
            expect(box.x).toBeGreaterThan(10);
        }
    });

    test('web onboarding surfaces unreachable relay state and returns to relay selection to reconfigure', async ({ page }) => {
        test.setTimeout(300_000);
        await openRootAndGoToRelaySelect(page, 'mobile');

        await expect(page.getByTestId('onboarding-wizard-relay:customUrl')).toHaveCount(1, { timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-relay:customUrl').click();
        await expect(page.getByTestId('onboarding-wizard-primary')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-primary').click();

        const urlInput = page.getByTestId('onboarding-wizard-relay-url-input');
        await expect(urlInput).toBeVisible({ timeout: 120_000 });
        await urlInput.fill('http://127.0.0.1:59999');

        await expect(page.getByTestId('onboarding-wizard-primary')).toBeEnabled({ timeout: 120_000 });
        await page.getByTestId('onboarding-wizard-primary').click();

        await expect(page.getByTestId('welcome-server-unavailable')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('welcome-configure-server')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('welcome-retry-server')).toBeVisible({ timeout: 120_000 });
        await expect(page.getByTestId('onboarding-wizard-relay-hint-line')).toContainText('127.0.0.1:59999', { timeout: 120_000 });

        await page.getByTestId('welcome-configure-server').click();
        await expect(page.getByTestId('onboarding-wizard-relay:thisComputer')).toHaveCount(1, { timeout: 120_000 });
        await expect(page.getByTestId('onboarding-wizard-primary')).toBeDisabled({ timeout: 120_000 });
    });

    test('web onboarding login with secret key instead navigates within the wizard', async ({ page }) => {
        test.setTimeout(300_000);
        await advanceWizardToAuthEntry(page, 'guided', 'mobile');

        await page.getByTestId('welcome-scan-existing-home').click();

        const input = page.getByTestId('restore-manual-secret-input');
        const recoveryWay = page.getByTestId('restore-open-manual');
        await expect(input.or(recoveryWay).first()).toBeVisible({ timeout: 120_000 });
        if (await recoveryWay.isVisible()) await recoveryWay.click();
        await expect(input).toBeVisible({ timeout: 120_000 });
    });

    test('web machine SSH draft serializes split fields without exposing the password', async ({ page }) => {
        test.setTimeout(300_000);
        await openRootAndOpenMachineDraft(page, 'desktop');
        await page.getByTestId('settings.machines.draft.form.path:ssh').click();
        await page.getByTestId('settings.machines.draft.form.pane.ssh-sshUsernameInput').fill('very-long-admin-username');
        await page.getByTestId('settings.machines.draft.form.pane.ssh-sshHostInput').fill('very-long-relay-host-name.example.internal');
        await page.getByTestId('settings.machines.draft.form.pane.ssh-sshPortInput').fill('2200');
        await page.getByTestId('settings.machines.draft.form.pane.ssh-sshAuthMethod:password').click();
        await page.getByTestId('settings.machines.draft.form.pane.ssh-sshPasswordInput').fill('correct horse battery staple');

        const code = page.getByTestId('settings.machines.draft.form.pane.command.code');
        await expect(code).toBeVisible({ timeout: 120_000 });
        await expect(code).toContainText('--ssh-user very-long-admin-username');
        await expect(code).toContainText('--ssh-host very-long-relay-host-name.example.internal');
        await expect(code).toContainText('--ssh-port 2200');
        await expect(code).not.toContainText('correct horse battery staple');
    });

    test('web onboarding can open the canonical machine draft after authentication', async ({ page }) => {
        test.setTimeout(300_000);
        await openRootAndOpenMachineDraft(page);
    });

    test('web machine commands remain readable with exclusive OS choices', async ({ page }) => {
        test.setTimeout(300_000);
        await openRootAndOpenMachineDraft(page);
        const command = page.getByTestId('settings.machines.draft.form.pane.command');
        const radios = command.getByRole('radio');
        await expect(radios).toHaveCount(3);
        await expect(command.getByRole('radio', { checked: true })).toHaveCount(1);
        await command.getByRole('radio', { name: 'Windows', exact: true }).click();
        await expect(command.getByRole('radio', { name: 'Windows', exact: true })).toBeChecked();
        await expect(command.getByRole('radio', { checked: true })).toHaveCount(1);
        await expect(page.getByTestId('settings.machines.draft.form.pane.command.code')).toBeVisible();
    });
});
