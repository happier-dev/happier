import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { STORAGE_INVENTORY_READ_ACTION_ID_V1, StorageInventoryV1Schema } from '@happier-dev/protocol';
import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { repoRootDir } from '../../../src/testkit/paths.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { seedDismissedPendingSetupIntent } from '../../../src/testkit/uiE2e/pendingSetupIntent.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Use an admitted, capped test Home and an owned managed browser.
const { values } = parseArgs({ options: {
    app: { type: 'string' },
    home: { type: 'string' },
    'check-config': { type: 'boolean' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
assert.equal(app.href, `${app.origin}/`);
assert.equal(home.href, `${home.origin}/`);
assert.match(cdpUrl ?? '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/u);

if (values['check-config']) console.log('storage-account-quota');
else await replayQuota();

async function replayQuota() {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-storage-account-quota-'));
    const cliHomeDir = join(testDir, 'cli');
    let signer;
    let browser;
    let context;
    const appRoute = (path) => {
        const url = new URL(path, app);
        url.searchParams.set('server', home.origin);
        url.searchParams.set('happier_hmr', '0');
        return url.href;
    };
    try {
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        const { homeServerIdentityId } = HomeConnectionDescriptorV1Schema.parse((await features.json()).homeConnectionDescriptor);
        const account = await createTestAuth(home.origin);
        signer = account;
        const enrollment = await createPqEnrolledTestAccount(home.origin, homeServerIdentityId, account);
        signer = enrollment.auth;
        signer = await createTestAccountRecoveryAuth(home.origin, account, 'ml-dsa-65');
        const profile = await seedCliAuthForTestAccount({
            mode: 'dataKey', auth: enrollment.terminal, cliHome: cliHomeDir, serverUrl: home.origin,
            expectedHomeServerIdentityId: homeServerIdentityId,
        });

        const repoRoot = repoRootDir();
        async function invoke(actionId, input) {
            const result = await runCliJson({
                label: actionId, testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin,
                env: { PATH: process.env.PATH },
                cliLaunchSpec: {
                    command: process.execPath, cwd: repoRoot,
                    args: ['--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs', './apps/cli/src/index.ts'],
                    env: { TSX_TSCONFIG_PATH: join(repoRoot, 'apps/cli/tsconfig.runtime.json') },
                },
                args: ['actions', 'invoke', actionId, '--server-id', profile.serverId, '--input-json',
                    JSON.stringify(input), '--yes', '--json'],
            });
            assert.equal(result.ok, true, actionId);
            return result.data;
        }
        const { discussion } = await invoke('discussion.create', {
            creationLocalId: randomUUID(), title: 'Disposable Account quota replay',
            firstMessage: { localId: randomUUID(), content: { v: 1, parts: [{ t: 'text', text: 'Storage replay fixture' }] } },
        });
        const bytes = Buffer.from('Disposable Storage quota attachment.\n');
        const blobId = randomUUID();
        const name = 'quota-replay.txt';
        const path = join(testDir, name);
        await writeFile(path, bytes);
        await invoke('discussion.post', {
            discussionId: discussion.id, localId: randomUUID(), attachmentSources: [{ blobId, path }],
            content: { v: 1, parts: [{ t: 'attachment', attachment: { kind: 'file', id: blobId, name,
                file: { blobId, sizeBytes: bytes.length, mime: 'text/plain', sha256: createHash('sha256').update(bytes).digest('hex') },
            } }] },
        });
        const inventory = StorageInventoryV1Schema.parse(await invoke(STORAGE_INVENTORY_READ_ACTION_ID_V1, {
            scope: { kind: 'account' }, kinds: [],
        }));
        assert.ok(inventory.artifactLimitBytes > 0, 'Use an admitted Home with an Artifact cap');
        assert.ok(inventory.artifactBilledBytes < inventory.totalBytes);

        browser = await chromium.connectOverCDP(cdpUrl);
        context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        context.setDefaultNavigationTimeout(360_000);
        const page = await context.newPage();
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            serverUrl: home.origin, serverIdentityId: homeServerIdentityId, storageScope: '', mode: 'dataKey', auth: signer,
        }));
        await seedDismissedPendingSetupIntent(page, '', { serverUrl: home.origin, serverIdentityId: homeServerIdentityId });
        const mountedPromise = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.origin === home.origin && url.pathname === '/v1/artifacts/storage/usage'
                && !url.searchParams.has('discussionId') && response.request().method() === 'GET';
        }, { timeout: 360_000 });
        mountedPromise.catch(() => {});
        await page.goto(appRoute('/settings/storage'), { waitUntil: 'commit' });
        await expect(page.getByTestId('storage:account')).toBeVisible({ timeout: 360_000 });
        const mounted = await mountedPromise;
        assert.equal(mounted.status(), 200);
        const loaded = StorageInventoryV1Schema.parse(await mounted.json());
        assert.deepEqual(
            [loaded.totalBytes, loaded.artifactBilledBytes, loaded.artifactLimitBytes],
            [inventory.totalBytes, inventory.artifactBilledBytes, inventory.artifactLimitBytes],
        );
        await expect(page.getByTestId('storage:limit').getByText(
            'Eligible artifacts and their old versions count toward the limit. Your Account also includes approval records. Pets and plugin data have their own limits.',
            { exact: true },
        )).toBeVisible();
        console.log(JSON.stringify({ totalBytes: loaded.totalBytes, billedBytes: loaded.artifactBilledBytes, capBytes: loaded.artifactLimitBytes }));
    } finally {
        for (const [failureMessage, cleanup] of [
            ['Disposable Account erasure failed', async () => {
                if (!signer) return;
                const headers = { authorization: `Bearer ${signer.token}`, 'content-type': 'application/json' };
                const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), {
                    redirect: 'error', method: 'POST', headers,
                    body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
                });
                assert.equal(erased.status, 200);
                const retired = await fetch(new URL('/v1/account/profile', home), { redirect: 'error', headers });
                assert.equal(retired.status, 401);
            }],
            ['Browser context close failed', () => context?.close()],
            ['Browser close failed', () => browser?.close()],
            ['Temporary directory removal failed', () => rm(testDir, { recursive: true, force: true })],
        ]) {
            try {
                await cleanup();
            } catch (error) {
                process.exitCode = 1;
                console.error(failureMessage, error);
            }
        }
    }
}
