import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stopDaemonFromHomeDir } from '../daemon/daemon.ts';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { openReceiptSession } from './databaseWorkbenchFindingBriefSession.mjs';
import { replayPagesEntry, withPagesEntryFixture } from './databaseWorkbenchPagesEntry.ts';
import { captureDatabaseWorkbenchRail } from './databaseWorkbenchPagesRail.ts';
import { replayPagesConsole, replayPagesRowDetail, replayPagesUnavailable } from './databaseWorkbenchPages.ts';

const config = databaseWorkbenchConfiguration({
    journey: { type: 'string', default: 'pages-console' },
    'rail-frames': { type: 'string' },
    'rail-app-revision': { type: 'string' },
});
const journey = config.values.journey;
assert(['pages-console', 'pages-unavailable', 'pages-row-detail', 'pages-workspace', 'pages-session',
    'pages-workspace-rail', 'pages-session-rail'].includes(journey), 'Unknown Pages journey');
const railScope = journey === 'pages-workspace-rail' ? 'project' : journey === 'pages-session-rail' ? 'session' : undefined;
if (railScope) {
    assert(isAbsolute(config.values['rail-frames'] ?? ''), 'Pass an absolute rail evidence directory');
    assert.match(config.values['rail-app-revision'] ?? '', /^[a-f0-9]{40}$/u, 'Pass the observed carrying App revision');
}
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
    if (railScope || journey === 'pages-workspace' || journey === 'pages-session') {
        const entry = journey === 'pages-workspace' || railScope === 'project' ? 'workspace' : 'session';
        const invoke = async (id, input) => {
            const result = await resources.reviewed(id, resources.action(id, input, { change: true }),
                args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value)));
            return result?.liveExecution?.result ?? result?.execution?.result ?? result?.value ?? result?.result ?? result;
        };
        const openSession = (root, title) => openReceiptSession(resources, { root, title, invoke });
        const fixture = { home, serverId: homeId, machineId: signed.machineId, accountId,
            installationId, testDir, reviewed, action: resources.action, openSession, report };
        if (railScope) {
            report('pages-rail-runtime', {
                app: config.app, home, homeId, appRevision: config.values['rail-app-revision'],
                homeRevision: config.values['home-loaded-sha'] ?? config.values['loaded-sha'],
                daemonRevision: resources.capture.sourceCapture.revision,
                appAsset: config.values['app-asset'], appAssetSri: config.values['app-asset-sri'],
                daemonRuntime: resources.capture.identity, journey,
            });
            await withPagesEntryFixture(fixture, {
                entry, includeNeighbor: true, onNativeRead: database => report('pages-rail-native-read', { scope: railScope, database }),
            }, async ({ path, sessionTitle, databases }) => {
                const names = databases.map(({ name }) => name);
                await resources.browserStep(async (page, open) => {
                    await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
                    report('pages-rail-browser-restored', { scope: railScope });
                    await captureDatabaseWorkbenchRail({
                        path, sessionTitle, names, page, report,
                        scope: railScope, output: config.values['rail-frames'],
                        open: async path => {
                            const navigation = await open(path);
                            assert(navigation?.ok(), 'The real App route loaded');
                            report('pages-rail-browser-entry', { scope: railScope, status: navigation.status() });
                        },
                    });
                }, { restoreAccount: true });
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
