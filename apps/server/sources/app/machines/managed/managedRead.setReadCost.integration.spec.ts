import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';
import { getManagedMachineBatch, listManagedMachines } from './managedRead';

const HOME_ID = `srv_${'b'.repeat(32)}`;

function minimalLaunchSnapshot() {
    return {
        provider: {
            pluginId: 'fixture.creator',
            localId: 'vm',
        },
        schemaVersion: 1,
        name: 'Guest',
        choices: {},
    };
}

function minimalAdmittedInput(enrollmentAccountId: string) {
    return {
        enrollmentAccountId,
        requestEnvelopeDigest: 'a'.repeat(64),
    };
}

async function measureSql<T>(run: () => Promise<T>): Promise<Readonly<{ result: T; sqlCount: number }>> {
    return await withSqlTelemetryScope(async () => {
        const result = await run();
        return { result, sqlCount: readSqlTelemetrySummary()?.sqlCount ?? 0 };
    });
}

describe('managedRead set-read SQL cost', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-managed-read-sql-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: HOME_ID,
                HAPPIER_SQL_TELEMETRY: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it('keeps getManagedMachineBatch SQL count constant across batch size for custodian and shared-manager reads', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sharedManager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });

        const createdIds: string[] = [];
        for (let index = 0; index < 5; index += 1) {
            const controllerId = randomUUID();
            const installationId = randomUUID();
            await db.machine.create({
                data: {
                    id: controllerId,
                    accountId: custodian.id,
                    metadata: '{}',
                    kind: 'persistent',
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture(new Uint8Array(32).fill(index + 1)).publicKey),
                },
            });
            await db.machineGrant.create({
                data: {
                    machineId: controllerId,
                    principalKind: 'account',
                    accountId: sharedManager.id,
                    accessLevel: 'admin',
                    createdByAccountId: custodian.id,
                },
            });
            const managedId = randomUUID();
            await db.managedMachine.create({
                data: {
                    id: managedId,
                    homeId: HOME_ID,
                    custodianAccountId: custodian.id,
                    controllerMachineId: controllerId,
                    controllerInstallationId: installationId,
                    admittedActionRequestId: randomUUID(),
                    admittedInput: minimalAdmittedInput(custodian.id),
                    launch: minimalLaunchSnapshot(),
                    allocation: 'bound',
                    resource: { contributionRef: { pluginId: 'fixture.creator', localId: 'vm' }, schemaVersion: 1, value: {} },
                    creationState: 'active',
                    desired: 'start',
                    desiredWhen: 'now',
                    retention: { kind: 'until-delete' },
                    wakeOnAcceptedMessage: false,
                    intentRevision: 1,
                },
            });
            createdIds.push(managedId);
        }

        const outsiderManagedId = randomUUID();
        await db.managedMachine.create({
            data: {
                id: outsiderManagedId,
                homeId: HOME_ID,
                custodianAccountId: outsider.id,
                admittedActionRequestId: randomUUID(),
                admittedInput: minimalAdmittedInput(outsider.id),
                launch: minimalLaunchSnapshot(),
                allocation: 'bound',
                resource: { contributionRef: { pluginId: 'fixture.creator', localId: 'vm' }, schemaVersion: 1, value: {} },
                creationState: 'active',
                desired: 'start',
                desiredWhen: 'now',
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
                intentRevision: 1,
            },
        });
        const missingId = randomUUID();

        // Warm the process-cached server identity before comparing N=1 vs N=5 SQL counts.
        await getManagedMachineBatch({ actorAccountId: custodian.id, input: { homeId: HOME_ID, managedIds: [missingId] } });

        // Custodian: N=1 vs N=5 must use the exact same O(1) SQL statement count (no per-row findUnique).
        const custodianOne = await measureSql(() =>
            getManagedMachineBatch({ actorAccountId: custodian.id, input: { homeId: HOME_ID, managedIds: [createdIds[0]!] } }),
        );
        const custodianMany = await measureSql(() =>
            getManagedMachineBatch({
                actorAccountId: custodian.id,
                input: { homeId: HOME_ID, managedIds: [...createdIds, outsiderManagedId, missingId] },
            }),
        );
        expect(custodianOne.sqlCount).toBeGreaterThan(0);
        expect(custodianMany.sqlCount).toBe(custodianOne.sqlCount);
        expect(custodianMany.result.items).toHaveLength(7);
        for (let index = 0; index < 5; index += 1) {
            const item = custodianMany.result.items[index]!;
            expect('read' in item).toBe(true);
            if ('read' in item) {
                const machine = unwrapManagedMachineReadV1(item.read);
                expect(machine.id).toBe(createdIds[index]);
                expect(machine.controllerAccess?.custodian.accountId).toBe(custodian.id);
            }
        }
        expect(custodianMany.result.items[5]).toEqual({ managedId: outsiderManagedId, code: 'permission_denied' });
        expect(custodianMany.result.items[6]).toEqual({ managedId: missingId, code: 'managed_not_found' });

        // Shared manager: N=1 vs N=5 must also stay O(1) (1 role-graph set read + 1 controller set read).
        const sharedOne = await measureSql(() =>
            getManagedMachineBatch({ actorAccountId: sharedManager.id, input: { homeId: HOME_ID, managedIds: [createdIds[0]!] } }),
        );
        const sharedMany = await measureSql(() =>
            getManagedMachineBatch({ actorAccountId: sharedManager.id, input: { homeId: HOME_ID, managedIds: createdIds } }),
        );
        expect(sharedOne.sqlCount).toBeGreaterThan(0);
        expect(sharedMany.sqlCount).toBe(sharedOne.sqlCount);
        expect(sharedMany.result.items.every(item => 'read' in item && unwrapManagedMachineReadV1(item.read).controllerAccess?.custodian.accountId === custodian.id)).toBe(true);
    });

    it('skips machine access-graph queries in listManagedMachines when all matched rows are custodian-owned', async () => {
        const emptyAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const ownerAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const controllerId = randomUUID();
        const enrolledId = randomUUID();
        await db.machine.createMany({
            data: [
                { id: controllerId, accountId: ownerAccount.id, metadata: '{}', installationId: randomUUID() },
                { id: enrolledId, accountId: ownerAccount.id, metadata: '{}', installationId: randomUUID() },
            ],
        });
        await db.managedMachine.create({
            data: {
                id: randomUUID(),
                homeId: HOME_ID,
                custodianAccountId: ownerAccount.id,
                controllerMachineId: controllerId,
                controllerInstallationId: randomUUID(),
                enrolledMachineId: enrolledId,
                admittedActionRequestId: randomUUID(),
                admittedInput: minimalAdmittedInput(ownerAccount.id),
                launch: minimalLaunchSnapshot(),
                allocation: 'bound',
                resource: { contributionRef: { pluginId: 'fixture.creator', localId: 'vm' }, schemaVersion: 1, value: {} },
                creationState: 'active',
                desired: 'start',
                desiredWhen: 'now',
                retention: { kind: 'until-delete' },
                wakeOnAcceptedMessage: false,
                intentRevision: 1,
            },
        });

        const emptyList = await measureSql(() =>
            listManagedMachines({ actorAccountId: emptyAccount.id, input: { homeId: HOME_ID, enrolledMachineId: randomUUID() } }),
        );
        const ownedList = await measureSql(() =>
            listManagedMachines({ actorAccountId: ownerAccount.id, input: { homeId: HOME_ID, enrolledMachineId: enrolledId } }),
        );
        expect(ownedList.result.machines).toHaveLength(1);
        expect(ownedList.sqlCount).toBe(emptyList.sqlCount);
    });
});
