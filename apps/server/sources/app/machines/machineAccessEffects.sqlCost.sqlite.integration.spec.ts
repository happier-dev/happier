import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { readSqlTelemetrySummary, withSqlTelemetryScope } from '@/utils/sqlTelemetry';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import {
    applyMachineAccessImpactsWithPostStateInTx,
    captureMachineAccessImpactsInTx,
} from './machineAccessEffects';

async function measureSql<T>(run: () => Promise<T>): Promise<Readonly<{ result: T; sqlCount: number }>> {
    return await withSqlTelemetryScope(async () => {
        const result = await run();
        return { result, sqlCount: readSqlTelemetrySummary()?.sqlCount ?? 0 };
    });
}

describe('machineAccessEffects SQL cost (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-machine-access-effects-sql-',
            initAuth: false,
            initEncrypt: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function seedTeamFleet(machineCount: number) {
        const suffix = `${machineCount}-${randomUUID().slice(0, 8)}`;
        const custodianId = `mae-custodian-${suffix}`;
        const adminMemberId = `mae-admin-${suffix}`;
        const revokedMemberId = `mae-member-${suffix}`;
        const peerMemberId = `mae-peer-${suffix}`;

        await db.account.createMany({
            data: [custodianId, adminMemberId, revokedMemberId, peerMemberId].map((id) => ({
                id,
                publicKey: null,
                encryptionMode: 'plain',
            })),
        });

        const team = await db.team.create({ data: { name: `MAE Team ${suffix}` } });
        await db.teamMembership.createMany({
            data: [
                { teamId: team.id, accountId: custodianId, role: 'admin' },
                { teamId: team.id, accountId: adminMemberId, role: 'admin' },
                { teamId: team.id, accountId: revokedMemberId, role: 'member' },
                { teamId: team.id, accountId: peerMemberId, role: 'member' },
            ],
        });

        const machineIds: string[] = [];
        for (let index = 0; index < machineCount; index += 1) {
            const machineId = `mae-machine-${suffix}-${index}`;
            machineIds.push(machineId);
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: custodianId,
                    metadata: '{}',
                    kind: 'persistent',
                },
            });
            await db.machineGrant.create({
                data: {
                    machineId,
                    principalKind: 'team',
                    teamId: team.id,
                    accessLevel: 'admin',
                    createdByAccountId: custodianId,
                },
            });
        }

        return { custodianId, adminMemberId, revokedMemberId, peerMemberId, teamId: team.id, machineIds };
    }

    it('publishes the full access change set without one write per Machine or recipient', async () => {
        const small = await seedTeamFleet(2);
        const large = await seedTeamFleet(12);

        const measureFleetMutation = async (fixture: Awaited<ReturnType<typeof seedTeamFleet>>) => {
            let changeWrites = 0;
            const stopObserving = observeSqliteRequests({ before: ({ model, action }) => {
                if (model === 'AccountChange' && (action === 'upsertOne' || action === 'createMany')) changeWrites++;
            } });
            const applyMeasured = await measureSql(() =>
                inTx(async (tx) => {
                    const impacts = await captureMachineAccessImpactsInTx(tx, {
                        machineIds: fixture.machineIds,
                        accountIds: [fixture.revokedMemberId],
                    });
                    await tx.teamMembership.updateMany({
                        where: { teamId: fixture.teamId, accountId: fixture.revokedMemberId },
                        data: { status: 'suspended' },
                    });
                    return applyMachineAccessImpactsWithPostStateInTx(tx, {
                        impacts: impacts.values(),
                    });
                }),
            ).finally(stopObserving);

            expect(applyMeasured.result.changedAccountIds).toEqual([fixture.revokedMemberId]);
            expect(applyMeasured.result.revokedAccountIds).toEqual([fixture.revokedMemberId]);

            const changes = await db.accountChange.findMany({
                where: {
                    kind: MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1,
                    entityId: { in: fixture.machineIds },
                },
                select: { accountId: true, entityId: true },
            });
            const expectedAccounts = [fixture.adminMemberId, fixture.custodianId, fixture.peerMemberId, fixture.revokedMemberId];
            expect(changes).toHaveLength(fixture.machineIds.length * expectedAccounts.length);
            expect(changes).toEqual(expect.arrayContaining(fixture.machineIds.flatMap(entityId =>
                expectedAccounts.map(accountId => ({ entityId, accountId })))));

            return {
                changeWrites,
                applySqlCount: applyMeasured.sqlCount,
            };
        };

        const smallCounts = await measureFleetMutation(small);
        const largeCounts = await measureFleetMutation(large);

        console.info({ smallCounts, largeCounts });
        expect([smallCounts.changeWrites, largeCounts.changeWrites]).toEqual([1, 1]);
        expect(largeCounts.applySqlCount).toBe(smallCounts.applySqlCount);
    });
});
