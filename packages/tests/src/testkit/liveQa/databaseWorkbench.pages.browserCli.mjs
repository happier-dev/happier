import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { stopDaemonFromHomeDir } from '../daemon/daemon.ts';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { replayPagesConsole, replayPagesRowDetail, replayPagesUnavailable } from './databaseWorkbenchPages.ts';

const config = databaseWorkbenchConfiguration({ journey: { type: 'string', default: 'pages-console' } });
const journey = config.values.journey;
assert(['pages-console', 'pages-unavailable', 'pages-row-detail'].includes(journey), 'Unknown Pages journey');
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
