import { test, expect } from '@playwright/test';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createPqEnrolledTestAccount, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';

const playwrightRegistryId = 'io.github.microsoft/playwright-mcp';
const playwrightVersion = '0.0.86';
const playwrightListing = {
    server: {
        name: playwrightRegistryId,
        title: 'Playwright',
        version: playwrightVersion,
        description: 'Browser automation',
        packages: [{ registryType: 'npm', identifier: '@playwright/mcp', version: playwrightVersion, transport: { type: 'stdio' } }],
    },
    _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
};

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.describe('ui e2e: MCP settings quick install and new-session picker', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('settings-mcp-quick-install-picker-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));
    const mcpStorageScope = `e2e-${run.runId}`;

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;
    let fixtureToken: string | undefined;

    test.beforeAll(async () => {
        test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
        await mkdir(suiteDir, { recursive: true });
        await mkdir(cliHomeDir, { recursive: true });

        const homePort = await reserveAvailablePort();
        const uiPort = await reserveAvailablePort();
        server = await startServerLight({
            testDir: suiteDir,
            dbProvider: 'pglite',
            port: homePort,
            extraEnv: {
                HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
                HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${homePort}`,
                HAPPIER_WEBAPP_URL: `http://127.0.0.1:${uiPort}`,
                AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            },
        });

        ui = await startUiWeb({
            testDir: suiteDir,
            port: uiPort,
            env: {
                ...process.env,
                EXPO_PUBLIC_DEBUG: '1',
                EXPO_PUBLIC_HAPPIER_SERVER_URL: server.baseUrl,
                EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: mcpStorageScope,
            },
        });

        uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    });

    test.afterEach(async () => {
        await daemon?.stop().catch(() => {});
        daemon = null;
        if (!server || !fixtureToken) return;
        const headers = { authorization: `Bearer ${fixtureToken}`, 'content-type': 'application/json' };
        const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, server.baseUrl), {
            method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
        });
        expect.soft(erased.status, 'Fixture erasure').toBe(200);
        const former = await fetch(new URL('/v1/account/profile', server.baseUrl), { headers });
        expect.soft(former.status, 'Former fixture Profile').toBe(401);
    });

    test.afterAll(async () => {
        test.setTimeout(120_000);
        await ui?.stop().catch(() => {});
        await server?.stop().catch(() => {});
    });

    test('quick installs a managed MCP server and previews it in the new-session MCP picker', async ({ page }) => {
        test.setTimeout(540_000);
        if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

        await page.setViewportSize({ width: 1440, height: 900 });
        const features = await fetch(new URL('/v1/features', server.baseUrl));
        expect(features.status).toBe(200);
        const identity = FeaturesResponseSchema.parse(await features.json()).capabilities.serverIdentity.serverIdentityId;
        if (!identity) throw new Error('Missing fixture Home identity');
        const fixture = await createTestAuth(server.baseUrl);
        fixtureToken = fixture.token;
        const { auth } = await createPqEnrolledTestAccount(server.baseUrl, identity, fixture);
        fixtureToken = auth.token;
        const terminal = await createTestTerminalAuth(server.baseUrl, auth, 'ml-dsa-65');
        const { machineId } = await seedCliAuthForTestAccount({
            cliHome: cliHomeDir, serverUrl: server.baseUrl, auth: terminal, mode: 'dataKey',
            expectedHomeServerIdentityId: identity,
        });
        await page.route(url => url.hostname === 'registry.modelcontextprotocol.io' && url.pathname.startsWith('/v0.1/servers'), route => {
            const path = decodeURIComponent(new URL(route.request().url()).pathname);
            const headers = { 'Access-Control-Allow-Origin': '*' };
            if (path === '/v0.1/servers') {
                return route.fulfill({ json: { servers: [playwrightListing], metadata: { count: 1 } }, headers });
            }
            if (path === `/v0.1/servers/${playwrightRegistryId}/versions/${playwrightVersion}`
                || path === `/v0.1/servers/${playwrightRegistryId}/versions/latest`) {
                return route.fulfill({ json: playwrightListing, headers });
            }
            return route.fulfill({ status: 404, headers });
        });
        await installAuthBootstrapStorageSnapshot(
            page,
            buildAuthBootstrapStorageSnapshot({
                serverUrl: server.baseUrl,
                auth,
                serverIdentityId: identity,
                mode: 'dataKey',
                storageScope: mcpStorageScope,
            }),
        );

        await gotoDomContentLoadedWithRetries(page, uiBaseUrl, 420_000);
        await waitForInitialAppUi({ page, timeoutMs: 420_000 });

        const connectDir = resolve(join(suiteDir, 't1-connect-daemon'));
        await mkdir(connectDir, { recursive: true });
        daemon = await startTestDaemon({
            testDir: connectDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true,
            env: {
                ...process.env, CI: '1', HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: server.baseUrl,
                HAPPIER_WEBAPP_URL: uiBaseUrl, HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev',
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
            },
        });

        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/settings/mcp`, 180_000);
        const visible = (id: string) => page.getByTestId(id).filter({ visible: true });
        await visible('mcp.home.browse').or(visible('settings.mcpServers.invitation.add')).first().click({ timeout: 180_000 });
        await visible(`mcp.add.row.${playwrightRegistryId}`).first().click({ timeout: 60_000 });
        const add = page.getByRole('button', { name: 'Add server', exact: true }).filter({ visible: true }).first();
        await add.click({ timeout: 60_000 });
        await expect(visible('mcp.add:added').first()).toBeVisible({ timeout: 60_000 });

        const draft = `${uiBaseUrl}/new?${new URLSearchParams({ machineId, directory: connectDir, agentType: 'claude' })}`;
        await gotoDomContentLoadedWithRetries(page, draft, 180_000);
        if ((await page.getByTestId('new-session-composer-input').count()) === 0) {
            await enableEnhancedSessionWizard({ page, baseUrl: uiBaseUrl, timeoutMs: 180_000 });
            await gotoDomContentLoadedWithRetries(page, draft, 180_000);
        }
        await expect(page.getByTestId('new-session-composer-input')).toHaveCount(1, { timeout: 180_000 });

        await visible('agent-input-action-menu-button').first().click();
        const menu = visible('agent-input-action-menu-overlay').first();
        await menu.getByText('Capabilities', { exact: true }).click();
        const row = page.getByTestId(/^session-capabilities:row:mcp_server:[^:]+$/)
            .filter({ hasText: /playwright/i, visible: true });
        await expect(row).toBeVisible({ timeout: 60_000 });
        const enable = row.getByTestId(/:turn-on$/);
        const remove = row.getByTestId(/:remove$/);
        await expect(enable.or(remove)).toBeVisible();
        const wasOff = await enable.isVisible();
        await (wasOff ? enable : remove).click();
        await expect(wasOff ? remove : enable).toBeVisible();
    });
});
