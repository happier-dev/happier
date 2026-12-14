import { test, expect, type Page } from '@playwright/test';
import { mkdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function ensureSignedInAndConnected(params: Readonly<{
    page: Page;
    server: StartedServer;
    uiBaseUrl: string;
    suiteDir: string;
    cliHomeDir: string;
    flowDirName: string;
    browseRoot?: string;
}>): Promise<StartedDaemon> {
    const { page, server, uiBaseUrl, suiteDir, cliHomeDir, flowDirName } = params;

    await gotoDomContentLoadedWithRetries(page, uiBaseUrl, 420_000);
    await waitForInitialAppUi({ page, timeoutMs: 420_000 });

    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const testDir = resolve(join(suiteDir, flowDirName));
    await mkdir(testDir, { recursive: true });

    const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
        testDir,
        cliHomeDir,
        serverUrl: server.baseUrl,
        webappUrl: uiBaseUrl,
        env: {
            ...process.env,
            CI: '1',
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_VARIANT: 'dev',
        },
    });

    await gotoDomContentLoadedWithRetries(page, cliLogin.connectUrl, 90_000);
    await expect(page.getByTestId('terminal-connect-approve')).toHaveCount(1, { timeout: 60_000 });
    await page.getByTestId('terminal-connect-approve').click();
    await cliLogin.waitForSuccess();

    try {
        const okButton = page.getByRole('button', { name: 'OK' });
        await expect(okButton).toBeVisible({ timeout: 5_000 });
        await okButton.click();
        await expect(okButton).toBeHidden({ timeout: 30_000 });
    } catch {
        // success dialog is optional
    }

    const daemon = await startTestDaemon({
        testDir,
        happyHomeDir: cliHomeDir,
        env: {
            ...process.env,
            CI: '1',
            ...(params.browseRoot ? { HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: params.browseRoot } : {}),
            HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            HAPPIER_HOME_DIR: cliHomeDir,
            HAPPIER_SERVER_URL: server.baseUrl,
            HAPPIER_WEBAPP_URL: uiBaseUrl,
            HAPPIER_DISABLE_CAFFEINATE: '1',
            HAPPIER_VARIANT: 'dev',
        },
    });

    await page.goto(`${uiBaseUrl}/`, { waitUntil: 'domcontentloaded' });

    await expect
        .poll(
            async () => {
                const createCount = await page.getByTestId('session-getting-started-kind-create_session').count();
                const selectCount = await page.getByTestId('session-getting-started-kind-select_session').count();
                return createCount > 0 || selectCount > 0;
            },
            { timeout: 180_000 },
        )
        .toBe(true);

    return daemon;
}

async function selectDirectoryFromPathBrowser(
    page: Page,
    options?: Readonly<{
        allowRootFallback?: boolean;
    }>,
): Promise<string> {
    const inlinePathTextbox = page.getByRole('textbox', { name: 'Enter a path...' }).first();
    if (await inlinePathTextbox.count()) {
        const inlineCandidates = ['/Users/leeroy/Documents', '/Users/leeroy/Desktop', '/Users/leeroy'] as const;
        for (const candidate of inlineCandidates) {
            const button = page.getByRole('button', { name: new RegExp(candidate.replace(/\//g, '\\/')) }).first();
            if (await button.count()) {
                await button.click();
                await expect(inlinePathTextbox).toHaveValue(candidate, { timeout: 30_000 });
                return candidate;
            }
        }

        const firstSuggested = page.getByRole('button', { name: /\/Users\// }).first();
        await expect(firstSuggested).toHaveCount(1, { timeout: 30_000 });
        const firstSuggestedText = (await firstSuggested.textContent()) ?? '';
        const selectedPath = firstSuggestedText.match(/\/Users\/[^\s]+/)?.[0] ?? '/Users/leeroy';
        await firstSuggested.click();
        await expect(inlinePathTextbox).toHaveValue(selectedPath, { timeout: 30_000 });
        return selectedPath;
    }

    await expect(page.getByTestId('path-browser-modal')).toHaveCount(1, { timeout: 60_000 });
    let visiblePath: string | null = null;

    const findVisibleCandidate = async () => {
        const visiblePaths = await page.locator('[data-testid^="path-browser-row:"]:visible').evaluateAll((elements) =>
            elements
                .map((element) => element.getAttribute('data-testid')?.slice('path-browser-row:'.length) ?? '')
                .filter((path) => path.length > 0 && path !== '/'),
        );
        visiblePath = visiblePaths[0] ?? null;
        return visiblePath !== null;
    };

    const candidateAppearedFromInitialExpansion = await expect
        .poll(findVisibleCandidate, { timeout: 5_000 })
        .toBe(true)
        .then(() => true)
        .catch(() => false);

    if (candidateAppearedFromInitialExpansion) {
        await findVisibleCandidate();
    }

    if (!candidateAppearedFromInitialExpansion && !(await findVisibleCandidate())) {
        const rootToggle = page.getByTestId('path-browser-toggle:/').first();
        await rootToggle.scrollIntoViewIfNeeded();
        await rootToggle.click({ force: true });

        await expect
            .poll(findVisibleCandidate, { timeout: 60_000 })
            .toBe(true);
    }
    if (!visiblePath) {
        if (!options?.allowRootFallback) {
            throw new Error('expected a machine root child directory to become visible');
        }

        const rootRow = page.getByTestId('path-browser-row:/').first();
        await rootRow.scrollIntoViewIfNeeded();
        await rootRow.click({ force: true });

        const confirmButton = page.getByTestId('path-browser-confirm').first();
        await expect(confirmButton).toBeEnabled({ timeout: 30_000 });
        await confirmButton.scrollIntoViewIfNeeded();
        await confirmButton.click({ force: true });
        await expect(page.getByTestId('path-browser-modal')).toHaveCount(0, { timeout: 30_000 });
        return '/';
    }

    const visibleRow = page.getByTestId(`path-browser-row:${visiblePath}`).first();
    await visibleRow.scrollIntoViewIfNeeded();
    await visibleRow.evaluate((element: HTMLElement) => {
        element.click();
    });
    const confirmButton = page.getByTestId('path-browser-confirm').first();
    await confirmButton.scrollIntoViewIfNeeded();
    await confirmButton.evaluate((element: HTMLElement) => {
        element.click();
    });
    await expect(page.getByTestId('path-browser-modal')).toHaveCount(0, { timeout: 30_000 });
    return visiblePath;
}

async function openPathBrowserFromNewSession(page: Page): Promise<void> {
    const modernPathChip = page.getByTestId('agent-input-path-chip').first();
    const legacyTrigger = page.getByTestId('path-browser-trigger').first();
    await expect(modernPathChip.or(legacyTrigger).first()).toHaveCount(1, { timeout: 180_000 });
    if (await modernPathChip.count()) {
        await expect(modernPathChip).toBeVisible({ timeout: 60_000 });
        await modernPathChip.click();
        const activePopover = page.getByTestId('agent-input-content-popover');
        await expect(activePopover).toHaveCount(1, { timeout: 60_000 });
        const treeBrowserButton = activePopover.getByTestId('path-selection-list:open-tree-browser');
        await expect(treeBrowserButton).toBeVisible({ timeout: 60_000 });
        await treeBrowserButton.click();
        return;
    }

    await expect(legacyTrigger).toBeVisible({ timeout: 60_000 });
    await legacyTrigger.click();
}

async function ensureNewSessionBackendIsReady(page: Page): Promise<void> {
    const codexOption = page.getByTestId('agent-input-chip-picker.option:codex').first();
    const inlineCodexOption = page.getByTestId('new-session-agent:codex').first();
    const closeButton = page.getByTestId('agent-input-chip-picker.close').first();
    const backendPicker = page.getByTestId('agent-input-chip-picker');

    if (await codexOption.count()) {
        await codexOption.scrollIntoViewIfNeeded().catch(() => {});
        await codexOption.click({ force: true });
    } else if (await inlineCodexOption.count()) {
        await inlineCodexOption.scrollIntoViewIfNeeded().catch(() => {});
        await inlineCodexOption.click({ force: true });
    }

    if (await closeButton.count()) {
        await closeButton.click({ force: true }).catch(() => {});
    }

    await expect(backendPicker).toHaveCount(0, { timeout: 30_000 }).catch(() => {});
    await expect(closeButton).toHaveCount(0, { timeout: 30_000 }).catch(() => {});
}

test.describe('ui e2e: directory path browser reuse', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('path-browser-directory-inputs-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;

    // Keep the web bootstrap timeout generous so slower machines do not fail the lane before the app is ready.
    test.beforeAll(async () => {
        test.setTimeout(900_000);
        await mkdir(cliHomeDir, { recursive: true });

        const uiWebEnv = {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
        HAPPIER_E2E_UI_WEB_EXPORT_NAMESPACE: `path-browser-directory-inputs-${run.runId}`,
        HAPPIER_E2E_EXPO_CLEAR: '1',
        HAPPIER_E2E_UI_WEB_EXPORT_TIMEOUT_MS: '900000',
        HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.HAPPIER_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
        // This suite exercises the shared path-browser contract; the Metro dev server adds
        // unnecessary startup cost and flake here, while the exported web bundle still proves
            // the same user-facing behavior.
            HAPPIER_E2E_UI_WEB_MODE: 'export',
            HAPPIER_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
        };
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));

        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_BUILD_FEATURES_DENY: 'sharing.contentKeys',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...uiWebEnv,
                EXPO_PUBLIC_HAPPIER_MACHINE_ONLINE_GRACE_MS: '300000',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterAll(async () => {
        test.setTimeout(120_000);
        await daemon?.stop().catch(() => {});
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    test('uses the shared path browser from the new-session directory input', async ({ page }) => {
        test.setTimeout(180_000);
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        await page.setViewportSize({ width: 1440, height: 900 });
        daemon = await ensureSignedInAndConnected({
            page,
            server,
            uiBaseUrl,
            suiteDir,
            cliHomeDir,
            flowDirName: 'connect-daemon-new-session',
        });

        await enableEnhancedSessionWizard({ page, baseUrl: uiBaseUrl });

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new`);
        await ensureNewSessionBackendIsReady(page);
        await openPathBrowserFromNewSession(page);
        const selectedPath = await selectDirectoryFromPathBrowser(page);
        // Phase 11 SelectionList migration: the legacy `path-selector-input` testID
        // was deleted with `PathSelector.tsx`; the migrated `PathSelectionList`
        // surface mounts its input under `path-selection-list:header:input`.
        const pathSelectionInput = page.getByTestId('path-selection-list:header:input');
        if (await pathSelectionInput.count()) {
            await expect(pathSelectionInput).toHaveValue(selectedPath, { timeout: 30_000 });
        } else {
            await expect(page.getByTestId('agent-input-path-chip')).toContainText(selectedPath, { timeout: 30_000 });
        }
    });

    test('uses the shared path browser from the MCP detected-directory settings input', async ({ page }) => {
        test.setTimeout(180_000);
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        await daemon?.stop().catch(() => {});
        daemon = null;

        let browseRoot: string | undefined;
        if (process.platform !== 'win32') {
            const fixture = join(suiteDir, 'literal-path-fixture');
            await mkdir(join(fixture, 'folder', 'ordinary-child'), { recursive: true });
            await mkdir(join(fixture, 'folder ', 'literal-child'), { recursive: true });
            browseRoot = await realpath(fixture);
        }

        await page.setViewportSize({ width: 1440, height: 900 });
        daemon = await ensureSignedInAndConnected({
            page,
            server,
            uiBaseUrl,
            suiteDir,
            cliHomeDir,
            flowDirName: 'connect-daemon-mcp-settings',
            browseRoot,
        });

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/mcp`);
        await expect(page.getByTestId('settings.mcpServers.segment:detected')).toHaveCount(1, { timeout: 180_000 });
        await page.getByTestId('settings.mcpServers.segment:detected').click();
        const directoryInput = page.getByTestId('settings.mcpServers.detect.directoryInput');
        await expect(directoryInput).toHaveCount(1, { timeout: 60_000 });
        const settingsPathBrowserTrigger = page.getByTestId('path-browser-trigger').first();
        await expect(settingsPathBrowserTrigger).toHaveCount(1, { timeout: 60_000 });

        if (!browseRoot) {
            await settingsPathBrowserTrigger.click();
            const selectedPath = await selectDirectoryFromPathBrowser(page, { allowRootFallback: true });
            await expect(directoryInput).toHaveValue(selectedPath, { timeout: 30_000 });
            return;
        }

        const literalPath = join(browseRoot, 'folder ');
        await directoryInput.fill(browseRoot);
        await settingsPathBrowserTrigger.click();

        const browser = page.getByTestId('path-browser-modal');
        await expect(browser.getByTestId(`path-browser-row:${join(browseRoot, 'folder')}`)).toBeVisible();
        await browser.getByTestId(`path-browser-toggle:${literalPath}`).click();
        await expect(browser.getByTestId(`path-browser-row:${join(literalPath, 'literal-child')}`)).toBeVisible();
        await browser.getByTestId(`path-browser-row:${literalPath}`).click();

        const confirm = browser.getByTestId('path-browser-confirm');
        await expect(confirm).toBeEnabled();
        await confirm.click();
        await expect(browser).toBeHidden();
        await expect.poll(() => directoryInput.inputValue()).toBe(literalPath);
    });
});
