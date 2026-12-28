import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

import { resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { SessionSpawnNewRpcInputSchema } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { callExactMachineRpc } from '../../../../apps/cli/src/session/transport/rpc/machineRpc';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';
import { FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'core' });

it.runIf(process.platform === 'linux')('enforces the target Machine permission ceiling at launch and when changing a running Session', async ({ onTestFinished }) => {
    const workspace = run.testDir('organization-policy-machine');
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    onTestFinished(() => postgres.stop());
    const fixture = await startTeamSetupFFixture({ testDir: workspace,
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

    const restrictedStart = await account.execute('session.spawn_new', { ...createRequest(restricted), permissionMode: 'default' });
    if (!allowed.ok || !restrictedStart.ok) throw new Error('Expected both Session launch controls to succeed');
    const unrestrictedSession = SessionSpawnNewActionResultV1Schema.parse(allowed.result);
    const restrictedSession = SessionSpawnNewActionResultV1Schema.parse(restrictedStart.result);
    if (unrestrictedSession.type !== 'success' || restrictedSession.type !== 'success') {
        throw new Error('Expected both Session launches to return Session ids');
    }
    const setMode = ({ sessionId }: { sessionId: string }, permissionMode: string) =>
        account.execute(SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, { sessionId, permissionMode }, {
            externalActionTarget: { kind: 'session', sessionId },
        });
    await expect(setMode(restrictedSession, 'default')).resolves.toMatchObject({ ok: true });
    await expect(setMode(restrictedSession, 'read-only')).resolves.toMatchObject({ ok: true });
    await expect(setMode(restrictedSession, 'default')).resolves.toMatchObject({ ok: true });
    await expect(setMode(restrictedSession, 'yolo')).resolves.toMatchObject({
        ok: false, errorCode: 'permission_exceeds_ceiling', effectAttempted: false,
        details: { field: 'limits.permissionCeiling' },
    });
    const withoutCeiling = await setMode(unrestrictedSession, 'yolo');
    expect(withoutCeiling, JSON.stringify(withoutCeiling)).toMatchObject({ ok: true });

    await account.withPersonActionClient(async execute => {
        const { sessionId } = restrictedSession;
        const setModeInApp = (permissionMode: string) => execute(SESSION_PERMISSION_MODE_SET_ACTION_ID_V1,
            { sessionId, permissionMode, applyTiming: 'immediate' }, { externalActionTarget: { kind: 'session', sessionId } });
        const belowCeiling = await setModeInApp('read-only');
        expect(belowCeiling, JSON.stringify(belowCeiling)).toMatchObject({ ok: true });
        await expect(setModeInApp('yolo')).resolves.toMatchObject({
            ok: false, errorCode: 'permission_exceeds_ceiling', effectAttempted: false,
            details: { field: 'limits.permissionCeiling' },
        });
    }, { surface: 'coreAction' });

    // A stopped Session keeps the choice, and its next start checks it: one saved above the limit while it was
    // stopped, and one from before its computer had a limit. Neither runs until the mode is within the limit.
    // Only the person starts a Session again after a Stop.
    const isActive = async (sessionId: string) =>
        (await fetchSessionV2(fixture.server.baseUrl, account.auth.token, sessionId)).active;
    const stop = async (sessionId: string) => {
        await expect(account.execute('session.stop', { sessionId })).resolves.toMatchObject({ ok: true });
        await waitFor(async () => !(await isActive(sessionId)),
            { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session stops at Home' });
    };
    const reopen = (sessionId: string) => account.withPersonActionClient(execute =>
        execute('session.open', { sessionId, intent: 'resume' }), { surface: 'coreAction' });
    const startsOnlyWithinLimit = async ({ sessionId }: { sessionId: string }) => {
        const refused = await reopen(sessionId);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
        expect(JSON.stringify(refused)).toContain('limits.permissionCeiling');
        expect(await isActive(sessionId)).toBe(false);
        await expect(setMode({ sessionId }, 'read-only')).resolves.toMatchObject({ ok: true });
        const started = await reopen(sessionId);
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
        await waitFor(() => isActive(sessionId), { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Session starts again' });
        expect(await account.readSessionMetadata(sessionId)).toMatchObject({ permissionMode: 'read-only' });
    };
    await stop(restrictedSession.sessionId);
    await expect(setMode(restrictedSession, 'yolo')).resolves.toMatchObject({ ok: true });
    await startsOnlyWithinLimit(restrictedSession);

    // The Session goes on while Happier is off on its computer. Nobody there can check the limit, so nothing is saved.
    const readSaved = async () => {
        const { active, metadataVersion } = await fetchSessionV2(fixture.server.baseUrl, account.auth.token, unrestrictedSession.sessionId);
        return { active, metadataVersion };
    };
    await permitted.restart(async () => {
        const before = await readSaved();
        expect(before.active).toBe(true);
        const unreachable = await setMode(unrestrictedSession, 'read-only');
        expect(unreachable, JSON.stringify(unreachable)).toMatchObject({ ok: false, details: { reason: 'machine_offline' } });
        expect(await readSaved()).toEqual(before);
    });

    await stop(unrestrictedSession.sessionId);
    await permitted.restart(() => writeFile(join(workspace, 'Unrestricted.json'), JSON.stringify({
        schemaVersion: 3, organization: 'Unrestricted', limits: { permissionCeiling: 'default' } })));
    await startsOnlyWithinLimit(unrestrictedSession);
});
