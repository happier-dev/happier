import { strict as assert } from 'node:assert';
import { expect, type Locator, type Page } from '@playwright/test';
import type { DatabaseWorkbenchFrames } from './databaseWorkbenchFrames';
import { waitForCompactServicesAppsRow } from './databaseWorkbenchPages';

type OpenPage = (path: string, params?: Record<string, string>, ready?: () => Promise<void>) => Promise<void>;
type EnvironmentPagesFixture = {
    environmentId: string;
    projectSourceId: string;
    name: string;
    projectName: string;
    home: string;
    accountId: string;
    databaseService: string;
    mounted: (step: (page: Page, open: OpenPage) => Promise<void>) => Promise<void>;
    report: (step: string, fields: object) => void;
};
type EnvironmentPagesJourney = 'apps-row' | 'apps-check' | 'environment-back';

/** Exercise the Apps row and the database return path from the signed Environment. */
export async function replayEnvironmentPages(
    fixture: EnvironmentPagesFixture,
    journey: EnvironmentPagesJourney,
    { phoneOnly = false, frames, databaseName, checkName }: Readonly<{
        phoneOnly?: boolean;
        /** Take the acceptance frames on the way. */
        frames?: DatabaseWorkbenchFrames;
        /** What the database's own workspace tab must say. */
        databaseName?: string;
        /** The failing saved check the Apps row must name. */
        checkName?: string;
    }> = {},
) {
    const { environmentId, projectSourceId, name, projectName, home, accountId, databaseService, mounted, report } = fixture;
    await mounted(async (page, open) => {
        const visible = (locator: Locator) => locator.filter({ visible: true }).first();
        const button = (label: string | RegExp) => visible(page.getByRole('button', { name: label, exact: true }));
        const appsRow = visible(page.getByTestId(`all-deployments.row.${environmentId}`).and(page.getByRole('button', { name })));
        const database = visible(page.getByTestId(`project-deployments.environment.data.database.${databaseService}`));
        const overview = visible(page.getByTestId('project-deployments.database.query'));
        const nativeBack = visible(page.getByTestId('project-deployments.database.back'));
        const back = visible(nativeBack.or(button(/^(?:Back|Go back|Back to .*)$/i)));
        const rail = (title: string) => visible(button(title).or(page.getByRole('button').filter({
            has: page.getByText(title, { exact: true }),
        })));
        const insights = rail('Insights');
        const consoleTab = rail('Console');
        const editor = visible(page.locator('.monaco-editor'));
        const statements = visible(page.getByRole('tab', { name: 'Statements', exact: true })
            .or(page.getByRole('radio', { name: 'Statements', exact: true })).or(button('Statements')));
        const assertEnvironment = async () => {
            await expect(database).toBeVisible();
            const url = new URL(page.url());
            assert.equal(url.pathname, `/deployments/${encodeURIComponent(projectSourceId)}`);
            assert.equal(url.searchParams.get('deploymentEnvironment'), environmentId);
        };
        let provedProfile = false;
        const openAppsRow = async (phone: boolean) => {
            const openList = () => open('/projects/deployments', undefined, async () => {
                if (phone) await waitForCompactServicesAppsRow(page, appsRow);
                else await appsRow.waitFor();
            });
            if (provedProfile) {
                await openList();
            } else {
                const [profile] = await Promise.all([
                    page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                        && new URL(response.url()).pathname === '/v1/account/profile'),
                    openList(),
                ]);
                assert.equal((await profile.json()).id, accountId);
                provedProfile = true;
            }
        };
        const phoneViewport = { width: 390, height: 844 };
        const viewports = phoneOnly ? [phoneViewport] : [{ width: 1440, height: 900 }, phoneViewport];
        for (const viewport of viewports) {
            const phone = viewport.width === 390;
            await page.setViewportSize(viewport);
            for (const colorScheme of ['light', 'dark'] as const) {
                await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
                await openAppsRow(phone);
                const variant = { size: phone ? 'phone' : 'desktop', theme: colorScheme } as const;
                if (journey === 'apps-check') {
                    assert(checkName);
                    const degraded = appsRow.and(page.getByRole('button', { name: /\bDegraded\b/iu })).and(page.getByRole('button', { name: checkName }));
                    await degraded.waitFor({ timeout: 120_000 });
                    await frames?.frame(page, 'apps-ap4', variant, { anchor: degraded, observed: { checkName } });
                    report('apps-degraded-check-row', { viewport, colorScheme, environmentId });
                    continue;
                }
                if (journey === 'apps-row') {
                    await expect(appsRow.and(page.getByRole('button', { name: projectName }))).toBeVisible();
                    await frames?.frame(page, 'apps-ap2', variant, { anchor: appsRow });
                    report('apps-exact-environment-row', { viewport, colorScheme, environmentId });
                    continue;
                }
                await appsRow.click();
                await assertEnvironment();
                await database.click();
                await overview.or(consoleTab).or(editor).first().waitFor();
                if (await overview.isVisible()) await overview.click();
                await consoleTab.or(editor).first().waitFor();
                if (!await editor.isVisible()) await consoleTab.click();
                await editor.waitFor();
                const loader = await page.request.get(new URL('/monaco/vs/loader.js', page.url()).href);
                assert(loader.ok() && (await loader.text()).includes('require'));
                if (databaseName && !phone) {
                    const tab = visible(page.getByTestId(/^workspace-tab-(?!close-)/u).filter({ hasText: databaseName }));
                    await tab.waitFor();
                    await frames?.frame(page, 'environment-tab', variant, { anchor: tab, observed: { tab: databaseName } });
                }
                if (phone) await back.click();
                else await rail('Overview').click();
                await insights.click();
                await statements.waitFor();
                if (phone) {
                    await back.click();
                    await insights.waitFor();
                    await frames?.frame(page, 'environment-back', variant, { anchor: insights });
                    await back.click();
                    await expect(overview).toBeVisible();
                    await nativeBack.click();
                } else {
                    await rail('Overview').click();
                    await expect(insights).toBeVisible();
                    await frames?.frame(page, 'environment-back', variant, { anchor: insights });
                    await openAppsRow(phone);
                    await appsRow.click();
                }
                await assertEnvironment();
                report('environment-back-returned', { viewport, colorScheme, environmentId, nativeOverview: phone });
            }
        }
    });
}
