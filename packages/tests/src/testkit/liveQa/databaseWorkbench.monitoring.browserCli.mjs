import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';

import { chromium } from '@playwright/test';

import { createPqEnrolledTestAccount } from '../auth.ts';
import { attestDatabaseWorkbenchRuntime } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'home-url': { type: 'string' }, 'home-id': { type: 'string' }, 'home-stack': { type: 'string' },
    'loaded-sha': { type: 'string' }, 'app-asset': { type: 'string' }, 'app-asset-sri': { type: 'string' }, 'check-config': { type: 'boolean' },
} });
const app = new URL(values['bed-url']).origin;
const home = new URL(values['home-url']).origin;
assert.match(values['loaded-sha'] ?? '', /^[a-f0-9]{40}$/u);
assert.match(values['home-id'] ?? '', /^srv_[A-Za-z0-9_-]+$/u);
assert(values['home-stack'] && values['app-asset']);

if (values['check-config']) {
    console.log(JSON.stringify({ step: 'configuration-ok', app, home }));
} else {
    const homeId = await attestDatabaseWorkbenchRuntime({ app, home, values });
    const { auth } = await createPqEnrolledTestAccount(home, homeId);
    const headers = { authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' };
    const profileUrl = new URL('/v1/account/profile', home);
    let browser;
    let failed = false;
    try {
        const profile = await fetch(profileUrl, { headers });
        assert.equal(profile.status, 200);
        const { id: accountId } = await profile.json();
        assert(accountId);

        browser = await chromium.launch({ args: ['--renderer-process-limit=3'] });
        const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'en-US' });
        page.setDefaultTimeout(65_000);
        const open = path => {
            const url = new URL(path, app);
            url.search = new URLSearchParams({ serverId: homeId, server: home, happier_hmr: '0' }).toString();
            return page.goto(url.href, { waitUntil: 'commit' });
        };
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: { auth, accountId, home }, page, open });
        assert((await open('/'))?.ok());
        await page.getByTestId('session-list-view-options-trigger').waitFor();

        const content = page.getByTestId('monitoring.empty').or(page.getByTestId('monitoring.checks')).filter({ visible: true }).first();
        const link = page.locator('a[href="/monitoring"]').filter({ visible: true }).first();
        if (await link.isVisible()) await link.click();
        else {
            await page.getByRole('button', { name: 'More', exact: true }).filter({ visible: true }).last().click();
            await page.getByText('Monitoring', { exact: true }).filter({ visible: true }).last().click();
        }
        await content.waitFor();
        console.log(JSON.stringify({ step: 'monitoring-empty-account-warm', revision: values['loaded-sha'] }));

        assert((await open('/monitoring'))?.ok());
        await content.waitFor();
        console.log(JSON.stringify({ step: 'monitoring-empty-account-cold', revision: values['loaded-sha'] }));
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        const cleanup = [browser?.close(), (async () => {
            const deleted = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            assert.equal(deleted.status, 200);
            assert.equal((await fetch(profileUrl, { headers })).status, 401);
        })()];
        const outcomes = await Promise.allSettled(cleanup);
        auth.accountSigningSeed.fill(0);
        const incomplete = ['browser close', 'Account erasure'].filter((_, index) => outcomes[index].status === 'rejected');
        if (incomplete.length) {
            console.error('Monitoring fixture cleanup incomplete (%s)', incomplete.join(', '));
            if (!failed) process.exitCode = 1;
        }
    }
}
