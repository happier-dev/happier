// Provider release QA runs test:ui:e2e for this file with the named disposable Stack's App and Home URLs in HAPPIER_E2E_PROVIDER_CATALOG_APP_URL and HAPPIER_E2E_PROVIDER_CATALOG_HOME_URL.
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelsResponseV1Schema } from '@happier-dev/protocol/rpc/providers';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../src/testkit/auth';
import { repoRootDir } from '../../src/testkit/paths';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';

const homeUrl = process.env.HAPPIER_E2E_PROVIDER_CATALOG_HOME_URL;
const appUrl = process.env.HAPPIER_E2E_PROVIDER_CATALOG_APP_URL;

test.use({ trace: 'off' });

test('a saved Provider source remains addressable after its plugin is disabled (journey 401)', async ({ page }, testInfo) => {
    test.skip(!homeUrl && !appUrl, 'Set HAPPIER_E2E_PROVIDER_CATALOG_HOME_URL and HAPPIER_E2E_PROVIDER_CATALOG_APP_URL for an admitted QA pair.');
    if (!homeUrl || !appUrl) throw new Error('Both the Home and App URLs are required.');
    test.setTimeout(300_000);

    const features = await fetch(new URL('/v1/features', homeUrl), { redirect: 'error' });
    expect(features.ok).toBe(true);
    const descriptor = HomeConnectionDescriptorV1Schema.parse((await features.json()).homeConnectionDescriptor);
    const cliHomeDir = testInfo.outputPath('cli-home');
    await mkdir(cliHomeDir, { recursive: true });
    const repoRoot = repoRootDir();
    const cli = (label: string, args: string[], stdin?: string, acceptedExitCodes?: readonly number[]) => runCliJson({
        label, testDir: testInfo.outputDir, cliHomeDir, serverUrl: descriptor.canonicalServerUrl,
        webappUrl: appUrl, env: { NODE_ENV: 'test', PATH: process.env.PATH, HAPPIER_NO_BROWSER_OPEN: '1' }, stdin, acceptedExitCodes,
        cliLaunchSpec: {
            command: process.execPath, cwd: repoRoot,
            args: ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', './apps/cli/src/index.ts'],
            env: { TSX_TSCONFIG_PATH: join(repoRoot, 'apps/cli/tsconfig.runtime.json') },
        },
        args: ['--server-url', descriptor.canonicalServerUrl, '--local-server-url', homeUrl, ...args, '--json'],
    });
    const invoke = (actionId: string, input: object, label = actionId, acceptedExitCodes?: readonly number[]) => cli(label,
        ['actions', 'invoke', actionId, '--input-json', JSON.stringify(input), '--yes'], undefined, acceptedExitCodes);
    const pluginId = 'happier.provider.ollama';
    const connectionId = `pc_qa_source_${randomUUID().replaceAll('-', '')}`;
    const displayName = 'QA retained Ollama catalog';
    const providersUrl = new URL('/settings/providers?happier_hmr=0', appUrl);
    const cause = 'provider_contribution_unavailable';
    const unavailableText = /source unavailable|plugin unavailable|source is no longer available/i;
    const account = await createTestAuth(homeUrl);
    let signer: Pick<typeof account, 'token'> = account;

    try {
        await createPqEnrolledTestAccount(homeUrl, descriptor.homeServerIdentityId, account);
        const browserAuth = await createTestAccountRecoveryAuth(homeUrl, account, 'ml-dsa-65');
        signer = browserAuth;
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            serverIdentityId: descriptor.homeServerIdentityId, serverUrl: homeUrl, storageScope: '', mode: 'dataKey', auth: browserAuth,
        }));
        const login = await cli('sign-in', ['auth', 'recovery-key', 'login', '--secrets-json-stdin'], JSON.stringify({
            v: 1, secrets: { recoveryKey: formatRecoveryKey(account.accountSigningSeed) },
        }));
        expect(login.ok).toBe(true);
        const added = await invoke('providers.connections.create_contribution', { action: 'createContribution', connectionId,
            contributionKey: `${pluginId}/ollama`, displayName, savedSecretId: null, enable: false });
        expect(added).toMatchObject({ ok: true, data: { status: 'success' } });

        async function describe(label: string) {
            const result = await invoke('providers.connections.describe', { connectionId }, label);
            expect(result.ok).toBe(true);
            const response = DaemonProviderConnectionsDescribeResponseV1Schema.parse(result.data);
            if (response.status !== 'success') throw new Error(`Provider Describe returned ${response.error.code}`);
            return response.connections.find(connection => connection.connectionId === connectionId);
        }
        async function openSavedSource() {
            await page.goto(providersUrl.href, { waitUntil: 'commit' });
            const row = page.getByTestId(`settings-provider-connection:${connectionId}`).filter({ visible: true }).first();
            await expect(row).toBeVisible({ timeout: 60_000 });
            await row.click();
            const detail = page.getByTestId('provider-connection-detail').filter({ visible: true }).first();
            await expect(detail).toBeVisible();
            expect(new URL(page.url()).pathname.split('/')).toContain(connectionId);
            return detail;
        }

        expect(await describe('describe-available')).toMatchObject({ displayName, sourceStatus: 'available' });
        const models = await invoke('providers.models.list', { connectionId }, 'models-available');
        expect(models.ok).toBe(true);
        const populated = DaemonProviderModelsResponseV1Schema.parse(models.data);
        if (populated.status !== 'success') throw new Error(`Provider models returned ${populated.error.code}`);
        expect(populated.models.length).toBeGreaterThan(0);
        await openSavedSource();

        expect((await invoke('plugins.disable', { pluginId, scope: 'account' })).ok).toBe(true);
        expect(await describe('describe-unavailable')).toMatchObject({ displayName, sourceStatus: 'unavailable',
            authorizationError: { code: cause } });
        const unavailable = await invoke('providers.models.list', { connectionId }, 'models-unavailable', [1]);
        expect(unavailable).toMatchObject({ ok: false, error: { code: cause } });
        await expect(await openSavedSource()).toContainText(unavailableText, { timeout: 60_000 });
    } finally {
        const headers = { authorization: `Bearer ${signer.token}`, 'content-type': 'application/json' };
        const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, homeUrl), {
            redirect: 'error', method: 'POST', headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
        }).catch(() => null);
        const old = await fetch(new URL('/v1/account/profile', homeUrl), { redirect: 'error', headers }).catch(() => null);
        expect.soft(erased?.status, 'owned Account erasure').toBe(200);
        expect.soft(old?.status, 'old signer refused').toBe(401);
    }
});
