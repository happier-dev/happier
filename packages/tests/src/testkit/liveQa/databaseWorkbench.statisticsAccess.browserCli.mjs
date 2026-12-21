/**
 * R23 F4 Statistics access on a shared source App and its matched Home and daemon.
 * Run through the routed playwright-ui lane with the shared DBW bed flags.
 */
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { DATABASE_STATS_ENABLE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload.ts';
import { createTestAccountRecoveryAuth, createTestAuth } from '../auth.ts';
import { pairRecoveryMachineFixture } from '../recoveryMachinePairing.ts';
import { runCliJson } from '../uiE2e/cliJson.ts';
import {
    createDatabaseWorkbenchAccountFixture,
    databaseWorkbenchConfiguration,
    retireDatabaseWorkbenchEnvironment,
    withDatabaseWorkbenchAccount,
} from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { withDatabaseWorkbenchStatisticsEnvironment } from './databaseWorkbenchStatisticsEnvironment.ts';

const config = databaseWorkbenchConfiguration({ journey: { type: 'string' } });
const journey = config.values.journey ?? 'statistics-access';
assert(['statistics-access', 'statistics-preload'].includes(journey), 'Unsupported Statistics journey');
assert.match(config.values['home-id'] ?? '', /^srv_[A-Za-z0-9_-]+$/u);

const report = (stage, evidence = {}) =>
    console.log(JSON.stringify({ journey, stage, ...evidence }));

async function assertDistinctRequesterRefused(fixture, { target, assertUnchanged }) {
    const { home, env, app, spec } = fixture;
    const requester = await createDatabaseWorkbenchAccountFixture();
    let auth;
    let accountId;
    let machineId;
    const cli = (label, args, stdin) => runCliJson({
        testDir: requester.testDir, cliHomeDir: requester.cliHome, serverUrl: home, webappUrl: app,
        cliLaunchSpec: spec, env: { ...env, HAPPIER_HOME_DIR: requester.cliHome },
        label, args: [...args, '--json'], stdin, acceptedExitCodes: [1],
    });
    try {
        auth = await createTestAuth(home);
        accountId = readAccountIdFromToken(auth.token);
        assert(accountId && accountId !== fixture.accountId, 'The requester must be a distinct signed Account');
        auth = await createTestAccountRecoveryAuth(home, auth);
        const signed = await pairRecoveryMachineFixture({
            homeUrl: home, cliHome: requester.cliHome, accountId, recoverySeed: auth.accountSigningSeed,
            async login(args, stdin) {
                const login = await cli('statistics requester recovery', args, stdin);
                assert.equal(login.ok, true, 'The distinct requester must sign in through recovery');
                return login.data;
            },
        });
        assert.notEqual(signed.machineId, fixture.signed.machineId);
        machineId = signed.machineId;
        const refused = await cli('statistics requester approval refusal', [
            'actions', 'invoke', DATABASE_STATS_ENABLE_ACTION_ID_V1, '--server-id', signed.serverId,
            '--machine-id', fixture.signed.machineId, '--yes',
            '--input-json', JSON.stringify({ operation: 'stats.enable', target }),
        ]);
        assert.equal(refused.kind, 'actions_invoke');
        assert.equal(refused.ok, false, 'The distinct Account must be refused for the exact Statistics target');
        assert.equal(readActionErrorCodeV1(refused.error), 'target_unavailable');
        await assertUnchanged();
        report('requester refused', { code: 'target_unavailable', extensionCount: 0 });
    } finally {
        const retireAccount = auth && (async () => {
            const headers = { authorization: 'Bearer ' + auth.token, 'content-type': 'application/json' };
            const revoke = machineId === undefined ? undefined : await fetch(
                new URL('/v1/machines/' + encodeURIComponent(machineId) + '/revoke', home),
                { method: 'POST', headers, body: '{}' },
            ).then(response => response.status, () => undefined);
            const erased = await fetch(new URL('/v1/auth/account/delete', home), {
                method: 'POST', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
            });
            assert.equal(erased.status, 200);
            assert.equal((await fetch(new URL('/v1/account/profile', home), { headers })).status, 401);
            if (machineId !== undefined) assert.equal(revoke, 200, 'The distinct requester Machine must be revoked');
        });
        if (!await requester.finish({ accountId, retireAccount })) process.exitCode = 1;
        else if (retireAccount) report('requester retired');
    }
}

async function replay(resources) {
    const { homeId: serverId, signed, accountId, installationId } = resources;
    const reviewed = (id, input, onMachine = true, wait = false) => resources.reviewed(
        id, resources.action(id, input, { onMachine, change: true, wait }).then(value =>
            value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value),
        args => Object.entries(input).every(([key, value]) => isDeepStrictEqual(args?.[key], value)),
    );
    const mounted = exercise => resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        await exercise(page, open);
    }, { restoreAccount: true });

    await withDatabaseWorkbenchStatisticsEnvironment({
        serverId, machineId: signed.machineId, accountId, installationId, reviewed, mounted, report,
        retireEnvironment: target => retireDatabaseWorkbenchEnvironment(resources, target),
    }, journey === 'statistics-preload' ? { kind: 'retained-preload' } : {
        kind: 'access',
        beforeEnable: context => assertDistinctRequesterRefused(resources, context),
    });
}

if (config.values['check-config']) {
    report('configuration parsed');
} else {
    await withDatabaseWorkbenchAccount(config, replay);
    if (!process.exitCode) report('pass', { revision: config.values['loaded-sha'] });
}
