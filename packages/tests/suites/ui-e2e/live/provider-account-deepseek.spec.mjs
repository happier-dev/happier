import assert from 'node:assert/strict';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';

import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { withLiveUsageAccountLifetime } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { seedDismissedPendingSetupIntent } from '../../../src/testkit/uiE2e/pendingSetupIntent.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

// Pass the approved DeepSeek credential on stdin and the managed CDP endpoint in HAPPIER_QA_BROWSER_CDP.
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, 'app-revision': { type: 'string' }, 'check-config': { type: 'boolean' },
} });
const app = new URL(values.app);
const home = new URL(values.home);
const cdpUrl = process.env.HAPPIER_QA_BROWSER_CDP;
assert.equal(app.protocol, 'https:');
assert.equal(home.protocol, 'https:');
assert.equal(app.href, `${app.origin}/`);
assert.equal(home.href, `${home.origin}/`);
assert.match(cdpUrl ?? '', /^(?:http|ws):\/\/127\.0\.0\.1:[1-9][0-9]{0,4}(?:\/[a-z\d/-]*)?$/iu);
assert.match(values['app-revision'] ?? '', /^[a-f0-9]{40}$/u);

const emit = (stage, detail = {}) => {
    console.log(JSON.stringify({ stage, ...detail }));
    if (stage === 'fixture_retirement_failed') process.exitCode = 1;
};

if (values['check-config']) console.log('provider-account-deepseek');
else {
    let stage = 'approved DeepSeek credential';
    try {
        const credential = (await text(process.stdin)).trim();
        assert.ok(credential, 'The approved DeepSeek credential must be supplied on stdin');
        stage = 'disposable Account';
        await withLiveUsageAccountLifetime({ home, label: 'provider-account-deepseek', emit },
            async ({ auth, serverId, scratch, request }, retire) => {
                const cliHomeDir = join(scratch, 'cli');
                const profile = await seedCliAuthForTestAccount({
                    mode: 'dataKey', auth, cliHome: cliHomeDir, serverUrl: home.origin, expectedHomeServerIdentityId: serverId,
                });
                async function verifyZeroMachines(label) {
                    const inventory = await request('/v1/machines');
                    assert.equal(inventory.status, 200);
                    assert.deepEqual(await inventory.json(), []);
                    const result = await runCliJson({
                        label, testDir: scratch, cliHomeDir, serverUrl: home.origin, webappUrl: app.origin, env: process.env,
                        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                        args: ['machines', 'list', '--server-id', profile.serverId, '--json'],
                    });
                    assert.equal(result.ok, true);
                    assert.equal(result.kind, 'machines_list');
                    assert.deepEqual(result.data.machines, []);
                    emit(label, { machines: 0 });
                }

                stage = 'signed Machine census before Connect';
                await verifyZeroMachines('before-connect');
                const browser = await chromium.connectOverCDP(cdpUrl);
                let context;
                try {
                    context = await browser.newContext({ locale: 'en-US' });
                    const page = await context.newPage();
                    await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                        serverUrl: home.origin, serverIdentityId: serverId, storageScope: '', mode: 'dataKey', auth,
                    }));
                    await seedDismissedPendingSetupIntent(page, '', { serverUrl: home.origin, serverIdentityId: serverId });
                    const url = new URL('/settings/providers/new', app);
                    url.searchParams.set('server', home.origin);
                    url.searchParams.set('happier_hmr', '0');
                    url.searchParams.set('contributionKey', 'happier.provider.deepseek/deepseek');
                    stage = 'save Account Provider connection';
                    await page.goto(url.href, { waitUntil: 'commit' });
                    await page.getByTestId('settings-provider-authoring-api-key.choose').click({ timeout: 60_000 });
                    const create = page.getByTestId('connect-key-sheet:mode:new');
                    const value = page.getByTestId('saved-secret-create-value');
                    await create.or(value).first().waitFor({ state: 'visible' });
                    if (!await value.isVisible()) await create.click();
                    await value.fill(credential);
                    await page.getByTestId('saved-secret-create-name').fill('DeepSeek QA key');
                    await page.getByTestId('saved-secret-create-submit').click();
                    await expect(value).toBeHidden();
                    await page.getByTestId('settings-provider-authoring-name').fill('DeepSeek QA');
                    await page.getByText('Connect', { exact: true }).last().click();
                    await page.waitForURL(target => /^\/settings\/providers\/pc_[^/]+$/u.test(target.pathname));

                    async function observeDeepSeek(pathname, control) {
                        const [response] = await Promise.all([
                            page.waitForResponse(response => {
                                const target = new URL(response.url());
                                return target.origin === 'https://api.deepseek.com' && target.pathname === pathname
                                    && response.request().method() === 'GET';
                            }),
                            control.click(),
                        ]);
                        assert.equal(response.status(), 200);
                        emit(stage, { pathname, status: response.status() });
                    }

                    stage = 'Account usage refresh';
                    await observeDeepSeek('/user/balance', page.getByTestId('provider-connection-usage:refresh'));
                    await expect(page.getByTestId('provider-connection-usage:meter:balance-USD')).toBeVisible();

                    stage = 'Account Test';
                    await observeDeepSeek('/models', page.getByTestId('provider-connection-test'));
                    const probe = page.getByTestId('provider-connection-probe-result');
                    await expect(probe).toBeVisible();
                    await expect(probe).not.toContainText(/unavailable|could not|failed/i);

                    stage = 'Account model refresh';
                    await page.getByTestId('provider-connection-models-row').click();
                    await page.waitForURL(target => target.pathname.endsWith('/models'));
                    await observeDeepSeek('/models', page.getByTestId('provider-model-catalog-refresh'));
                    const firstModel = page.getByTestId(/^provider-model-manager\.row:/u).first();
                    await expect(firstModel).toBeVisible();
                    const modelId = await firstModel.getAttribute('data-testid');
                    assert.ok(modelId);

                    stage = 'cold Account catalog readback';
                    await page.reload({ waitUntil: 'commit' });
                    await expect(page.getByTestId(modelId)).toBeVisible();
                    await verifyZeroMachines('after-reopen');
                    emit('replay passed', { appRevision: values['app-revision'], modelReopened: true });
                } finally {
                    await retire('browser context', () => context?.close());
                    await retire('browser connection', () => browser.close());
                }
            });
    } catch (error) {
        console.error(JSON.stringify({ stage, error: error.name }));
        process.exitCode = 1;
    }
}
