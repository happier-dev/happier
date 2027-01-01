import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import {
    createSessionLifecycleTrigger,
    createSourceSession,
    sessionLifecycleTestServerId,
} from '@/app/automations/automationSessionLifecycleAdmission.testkit';
import { reportManagedIntent } from '@/app/machines/managed/managedMutations';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { readSessionPlacementLifecycleReason } from '@/app/session/messages/sessionInputAdmission';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';

async function createInstalledMachine(accountId: string) {
    return await db.machine.create({
        data: {
            id: randomUUID(),
            accountId,
            active: true,
            installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        },
        select: { id: true, installationId: true },
    });
}

async function createPublishedTurn() {
    const source = await createSourceSession();
    const machine = await createInstalledMachine(source.accountId);
    const binding = { accountId: source.accountId, machineId: machine.id, sessionId: source.sessionId };
    await db.accessKey.create({ data: { ...binding, data: 'opaque' } });
    const publisher = createSessionPublisherPresence();
    expect(await publisher.registerPublisher({
        socket: {},
        binding,
        completeActivitySnapshot: { state: 'active', activeCount: 1 },
    })).toMatchObject({ status: 'registered' });
    return { ...source, machineId: machine.id };
}

async function revokeInstalledMachine(source: Awaited<ReturnType<typeof createPublishedTurn>>) {
    return await inTx(tx => revokeMachineInTx(tx, { accountId: source.accountId, machineId: source.machineId }));
}

async function reportManagedMachineDeleted(source: Awaited<ReturnType<typeof createPublishedTurn>>) {
    const controller = await createInstalledMachine(source.accountId);
    if (!controller.installationId) throw new Error('Expected installed controller');
    const provider = { pluginId: 'fixture.machine', localId: 'sandbox' };
    const managedId = randomUUID();
    const report = {
        homeId: sessionLifecycleTestServerId,
        managedId,
        expectedIntentRevision: 0,
        requestId: randomUUID(),
        controller: { machineId: controller.id, installationId: controller.installationId },
    };
    await db.managedMachine.create({
        data: {
            id: managedId,
            homeId: report.homeId,
            custodianAccountId: source.accountId,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId,
            admittedActionRequestId: randomUUID(),
            admittedInput: { submittedEffect: { ...report, intent: 'delete' } },
            launch: { provider, schemaVersion: 1, name: 'Sandbox', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: randomUUID() } },
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
            allocation: 'bound',
            enrolledMachineId: source.machineId,
        },
    });
    return await reportManagedIntent({
        ...report,
        result: { kind: 'confirmed' },
        observation: { observedAt: Date.now(), availability: 'absent' },
    });
}

async function expectClosed(source: Awaited<ReturnType<typeof createPublishedTurn>>) {
    const session = await db.session.findUniqueOrThrow({
        where: { id: source.sessionId },
        select: { id: true, accountId: true, active: true, publisherGenerationLastActiveAt: true, runtimeMachineTarget: true, latestTurnStatus: true },
    });
    expect(session).toMatchObject({ active: false, publisherGenerationLastActiveAt: null, latestTurnStatus: 'cancelled' });
    expect(readSessionPlacementLifecycleReason(session)).toBe('machine_deleted');
}

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Machine terminal Session lifecycle (PostgreSQL)', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use only the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', sessionLifecycleTestServerId);
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => {
        await db.$disconnect();
        vi.unstubAllEnvs();
    });

    it.each([
        { entry: 'installed Machine revocation', endMachine: revokeInstalledMachine, expected: { ok: true } },
        { entry: 'confirmed managed Machine deletion', endMachine: reportManagedMachineDeleted,
            expected: { machine: { allocation: 'confirmed-absent' } } },
    ])('$entry settles the published Turn and admits its cancellation Workflow', async ({ endMachine, expected }) => {
        const control = await createPublishedTurn();
        expect(await endMachine(control)).toMatchObject(expected);
        await expectClosed(control);

        const source = await createPublishedTurn();
        const trigger = await createSessionLifecycleTrigger({ ...source, workflow: true, events: ['parentTurnCancelled'] });
        expect(await endMachine(source)).toMatchObject(expected);
        await expectClosed(source);
        await expect(db.automationRun.findMany({
            where: { triggerId: trigger.id },
            select: { causeSourceSessionId: true, causeSessionLifecycleEvent: true },
        })).resolves.toEqual([{ causeSourceSessionId: source.sessionId, causeSessionLifecycleEvent: 'parentTurnCancelled' }]);
    });
});
