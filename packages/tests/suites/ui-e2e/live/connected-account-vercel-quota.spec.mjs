import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';

import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { seedDismissedPendingSetupIntent } from '../../../src/testkit/uiE2e/pendingSetupIntent.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Run through the source loader with the approved team PAT on stdin and a managed
// HAPPIER_QA_BROWSER_CDP endpoint. --check-config reads no credentials.
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, 'app-revision': { type: 'string' },
    'team-id': { type: 'string' }, 'check-config': { type: 'boolean' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.equal(app.href, `${app.origin}/`);
assert.equal(home.href, `${home.origin}/`);
assert.match(cdpUrl ?? '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/u);
assert.match(values['app-revision'] ?? '', /^[a-f0-9]{40}$/u);
assert.match(values['team-id'] ?? '', /^team_[A-Za-z0-9]+$/u);

if (values['check-config']) console.log('connected-account-vercel-quota');
else await run();

async function run() {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-vercel-account-quota-'));
    const cliHomeDir = join(testDir, 'cli');
    let signer;
    let browser;
    let context;
    let stage = 'preflight';
    async function signedHome(path, request = {}) {
        return fetch(new URL(path, home), {
            ...request, redirect: 'error', headers: {
                authorization: `Bearer ${signer.token}`, 'content-type': 'application/json',
            },
        });
    }
    try {
        const token = (await text(process.stdin)).trim();
        assert.ok(token, 'The approved Vercel team token must be supplied on stdin');
        const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
        assert.equal(features.status, 200);
        const descriptor = HomeConnectionDescriptorV1Schema.parse((await features.json()).homeConnectionDescriptor);
        const homeId = descriptor.homeServerIdentityId;
        stage = 'enroll a disposable Account and sign in the CLI without registering a Machine';
        const account = await createTestAuth(home.origin);
        signer = account;
        const enrolled = await createPqEnrolledTestAccount(home.origin, homeId, account);
        signer = enrolled.auth;
        signer = await createTestAccountRecoveryAuth(home.origin, account, 'ml-dsa-65');
        const profile = await seedCliAuthForTestAccount({
            mode: 'dataKey', auth: enrolled.terminal, cliHome: cliHomeDir, serverUrl: home.origin,
            expectedHomeServerIdentityId: homeId,
        });
        async function expectZeroMachines(label) {
            const inventory = await signedHome('/v1/machines');
            assert.equal(inventory.status, 200);
            assert.deepEqual(await inventory.json(), []);
            const result = await runCliJson({
                label, testDir, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, env: process.env,
                launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                args: ['machines', 'list', '--server-id', profile.serverId, '--json'],
            });
            assert.equal(result.ok, true, 'Signed CLI Machine inventory must succeed');
            assert.equal(result.kind, 'machines_list');
            assert.deepEqual(result.data.machines, []);
        }
        await expectZeroMachines('before-connect');

        stage = 'connect the exact approved Vercel team without a project';
        browser = await chromium.connectOverCDP(cdpUrl);
        context = await browser.newContext({ locale: 'en-US' });
        const page = await context.newPage();
        await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
            serverUrl: home.origin, serverIdentityId: homeId, storageScope: '', mode: 'dataKey', auth: signer,
        }));
        await seedDismissedPendingSetupIntent(page, '', { serverUrl: home.origin, serverIdentityId: homeId });
        const connectedServices = new URL('/settings/connected-services', app);
        connectedServices.searchParams.set('server', home.origin);
        connectedServices.searchParams.set('happier_hmr', '0');
        await page.goto(connectedServices.href, { waitUntil: 'commit' });
        const connect = page.getByRole('button', { name: 'API keys, code hosts and tools', exact: true });
        await expect(connect).toBeVisible({ timeout: 360_000 });
        await connect.click();
        await page.getByRole('radio', { name: /Vercel account/i }).click();
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.getByText('Paste a token instead', { exact: true }).click();
        await page.getByTestId('connected-account-manual:token').fill(token);
        const label = 'Plan 58 Vercel QA';
        await page.getByTestId('connected-account-manual:name').fill(label);
        const submit = page.getByTestId('connected-account-manual:submit');
        await submit.click();
        await expect(page.getByText('Sandboxes need a project. Deployments and AI Gateway work without one.', { exact: true }).first()).toBeVisible();

        const matchingResponse = (origin, path, method) => response => {
            const url = new URL(response.url());
            return url.origin === origin && url.pathname === path && response.request().method() === method;
        };
        const readVendorTeam = matchingResponse('https://api.vercel.com', `/v2/teams/${values['team-id']}`, 'GET');
        const homeResponse = (path, method) => matchingResponse(home.origin, path, method);
        const [team, promoted] = await Promise.all([
            page.waitForResponse(readVendorTeam),
            page.waitForResponse(homeResponse('/v1/account/saved-secrets/resources/promote', 'POST')),
            submit.click(),
        ]);
        assert.equal(team.status(), 200);
        assert.equal(promoted.status(), 200);
        await page.getByText(label, { exact: true }).first().click();
        await expect(page.getByTestId('qualified-account-detail')).toBeVisible();

        stage = 'refresh quota and cold-read the observation';
        const refresh = page.getByTestId('account-detail-usage:refresh');
        const asOf = page.getByTestId('account-detail-usage:as-of');
        const plan = page.getByTestId('qualified-account-detail:meta:plan');
        const [vendor, write] = await Promise.all([
            page.waitForResponse(readVendorTeam),
            page.waitForResponse(homeResponse('/v4/connect/qualified/provider-account-usage', 'POST')),
            refresh.click(),
        ]);
        assert.equal(vendor.status(), 200);
        assert.equal(write.status(), 200);
        await expect(asOf).toBeVisible();
        await expect(plan).toHaveText(/^Vercel account (Hobby|Pro|Enterprise|Flex)$/u);
        const observedPlan = await plan.textContent();
        const [quota] = await Promise.all([
            page.waitForResponse(homeResponse('/v4/connect/qualified/quotas', 'GET')),
            page.reload({ waitUntil: 'commit' }),
        ]);
        assert.equal(quota.status(), 200);
        await expect(asOf).toBeVisible();
        await expect(plan).toHaveText(observedPlan);
        await expectZeroMachines('after-reopen');
        console.log(JSON.stringify({ stage: 'verified', appRevision: values['app-revision'], machines: 0, vendor: 200, write: 200, reopenedQuota: 200 }));
    } catch (error) {
        console.error(JSON.stringify({ stage, error: error.name }));
        process.exitCode = 1;
    } finally {
        if (signer) {
            const erase = await signedHome(ACCOUNT_ERASURE_HTTP_PATH_V1, {
                method: 'POST', body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }),
            }).catch(() => null);
            const former = await signedHome('/v1/account/profile').catch(() => null);
            console.log(JSON.stringify({ stage: 'retire disposable Account', erase: erase?.status, former: former?.status }));
            if (erase?.status !== 200 || former?.status !== 401) process.exitCode = 1;
        }
        const cleanup = [() => context?.close(), () => browser?.close(), () => rm(testDir, { recursive: true, force: true })];
        for (const release of cleanup) {
            try { await release(); }
            catch (error) {
                console.error(JSON.stringify({ stage: 'release disposable replay resources', error: error.name }));
                process.exitCode = 1;
            }
        }
    }
}
