import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
    admitAgentStartV1, AutomationTriggerIdSchema, decodeBase64, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    deriveWorkflowSessionInputLocalIdV2, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import {
    openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';
import { createAuthenticatedTestApp } from '../sources/app/api/testkit/sqliteFastify';
import { automationRoutes } from '../sources/app/api/routes/automations/automationRoutes';
import { registerAccountEncryptionRoutes } from '../sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { auth } from '../sources/app/auth/auth';
import { AutomationRunTargetUnavailableError, createAutomation, runAutomationNow } from '../sources/app/automations/automationCrudService';
import { runAutomationScheduleWorkerPass } from '../sources/app/automations/automationScheduleWorker';
import { createMachinePool } from '../sources/app/machines/pools/machinePoolService';
import { listWorkflowRuns } from '../sources/app/workflows/workflowRunService';
import { db } from '../sources/storage/db';
import { createEnrolledE2eeFixtureAccount } from '../sources/testkit/accountEncryption';
import { createAutomationWorkflowRecipeFixture } from '../sources/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness } from '../sources/testkit/lightSqliteHarness';
import { createTrustedMachineInstallation } from '../sources/testkit/pluginInstallationPublisherTestkit';
import { plainPrivateLabel, prepareCurrentE2eePrivateLabelForAccount } from '../sources/testkit/privateLabelFixture';
import { createMachineContentCodec } from '../../cli/src/api/machine/machineStoredContent';
import { reloadConfiguration } from '../../cli/src/configuration';
import { startAutomationWorker } from '../../cli/src/daemon/automation/automationWorker';
import { readOrCreateInstallationIdentity } from '../../cli/src/daemon/identity/store';
import { updateMachineRegistration } from '../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { buildWorkflowActionContext, createWorkflowAcceptedAuthorizationCurrentness } from '../../cli/src/daemon/workflows/daemonRuntime';
import { createProductionWorkflowRunCoordinator } from '../../cli/src/daemon/workflows/production';
import { prepareWorkflowAcceptedWorkspaceTarget } from '../../cli/src/daemon/workflows/resolveWorkflowWorkspace';
import { createWorkflowRunStorageClient } from '../../cli/src/daemon/workflows/workflowRunStorageClient';
import { isAvailableE2eeAutomationAccountEncryptionV1, resolveAutomationWorkerAccountEncryption } from '../../cli/src/plugins/runtime/automations/automationAccountCurrentness';
import { createCliActionExecutorFromCredentials } from '../../cli/src/session/actions/createCliActionExecutorFromCredentials';

const liveScheduleCases: ReadonlyArray<{
    name: string;
    useDisplayedComputer: boolean;
    conflict: boolean;
    encrypted: boolean;
    firstComputerVanishes?: boolean;
}> = [
    { name: 'the other computer reconnects first', useDisplayedComputer: false, conflict: false, encrypted: false },
    { name: 'the displayed computer reconnects first', useDisplayedComputer: true, conflict: false, encrypted: false },
    { name: 'the other computer reconnects first on an encrypted Account', useDisplayedComputer: false, conflict: false, encrypted: true },
    { name: 'the displayed computer reconnects first on an encrypted Account', useDisplayedComputer: true, conflict: false, encrypted: true },
    { name: 'the stored workspace belongs to a different computer', useDisplayedComputer: true, conflict: true, encrypted: false },
    { name: 'the first computer vanishes before storing the snapshot', useDisplayedComputer: false, conflict: false, encrypted: false, firstComputerVanishes: true },
    { name: 'the first computer vanishes before storing the snapshot on an encrypted Account', useDisplayedComputer: false, conflict: false, encrypted: true, firstComputerVanishes: true },
];
it.each(liveScheduleCases)('settles the scheduled Run when $name', async ({ useDisplayedComputer, conflict, encrypted, firstComputerVanishes }) => {
    const homeId = `srv_${'d'.repeat(32)}`;
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-waiting-pool-', initAuth: true, initEncrypt: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
        },
    });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    let worker: ReturnType<typeof startAutomationWorker> | undefined;
    onTestFinished(async () => {
        await worker?.stop();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        try {
            await app.close();
        } finally {
            await harness.close();
            reloadConfiguration();
        }
    });
    automationRoutes(app);
    registerAccountEncryptionRoutes(app);
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    vi.stubEnv('HAPPIER_SERVER_URL', baseUrl);
    vi.stubEnv('HAPPIER_WEBAPP_URL', baseUrl);
    reloadConfiguration();

    const e2ee = encrypted ? await createEnrolledE2eeFixtureAccount() : null;
    const accountId = e2ee?.id ?? (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const token = await auth.createToken(accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const credentials = { token, encryption: e2ee?.cliEncryption ?? null };
    const resolveAccountEncryption = async (signal?: AbortSignal) => {
        const result = await resolveAutomationWorkerAccountEncryption({ token, credentials, signal });
        if (result.kind !== 'available') throw new Error('Account encryption unavailable');
        return result;
    };
    const computers = [randomUUID(), randomUUID()];
    const useComputer = (id: string) => {
        vi.stubEnv('HAPPIER_HOME_DIR', join(harness.baseDir, id));
        reloadConfiguration();
    };
    for (const machineId of computers) {
        useComputer(machineId);
        await updateMachineRegistration(current => ({ ...current, accountId, machineId,
            machineIdByAccountId: { ...current.machineIdByAccountId, [accountId]: machineId } }));
        const identity = await readOrCreateInstallationIdentity();
        await createTrustedMachineInstallation({ accountId, machineId, installationId: identity.installationId,
            keyPair: tweetnacl.sign.keyPair.fromSecretKey(Buffer.from(identity.privateKey, 'base64url')) });
        const dataKey = tweetnacl.randomBytes(32);
        const metadata = e2ee
            ? createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored({})
            : encodePlainMachineStoredContent({});
        const dataEncryptionKey = e2ee
            ? sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'machine', dataKey,
                contentRoot: e2ee.cliEncryption.contentRoot, randomBytes: tweetnacl.randomBytes })
            : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64');
        await db.machine.update({ where: { id: machineId }, data: {
            active: false, metadata, dataEncryptionKey: new Uint8Array(dataEncryptionKey),
        } });
    }
    const online = new Set<string>();
    const io = { in: () => ({ fetchSockets: async () => [...online].map(id =>
        ({ data: { clientType: 'machine-scoped', userId: accountId, machineId: id } })) }) };
    const poolId = randomUUID();
    const name = e2ee
        ? await prepareCurrentE2eePrivateLabelForAccount(accountId, { entity: 'machine_pool', field: 'name', id: poolId }, 'Builders')
        : plainPrivateLabel('Builders');
    await expect(createMachinePool({ io, accountId, input: { poolId, name,
        members: computers.map((machineId, priorityTier) => ({ machineId, priorityTier, enabled: true })) } }))
        .resolves.toMatchObject({ ok: true });
    const directory = harness.baseDir;
    const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory, prompt: 'Check the build.' });
    if (e2ee) {
        const encryption = await resolveAccountEncryption();
        if (!isAvailableE2eeAutomationAccountEncryptionV1(encryption) || recipe.workflow.t !== 'plain') {
            throw new Error('Expected the encrypted Account write context and the authored Workflow');
        }
        recipe.workflow = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'automation_template_payload', material: encryption.material.material, payload: recipe.workflow.v,
            writePolicy: encryption.writePolicy, randomBytes: tweetnacl.randomBytes,
        }) };
    }
    const { id: automationId } = await createAutomation({ accountId, input: {
        automationId: randomUUID(), name: 'Scheduled check', enabled: true, assignments: [],
        executionRecipe: { ...recipe, poolTarget: { homeId, poolId } },
        triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
            kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 },
        } }],
    } });
    await expect(runAutomationNow({ accountId, automationId, io, idempotencyKey: randomUUID() }))
        .rejects.toBeInstanceOf(AutomationRunTargetUnavailableError);
    const { nextRunAt } = await db.automationTrigger.findFirstOrThrow({ where: { automationId } });
    if (!nextRunAt) throw new Error('Expected a due time for the scheduled Run');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(nextRunAt);
    await runAutomationScheduleWorkerPass({ io, now: nextRunAt });
    const scheduled = await db.automationRun.findFirstOrThrow({ where: { automationId }, include: { assignments: true } });
    expect(scheduled.state).toBe('queued');
    expect(scheduled.assignments.map(assignment => assignment.machineId).sort()).toEqual([...computers].sort());

    const readPage = () => listWorkflowRuns({ accountId, runId: scheduled.id, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
    const waiting = (await readPage()).runs[0];
    expect(waiting).toMatchObject({ state: 'queued' });
    expect(computers).toContain(waiting?.machineId);
    const machineId = computers.find(id => (id === waiting?.machineId) === useDisplayedComputer);
    if (!machineId) throw new Error('Expected the waiting Run to name one of the eligible computers');
    const sessionId = randomUUID();
    const launches: string[] = [];
    const outcomes: unknown[] = [];
    let reachedSnapshotWrite = false;
    const startComputer = async (machineId: string, interruptSnapshot = false) => {
        useComputer(machineId);
        const storage = createWorkflowRunStorageClient({ token, machineId, serverHttpBaseUrl: baseUrl });
        await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
        online.add(machineId);
        const executor = createCliActionExecutorFromCredentials({ credentials, machineId });
        const coordinate = createProductionWorkflowRunCoordinator({
            token, accountId, machineId,
            storage: {
                ...storage,
                execute: async (operation, options) => {
                    if (interruptSnapshot && operation.operation === 'accepted-snapshot.resolve') {
                        // Let the claimant reach the real Home write boundary, then disconnect before sending it.
                        const signal = options?.signal;
                        if (!signal) throw new Error('Expected the worker cancellation signal');
                        signal.throwIfAborted();
                        reachedSnapshotWrite = true;
                        return await new Promise<never>((_, reject) => {
                            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                        });
                    }
                    if (conflict && operation.operation === 'accepted-snapshot.resolve') {
                        // Commit an accepted snapshot with a stale placement through Home's real write path.
                        const binding = { v: 1, purpose: 'accepted_snapshot', accountId, runId: scheduled.id } as const;
                        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding,
                            envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope) });
                        if (opened.kind !== 'available') throw new Error('Expected the materialized plain snapshot');
                        const other = computers.find(id => id !== machineId)!;
                        const acceptedSnapshot = { ...opened.content, machineId: other, workspaceTarget: {
                            ...opened.content.workspaceTarget, project: { ...opened.content.workspaceTarget.project, machineId: other },
                        } };
                        return storage.execute({ ...operation, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding, acceptedSnapshot }),
                        ) }, options);
                    }
                    return storage.execute(operation, options);
                },
            },
            resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
            resolveAccountEncryption,
            isAcceptedAuthorizationCurrent: createWorkflowAcceptedAuthorizationCurrentness({ accountId,
                listAccountApiTokens: async () => { throw new Error('Expected a host principal'); },
                resolveCurrentPluginOccurrenceId: async () => { throw new Error('Expected a schedule'); },
                isMediatedSourceCurrent: async () => { throw new Error('Expected an Account source'); },
            }),
            resolveMaterializationHost: async ({ runId, workDepth, directory }) => ({
                effects: { resolveTargetAvailability: async () => true },
                admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
                    { kind: 'workflow_run_leaf', leaf }, {
                        caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
                        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
                    }),
            }),
            prepareAcceptedWorkspaceTarget: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input, inspectLocation: async () => null }),
            workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
            execution: {
                credentials, serverId: 'server', serverIdentityId: homeId,
                machineAdmissionTransport: async () => { throw new Error('Expected the local Session input transport'); },
                resolveExistingSessionConversation: async () => ({ sessionId, machineId, directory }),
                sessionInput: {
                    enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
                    observe: async ({ sessionId, localId }) => ({ ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Done' } }),
                },
                action: { executor, buildContext: async input => buildWorkflowActionContext(input),
                    observeRun: async () => { throw new Error('Expected a Session step'); } },
                detachedRun: { actionExecutor: executor, buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
                sessionStartup: async ({ request }) => {
                    launches.push(request.directory);
                    return { sessionId };
                },
            },
        });
        worker = startAutomationWorker({ token, credentials, machineId, coordinateWorkflowRun: async claim => {
            try {
                const outcome = await coordinate(claim);
                if (!interruptSnapshot) outcomes.push(outcome);
                return outcome;
            } catch (error) {
                if (!interruptSnapshot) outcomes.push(error);
                throw error;
            }
        } });
        await worker.resume();
    };

    let attempt = 1;
    if (firstComputerVanishes) {
        const firstComputer = computers.find(id => id !== machineId)!;
        await startComputer(firstComputer, true);
        await vi.waitFor(() => expect(reachedSnapshotWrite).toBe(true), { timeout: 15_000 });
        await worker?.stop();
        online.delete(firstComputer);
        await db.machine.update({ where: { id: firstComputer }, data: { active: false } });
        const abandoned = await db.automationRun.findUniqueOrThrow({ where: { id: scheduled.id } });
        expect(abandoned).toMatchObject({
            state: 'claimed', attempt: 1, claimedByMachineId: firstComputer, workflowAcceptedSnapshotEnvelope: null,
        });
        expect(launches).toEqual([]);
        if (!abandoned.leaseExpiresAt) throw new Error('Expected a lease for the disconnected computer');
        vi.setSystemTime(abandoned.leaseExpiresAt.getTime() + 1);
        attempt = 2;
    }
    await startComputer(machineId);
    await vi.waitFor(async () => {
        const current = await db.automationRun.findUniqueOrThrow({ where: { id: scheduled.id },
            select: { state: true, attempt: true, errorCode: true, claimedByMachineId: true, assignments: { select: { machineId: true } } } });
        expect(outcomes, JSON.stringify(current)).toHaveLength(1);
    }, { timeout: 15_000 });
    if (conflict) {
        expect(outcomes[0]).toMatchObject({ state: 'failed', reason: 'workspace_conflict' });
        await vi.waitFor(async () => expect(await readPage()).toMatchObject({
            runs: [{ machineId, state: 'failed', errorCode: 'workspace_conflict', attentionRequired: true }],
        }));
        expect(launches).toEqual([]);
    } else {
        expect(outcomes[0], JSON.stringify(outcomes[0])).toMatchObject({ state: 'succeeded' });
        expect(launches).toEqual([directory]);
        await expect(readPage()).resolves.toMatchObject({ runs: [{ machineId, state: 'succeeded' }] });
    }
    await expect(db.automationRun.findUniqueOrThrow({ where: { id: scheduled.id }, include: { assignments: true } }))
        .resolves.toMatchObject({ attempt, assignments: [{ machineId }] });
}, 60_000);
