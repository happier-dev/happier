// App design QA runs test:ui:e2e for this file with HAPPIER_QA_FIRST_OPEN_UI_URL or HAPPIER_QA_STACK_RUNTIME_JSON_PATH set for a named disposable Stack.
import { mkdir, rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { SessionListResultSchema } from '@happier-dev/protocol/sessions/control/listResult';

import { browserSandbox } from '../../scripts/playwrightRunnerTestApi.mjs';
import { withQaUiBase } from '../../../../scripts/qa/resolveQaUiUrl.mjs';
import { prepareFirstOpenExternalFixture, resolveFirstOpenExternalFixture } from '../../src/testkit/uiE2e/firstOpenFixtureTarget';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { gotoCommittedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { resolveCanonicalServerIdForUi } from '../../src/testkit/uiE2e/sessionFoldersDrag';

const target = resolveFirstOpenExternalFixture(process.env);
let account: { baseUrl: string; token: string } | undefined;

test.use({
    ...secretBearingBrowserCapturePolicy,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1440, height: 900 },
    launchOptions: { ...browserSandbox, args: ['--enable-unsafe-swiftshader'] },
});
test.afterEach(async ({ request }) => {
    if (!account) return;
    const { baseUrl, token } = account;
    account = undefined;
    const headers = { authorization: `Bearer ${token}` };
    const deleted = await request.post(new URL('/v1/auth/account/delete', baseUrl).href, {
        headers, data: { confirmation: 'DELETE' },
    });
    const profile = await request.get(new URL('/v1/account/profile', baseUrl).href, { headers });
    expect(deleted.status(), 'Disposable Account deletion').toBe(200);
    expect(profile.status(), 'Deleted Account bearer').toBe(401);
});

for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`desktop Bot Row ${colorScheme}`, () => {
        test.use({ colorScheme, deviceScaleFactor: 2, reducedMotion: 'reduce' });

        test('firstOpen.05.F1 keeps the first Project heading below the Bot Row', async ({ page }, testInfo) => {
            test.setTimeout(420_000);
            test.skip(!target?.uiUrl, 'Requires an explicit disposable Account QA App URL');
            if (!target?.uiUrl) return;
            const { appUrl: uiBaseUrl, homeUrl: baseUrl } = await prepareFirstOpenExternalFixture(target);
            const appOrigin = new URL(uiBaseUrl).origin;
            let bundleResponses = 0;
            page.on('response', response => {
                const url = new URL(response.url());
                if (url.origin === appOrigin && url.pathname.endsWith('.bundle') && response.ok()) bundleResponses++;
            });
            const fixture = await createTestAuth(baseUrl);
            account = { baseUrl, token: fixture.token };
            const cliHomeDir = testInfo.outputPath('cli-home');
            await mkdir(cliHomeDir, { recursive: true, mode: 0o700 });
            try {
                const seeded = await seedCliAuthForTestAccount({ cliHome: cliHomeDir, serverUrl: baseUrl, auth: fixture, mode: 'legacy' });
                const project = 'shellqa';
                const metadata = { path: `/work/${project}`, homeDir: '/work', flavor: 'claude' };
                const seed = (name: string, bot?: { kind: 'bot' }) => createSessionWithCiphertexts({ baseUrl, token: fixture.token,
                    metadataCiphertextBase64: encryptLegacyBase64({ ...metadata, name, ...(bot && { bot }) }, fixture.accountSigningSeed),
                });
                const lead = await seed('QA lead');
                const bot = await seed('QA Shell Row Bot', { kind: 'bot' });
                const reply = await runCliJson({
                    testDir: testInfo.outputDir, cliHomeDir, serverUrl: baseUrl, webappUrl: uiBaseUrl, env: process.env,
                    label: 'bot-project-session-list', launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
                    args: ['session', 'list', '--json', '--server-id', seeded.serverId],
                });
                expect(reply.ok, 'The signed CLI lists the two seeded Sessions').toBe(true);
                const { sessions } = SessionListResultSchema.parse(reply.data);
                expect(sessions).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: lead.sessionId, path: metadata.path }),
                    expect.objectContaining({ id: bot.sessionId, bot: { kind: 'bot' } }),
                ]));
                await gotoCommittedWithRetries(page, withQaUiBase(uiBaseUrl, '/'));
                await expect(page.getByTestId('welcome-decision-panel')).toBeVisible({ timeout: 360_000 });
                await expect(page.getByTestId('welcome-auth-loading')).toBeHidden();
                await page.getByTestId('welcome-scan-existing-home').click();
                const input = page.getByTestId('restore-manual-secret-input');
                const manual = page.getByTestId('restore-open-manual');
                await expect(input.or(manual).filter({ visible: true }).first()).toBeVisible();
                if (await manual.isVisible()) await manual.click();
                await input.fill(formatRecoveryKey(fixture.accountSigningSeed));
                await page.getByTestId('restore-manual-submit').click();
                await expect(page.getByTestId('home-hub').or(page.getByTestId('session-list-content'))
                    .filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
                if (new URL(page.url()).pathname !== '/') {
                    await page.getByTestId('app-rail:sessions').or(page.getByTestId('app-sidebar-nav:sessions'))
                        .filter({ visible: true }).first().click();
                }
                await expect.poll(() => new URL(page.url()).pathname).toBe('/');
                await expect(page.getByTestId('session-list-kinds:all').filter({ visible: true }).first())
                    .toBeVisible({ timeout: 60_000 });
                const view = page.getByTestId('session-list-view-options-trigger').filter({ visible: true });
                await view.click();
                await expect(view).toHaveAttribute('aria-expanded', 'true');
                await page.getByTestId('dropdown-option-botsRail_row').filter({ visible: true }).click();
                const serverId = await resolveCanonicalServerIdForUi(baseUrl);
                const cell = page.getByTestId(`home-bot-faces.${JSON.stringify([serverId, bot.sessionId])}`).filter({ visible: true });
                await cell.scrollIntoViewIfNeeded();
                const heading = page.getByText(project, { exact: true }).filter({ visible: true }).first();
                await expect(heading).toBeVisible();
                const headingNode = await heading.elementHandle();
                const geometry = await cell.evaluate((element, headingElement) => {
                    const cellBox = element.getBoundingClientRect();
                    const text = document.createTreeWalker(headingElement, NodeFilter.SHOW_TEXT).nextNode();
                    if (!text?.parentElement) throw new Error('The rendered Project heading has no text');
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    return { width: cellBox.width, height: cellBox.height,
                        lineGap: text.parentElement.getBoundingClientRect().top - cellBox.bottom,
                        inkGap: range.getBoundingClientRect().top - cellBox.bottom };
                }, headingNode);
                expect(bundleResponses).toBeGreaterThan(0);
                expect(geometry).toMatchObject({ width: 32, height: 32 });
                expect(Math.abs(geometry.lineGap - 12)).toBeLessThanOrEqual(1);
                expect(Math.abs(geometry.inkGap - 12)).toBeLessThanOrEqual(1);
            } finally {
                await rm(cliHomeDir, { recursive: true, force: true });
            }
        });
    });
}
