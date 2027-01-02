import { expect, test } from '@playwright/test';

import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const run = createRunDirs({ runLabel: 'workflow-library-desktop-navigation' });
let home: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let baseUrl: string;

test.use({ ...secretBearingBrowserCapturePolicy, viewport: { width: 1440, height: 900 } });

test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    const testDir = run.testDir('home-and-app');
    home = await startServerLight({
        testDir,
        dbProvider: 'sqlite',
        extraEnv: { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' },
    });
    ui = await startUiWeb({
        testDir,
        env: {
            ...process.env,
            EXPO_PUBLIC_HAPPY_SERVER_URL: home.baseUrl,
            EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: run.runId,
        },
    });
    baseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
});

test.afterAll(async () => {
    try {
        await ui?.stop();
    } finally {
        await home?.stop();
    }
});

test('opens the signed Workflow library from the default sidebar and the selected desktop rail', async ({ page }) => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await gotoDomContentLoadedWithRetries(page, baseUrl);
    await ensureAccountReadyForConnect({ page });

    await page.getByTestId('app-sidebar-nav:workflows').click();
    await expect(page.getByTestId('workflows-column:group:library')).toBeVisible();

    await gotoDomContentLoadedWithRetries(page, `${baseUrl}/settings/appearance`);
    await page.getByTestId('settings-appearance-navigationPresentation:rail').click();
    await expect(page.getByTestId('app-rail')).toBeVisible();
    await gotoDomContentLoadedWithRetries(page, baseUrl);
    await page.getByTestId('app-rail:workflows').click();
    await expect(page.getByTestId('workflows-home:view')).toBeVisible();
});
