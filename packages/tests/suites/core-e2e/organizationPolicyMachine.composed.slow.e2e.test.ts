import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

import { resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { SessionSpawnNewRpcInputSchema } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { callExactMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'core' });

it.runIf(process.platform === 'linux')('adopts the target policy from two enrolled daemons and refuses a direct launch before Session creation', async ({ onTestFinished }) => {
    const workspace = run.testDir('organization-policy-machine');
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    onTestFinished(() => postgres.stop());
    const fixture = await startTeamSetupFFixture({ testDir: workspace, daemonAuthentication: 'existing-terminal',
        serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl } });
    onTestFinished(() => fixture.stop());
    const account = await fixture.createAccount('machine-policy-owner');
    const preload = join(workspace, 'read-policy.mjs');
    // Change only the OS file-location boundary inside the new daemon.
    // The real reader still opens, parses and evaluates each test document.
    await writeFile(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const read = fs.readFileSync;
const fixedPolicyPath = ${JSON.stringify(resolveOrganizationPolicyFilePath('linux'))};
fs.readFileSync = function(path, ...args) {
    return read.call(this, path === fixedPolicyPath ? process.env.TEST_MACHINE_POLICY_DOCUMENT : path, ...args);
};
syncBuiltinESMExports();
`);
    const capabilityByMachine = [['Restrictive', { permissionCeiling: 'default' }], ['Unrestricted', {}]] as const;
    const machines = [];
    for (const [organization, limits] of capabilityByMachine) {
        const policyDocument = join(workspace, `${organization}.json`);
        await writeFile(policyDocument, JSON.stringify({ schemaVersion: 3, organization, limits }));
        const machine = await fixture.enrollDaemon(account, { env: {
            NODE_OPTIONS: [fixture.sourceOptions, '--import', pathToFileURL(preload).href].join(' '),
            TEST_MACHINE_POLICY_DOCUMENT: policyDocument,
        } });
        await fixture.assertKnownGoodMachineControl(account, machine);
        await expect(account.execute('policy.show', { machineId: machine.target.machineId })).resolves.toMatchObject({
            ok: true, result: { status: 'loaded', source: { kind: 'file' }, policy: { organization } },
        });
        machines.push(machine);
    }
    const [restricted, permitted] = machines;
    const createRequest = (machine: typeof restricted) => ({
        executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        permissionMode: 'yolo', approvalProfileId: null,
        connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    });

    const allowed = await account.execute('session.spawn_new', createRequest(permitted));
    expect(allowed).toMatchObject({ ok: true, result: { type: 'success' } });
    const sessionCount = () => postgres.sql('happier', 'SELECT count(*) FROM "Session";');
    const sessionsAfterAllowed = await sessionCount();
    const denied = await account.execute('session.spawn_new', createRequest(restricted));
    expect(denied).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling', details: {
        type: 'error', retryable: false, launchError: { policyPath: 'limits.permissionCeiling' },
    } });
    await expect(callExactMachineRpc({
        credentials: account.credentials, machineId: restricted.target.machineId, serverUrl: fixture.actionServerApiUrl,
        method: RPC_METHODS.SESSION_SPAWN_NEW,
        request: SessionSpawnNewRpcInputSchema.parse({ ...createRequest(restricted), creationKey: 'manual:plan04-policy-direct' }),
    })).resolves.toMatchObject({ type: 'error', code: 'permission_exceeds_ceiling', retryable: false,
        launchError: { policyPath: 'limits.permissionCeiling' } });
    expect(await sessionCount()).toBe(sessionsAfterAllowed);

}, 0);
