import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createAccountAndReachConnectMachineState, gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function createAccountIfNeeded(page: Page): Promise<void> {
    const createAccount = page.getByTestId('welcome-create-account');
    if (await createAccount.count()) {
        await createAccountAndReachConnectMachineState({ page });
        return;
    }

    const createAccountByRole = page.getByRole('button', { name: 'Create account' });
    if (await createAccountByRole.count()) {
        await createAccountAndReachConnectMachineState({ page });
    }
}

async function confirmPrompt(page: Page, value: string): Promise<void> {
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveCount(1, { timeout: 60_000 });
    await dialog.getByTestId('web-prompt-input').fill(value);
    await dialog.getByTestId('web-prompt-confirm').click();
}

async function clickRowByTestId(page: Page, testID: string): Promise<void> {
    const row = page.getByTestId(testID);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await row.scrollIntoViewIfNeeded();
    await row.click();
}

async function gotoNotifications(page: Page, uiBaseUrl: string): Promise<void> {
    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/notifications?happier_hmr=0`, 180_000);
    await expect(page.getByTestId('settings-notifications-screen')).toHaveCount(1, { timeout: 60_000 });
}

async function expectRowSelected(page: Page, testID: string, selected: boolean): Promise<void> {
    const row = page.getByTestId(testID);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await expect(row).toHaveAttribute('aria-selected', selected ? 'true' : 'false', { timeout: 60_000 });
}

async function expectRowSwitchChecked(page: Page, testID: string, checked: boolean): Promise<void> {
    const row = page.getByTestId(testID);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    const switchControl = row.locator('[role="switch"], input[type="checkbox"]').first();
    await expect(switchControl).toHaveCount(1, { timeout: 60_000 });
    if (checked) {
        await expect(switchControl).toBeChecked({ timeout: 60_000 });
        return;
    }
    await expect(switchControl).not.toBeChecked({ timeout: 60_000 });
}

async function clickRowSwitchByTestId(page: Page, testID: string): Promise<void> {
    const row = page.getByTestId(testID);
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    await row.scrollIntoViewIfNeeded();
    const switchControl = row.locator('[role="switch"], input[type="checkbox"]').first();
    await expect(switchControl).toHaveCount(1, { timeout: 60_000 });
    await switchControl.click({ force: true });
}

test.describe('ui e2e: settings notifications', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('settings-notifications-suite');

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;

    test.beforeAll(async () => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        await mkdir(suiteDir, { recursive: true });

        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...process.env,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-settings-notifications-${run.runId}`,
                HAPPIER_E2E_UI_WEB_MODE: process.env.HAPPIER_E2E_UI_WEB_MODE ?? 'export',
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
        test.setTimeout(60_000);
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    test('keeps shared prompt text and actions usable at the largest supported text size', async ({ page }) => {
        test.setTimeout(900_000);
        if (!uiBaseUrl) throw new Error('missing ui base url');

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript(() => {
            window.localStorage.setItem('mmkv.default\\local-settings', JSON.stringify({ uiFontScale: 2.5 }));
        });
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
        await waitForInitialAppUi({ page, timeoutMs: 180_000 });
        await createAccountIfNeeded(page);
        await gotoNotifications(page, uiBaseUrl);
        await clickRowByTestId(page, 'settings-notifications-add-webhook');
        const input = page.getByTestId('web-prompt-input');
        await input.fill('lorem ipsum dolor sit amet');
        await expect.poll(() => input.evaluate((element) => {
            const style = getComputedStyle(element);
            const fontSize = Number.parseFloat(style.fontSize);
            const availableHeight = element.clientHeight
                - Number.parseFloat(style.paddingTop)
                - Number.parseFloat(style.paddingBottom);
            const context = document.createElement('canvas').getContext('2d');
            if (!context) throw new Error('missing font measurement context');
            context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const metrics = context.measureText('lorem ipsum dolor sit amet');
            return {
                scaled: fontSize > 30,
                fits: availableHeight >= metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
                fontSize,
                availableHeight,
                fontHeight: metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
            };
        })).toMatchObject({ scaled: true, fits: true });
        await page.screenshot({ path: test.info().outputPath('shared-prompt-large-text-wide.png') });
        await page.setViewportSize({ width: 390, height: 844 });
        await input.scrollIntoViewIfNeeded();
        await expect(page.getByTestId('web-prompt-confirm')).toBeInViewport();
        await page.screenshot({ path: test.info().outputPath('shared-prompt-large-text-phone.png') });
        await confirmPrompt(page, 'https://hooks.example.test/notify');
        await expect(page.locator('[data-testid^="settings-notifications-webhook-"]')).toHaveCount(1);
    });

    test('renders the notifications settings route and adds a webhook channel', async ({ page }) => {
        test.setTimeout(900_000);
        if (!uiBaseUrl) throw new Error('missing ui base url');

        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
        await waitForInitialAppUi({ page, timeoutMs: 180_000 });
        await createAccountIfNeeded(page);

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings?happier_hmr=0`, 180_000);
        await expect(page.getByTestId('settings-desktop-entry')).toHaveCount(0);

        await gotoNotifications(page, uiBaseUrl);
        await expect(page.getByTestId('settings-notifications-activity-surfaces-enabled')).toHaveCount(0);
        await expect(page.getByTestId('settings-notifications-live-activities-enabled')).toHaveCount(0);
        await expect(page.getByTestId('settings-notifications-home-screen-widgets-enabled')).toHaveCount(0);
        await expect(page.getByTestId('settings-notifications-badges-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-local-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-push-enabled')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('settings-notifications-add-webhook')).toHaveCount(1, { timeout: 60_000 });
        await expectRowSelected(page, 'settings-notifications-sounds-account-happier', true);
        await expectRowSelected(page, 'settings-notifications-sounds-account-system', false);
        await expectRowSelected(page, 'settings-notifications-sounds-account-silent', false);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-account-off', true);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-account-nightly', false);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-device-account', true);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-device-disabled', false);
        await expectRowSwitchChecked(page, 'settings-notifications-sounds-device-enabled', true);
        await expectRowSwitchChecked(page, 'settings-notifications-local-enabled', true);
        await expectRowSwitchChecked(page, 'settings-notifications-push-enabled', true);

        await clickRowByTestId(page, 'settings-notifications-sounds-account-silent');
        await expectRowSelected(page, 'settings-notifications-sounds-account-happier', false);
        await expectRowSelected(page, 'settings-notifications-sounds-account-silent', true);

        await clickRowByTestId(page, 'settings-notifications-sounds-account-system');
        await expectRowSelected(page, 'settings-notifications-sounds-account-silent', false);
        await expectRowSelected(page, 'settings-notifications-sounds-account-system', true);

        await clickRowSwitchByTestId(page, 'settings-notifications-sounds-device-enabled');
        await expectRowSwitchChecked(page, 'settings-notifications-sounds-device-enabled', false);

        await clickRowByTestId(page, 'settings-notifications-quiet-hours-account-nightly');
        await expectRowSelected(page, 'settings-notifications-quiet-hours-account-off', false);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-account-nightly', true);

        await clickRowByTestId(page, 'settings-notifications-quiet-hours-device-disabled');
        await expectRowSelected(page, 'settings-notifications-quiet-hours-device-account', false);
        await expectRowSelected(page, 'settings-notifications-quiet-hours-device-disabled', true);

        await clickRowSwitchByTestId(page, 'settings-notifications-local-enabled');
        await expectRowSwitchChecked(page, 'settings-notifications-local-enabled', false);

        await clickRowSwitchByTestId(page, 'settings-notifications-push-enabled');
        await expectRowSwitchChecked(page, 'settings-notifications-push-enabled', false);

        const webhookRows = page.locator('[data-testid^="settings-notifications-webhook-"]');
        await expect(webhookRows).toHaveCount(0, { timeout: 60_000 });

        await clickRowByTestId(page, 'settings-notifications-add-webhook');
        await confirmPrompt(page, 'https://hooks.example.test/notify');

        await expect(webhookRows).toHaveCount(1, { timeout: 60_000 });
    });
});
