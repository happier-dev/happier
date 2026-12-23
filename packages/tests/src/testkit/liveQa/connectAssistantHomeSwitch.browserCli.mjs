/**
 * Hold a real Connect metadata response while switching between two disposable E2EE Homes.
 * ./apps/stack/bin/hstack-exec -- node --conditions=happier-source \
 *   --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/connectAssistantHomeSwitch.browserCli.mjs [arguments]
 *
 * Supply --app-url, --app-sha,
 * --home-url, --home-sha, --second-home-url and --second-home-sha from the approved test bed.
 * --account-report records both disposable Accounts and their erasure.
 * Add --check-config to validate arguments without contacting either Home.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { readConnectCensusConfig, repoRoot, requireTestModule as require, loadTestSource as load } from './connectAssistantCensusConfig.mjs';

const config = readConnectCensusConfig({
    'second-home-url': { type:'string' },
    'second-home-sha': { type:'string' },
    'account-report': { type:'string' },
});
const app = config.origin('app-url');
const first = config.origin('home-url');
const second = config.origin('second-home-url');
assert.notEqual(first, second);
const accountReport = config.values['account-report'];
assert(accountReport, 'Supply the fixture Account report path');
const revision = config.revision('app-sha');
const firstRevision = config.revision('home-sha');
const secondRevision = config.revision('second-home-sha');
if (config.checkOnly) {
    console.info('Connect census configuration valid. No live operations ran.');
    process.exit(0);
}

const { chromium, expect } = require('@playwright/test');
const { createTestAuth, createTestAccountRecoveryAuth, createPqEnrolledTestAccount } = await load('packages/tests/src/testkit/auth.ts');
const { buildAuthBootstrapStorageSnapshot } = await load('packages/tests/src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts');
const { readAccountIdFromToken } = await load('apps/cli/src/cloud/decodeJwtPayload.ts');
const log = (step, data = {}) => console.info(JSON.stringify({step, ...data}));
const timeout = { timeout: 90_000 };
const endpoint = '/.well-known/oauth-protected-resource/mcp';
const root = '/settings/account/api-tokens';
const connect = `${root}/connect`;
const homes = [];
let browser;
let resumeOld;
let step = 'read both Home identities';
let failed = false;

async function createFixture(origin, name) {
    const features = (await (await fetch(origin + '/v1/features')).json()).capabilities;
    const homeId = features.serverIdentity.serverIdentityId;
    assert.ok(homeId);
    const resource = (await (await fetch(origin + endpoint)).json()).resource;
    assert.equal(resource, origin + '/mcp');
    const auth = await createTestAuth(origin);
    const accountId = readAccountIdFromToken(auth.token);
    const fixture = { origin, name, auth, accountId, homeId, resource };
    homes.push(fixture);
    await appendFile(accountReport, `- Disposable Home-switch Account \`${accountId}\` on Home \`${homeId}\` created.\n`);
    log('disposable Account created', { accountId, homeId, name });
    fixture.auth = await createTestAccountRecoveryAuth(origin, auth);
    const enrolled = await createPqEnrolledTestAccount(origin, homeId, auth);
    fixture.auth = await createTestAccountRecoveryAuth(origin, enrolled.auth, 'ml-dsa-65');
    fixture.storage = buildAuthBootstrapStorageSnapshot({ serverUrl: origin, auth: fixture.auth, mode: 'dataKey', storageScope: '', serverIdentityId: homeId });
    return fixture;
}

try {
    const fixtureRevision = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    log('runtime', { app, appRevision: revision, fixtureRevision, first, second, firstRevision, secondRevision });
    step = 'create two own disposable Accounts';
    const a = await createFixture(first, 'Census Home A');
    const b = await createFixture(second, 'Census Home B');
    assert.notEqual(a.homeId, b.homeId);
    assert.notEqual(a.accountId, b.accountId);

    step = 'open signed App with both Homes already enrolled';
    browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    // The testkit creates actual credentials for both disposable Accounts. Only initial enrollment is staged.
    await context.addInitScript(({ origin, firstState, secondState }) => {
        if (location.origin !== origin || sessionStorage.getItem('census-bootstrapped')) return;
        const stateKey = 'server-profiles:server-state-v1';
        const firstProfiles = JSON.parse(firstState.localStorage[stateKey]);
        const secondProfiles = JSON.parse(secondState.localStorage[stateKey]);
        const homesState = JSON.stringify({ ...firstProfiles, servers: {
            [firstProfiles.activeServerId]: { ...firstProfiles.servers[firstProfiles.activeServerId], name: 'Census Home A' },
            [secondProfiles.activeServerId]: { ...secondProfiles.servers[secondProfiles.activeServerId], name: 'Census Home B' },
        } });
        const entries = { ...secondState.localStorage, ...firstState.localStorage };
        for (const [k,v] of Object.entries(entries)) localStorage.setItem(k, k.endsWith(stateKey) ? homesState : v);
        for (const [k,v] of Object.entries(firstState.sessionStorage)) sessionStorage.setItem(k,v);
        sessionStorage.setItem('census-bootstrapped', '1');
    }, { origin: app, firstState: a.storage, secondState: b.storage });
    const page = await context.newPage();
    page.setDefaultTimeout(timeout.timeout);
    const notes = [];
    const go = path => page.goto(app + path + '?happier_hmr=0', { waitUntil: 'commit', timeout: 90_000 });
    const address = page.getByTestId('connect-assistant.address');
    const addressField = page.getByTestId('connect-assistant.address.field');
    const copy = page.getByTestId('connect-assistant.address.copy');
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === endpoint) notes.push({ origin: url.origin, method: request.method() });
    });
    page.on('requestfailed', request => {
        const url = new URL(request.url());
        if (url.pathname === endpoint) log('metadata request stopped', { origin: url.origin, cancelled: request.failure()?.errorText === 'net::ERR_ABORTED' });
    });
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.origin === app && url.pathname.endsWith('.bundle')) log('App bundle', { status: response.status() });
    });
    const appRail = page.getByTestId('app-rail-account').filter({ visible: true }).first();
    await go(root);
    await expect(appRail).toBeVisible(timeout);
    const connectLink = page.getByTestId('settings-api-tokens-connect').or(page.getByTestId('settings-api-tokens-empty-connect')).filter({ visible: true }).first();
    await expect(connectLink).toBeVisible(timeout);
    await delay(10_000);
    assert.equal(notes.length, 0);
    log('closed settled', { milliseconds: 10_000, metadataReads: notes.length });

    step = 'hold real Home A metadata response';
    let acknowledgeOld;
    let finishOld;
    const oldReady = new Promise(resolve => { acknowledgeOld = resolve; });
    const oldDelivered = new Promise(resolve => { finishOld = resolve; });
    const holdOld = new Promise(resolve => { resumeOld = resolve; });
    await page.route(first + endpoint, async route => {
        const real = await route.fetch();
        assert.equal(real.status(), 200);
        assert.equal((await real.json()).resource, a.resource);
        acknowledgeOld();
        await holdOld;
        try {
            await route.fulfill({ response: real });
            finishOld('delivered');
        } catch {
            finishOld('cancelled');
        }
    });
    await connectLink.click();
    await expect(address).toBeVisible(timeout);
    await Promise.race([oldReady, delay(60_000).then(() => { throw new Error('No held metadata response'); })]);
    assert.deepEqual(notes, [{ origin: first, method: 'GET' }]);
    await expect(addressField).toHaveValue('');
    log('open A held at network boundary', { oldHomeReads: 1 });

    step = 'switch Home in the app before releasing the old response';
    await appRail.click();
    const target = page.locator('[data-testid^="connection-popover-home-"]').filter({hasText: b.name}).filter({visible:true}).first();
    await expect(target).toBeVisible(timeout);
    const currentAccount = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === second && url.pathname === '/v1/account/profile' && response.ok();
    }, timeout);
    await target.click();
    const bAccount = await currentAccount;
    const used = await bAccount.request().headerValue('authorization');
    assert.equal(readAccountIdFromToken(used?.replace(/^Bearer /i, '') ?? ''), b.accountId);
    // Desktop Home switch may dismiss the current route; revisit through its normal path if it does.
    if (new URL(page.url()).pathname !== connect) {
        await go(root);
        await connectLink.click();
    }
    await expect(addressField).toHaveValue(b.resource, timeout);
    assert.deepEqual(notes, [{ origin: first, method: 'GET' }, { origin: second, method: 'GET' }]);
    log('B ready before releasing A', { newHomeReads: 1, signedAccountRead: Boolean(bAccount) });

    step = 'release Home A, then verify Home B copy, idle, close and reopen';
    resumeOld();
    const released = await oldDelivered;
    await expect(addressField).toHaveValue(b.resource, timeout);
    await copy.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), b.resource);
    const requestsAfterOpen = notes.length;
    await delay(10_000);
    assert.equal(notes.length, requestsAfterOpen);
    log('open settled', { milliseconds: 10_000, metadataReads: notes.length - requestsAfterOpen, released, copiedSelectedHome: true });
    await page.goBack({ waitUntil: 'commit' }).catch(() => undefined);
    if (await address.isVisible()) await go(root);
    await expect(address).toBeHidden(timeout);
    const requestsAfterClose = notes.length;
    await delay(10_000);
    assert.equal(notes.length, requestsAfterClose);
    await connectLink.click();
    await expect(addressField).toHaveValue(b.resource, timeout);
    assert.equal(notes.length, requestsAfterClose);
    log('reopened B and reused its address', { metadataReads: 0, closedIdleMetadataReads: 0, countsPerHome: { A: 1, B: 1 } });
} catch (error) {
    failed = true;
    log('probe stopped', { step, errorType: error?.name, detail: String(error?.message ?? '').split('\n')[0].slice(0,160) });
} finally {
    resumeOld?.();
    await browser?.close();
    for (const fixture of homes.reverse()) {
        try {
            const headers = { authorization: `Bearer ${fixture.auth.token}`, 'content-type': 'application/json' };
            const erase = () => fetch(fixture.origin + '/v1/auth/account/delete', { method: 'POST', headers,
                body: JSON.stringify({ confirmation: 'DELETE' }) });
            let erased = await erase();
            for (const wait of [1000, 3000, 5000]) {
                if (erased.status !== 503) break;
                await delay(wait);
                erased = await erase();
            }
            const former = await fetch(fixture.origin + '/v1/account/profile', { headers });
            log('cleanup', { accountId: fixture.accountId, homeId: fixture.homeId, erase: erased.status, formerProfile: former.status });
            await appendFile(accountReport, `- Home-switch Account \`${fixture.accountId}\` erasure returned ${erased.status}, former Profile ${former.status}.\n`);
            if (erased.status !== 200 || former.status !== 401) failed = true;
        } catch (error) {
            failed = true;
            log('unconfirmed cleanup', { accountId: fixture.accountId, homeId: fixture.homeId, errorType: error?.name });
        }
    }
}
process.exitCode = Number(failed);
