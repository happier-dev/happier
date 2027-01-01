import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { decodePlainArtifactStoredContent, deriveAccountRemoteAlertPolicyV1 } from '@happier-dev/protocol';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { buildMachineRepairSetupApplyInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { encodeExternalActionResolvedTargetV1, encodeReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_REVIEWED_CHILD_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { MACHINE_REPAIR_SETUP_PATH_V1, MachineRepairPrepareResponseV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { computeMachineRepairSetupReceiptDigestV1 } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { updateMachineInstallationIdentityInTx } from '@/app/machines/installationIdentityUpdate';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { expireAutomaticMachineRestart, readManagedRepairReturn } from '@/app/machines/machineAutomaticRestart';
import { parseStoredMaintenancePolicy } from '@/app/machines/machineMaintenancePolicy';
import { executeManagedRepairAction } from '@/app/machines/managed/managedRepairActions';
import { prepareSignedManagedRepairSetupFixture } from '@/app/machines/managed/managedRepairSetup.testkit';
import { managedServerEnrollmentKey, setManagedServerEnrollmentInTx } from '@/app/plans/accountPlanEntitlement';
import { createMachinePresenceDeadlineOwner, recordMachineDisconnect, resolvePresenceTimeoutConfig, stopLocalMachinePresenceTimeout } from '@/app/presence/timeout';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';

import { refreshManagedRepairHomeMonitorInTx } from './homeMonitorPlacement';
import { managedRepairMonitorSubject } from './homeMonitorStorage';
import { publishHomeMonitorWake } from './homeMonitorWake';
import { startHomeMonitorWorker } from './homeMonitorWorker';

const ssh = vi.hoisted(() => ({ command: vi.fn(), remote: vi.fn() }));
vi.mock('@happier-dev/cli-common/ssh', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
    runOpenSshCommand: ssh.command,
    runOpenSshRemoteCommand: ssh.remote,
}));

const startAt = Date.parse('2026-12-20T22:30:00Z');
const initialBoot = startAt - 3_600_000;
const bootReply = 'BOOTED_AT=' + initialBoot + '\n';
const accountIds = new Set<string>();
let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => { harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'repair-monitor-', initEncrypt: true, initAuth: true }); }, 180_000);
afterAll(async () => { await harness?.close(); });
beforeEach(() => { vi.stubEnv('HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS', '45000'); });
afterEach(async () => {
    await stopObservationWorkers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await stopLocalMachinePresenceTimeout();
    await db.automationTrigger.updateMany({ where: { automation: { accountId: { in: [...accountIds] } } },
        data: { enabled: false, scheduledAt: null } });
    accountIds.clear();
    ssh.remote.mockReset();
});

const successfulSsh = { status: 0, stdout: '', stderr: '' };

async function installRepair(accountId: string, serviceRestart: 'automatic' | 'ask' | 'off' = 'automatic', setup = true, address = 'repair.example') {
    const machineId = randomUUID();
    const installationId = randomUUID();
    const keys = installationKeyPairFixture(randomBytes(32));
    await db.machine.create({ data: {
        id: machineId, accountId, metadata: '{}', installationId, installationMlDsa65PublicKey: Uint8Array.from(keys.publicKey),
        active: true, lastActiveAt: new Date(startAt - 700_000),
        maintenancePolicyV1: { v: 1, window: { v: 1, schedule: { kind: 'daily', timeZone: 'UTC', startTime: '22:00', endTime: '02:00' } },
            grants: { reboot: 'automatic', serviceRestart, osUpdates: 'ask', happierUpdates: 'ask' } },
    } });
    const request = { actorAccountId: accountId, machineId, signal: new AbortController().signal };
    const prepare = async () => {
        const input = { ...request, address, port: 2222 };
        ssh.command.mockResolvedValue(successfulSsh);
        const finish = await prepareSignedManagedRepairSetupFixture(input,
            { accountId, installationId, privateKey: keys.secretKey });
        return async () => {
            ssh.remote.mockResolvedValueOnce(successfulSsh);
            expect(await finish()).toMatchObject({ ok: true });
            ssh.remote.mockClear();
        };
    };
    if (setup) {
        await db.simpleCache.create({ data: { key: managedServerEnrollmentKey(accountId, machineId), value: 'alwaysOn' } });
        const finish = await prepare();
        await finish();
    } else {
        await inTx(tx => refreshManagedRepairHomeMonitorInTx(tx, { accountId, machineId, enabled: true, now: new Date(startAt) }));
    }
    return { accountId, machineId, installationId, request, prepare };
}

async function newAccount() {
    const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    accountIds.add(id);
    return id;
}

const observationWorkers: ReturnType<typeof startHomeMonitorWorker>[] = [];

async function stopObservationWorkers() {
    await Promise.all(observationWorkers.splice(0).map(worker => worker.stop()));
}

async function observe(atMs: number, replicas = 1) {
    vi.setSystemTime(atMs);
    while (observationWorkers.length < replicas) {
        observationWorkers.push(startHomeMonitorWorker({ now: Date.now, arm: () => () => {} }));
    }
    publishHomeMonitorWake();
    await Promise.all(observationWorkers.map(worker => worker.settled()));
}

function commands() {
    return ssh.remote.mock.calls.map(([input]) => input.remoteCommand[0]);
}

function repairSocket(source: { accountId: string; machineId: string; installationId: string }) {
    const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: source.machineId,
        [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: source.installationId } }), { disconnect: vi.fn() });
    machineUpdateHandler(source.accountId, socket as unknown as Socket, { operationSocketBatchLimits: {
        ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
    return socket;
}

async function ready(source: { accountId: string; machineId: string; installationId: string }, bootedAt: number) {
    const ack = vi.fn();
    await getSocketHandler(repairSocket(source), 'machine-automatic-restart')({ phase: 'ready', bootedAt }, ack);
    expect(ack).toHaveBeenLastCalledWith({ ok: true });
}

it.each(['https://home.example.test', 'https://api.happier.dev', 'https://api-alpha.happier.dev'])(
    'settles reviewed repair setup and monitors the admitted machine at %s', async url => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const actionId = MACHINE_SETUP_APPLY_ACTION_ID_V1;
    const f = await createSignedDiscussionHttpFixture(actionId, [], false, undefined, { machineReads: true });
    const homeId = await getOrCreateServerIdentityId();
    const machineId = f.machine.id;
    const installationId = f.machine.installationId!;
    const accountId = f.account.id;
    const source = { accountId, machineId, installationId };
    accountIds.add(accountId);
    await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date(startAt - 700_000),
        maintenancePolicyV1: { v: 1, window: { v: 1, schedule: { kind: 'daily', timeZone: 'UTC', startTime: '22:00', endTime: '02:00' } },
            grants: { reboot: 'automatic', serviceRestart: 'automatic', osUpdates: 'ask', happierUpdates: 'ask' } } } });
    await db.simpleCache.create({ data: { key: managedServerEnrollmentKey(accountId, machineId), value: 'alwaysOn' } });
    try {
        const repair = { kind: 'install', address: 'repair.example', port: 2222 } as const;
        const apply = buildMachineRepairSetupApplyInputV1(homeId, machineId, repair);
        const authorization = await f.mint(actionId, apply, true);
        const reviewedChild = { actionId, role: 'setup-0', inputDigest: computeActionInputApprovalDigestV1(actionId, apply) };
        const send = (body: unknown, child?: typeof reviewedChild) => f.app.inject({
            method: 'POST', url: MACHINE_REPAIR_SETUP_PATH_V1, payload: JSON.stringify(body),
            headers: { 'content-type': 'application/json',
                [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, installationId, requestId: authorization.binding.requestId,
                    target: authorization.binding.target, effectActionId: actionId, method: 'POST', path: MACHINE_REPAIR_SETUP_PATH_V1,
                    body, ...(child ? { reviewedChild: child } : {}), privateKey: f.keyPair.secretKey,
                }),
                ...(child ? { [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(child) } : {}),
            },
        });
        const prepare = { phase: 'prepare', homeId, machineId, repair };
        expect((await send(prepare)).statusCode).toBeGreaterThanOrEqual(400);
        expect((await send({ ...prepare, repair: { ...repair, port: 2223 } }, reviewedChild)).statusCode).toBeGreaterThanOrEqual(400);
        ssh.command.mockResolvedValue(successfulSsh);
        vi.stubEnv('HAPPIER_CANONICAL_SERVER_URL', url);
        const prepared = await send(prepare, reviewedChild);
        expect(prepared.statusCode).toBe(200);
        const result = MachineRepairPrepareResponseV1Schema.parse(prepared.json());
        if (url !== 'https://home.example.test') {
            expect.soft(result).toEqual({ ok: false, error: 'broker_unavailable' });
            expect(await db.machineRepairCredential.count({ where: { machineId } })).toBe(0);
            return;
        }
        if (!result.ok) throw new Error(result.error);
        const body = { ...result.setup, hostKey: result.setup.publicKey };
        const proof = signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
            payload: { version: 1, installationId, machineId, accountId,
                machineRepairSetup: { requestBodyDigest: computeMachineRepairSetupReceiptDigestV1(body) } } });
        ssh.remote.mockResolvedValueOnce(successfulSsh);
        const completed = await send({ ...prepare, phase: 'complete', receipt: { body, proof } }, reviewedChild);
        expect(completed.statusCode).toBe(200);
        expect(completed.json()).toMatchObject({ ok: true });
        ssh.remote.mockClear();
    } finally { await f.app.close(); }
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await observe(startAt, 2);
    expect(commands()).toEqual([]);
    await observe(startAt + 60_000, 2);
    expect(commands()).toEqual(['status', 'restart']);
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });
    await ready(source, initialBoot);
    expect(await readManagedRepairReturn(source)).toBeNull();
    await observe(startAt + 120_000);
    expect(commands()).toEqual(['status', 'restart']);
    expect(await db.artifact.count({ where: { accountId: source.accountId } })).toBe(1);
});

it.each(['ready', 'heartbeat'] as const)('reports a watched outage and automatic repair return once (%s first)', async first => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: startAt });
    const source = await installRepair(await newAccount());
    await db.machine.update({ where: { id: source.machineId }, data: { createdAt: new Date(startAt - 1) } });
    const policy = deriveAccountRemoteAlertPolicyV1({ machineOfflineAlertsV1: { machineIds: [source.machineId] } });
    const account = await db.account.findUniqueOrThrow({ where: { id: source.accountId }, select: { settingsVersion: true } });
    await db.account.update({ where: { id: source.accountId }, data: {
        remoteAlertPolicy: { settingsVersion: account.settingsVersion, policy },
    } });
    const countNotices = () => db.artifact.count({ where: { accountId: source.accountId } });
    const socket = repairSocket(source);
    const heartbeat = () => getSocketHandler(socket, 'machine-alive')({ machineId: source.machineId, time: Date.now() });
    await heartbeat();
    await recordMachineDisconnect(source, async () => true, async () => {});
    const { machineTimeoutMs } = resolvePresenceTimeoutConfig();
    await vi.advanceTimersByTimeAsync(machineTimeoutMs);
    await stopLocalMachinePresenceTimeout();
    expect(await countNotices()).toBe(1);

    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await observe(Date.now());
    await observe(Date.now() + 60_000);
    expect(commands()).toEqual(['status', 'restart']);
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });

    const reportStartLimit = async () => {
        const ack = vi.fn();
        await getSocketHandler(socket, 'machine-automatic-restart')({ phase: 'start-limit', occurredAt: Date.now() }, ack);
        expect(ack).toHaveBeenLastCalledWith({ ok: true });
    };
    if (first === 'heartbeat') await heartbeat();
    await reportStartLimit();
    await ready(source, initialBoot);
    expect(await readManagedRepairReturn(source)).toBeNull();
    if (first === 'ready') expect(await countNotices()).toBe(1);
    await heartbeat();
    await ready(source, initialBoot);
    await reportStartLimit();
    const notices = await db.artifact.findMany({ where: { accountId: source.accountId } });
    expect(notices).toHaveLength(1);
    const notice = notices[0]!;
    const header = openArtifactStoredContentBytes({ accountId: source.accountId, artifactId: notice.id,
        field: 'header', mode: 'plain', content: notice.header, dataEncryptionKey: notice.dataEncryptionKey })!;
    expect(AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header)).source).toEqual({
        kind: 'host', topic: 'managed_computer', cause: 'back_online', target: { kind: 'machine', id: source.machineId },
    });
});

it('tells the account once when the live automatic restart receipt settles', async () => {
    // LIVE-12D A6: a successful automatic service restart inside a one-time window.
    const dueAt = 1798563883646;
    vi.useFakeTimers({ toFake: ['Date'], now: dueAt - 600_000 });
    const source = await installRepair(await newAccount());
    const { setupId } = await db.machineRepairCredential.findUniqueOrThrow({ where: { machineId: source.machineId }, select: { setupId: true } });
    const maintenancePolicyV1 = { window: { v: 1, schedule: { kind: 'once', date: '2026-12-29',
        startTime: '17:53', endTime: '18:20', timeZone: 'Europe/Amsterdam' } },
        grants: { reboot: 'ask', osUpdates: 'ask', happierUpdates: 'ask', serviceRestart: 'automatic' } };
    await db.machine.update({ where: { id: source.machineId }, data: { maintenancePolicyV1, repairServiceOccurrence: '2026-12-29' } });
    await db.simpleCache.create({ data: {
        key: `machine-automatic-restart:${source.accountId}:${source.machineId}`,
        value: JSON.stringify({ accountId: source.accountId, machineId: source.machineId, installationId: source.installationId,
            operationId: randomUUID(), bootedAt: initialBoot, dueAt, repair: { kind: 'service', setupId, restartOutcome: 'service_active' } }),
    } });
    vi.setSystemTime(new Date('2026-12-29T16:55:32Z'));
    await ready(source, initialBoot);
    await ready(source, initialBoot);
    expect(await readManagedRepairReturn(source)).toBeNull();
    const artifacts = await db.artifact.findMany({ where: { accountId: source.accountId } });
    expect(artifacts.map(artifact => {
        const header = openArtifactStoredContentBytes({ accountId: source.accountId, artifactId: artifact.id,
            field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
        return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header));
    })).toMatchObject([
        { type: 'update', source: { kind: 'host', topic: 'managed_computer', cause: 'automatic_repair_completed',
            target: { kind: 'machine', id: source.machineId } } },
    ]);
    expect(await db.machine.findUniqueOrThrow({ where: { id: source.machineId } })).toMatchObject({
        maintenancePolicyV1, repairServiceOccurrence: '2026-12-29',
    });
});

it.each([{ status: 40, after: ['status', 'restart', 'reboot'] }, { status: 255, after: ['status', 'restart'] }])(
    'escalates only a definite service failure (SSH status $status) and settles a single durable missed return',
    async ({ status, after }) => {
        vi.useFakeTimers({ toFake: ['Date'], now: startAt });
        const source = await installRepair(await newAccount());
        ssh.remote.mockResolvedValueOnce({ status: 42, stdout: '', stderr: '' })
            .mockResolvedValueOnce({ status, stdout: bootReply, stderr: '' }).mockResolvedValue(successfulSsh);
        await observe(startAt);
        await observe(startAt + 60_000);
        expect(commands()).toEqual(after);
        const pending = await readManagedRepairReturn(source);
        if (!pending) throw new Error('Expected the Home to keep waiting for the authenticated daemon');
        if (status === 40) {
            await ready(source, initialBoot);
            expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'reboot' } });
        }
        // No process-local timer survives the Home restart. Both replacements recover the same durable deadline.
        await stopLocalMachinePresenceTimeout();
        vi.setSystemTime(pending.dueAt);
        const replacements = [createMachinePresenceDeadlineOwner(0), createMachinePresenceDeadlineOwner(0)];
        try {
            await Promise.all(replacements.map(owner => owner.resumeAutomatic()));
            await vi.waitFor(async () => expect(await readManagedRepairReturn(source)).toBeNull());
        } finally { await Promise.all(replacements.map(owner => owner.stop())); }
        const notices = await db.artifact.findMany({ where: { accountId: source.accountId } });
        const headers = notices.map(artifact => {
            const header = openArtifactStoredContentBytes({ accountId: source.accountId, artifactId: artifact.id,
                field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
            return AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header));
        });
        expect(headers).toMatchObject([{ automaticRestartNowAsks: true,
            source: { kind: 'host', topic: 'managed_computer', cause: 'missed_restart',
                target: { kind: 'machine', id: source.machineId } } }]);
        const row = await db.machine.findUniqueOrThrow({ where: { id: source.machineId } });
        expect(row.maintenancePolicyV1).toMatchObject({ grants: status === 40 ? { reboot: 'ask' } : { serviceRestart: 'ask' } });
    },
);

it('defers an already-mature failure after Home startup for the ordinary presence window', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    vi.stubEnv('HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS', '120000');
    const source = await installRepair(await newAccount());
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await observe(startAt);
    await stopObservationWorkers();

    const restartedAt = startAt + 60_000;
    const grace = resolvePresenceTimeoutConfig().machineTimeoutMs;
    await observe(restartedAt);
    await observe(restartedAt + grace / 2);
    expect(commands()).toEqual([]);

    // A daemon that is really down still gets repaired once the same worker's grace expires.
    await observe(restartedAt + grace);
    expect(commands()).toEqual(['status', 'restart']);
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });
});

it.each([{ name: 'inactive', status: 43 }, { name: 'unknown', status: 1 }])(
    'automatic status leaves $name service state alone without a reboot, missed return or policy change',
    async ({ status }) => {
        vi.useFakeTimers({ toFake: ['Date'], now: startAt });
        const source = await installRepair(await newAccount());
        ssh.remote.mockImplementation(async ({ remoteCommand }: { remoteCommand: string[] }) =>
            remoteCommand[0] === 'status' ? { status, stdout: '', stderr: '' } : successfulSsh);
        await observe(startAt);
        await observe(startAt + 60_000);
        expect(commands()).toEqual(['status']);
        expect(await readManagedRepairReturn(source)).toBeNull();
        await observe(startAt + 12 * 60_000);
        expect(commands()).toEqual(['status', 'status']);
        expect(await db.artifact.count({ where: { accountId: source.accountId } })).toBe(0);
        await expect(db.machine.findUniqueOrThrow({ where: { id: source.machineId } })).resolves.toMatchObject({
            maintenancePolicyV1: { grants: { serviceRestart: 'automatic', reboot: 'automatic' } },
            repairServiceOccurrence: null, repairRebootOccurrence: null,
        });

        ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
        await observe(startAt + 13 * 60_000);
        expect(commands()).toEqual(['status', 'status', 'status', 'restart']);
        expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });
    },
);

it('allows explicit repair outside the window with grants off and fences only a running SSH command', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount(), 'off');
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-broker.example.test');
    vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', 'fixture-routing-token');
    await expect(executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.get, source.request))
        .resolves.toEqual({ ok: true, value: { state: 'ready' } });
    const machine = await db.machine.findUniqueOrThrow({ where: { id: source.machineId }, select: { maintenancePolicyV1: true } });
    const policy = parseStoredMaintenancePolicy(machine.maintenancePolicyV1);
    await db.machine.update({ where: { id: source.machineId }, data: {
        maintenancePolicyV1: { ...policy, grants: { ...policy.grants, reboot: 'off' } },
    } });
    vi.setSystemTime(startAt + 12 * 3_600_000);
    const request = { actorAccountId: source.accountId, machineId: source.machineId, signal: new AbortController().signal };
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    const entered = Promise.withResolvers<true>();
    const release = Promise.withResolvers<void>();
    ssh.remote.mockImplementationOnce(async () => {
        entered.resolve(true);
        await release.promise;
        return { ...successfulSsh, stdout: bootReply };
    }).mockResolvedValue({ ...successfulSsh, stdout: bootReply });

    // Reboot before any service failure, then repeat after the first command finishes.
    const first = executeManagedRepairAction(ids.reboot, request);
    try {
        expect(await Promise.race([entered.promise, first])).toBe(true);
        await expect(executeManagedRepairAction(ids.restart, request)).resolves.toEqual({ ok: false, error: 'repair_in_progress' });
        await expect(executeManagedRepairAction(ids.reboot, request)).resolves.toEqual({ ok: false, error: 'repair_in_progress' });
    } finally { release.resolve(); }
    await expect(first).resolves.toMatchObject({ ok: true, value: { outcome: 'dispatched' } });
    await expect(executeManagedRepairAction(ids.reboot, request)).resolves.toMatchObject({ ok: true, value: { outcome: 'dispatched' } });
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'reboot' }, bootedAt: initialBoot });
    await ready(source, initialBoot);
    expect(await readManagedRepairReturn(source)).not.toBeNull();
    await ready(source, Date.now());
    expect(await readManagedRepairReturn(source)).toBeNull();

    await expect(executeManagedRepairAction(ids.restart, request)).resolves.toMatchObject({ ok: true, value: { outcome: 'service_active' } });
    await expect(executeManagedRepairAction(ids.restart, request)).resolves.toMatchObject({ ok: true, value: { outcome: 'service_active' } });
    expect(commands()).toEqual(['reboot', 'reboot', 'restart', 'restart']);
    await expect(db.machine.findUniqueOrThrow({ where: { id: source.machineId } })).resolves.toMatchObject({
        repairServiceOccurrence: null, repairRebootOccurrence: null,
    });

    await db.machine.update({ where: { id: source.machineId }, data: { active: true, lastActiveAt: new Date() } });
    await expect(executeManagedRepairAction(ids.restart, request)).resolves.toMatchObject({ ok: true, value: { outcome: 'service_active' } });
    await expect(executeManagedRepairAction(ids.reboot, request)).resolves.toMatchObject({ ok: true, value: { outcome: 'dispatched' } });
    expect(commands()).toEqual(['reboot', 'reboot', 'restart', 'restart', 'restart', 'reboot']);
});

it.each(['restart', 'reboot'] as const)('keeps an explicit %s in flight when authenticated readiness arrives before SSH settles', async kind => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount(), 'off');
    await db.machine.update({ where: { id: source.machineId }, data: { active: true, lastActiveAt: new Date() } });
    const request = { actorAccountId: source.accountId, machineId: source.machineId, signal: new AbortController().signal };
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ssh.remote.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return { ...successfulSsh, stdout: bootReply };
    }).mockResolvedValue({ ...successfulSsh, stdout: bootReply });

    const change = { accountId: source.accountId, kind: 'machine', entityId: source.machineId };
    const cursor = async () => (await db.accountChange.findFirst({ where: change, select: { cursor: true } }))?.cursor ?? 0;
    let before = 0;
    const first = executeManagedRepairAction(ids[kind], request);
    try {
        expect(await Promise.race([entered.promise.then(() => 'running'), first])).toBe('running');
        vi.setSystemTime(startAt + 3_000);
        await ready(source, kind === 'restart' ? initialBoot : Date.now());
        before = await cursor();
        await expect(executeManagedRepairAction(ids.restart, request)).resolves.toEqual({ ok: false, error: 'repair_in_progress' });
        await expect(executeManagedRepairAction(ids.reboot, request)).resolves.toEqual({ ok: false, error: 'repair_in_progress' });
    } finally {
        release.resolve();
        await first;
    }
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(commands()).toEqual([kind]);
    expect(await readManagedRepairReturn(source)).toBeNull();
    expect(await cursor()).toBeGreaterThan(before);
    await expect(executeManagedRepairAction(ids[kind], request)).resolves.toMatchObject({ ok: true });
    expect(commands()).toEqual([kind, kind]);
});

it('runs the private repair worker without spending the hosted monitor probe allowance', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const accountId = await newAccount();
    const plan = 'repair-monitor-budget';
    await db.account.update({ where: { id: accountId }, data: { plan } });
    vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({ v: 1, graceDays: 0, supporter: null, teams: null,
        plans: [{ id: plan, name: 'Repair plan', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
            limits: { sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
                artifactStorageBytes: null, includedManagedServers: 1, includedServerMonitors: 1, serverMonitorProbesPerMonth: 1 } }],
    }));
    const source = await installRepair(accountId, 'automatic', true, '9.9.9.9');
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await observe(startAt);
    await observe(startAt + 60_000);

    await expect(db.hostedUsageBucket.count({ where: {
        ownerKind: 'account', ownerId: accountId, metric: 'server_monitor_probes',
    } })).resolves.toBe(0);
    expect(commands()).toEqual(['status', 'restart']);
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });
});

it.each(['restart', 'reboot'] as const)('publishes an on-time %s return to the Machine reader', async command => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    const request = { actorAccountId: source.accountId, machineId: source.machineId, signal: new AbortController().signal };
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    await expect(executeManagedRepairAction(ids[command], request)).resolves.toMatchObject({ ok: true });
    const read = () => executeManagedRepairAction(ids.get, request);
    const change = { accountId: source.accountId, kind: 'machine', entityId: source.machineId };
    const cursor = async () => (await db.accountChange.findFirst({ where: change, select: { cursor: true } }))?.cursor ?? 0;
    expect(await db.machine.findUniqueOrThrow({ where: { id: source.machineId }, select: { active: true } })).toEqual({ active: true });
    await expect(read()).resolves.toMatchObject({ ok: true, value: { awaiting: command === 'reboot' ? 'reboot' : 'service' } });
    const before = await cursor();
    vi.setSystemTime(startAt + 3_000);
    const returnedBoot = command === 'reboot' ? Date.now() : initialBoot;
    await ready(source, returnedBoot);
    const after = await cursor();
    await expect(read()).resolves.toEqual({ ok: true, value: { state: 'ready' } });
    expect(after).toBeGreaterThan(before);
    await ready(source, returnedBoot);
    expect(await cursor()).toBe(after);
});

it.each(['restart', 'reboot'] as const)('publishes and retains an explicit %s miss until authenticated readiness', async command => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    const request = { actorAccountId: source.accountId, machineId: source.machineId, signal: new AbortController().signal };
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    await expect(executeManagedRepairAction(ids[command], request))
        .resolves.toMatchObject({ ok: true, value: { outcome: command === 'reboot' ? 'dispatched' : 'service_active' } });
    const receipt = await readManagedRepairReturn(source);
    if (!receipt) throw new Error('Expected the Home to wait for the authenticated daemon');
    await stopLocalMachinePresenceTimeout();
    vi.setSystemTime(receipt.dueAt);
    const change = { accountId: source.accountId, kind: 'machine', entityId: source.machineId };
    const previous = await db.accountChange.findFirst({ where: change, select: { cursor: true } });
    await expireAutomaticMachineRestart(receipt, () => true);
    expect((await db.accountChange.findFirstOrThrow({ where: change })).cursor).toBeGreaterThan(previous?.cursor ?? 0);
    await expireAutomaticMachineRestart(receipt, () => true);
    const artifacts = await db.artifact.findMany({ where: { accountId: source.accountId } });
    expect(artifacts).toHaveLength(1);
    const [artifact] = artifacts;
    const header = openArtifactStoredContentBytes({ accountId: source.accountId, artifactId: artifact.id,
        field: 'header', mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey })!;
    expect(AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header)))
        .not.toHaveProperty('automaticRestartNowAsks');
    const missed = { ok: true, value: { state: 'ready', dueAt: receipt.dueAt } };
    await expect(executeManagedRepairAction(ids.get, request)).resolves.toEqual(missed);
    await expect(db.machine.findUniqueOrThrow({ where: { id: source.machineId } })).resolves.toMatchObject({
        maintenancePolicyV1: { grants: { reboot: 'automatic' } },
    });
    if (command === 'reboot') {
        await ready(source, initialBoot);
        await expect(executeManagedRepairAction(ids.get, request)).resolves.toEqual(missed);
    }
    await ready(source, command === 'reboot' ? Date.now() : initialBoot);
    await expect(executeManagedRepairAction(ids.get, request)).resolves.toEqual({ ok: true, value: { state: 'ready' } });
});

it.each([2, 20])('batches due presence across %i computers and skips custody reads when policy requires approval or is off', async count => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    vi.stubEnv('HAPPIER_HOME_MONITOR_CONCURRENCY', '24');
    const accountId = await newAccount();
    for (let index = 0; index < count; ++index) await installRepair(accountId, index % 2 === 0 ? 'ask' : 'off', false);
    await observe(startAt);
    let presenceReads = 0;
    let custodyReads = 0;
    const restore = observePrismaRequests(db, { before: query => {
        if (query.model === 'Machine' && query.action === 'findMany') presenceReads++;
        if (query.model === 'MachineRepairCredential') custodyReads++;
    } });
    try { await observe(startAt + 60_000); }
    finally { restore(); }
    expect({ presenceReads, custodyReads, commands: commands() }).toEqual({ presenceReads: 1, custodyReads: 0, commands: [] });
});

it('cancels the running SSH effect when managed enrollment is withdrawn', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    await observe(startAt);
    const entered = Promise.withResolvers<AbortSignal>();
    ssh.remote.mockResolvedValueOnce(successfulSsh);
    ssh.remote.mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
        entered.resolve(signal);
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        return { status: 40, stdout: bootReply, stderr: '' };
    });
    vi.setSystemTime(startAt + 60_000);
    const [worker] = observationWorkers;
    publishHomeMonitorWake();
    try {
        const signal = await entered.promise;
        await inTx(tx => setManagedServerEnrollmentInTx(tx, source.accountId, { machineIds: [source.machineId], enabled: false }));
        expect(signal.aborted).toBe(true);
        await worker.settled();
        expect(commands()).toEqual(['status', 'restart']);
        expect(await readManagedRepairReturn(source)).toBeNull();
    } finally { await worker.stop(); }
});

it.each(['key rotation', 'machine revocation'])('retires the enrolled check and pending return after %s', async withdrawal => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await observe(startAt);
    await observe(startAt + 60_000);
    expect(await readManagedRepairReturn(source)).toMatchObject({ repair: { kind: 'service' } });
    const monitor = { subjectKind: managedRepairMonitorSubject, subjectKey: source.machineId, automation: { accountId: source.accountId } };
    const { automationId } = await db.automationTrigger.findFirstOrThrow({ where: { ...monitor, enabled: true } });

    if (withdrawal === 'key rotation') {
        const machine = await db.machine.findUniqueOrThrow({ where: { id: source.machineId } });
        const replacement = installationKeyPairFixture(randomBytes(32));
        await inTx(tx => updateMachineInstallationIdentityInTx(tx, machine, {
            installationMlDsa65PublicKey: Uint8Array.from(replacement.publicKey),
        }));
    } else {
        await expect(inTx(tx => revokeMachineInTx(tx, source))).resolves.toMatchObject({ ok: true });
    }

    await expect(db.machineRepairCredential.count({ where: { machineId: source.machineId } })).resolves.toBe(0);
    await expect(db.automationTrigger.findMany({ where: monitor, select: { enabled: true, scheduledAt: true } }))
        .resolves.toEqual(withdrawal === 'key rotation' ? [{ enabled: false, scheduledAt: null }] : []);
    await expect(db.automation.count({ where: { id: automationId } })).resolves.toBe(withdrawal === 'key rotation' ? 1 : 0);
    expect(await readManagedRepairReturn(source)).toBeNull();
});

it('removes the paused repair check only for the removed Machine', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const removed = await installRepair(await newAccount());
    const kept = await installRepair(removed.accountId);
    const monitor = { subjectKind: managedRepairMonitorSubject, automation: { accountId: removed.accountId } };
    const readChecks = () => db.automationTrigger.findMany({
        where: monitor, select: { subjectKey: true, enabled: true, scheduledAt: true },
    });

    await expect(executeManagedRepairAction(MACHINE_REPAIR_ACTION_IDS_V1.disable, removed.request)).resolves.toMatchObject({ ok: true });
    const checks = await readChecks();
    expect(checks).toEqual(expect.arrayContaining([
        { subjectKey: removed.machineId, enabled: false, scheduledAt: null },
        { subjectKey: kept.machineId, enabled: true, scheduledAt: new Date(startAt) },
    ]));

    await expect(inTx(tx => revokeMachineInTx(tx, removed))).resolves.toMatchObject({ ok: true });
    await expect(readChecks()).resolves.toEqual(checks.filter(check => check.subjectKey === kept.machineId));
});

it.each([false, true])('publishes a Machine change on disabling SSH repair only when a receipt was visible (%s)', async pending => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    const change = { accountId: source.accountId, kind: 'machine', entityId: source.machineId };
    const cursor = async () => (await db.accountChange.findFirst({ where: change, select: { cursor: true } }))?.cursor ?? 0;
    if (pending) {
        ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
        await expect(executeManagedRepairAction(ids.reboot, source.request)).resolves.toMatchObject({ ok: true });
        await expect(executeManagedRepairAction(ids.get, source.request)).resolves.toMatchObject({
            ok: true, value: { state: 'ready', awaiting: 'reboot' },
        });
    }
    const before = await cursor();
    await expect(executeManagedRepairAction(ids.disable, source.request)).resolves.toMatchObject({ ok: true });
    await expect(executeManagedRepairAction(ids.get, source.request)).resolves.toEqual({ ok: true, value: { state: 'off' } });
    expect(await cursor()).toBe(before + (pending ? 1 : 0));
});

it.each(['automatic', 'pressed', 'set up again'] as const)('supersedes an expired explicit reboot when the next operation is %s', async next => {
    vi.useFakeTimers({ toFake: ['Date'], now: startAt });
    const source = await installRepair(await newAccount());
    const ids = MACHINE_REPAIR_ACTION_IDS_V1;
    const change = { accountId: source.accountId, kind: 'machine', entityId: source.machineId };
    const cursor = async () => (await db.accountChange.findFirstOrThrow({ where: change })).cursor;
    const read = () => executeManagedRepairAction(ids.get, source.request);
    ssh.remote.mockResolvedValue({ ...successfulSsh, stdout: bootReply });
    await expect(executeManagedRepairAction(ids.reboot, source.request)).resolves.toMatchObject({ ok: true });
    const receipt = await readManagedRepairReturn(source);
    if (!receipt) throw new Error('Expected the Home to wait for the authenticated daemon');
    await stopLocalMachinePresenceTimeout();
    vi.setSystemTime(receipt.dueAt);
    await expireAutomaticMachineRestart(receipt, () => true);
    await expect(read()).resolves.toEqual({ ok: true, value: { state: 'ready', dueAt: receipt.dueAt } });

    if (next === 'set up again') {
        const missedCursor = await cursor();
        const finish = await source.prepare();
        await expect(read()).resolves.toMatchObject({ ok: true, value: { state: 'pending' } });
        expect(await cursor()).toBe(missedCursor + 1);
        await finish();
    } else {
        if (next === 'automatic') {
            const machine = await db.machine.findUniqueOrThrow({ where: { id: source.machineId } });
            const policy = parseStoredMaintenancePolicy(machine.maintenancePolicyV1);
            await db.machine.update({ where: { id: source.machineId }, data: {
                maintenancePolicyV1: { ...policy, grants: { ...policy.grants, reboot: 'ask' } },
            } });
            await observe(receipt.dueAt);
            ssh.remote.mockResolvedValueOnce({ status: 42, stdout: '', stderr: '' });
        }
        const restarting = Promise.withResolvers<void>();
        const finishRestart = Promise.withResolvers<void>();
        ssh.remote.mockImplementationOnce(async () => {
            restarting.resolve();
            await finishRestart.promise;
            return { status: 40, stdout: bootReply, stderr: '' };
        });
        const missedCursor = await cursor();
        const operation = next === 'automatic' ? observe(receipt.dueAt + 60_000)
            : executeManagedRepairAction(ids.restart, source.request);
        await restarting.promise;
        try {
            await expect(read()).resolves.toMatchObject({ ok: true, value: { state: 'ready', awaiting: 'service' } });
            expect(await cursor()).toBeGreaterThan(missedCursor);
            const pendingCursor = await cursor();
            finishRestart.resolve();
            await operation;
            await expect(read()).resolves.toMatchObject({
                ok: true, value: { state: 'ready', awaiting: 'service', serviceFailureConfirmed: true },
            });
            expect(await cursor()).toBeGreaterThan(pendingCursor);
        } finally {
            finishRestart.resolve();
            await operation;
        }
        await ready(source, initialBoot);
    }

    await expect(read()).resolves.toEqual({ ok: true, value: { state: 'ready' } });
});
