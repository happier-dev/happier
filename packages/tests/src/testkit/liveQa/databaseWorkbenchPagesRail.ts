import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';

type MountedScope = 'project' | 'session';

export async function captureDatabaseWorkbenchRail({
    path, sessionTitle, names, scope, output, page, open, report,
}: {
    path: string;
    sessionTitle: string | undefined;
    names: readonly string[];
    scope: MountedScope;
    output: string;
    page: Page;
    open: (path: string) => Promise<void>;
    report: (step: string, fields: object) => void;
}) {
    assert.equal(names.length, 2);
    assert.notEqual(names[0], names[1]);
    await mkdir(output, { recursive: true });
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
            await open(path);
            if (sessionTitle) await page.getByText(sessionTitle, { exact: true }).filter({ visible: true }).first().waitFor();
            await checkRailAccess({ page, path, open, scope, viewport, colorScheme, output, names, report });
        }
    }
}

async function checkRailAccess(input: {
    page: Page;
    path: string;
    open: (path: string) => Promise<void>;
    scope: MountedScope;
    viewport: { width: number; height: number };
    colorScheme: 'light' | 'dark';
    output: string;
    names: readonly string[];
    report: (step: string, fields: object) => void;
}) {
    const { page, path, open, scope, viewport, colorScheme, output, names, report } = input;
    const [selectedName, neighborName] = names;
    assert(selectedName && neighborName);
    const phone = viewport.width === 390;
    const destination = `plugin:${DATABASE_PLUGIN_ID_V1}:${scope === 'project' ? 'insights-project-rail' : 'database-session-rail'}`;
    const rail = scope === 'project' ? 'project-rightpanel-action' : 'session-action-rail';
    const phoneBar = `${scope}-cockpit`;
    const visible = (locator: Locator) => locator.filter({ visible: true }).first();
    const button = (name: string | RegExp) => visible(page.getByRole('button', { name, exact: typeof name === 'string' }));
    const access = button(/^(Read only|Can edit)$/);
    const picker = button('Choose a database');
    const chosen = visible(page.getByRole('menuitemradio', { name: selectedName, checked: true }));
    // A Project's plugin sidebar tabs exist on desktop and tablet only. On a phone, a person opens the database from
    // Dev servers; its page starts with the same identity and access word, and Insights is a row there.
    const fromDevServers = phone && scope === 'project';
    if (fromDevServers) {
        await openPhoneInsights(neighborName);
        await open(path);
        await openPhoneDatabase(selectedName);
    } else {
        await openRailTab();
    }

    async function openPhoneDatabase(name: string) {
        const databases = visible(page.getByRole('group', { name: 'Databases', exact: true }));
        await visible(databases.getByRole('button').filter({ has: page.getByText(name, { exact: true }) })).click();
        await expect(databases).toBeHidden();
        await visible(page.getByText(name, { exact: true })).waitFor();
        await access.waitFor();
    }

    async function openPhoneInsights(name?: string) {
        if (name) await openPhoneDatabase(name);
        await button('Insights').click();
        await visible(page.getByTestId('database.insights.header')).waitFor();
        report('pages-phone-insights', { scope, viewport, colorScheme, database: name ?? selectedName });
    }

    async function openRailTab() {
        const launch = phone
            ? visible(page.getByTestId(`${scope}-phone-page-strip:${destination}`)
                .or(page.getByTestId(`${phoneBar}-tab-${destination}`)).or(page.getByTestId(`${phoneBar}-more-item:${destination}`)))
            : visible(page.getByTestId(`${rail}:${destination}`).or(page.getByTestId(`${rail}:overflow:${destination}`)));
        const more = visible(page.getByTestId(phone ? `${phoneBar}-tab-more` : `${rail}:more`));
        const showSidebar = button('Open right sidebar');
        await (phone ? launch.or(more) : launch.or(more).or(showSidebar)).first().waitFor();
        if (!(await launch.isVisible())) {
            if (!phone && !(await more.isVisible())) await showSidebar.click();
            await launch.or(more).first().waitFor();
            if (!(await launch.isVisible())) await more.click();
        }
        await launch.click();
        await picker.waitFor();
        for (const database of [neighborName, selectedName]) {
            await picker.click();
            const option = visible(page.getByRole('menuitemradio', { name: database }));
            await option.click();
            await expect(option).toBeHidden();
            await expect(picker).toContainText(database);
        }
        await picker.click();
        await expect(chosen).toBeVisible();
        await chosen.click();
        await expect(chosen).toBeHidden();
        await expect(picker).toContainText('PostgreSQL');
        assert.equal(await picker.evaluate(element => element.querySelectorAll('button,[role="button"]').length), 0);
    }

    await expect(access).toBeVisible();
    const suffix = `${scope}-${phone ? 'phone' : 'desktop'}-${colorScheme}`;
    const capture = async (scene: string) => {
        assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
        const filename = `${scene}-${suffix}.png`;
        const screenshot = await page.screenshot({ scale: 'css', animations: 'disabled' });
        assert.deepEqual({ width: screenshot.readUInt32BE(16), height: screenshot.readUInt32BE(20) }, viewport);
        await writeFile(join(output, filename), screenshot);
        report('pages-rail-frame', { filename, scope, viewport, colorScheme, database: selectedName });
    };
    await capture('rail-identity');

    if (phone) await access.click();
    else {
        await picker.focus();
        await page.keyboard.press('Tab');
        await expect(access).toBeFocused();
        await page.keyboard.press('Enter');
    }
    const agents = visible(page.getByRole('dialog').getByRole('button', { name: /^Agents:/ }));
    await agents.waitFor();
    await expect(agents).toBeEnabled();
    await expect(chosen).toBeHidden();
    await capture('rail-access');
    if (fromDevServers) {
        await page.keyboard.press('Escape');
        await expect(agents).toBeHidden();
        await openPhoneInsights();
    }
}
