// Standalone live Playwright spec. Launch with the workspace source runtime via hstack-exec.
// Pass the observed App revision, the named Stack, its HTTPS Home and App origins, and a managed browser target.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createTestAccountRecoveryAuth, createTestAuth } from '../../../src/testkit/auth.ts';
import { seedCliAuthForTestAccount } from '../../../src/testkit/cliAuth.ts';
import { runCliJson } from '../../../src/testkit/uiE2e/cliJson.ts';
import { seedUsageQaAccount } from '../../../src/testkit/usageAnalytics.ts';
import { readStackEnvObject } from '../../../../../apps/stack/scripts/stack/stack_environment.mjs';
import { runQaBrowserSession } from '../../../../../apps/stack/scripts/utils/dev_targets/qa_browser.mjs';
import { resolveControlledQaBrowserTarget } from '../../../../../apps/stack/scripts/utils/dev_targets/service_placement.mjs';

const { chromium, expect } = createRequire(import.meta.url)('@playwright/test');
const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, stack: { type: 'string' },
    'browser-target': { type: 'string' }, 'app-revision': { type: 'string' },
} });

function httpsOrigin(value) {
    const url = new URL(value);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.pathname, '/');
    assert.equal(url.search, '');
    assert.equal(url.hash, '');
    assert(!url.username && !url.password);
    return url.origin;
}

const app = httpsOrigin(values.app);
const home = httpsOrigin(values.home);
const stackName = values.stack;
assert(stackName && values['browser-target']);
assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);

function appRoute(path, params) {
    const route = new URL(path, app);
    route.search = new URLSearchParams({ server: home, happier_hmr: '0', ...params });
    return route.href;
}

function accountRequest(path, token, body) {
    return fetch(new URL(path, home), {
        redirect: 'error',
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
}

async function eraseFixture(auth, accountId) {
    let recovery;
    try {
        recovery = await createTestAccountRecoveryAuth(home, auth, 'ml-dsa-65');
    } catch {
        recovery = await createTestAccountRecoveryAuth(home, auth);
    }
    const profile = await accountRequest('/v1/account/profile', recovery.token);
    assert(profile.ok && (await profile.json()).id === accountId, 'Recovery must resolve the disposable fixture');
    const deletion = await accountRequest('/v1/auth/account/delete', recovery.token, { confirmation: 'DELETE' });
    assert(deletion.ok && ['deleted', 'disabled_pending_completion'].includes((await deletion.json()).status));
    assert.equal((await accountRequest('/v1/account/profile', auth.token)).status, 401);
}

async function runJourney(cdpUrl) {
    const directory = await mkdtemp(join(tmpdir(), 'usage-read-recovery-'));
    const errors = [];
    let browser, auth, accountId;
    let stage = 'signed-fixture';
    try {
        auth = await createTestAuth(home, { allowPlain: true });
        const profile = await accountRequest('/v1/account/profile', auth.token);
        assert(profile.ok);
        accountId = (await profile.json()).id;
        assert(accountId);
        const cliHomeDir = join(directory, 'cli');
        const { serverId } = await seedCliAuthForTestAccount({
            cliHome: cliHomeDir, serverUrl: home, auth, mode: auth.accountMachineKey ? 'dataKey' : 'tokenOnly',
        });
        const cli = await runCliJson({
            testDir: directory, cliHomeDir, serverUrl: home, webappUrl: app, env: process.env, label: 'fixture-profile',
            args: ['account', 'profile', 'get', '--server-id', serverId, '--json'],
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
        });
        assert(cli.ok && (cli.data?.profile?.id ?? cli.data?.id) === accountId, 'Signed CLI must read the fixture Account');
        const { recoveryKey } = await seedUsageQaAccount({ baseUrl: home, preset: 'small', auth });

        stage = 'cold-browser-restore';
        browser = await chromium.connectOverCDP(cdpUrl);
        const context = browser.contexts()[0];
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        await page.goto(appRoute('/restore/manual', { returnTo: '/' }), { waitUntil: 'domcontentloaded' });
        const input = page.getByTestId('restore-manual-secret-input');
        const useKey = page.getByText('Use', { exact: true }).last();
        await input.or(useKey).first().waitFor();
        if (!(await input.isVisible())) await useKey.click();
        await expect(input).toHaveAttribute('type', 'password');
        await input.fill(recoveryKey);
        await page.getByTestId('restore-manual-submit').click();
        await input.waitFor({ state: 'detached' });

        const board = page.getByTestId('usage-page').filter({ visible: true }).first();
        const area = board.getByTestId('usage-area');
        const chart = area.locator('[data-testid$=".chart"]:visible').first();
        const pageError = board.getByTestId('usage-page.unread');
        const retry = board.getByRole('button', { name: 'Retry', exact: true });
        const overview = appRoute('/settings/usage', { layoutId: 'overview' });
        let fault = 'quota';
        await page.route(url => url.origin === home && /^\/v\d+\/(usage|.*provider-account-usage|.*quota)/.test(url.pathname), route => {
            if (route.request().method() === 'OPTIONS' || fault === 'none') return route.continue();
            const quota = /quota|provider-account-usage/.test(new URL(route.request().url()).pathname);
            if (fault === 'quota' && !quota) return route.continue();
            // The browser sees server-side read failure only for the fixture's Usage requests.
            return route.fulfill({ status: 503, json: { error: 'unavailable' }, headers: { 'access-control-allow-origin': '*' } });
        });

        for (const width of [1440, 390]) for (const colorScheme of ['light', 'dark']) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await page.emulateMedia({ colorScheme });
            stage = 'mixed-read';
            fault = 'quota';
            await page.goto(overview, { waitUntil: 'domcontentloaded' });
            await expect(chart).toBeVisible({ timeout: 90_000 });
            await expect(area.locator('[data-testid$=".notRead"]:visible')).toHaveCount(1, { timeout: 90_000 });
            await expect(pageError).toBeHidden();
            stage = 'all-reads-failed';
            fault = 'all';
            await page.goto(overview, { waitUntil: 'domcontentloaded' });
            await expect(pageError).toBeVisible({ timeout: 90_000 });
            await expect(area).toBeHidden();
            await expect(retry).toHaveCount(1);
            stage = 'retry-recovered';
            fault = 'none';
            await retry.click();
            await expect(chart).toBeVisible({ timeout: 90_000 });
            await expect(pageError).toBeHidden();
            console.log(JSON.stringify({ revision: values['app-revision'], width, colorScheme, mixedRead: true, allFailed: true, recovered: true }));
        }
    } catch (error) {
        errors.push({ stage, error: error.name });
    } finally {
        if (browser) await browser.close().catch(error => errors.push({ stage: 'browser-close', error: error.name }));
        if (auth && accountId) await eraseFixture(auth, accountId).catch(error => errors.push({ stage: 'erase-fixture', error: error.name }));
        await rm(directory, { recursive: true, force: true }).catch(error => errors.push({ stage: 'fixture-files', error: error.name }));
    }
    return errors;
}

const { env: stackEnv } = await readStackEnvObject(stackName);
const env = { ...process.env, ...stackEnv };
const { target, authority } = await resolveControlledQaBrowserTarget({ stackName, targetName: values['browser-target'], env });
const lifecycle = new EventEmitter();
const stop = () => lifecycle.emit('SIGINT');
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
let journey;
try {
    await runQaBrowserSession({
        target, stackName, stackBaseDir: authority.producerStackBaseDir, sessionName: `usage-read-recovery-${randomUUID()}`,
        url: appRoute('/', {}), extraUrls: [home], env,
        onReady(seat) { journey = runJourney(seat.cdpHttpUrl).finally(stop); },
    }, { signalSource: lifecycle });
    assert(journey, 'Managed browser exited before running the Usage journey');
    const errors = await journey;
    if (errors.length) {
        console.error(JSON.stringify({ errors }));
        process.exitCode = 1;
    }
} finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
}
