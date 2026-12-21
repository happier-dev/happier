import { expect, test } from '@playwright/test';
import { mkdir, rm } from 'node:fs/promises';

import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions';
import { CommandPaletteListOutputSchema } from '@happier-dev/protocol/actions/commandPaletteActionSpecs';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { ensureQaUiUrlHasHmrDisabled, resolveQaUiUrl, withQaUiBase } from '../../../../scripts/qa/resolveQaUiUrl.mjs';
import { createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const appUrl = process.env.HAPPIER_QA_FIRST_OPEN_UI_URL;
const stackRuntimePath = process.env.HAPPIER_QA_STACK_RUNTIME_JSON_PATH;

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
});

test('firstOpen.07 Palette reaches a recovered Home without visiting Machines', async ({ page, request }, testInfo) => {
    test.skip(!appUrl && !stackRuntimePath, 'Requires the routed App and its fixture Home');
    if (!appUrl && !stackRuntimePath) return;
    test.setTimeout(300_000);
    const app = ensureQaUiUrlHasHmrDisabled(appUrl || resolveQaUiUrl());
    const appTarget = new URL(app);
    const home = appTarget.searchParams.get('server');
    if (!home) throw new Error('The Palette journey requires the routed App and its Home');
    const homeOrigin = new URL(home).origin;
    appTarget.search = '';
    appTarget.hash = '';
    const webappUrl = appTarget.href;
    const cliHomeDir = testInfo.outputPath('cli-home');
    const testDir = testInfo.outputPath('palette');
    await mkdir(testDir, { recursive: true });

    const { HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: _inheritedScope, ...workerEnv } = process.env;
    const env = {
        ...workerEnv,
        HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
    };
    const cli = (label: string, args: string[], stdin?: string) => runCliJson({
        testDir, cliHomeDir, serverUrl: home, webappUrl, env, label, args, stdin,
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    });

    const signup = await createTestAuth(home, { allowPlain: true });
    const recoveryKey = formatRecoveryKey(signup.accountSigningSeed);
    let accountToken = signup.token;
    let accountId: string | undefined;
    let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;
    const failures: unknown[] = [];
    const profileUrl = new URL('/v1/account/profile', home).href;
    try {
        accountToken = (await createTestAccountRecoveryAuth(home, signup)).token;
        const profile = await request.get(profileUrl, { headers: { authorization: `Bearer ${accountToken}` } });
        expect(profile.status()).toBe(200);
        accountId = AccountProfileSchema.parse(await profile.json()).id;
        const login = await cli('recover-saved-home', [
            'auth', 'login', '--server-url', home, '--webapp-url', webappUrl, '--persist', '--secrets-json-stdin', '--json',
        ], JSON.stringify({ v: 1, secrets: { recoveryKey } }));
        expect(login.ok).toBe(true);
        const enrolled = login.data as { accountId?: unknown; machineId?: unknown; serverId?: unknown } | undefined;
        if (enrolled?.accountId !== accountId || typeof enrolled.machineId !== 'string' || typeof enrolled.serverId !== 'string') {
            throw new Error('The CLI did not enroll a Machine under the exact fixture Account and saved Home');
        }
        const { machineId, serverId } = enrolled;
        daemon = await startTestDaemon({
            testDir, happyHomeDir: cliHomeDir, requireMachineControlReady: true,
            env: { ...env, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: webappUrl },
        });

        const room = JSON.stringify(`${machineId}:${RPC_METHODS.UI_ACTION_EXECUTE}`);
        let acknowledged = false;
        let dispatches = 0;
        page.on('websocket', socket => {
            if (new URL(socket.url()).host !== new URL(home).host) return;
            socket.on('framereceived', ({ payload }) => {
                if (typeof payload !== 'string' || !payload.includes(room)) return;
                if (payload.includes(JSON.stringify(SOCKET_RPC_EVENTS.REGISTERED))
                    || payload.includes(JSON.stringify(SOCKET_RPC_EVENTS.REGISTERED_BATCH))) acknowledged = true;
                if (payload.includes(JSON.stringify(SOCKET_RPC_EVENTS.REQUEST))) dispatches += 1;
            });
        });

        const roster = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === homeOrigin && url.pathname === '/v1/machines' && response.ok();
        }, { timeout: 60_000 });
        void roster.catch(() => {});
        await gotoCommittedWithRetries(page, withQaUiBase(app, '/restore/manual'));
        const input = page.getByTestId('restore-manual-secret-input');
        await expect(input).toBeVisible({ timeout: 60_000 });
        try {
            await input.fill(recoveryKey);
            await page.getByTestId('restore-manual-submit').click();
        } catch {
            throw new Error('The mounted recovery action failed');
        }
        await expect(page.getByTestId('home-hub')).toBeVisible({ timeout: 60_000 });
        await roster;
        await expect.poll(() => acknowledged, { timeout: 60_000, message: 'exact Account room acknowledgement' }).toBe(true);

        const [listPalette] = ACTION_ID_FAMILIES_V1.command_palette;
        const result = await cli('mounted-palette-list', [
            '--server', serverId, 'actions', 'invoke', listPalette, '--machine-id', machineId, '--input-json', '{}', '--json',
        ]);
        expect(result.ok).toBe(true);
        expect(CommandPaletteListOutputSchema.parse(result.data).commands.length).toBeGreaterThan(0);
        expect(dispatches).toBe(1);
    } catch (error) {
        failures.push(error);
    } finally {
        const cleanup = await Promise.allSettled([daemon?.stop(), page.close()]);
        for (const result of cleanup) {
            if (result.status === 'rejected') failures.push(result.reason);
        }
        try {
            const headers = { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json' };
            const deleted = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            const readback = await fetch(profileUrl, { headers });
            if (deleted.status !== 200 || readback.status !== 401) {
                throw new Error(`Disposable Account ${accountId ?? '(identity unavailable)'} erasure ${deleted.status}, former Profile ${readback.status}`);
            }
        } catch (error) {
            failures.push(error);
        }
        await rm(cliHomeDir, { recursive: true, force: true }).catch(error => failures.push(error));
    }
    if (failures.length > 0) {
        throw new AggregateError(failures, failures.map(error => error instanceof Error ? error.message : String(error)).join('\n'));
    }
});
