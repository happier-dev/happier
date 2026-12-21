import { mkdir, rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { AuthStatusEnvelopeSchema } from '@happier-dev/protocol';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

import { ensureQaUiUrlHasHmrDisabled, resolveQaUiUrl, withQaUiBase } from '../../../../scripts/qa/resolveQaUiUrl.mjs';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';

const appUrl = process.env.HAPPIER_QA_FIRST_OPEN_UI_URL;
const stackRuntimePath = process.env.HAPPIER_QA_STACK_RUNTIME_JSON_PATH;
const placement = 'store.discover.directory';

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
});

for (const width of [390, 1440]) {
    for (const colorScheme of ['light', 'dark'] as const) {
        test.describe(`${width} px ${colorScheme}`, () => {
            const phone = width === 390;
            test.use({
                viewport: { width, height: phone ? 844 : 900 },
                deviceScaleFactor: 2,
                hasTouch: phone,
                isMobile: phone,
                colorScheme,
                reducedMotion: 'reduce',
            });

            test('First Open Store Discover aligns its last Add glyph with All', async ({ page }, testInfo) => {
                test.skip(!appUrl && !stackRuntimePath, 'Requires a live First Open App paired with a disposable-signup Home');
                if (!appUrl && !stackRuntimePath) return;
                test.setTimeout(420_000);
                const app = ensureQaUiUrlHasHmrDisabled(appUrl || resolveQaUiUrl());
                const home = new URL(app).searchParams.get('server');
                if (!home) throw new Error('The First Open App URL must specify its fixture Home in the server parameter');
                const appOrigin = new URL(app).origin;
                let bundleResponses = 0;
                page.on('response', response => {
                    const url = new URL(response.url());
                    if (url.origin === appOrigin && url.pathname.endsWith('.bundle') && response.ok()) bundleResponses++;
                });
                const fixture = await createTestAuth(home);
                const headers = { authorization: `Bearer ${fixture.token}` };
                const readProfile = () => fetch(new URL('/v1/account/profile', home), { headers });
                const cliHomeDir = testInfo.outputPath('cli-home');
                const errors: unknown[] = [];
                let fixtureAccountConfirmed = false;
                try {
                    const profile = await readProfile();
                    expect(profile.status).toBe(200);
                    const accountId: unknown = (await profile.json()).id;
                    if (typeof accountId !== 'string' || !accountId || accountId.startsWith('1df2f497')) {
                        throw new Error('The QA Home did not return a disposable Account');
                    }
                    fixtureAccountConfirmed = true;
                    await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
                    const seeded = await seedCliAuthForTestAccount({
                        cliHome: cliHomeDir, serverUrl: home, auth: fixture, mode: 'legacy',
                    });
                    const status = AuthStatusEnvelopeSchema.parse(await runCliJson({
                        testDir: testInfo.outputDir, cliHomeDir, serverUrl: home, webappUrl: app, env: process.env,
                        label: 'store-directory-fixture-auth', launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                        args: ['auth', 'status', '--json', '--server-id', seeded.serverId],
                    }));
                    expect(status.data.accountId).toBe(accountId);
                    await gotoCommittedWithRetries(page, withQaUiBase(app, '/'));
                    await expect(page.getByTestId('welcome-decision-panel')).toBeVisible({ timeout: 360_000 });
                    await expect(page.getByTestId('welcome-auth-loading')).toBeHidden({ timeout: 60_000 });
                    await page.getByTestId('welcome-scan-existing-home').click();
                    const recovery = page.getByTestId('restore-manual-secret-input');
                    const manual = page.getByTestId('restore-open-manual');
                    await expect(recovery.or(manual).filter({ visible: true }).first()).toBeVisible();
                    if (await manual.isVisible()) await manual.click();
                    await recovery.fill(formatRecoveryKey(fixture.accountSigningSeed));
                    await page.getByTestId('restore-manual-submit').click();
                    await expect(page.getByTestId('home-hub').or(page.getByTestId('session-list-content'))
                        .filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
                    if (phone) {
                        await page.getByTestId('phone-launcher-button').filter({ visible: true }).tap();
                        await page.getByTestId('compact-app-destination:plugins').filter({ visible: true }).tap();
                    } else {
                        await gotoCommittedWithRetries(page, withQaUiBase(app, '/plugins'));
                    }
                    const section = page.getByTestId(placement).filter({ visible: true }).first();
                    const all = page.getByTestId(/^store\.discover\.directory:group:.*:action$/).filter({ visible: true }).first();
                    const controls = page.getByTestId(/^store\.discover\.directory\..*\.add\.add$/).filter({ visible: true });
                    await expect(section).toBeVisible({ timeout: 180_000 });
                    await expect(all).toBeVisible({ timeout: 60_000 });
                    await expect(controls.first()).toBeVisible({ timeout: 60_000 });
                    await expect.poll(() => new URL(page.url()).pathname).toBe('/plugins');
                    const allEdge = await all.evaluate(node => node.getBoundingClientRect().right);
                    const glyphEdges = await controls.locator('svg').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().right));
                    expect(glyphEdges.length).toBeGreaterThan(0);
                    const gap = allEdge - Math.max(...glyphEdges);
                    expect(bundleResponses).toBeGreaterThan(0);
                    expect(await page.evaluate(() => ({ width: innerWidth, ratio: devicePixelRatio }))).toEqual({ width, ratio: 2 });
                    await testInfo.attach('directory geometry', { contentType: 'application/json', body: JSON.stringify({
                        width, colorScheme, gap, measuredGlyphs: glyphEdges.length, bundleResponses,
                    }) });
                    expect(Math.abs(gap)).toBeLessThanOrEqual(1);
                } catch (error) {
                    errors.push(error);
                } finally {
                    if (fixtureAccountConfirmed) {
                        try {
                            const deletion = await fetch(new URL('/v1/auth/account/delete', home), {
                                method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
                                body: JSON.stringify({ confirmation: 'DELETE' }),
                            });
                            const revoked = await readProfile();
                            if (deletion.status !== 200 || revoked.status !== 401) {
                                errors.push(new Error(`Fixture Account erasure returned ${deletion.status}, Profile returned ${revoked.status}`));
                            }
                        } catch {
                            errors.push(new Error('Could not verify fixture Account erasure'));
                        }
                    }
                    try {
                        await rm(cliHomeDir, { recursive: true, force: true });
                    } catch {
                        errors.push(new Error('Could not remove the disposable CLI home'));
                    }
                }
                if (errors.length === 1) throw errors[0];
                if (errors.length > 1) throw new AggregateError(errors, 'Store replay and fixture cleanup both failed');
            });
        });
    }
}
