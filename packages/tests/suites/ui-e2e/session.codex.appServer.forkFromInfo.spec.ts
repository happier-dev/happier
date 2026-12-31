import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { setSessionReplayEnabled } from '../../src/testkit/uiE2e/ensureSessionReplayForkEnabled';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { startCliAuthLoginForTerminalConnect, type StartedCliTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';
import {
    createAccountAndReachConnectMachineState,
    gotoCommittedWithRetries,
    gotoDomContentLoadedWithPathFallback,
    normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.describe('ui e2e: Codex app-server fork from session info', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('session-codex-app-server-fork-from-info-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;

    test.beforeAll(async () => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        await mkdir(cliHomeDir, { recursive: true });
        await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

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
                ...process.env,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-codex-app-server-fork-info`,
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

    test('forks a Codex app-server session from the session info surface with replay disabled', async ({ page }) => {
        test.setTimeout(540_000);
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        await page.setViewportSize({ width: 1440, height: 900 });
        await gotoCommittedWithRetries(page, uiBaseUrl, 180_000);

        await createAccountAndReachConnectMachineState({ page });

        const testDir = resolve(join(suiteDir, 't1-codex-app-server-fork-from-info'));
        await mkdir(testDir, { recursive: true });

        const fakeReply = 'FAKE_CODEX_INFO_FORK_OK';
        const requestLogPath = resolve(join(testDir, 'codex-requests.jsonl'));
        const fakeCodexAppServerPath = await writeFakeCodexAppServerScript({
            dir: testDir,
            requestLogPath,
            assistantReply: fakeReply,
        });

        const cliLogin: StartedCliTerminalConnect = await startCliAuthLoginForTerminalConnect({
            testDir,
            cliHomeDir,
            serverUrl: server.baseUrl,
            webappUrl: uiBaseUrl,
            env: {
                ...process.env,
                HOME: cliHomeDir,
                CI: '1',
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });

        await gotoDomContentLoadedWithPathFallback(page, cliLogin.connectUrl, '/terminal/connect', 180_000);
        await approveTerminalConnect({ page });
        await cliLogin.waitForSuccess();
        await cliLogin.stop().catch(() => {});

        daemon = await startTestDaemon({
            testDir,
            happyHomeDir: cliHomeDir,
            env: {
                ...process.env,
                HOME: cliHomeDir,
                CI: '1',
                HAPPIER_HOME_DIR: cliHomeDir,
                HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: uiBaseUrl,
                HAPPIER_DISABLE_CAFFEINATE: '1',
                HAPPIER_VARIANT: 'dev',
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
                HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: testDir,
                CODEX_HOME: resolve(join(cliHomeDir, '.codex')),
                HAPPIER_CODEX_BACKEND_MODE: 'appServer',
                HAPPIER_CODEX_PATH: fakeCodexAppServerPath,
                HAPPIER_CODEX_APP_SERVER_BIN: fakeCodexAppServerPath,
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '10000',
            },
        });

        await setSessionReplayEnabled({ page, uiBaseUrl, enabled: false });
        const parentSessionId = await spawnSessionFromDaemon({ daemon, directory: testDir, agent: 'codex' });
        const parentPath = `/session/${encodeURIComponent(parentSessionId)}`;
        await page.setViewportSize({ width: 390, height: 844 });
        await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}${parentPath}`, parentPath, 180_000);
        const composer = page.getByTestId('session-composer-input');
        await expect(composer).toBeVisible({ timeout: 120_000 });
        await composer.fill(`codex-app-server-info-parent ${run.runId}`);
        await page.getByTestId('session-composer-send').click();
        await expect(page.getByText(fakeReply)).toBeVisible({ timeout: 180_000 });

        const infoButton = page.getByTestId('session-header-info-button');
        await expect(infoButton).toBeVisible({ timeout: 60_000 });
        await infoButton.click();
        await page.waitForURL((url) => url.pathname === `${parentPath}/info`, { timeout: 60_000 });
        await expect(page.getByTestId('session-info-screen')).toHaveCount(1, { timeout: 60_000 });
        await expect(page.getByTestId('session-info-fork-session')).toHaveCount(1, { timeout: 60_000 });

        await page.getByTestId('session-info-fork-session').click();
        await expect(page.getByTestId('session-fork-strategy-replay')).toBeDisabled();
        await page.getByTestId('session-fork-strategy-native').click();

        await page.waitForURL(
            (url) => /^\/session\/[^/]+$/u.test(url.pathname) && url.pathname !== parentPath,
            { timeout: 120_000 },
        );
        const childSessionId = decodeURIComponent(new URL(page.url()).pathname.slice('/session/'.length));
        await expect(page.getByTestId(`transcript-fork-divider:${parentSessionId}:${childSessionId}`)).toBeVisible({
            timeout: 120_000,
        });
        expect(await readFakeCodexAppServerRequestLog(requestLogPath)).toEqual(expect.arrayContaining([
            expect.objectContaining({ method: 'thread/fork' }),
        ]));
    });
});
