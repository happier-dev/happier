import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';

import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { continueDaemonPrivateActionInputs } from '../../../../apps/cli/src/daemon/controlClient';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { decryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchAllMessages } from '../../src/testkit/sessions';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it.runIf(process.platform === 'linux')('delivers an Agent request through a real Home without persisting the value and removes the file at Session end or archive', async ({ onTestFinished }) => {
    const root = run.testDir('session-secret-request');
    const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    onTestFinished(() => database.stop());
    const fixture = await startTeamSetupFFixture({ testDir: root, daemonAuthentication: 'existing-terminal',
        serverEnv: { DATABASE_URL: database.homeDatabaseUrl } });
    onTestFinished(() => fixture.stop());
    const baseUrl = fixture.server.baseUrl;
    const account = await fixture.createAccount('command-secret-owner');
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: root, invocationId: 'command-secret',
        captureEnvironmentKeys: [], logFullStdin: false });
    const machine = await fixture.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
    const { pid, httpPort, controlToken } = machine.daemon.state;
    if (!controlToken) throw new Error('Enrolled daemon has no local control token');

    for (const retireWith of ['session.stop', 'session.archive'] as const) {
        const spawned = await account.execute('session.spawn_new', {
            executionTarget: machine.target,
            directory: { kind: 'path', path: machine.workspaceDir },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            permissionMode: 'yolo', approvalProfileId: null,
            connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
        });
        if (!spawned.ok) throw new Error(`Eligible Session launch refused with ${spawned.errorCode}`);
        const launch = SessionSpawnNewActionResultV1Schema.parse(spawned.result);
        if (launch.type !== 'success') throw new Error(`Eligible Session launch returned ${launch.type}`);
        const { sessionId } = launch;
        const request = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands' as const, variable: 'API_TOKEN' } };
        const opened = await fixture.executeSessionMcpAction(account, { sessionId, logPath: vendor.logPath }, 'secrets.request', request);
        if (!opened.ok) throw new Error(`Session request refused with ${opened.errorCode}`);
        const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(opened.result);
        const readApproval = async () => {
            const read = await account.execute('approval.request.get', { artifactId });
            if (!read.ok) throw new Error(`Approval read refused with ${read.errorCode}`);
            const { request: approval } = ApprovalRequestGetResultV1Schema.parse(read.result);
            if (!approval || approval.v !== 2) throw new Error('Expected the Agent approval with its execution origin');
            return approval;
        };
        const approval = await readApproval();
        const origin = approval.executionOriginV1;
        expect(origin).toMatchObject({ machineId: machine.target.machineId, sessionId });
        if (!origin.serverId) throw new Error('Approval omitted its Home address');
        const canary = `PLAN04_CANARY_${randomUUID().replaceAll('-', '')}`;
        const answered = await continueDaemonPrivateActionInputs({ v: 1, kind: 'action_inputs', actionId: 'secrets.request',
            artifactId, requestId: origin.requestId, request, serverId: origin.serverId,
            machineId: machine.target.machineId, accountEncryptionMode: 'e2ee',
            choices: [{ path: 'value', choice: { kind: 'once', value: canary } }],
        }, { target: { pid, httpPort, controlToken } });
        if (!answered.ok || !answered.result || typeof answered.result !== 'object'
            || !('locator' in answered.result) || typeof answered.result.locator !== 'string') {
            throw new Error(`Local continuation delivered no locator (${answered.ok ? 'invalid result' : answered.errorCode})`);
        }
        const locator = answered.result.locator;
        expect(answered.result).toMatchObject({ kind: 'delivered', variable: 'API_TOKEN' });
        expect((await lstat(locator)).mode & 0o777).toBe(0o600);
        expect(createHash('sha256').update(await readFile(locator)).digest('hex'))
            .toBe(createHash('sha256').update(canary).digest('hex'));
        const settled = await readApproval();
        expect(settled.status).toBe('executed');
        expect(JSON.stringify({ opened, answered, approval, settled }).includes(canary)).toBe(false);

        const crypto = await readDecryptedSessionMetadataV2({ baseUrl, token: account.auth.token,
            sessionId, machineKeys: [account.auth.accountMachineKey] });
        if (!crypto.selectedSecret) throw new Error('Session did not use E2EE');
        const sessionKey = crypto.selectedSecret;
        const decrypt = crypto.selectedUsesDataKeyVariant ? decryptDataKeyBase64 : decryptLegacyBase64;
        await waitFor(async () => {
            const rows = await fetchAllMessages(baseUrl, account.auth.token, sessionId);
            const messages = await Promise.all(rows.map(row => decrypt(row.content.c, sessionKey)));
            const transcript = JSON.stringify(messages);
            expect(transcript.includes(canary)).toBe(false);
            return transcript.includes(locator);
        }, { failFast: true, context: 'Session transcript received the public delivery locator' });

        const canaryHex = Buffer.from(canary).toString('hex');
        const storedCount = await database.sql('happier', `
            SELECT count(*) FROM (
                SELECT to_jsonb(entry)::text payload FROM "Artifact" entry
                UNION ALL SELECT to_jsonb(entry)::text FROM "SessionMessage" entry
                UNION ALL SELECT to_jsonb(entry)::text FROM "Session" entry
            ) AS payloads WHERE position('${canary}' in payload) > 0 OR position('${canaryHex}' in payload) > 0;`);
        expect(storedCount).toBe('0');
        const retired = await account.execute(retireWith, { sessionId });
        if (!retired.ok) throw new Error(`Session retirement refused with ${retired.errorCode}`);
        await waitFor(async () => {
            try { await lstat(locator); return false; }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; }
        }, { context: `${retireWith} removed the protected Session secret` });
        const diagnostics = await readDaemonDiagnostics(machine.daemon);
        expect(JSON.stringify(diagnostics).includes(canary)).toBe(false);
        expect((await readFile(vendor.logPath, 'utf8')).includes(canary)).toBe(false);
    }
}, 0);
