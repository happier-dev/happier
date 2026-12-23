import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { stopDaemonFromHomeDir } from '../daemon/daemon.ts';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { attestDatabaseWorkbenchRuntime, databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { openReceiptSession } from './databaseWorkbenchFindingBriefSession.mjs';
import { databaseWorkbenchFrameBasis, databaseWorkbenchFrames } from './databaseWorkbenchFrames.ts';
import { captureDatabaseWorkbenchDataGallery, captureDatabaseWorkbenchInsightsGallery, seedDatabaseWorkbenchGallery } from './databaseWorkbenchGallery.ts';
import { captureDatabaseWorkbenchSpend } from './databaseWorkbenchSpendGallery.mjs';
import { replayPagesEntry, withPagesEntryFixture } from './databaseWorkbenchPagesEntry.ts';
import { captureDatabaseWorkbenchRail } from './databaseWorkbenchPagesRail.ts';
import { replayPagesConsole, replayPagesRowDetail, replayPagesUnavailable } from './databaseWorkbenchPages.ts';

const config = databaseWorkbenchConfiguration({
    journey: { type: 'string', default: 'pages-console' },
});
const journey = config.values.journey;
assert(['pages-console', 'pages-unavailable', 'pages-row-detail', 'pages-workspace', 'pages-session',
    'pages-workspace-rail', 'pages-session-rail', 'gallery-data', 'gallery-insights', 'gallery-spend'].includes(journey), 'Unknown Pages journey');
const railScope = journey === 'pages-workspace-rail' ? 'project' : journey === 'pages-session-rail' ? 'session' : undefined;
const gallery = journey.startsWith('gallery-') ? journey.slice('gallery-'.length) : undefined;
const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));

async function replay(resources) {
    const { accountId, home, homeId, installationId, signed, testDir } = resources;
    const reviewed = (id, input) => resources.reviewed(
        id,
        resources.action(id, input, { change: true, wait: true }),
        args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value)),
    );
    if (journey === 'pages-unavailable' || journey === 'pages-row-detail') {
        const mounted = exercise => resources.browserStep(async (page, open) => {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
            await exercise(page, async (path, params) => {
                const navigation = await open(path, params);
                assert(navigation?.ok(), 'The Workbench page loaded');
            });
        }, { restoreAccount: true });
        report('bed', { app: config.app, homeId, sha: config.values['loaded-sha'], journey });
        const fixture = {
            serverId: homeId, machineId: signed.machineId, accountId, installationId, testDir, reviewed, mounted, report,
        };
        if (journey === 'pages-row-detail') {
            await replayPagesRowDetail(fixture);
            return;
        }
        const daemonHome = resources.env.HAPPIER_HOME_DIR;
        assert(daemonHome);
        await replayPagesUnavailable(fixture, () => stopDaemonFromHomeDir(daemonHome));
        return;
    }
    const mountedFrames = capture => resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        page.setDefaultTimeout(45_000);
        const frames = databaseWorkbenchFrames(databaseWorkbenchFrameBasis(config, resources.capture));
        await capture({ page, frames, open: async (path, params) => {
            const navigation = await open(path, params);
            assert(navigation?.ok(), 'The real App route loaded');
        } });
        // The frames name the App and Home of the start, so neither may have changed under them.
        await attestDatabaseWorkbenchRuntime(config);
        frames.finish();
    }, { restoreAccount: true });
    if (gallery === 'spend') {
        await captureDatabaseWorkbenchSpend(resources, { mountedFrames, report });
        return;
    }
    if (gallery || railScope || journey === 'pages-workspace' || journey === 'pages-session') {
        const entry = gallery || journey === 'pages-workspace' || railScope === 'project' ? 'workspace' : 'session';
        const invoke = async (id, input) => {
            const result = await resources.reviewed(id, resources.action(id, input, { change: true }),
                args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value)));
            return result?.liveExecution?.result ?? result?.execution?.result ?? result?.value ?? result?.result ?? result;
        };
        const openSession = (root, title) => openReceiptSession(resources, { root, title, invoke });
        const fixture = { home, serverId: homeId, machineId: signed.machineId, accountId,
            installationId, testDir, reviewed, action: resources.action, openSession, report };
        if (gallery) {
            await withPagesEntryFixture(fixture, {
                entry, includeNeighbor: false, onNativeRead: database => report('gallery-native-read', { gallery, database }),
            }, async ({ path, databases: [database], sql }) => {
                const statement = input => sql(database.name, input);
                await seedDatabaseWorkbenchGallery(statement);
                await mountedFrames(mounted => gallery === 'data'
                    ? captureDatabaseWorkbenchDataGallery({ ...mounted, database, sql: statement,
                        stopMachine: () => stopDaemonFromHomeDir(resources.env.HAPPIER_HOME_DIR) })
                    : captureDatabaseWorkbenchInsightsGallery({ ...mounted, database, sql: statement, services: path, fixture }));
            });
            return;
        }
        if (railScope) {
            await withPagesEntryFixture(fixture, {
                entry, includeNeighbor: true, onNativeRead: database => report('pages-rail-native-read', { scope: railScope, database }),
            }, async ({ path, sessionTitle, databases }) => {
                const names = databases.map(({ name }) => name);
                await mountedFrames(mounted => captureDatabaseWorkbenchRail({ ...mounted, path, sessionTitle, names, report, scope: railScope }));
            });
            return;
        }
        report('bed', { app: config.app, homeId, sha: config.values['loaded-sha'], journey });
        const mounted = exercise => resources.browserStep(async (page, open) => {
            await exercise(page, async (path, params, ready) => {
                await open(path, params, ready);
            });
        });
        await replayPagesEntry({ ...fixture, mounted }, entry);
        return;
    }
    const mounted = exercise => resources.browserStep(async (page, open) => {
        await exercise(page, async path => {
            const [profile, navigation] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open(path),
            ]);
            assert(navigation?.ok(), 'The Workbench page loaded');
            assert.equal((await profile.json()).id, accountId);
        });
    });
    report('bed', { app: config.app, homeId, sha: config.values['loaded-sha'], journey: 'pages-console' });
    await replayPagesConsole({
        serverId: homeId, machineId: signed.machineId, accountId, installationId, testDir, reviewed, mounted, report,
    });
}

if (config.values['check-config']) report('configuration-ok', { journey });
else await withDatabaseWorkbenchAccount(config, replay);
