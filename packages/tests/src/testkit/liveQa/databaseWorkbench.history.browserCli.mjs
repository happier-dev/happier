/**
 * Signed CLI and mounted Database Workbench History on a standalone engine.
 *
 * ./apps/stack/bin/hstack-exec --allow-target --target=WORKER -- \
 *   env HAPPIER_STACK_STORAGE_DIR=/worker/seat-stack-state \
 *   TSX_TSCONFIG_PATH=apps/cli/tsconfig.runtime.json node \
 *   --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *   packages/tests/src/testkit/liveQa/databaseWorkbench.history.browserCli.mjs \
 *   --bed-url=https://APP --home-url=https://HOME --home-id=HOME_ID --loaded-sha=OBSERVED_SHA \
 *   --daemon-stack=/worker/seat-stack-state/daemon-stack --home-stack=APP_SEAT_STACK \
 *   --app-asset=/path/to/the/served/entry.js \
 *   --engine=POSTGRES_MYSQL_OR_SQLITE
 *
 * For a mutable App entry, also pass --app-asset-sri=sha256-BASE64.
 * Use the matching prepared daemon on the worker. Use --recovery-only to verify
 * row 7's successful-entry replay independently of Clear and draft reopen.
 */
import assert from 'node:assert/strict';

import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { replayHistory } from './databaseWorkbenchHistory.ts';

const config = databaseWorkbenchConfiguration({ engine: { type: 'string' }, 'recovery-only': { type: 'boolean' } });
const { engine, 'recovery-only': recoveryOnly } = config.values;
assert.ok(['postgres', 'mysql', 'sqlite'].includes(engine), 'Choose --engine=postgres, mysql, or sqlite');

async function replay(resources) {
    const { home, homeId, signed, accountId, installationId, testDir } = resources;
    const report = (step, fields) => console.log(JSON.stringify({ step, ...fields }));
    report('bed', { app: config.app, homeId, sha: config.values['loaded-sha'], engine });
    const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
    const action = async (id, input) => unwrap(await resources.action(id, input));
    const openProject = input => {
        const id = 'projects.open';
        return resources.reviewed(id, resources.action(id, input, { change: true }).then(unwrap), args => args?.serverId === homeId
            && args?.machineId === signed.machineId && args?.source?.kind === 'folder'
            && args.source.path === input.source.path && args?.materialization?.kind === 'attach');
    };
    const browserStep = exercise => resources.browserStep(async (page, open) => {
        await exercise(page, async path => {
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open(path),
            ]);
            assert.equal((await profile.json()).id, accountId);
        });
    });
    await replayHistory({ serverId: homeId, machineId: signed.machineId, accountId, installationId, testDir,
        engine, recoveryOnly, action, openProject, browserStep, report });
}

if (config.values['check-config']) console.log(`Database Workbench History configuration valid for ${engine}`);
else await withDatabaseWorkbenchAccount(config, replay);
