import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { listMachinePools } from './machinePoolService';

const provider = getDbProviderFromEnv(process.env, 'sqlite');

describe.skipIf(provider !== 'sqlite' && provider !== 'postgres')('Pool collection aggregate reads', () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        if (provider === 'sqlite') {
            sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-pool-collection-', initAuth: false });
            return;
        }
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Use the disposable PostgreSQL DB-contract harness');
        }
        initDbPostgres();
        await db.$connect();
    }, 120_000);

    afterAll(async () => {
        if (sqlite) await sqlite.close();
        else await shutdownDbClient();
    });

    it('reads owned and one Team chunk in one aggregate while keeping each Pool’s custody and scope', async () => {
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const publisher = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Readable Team' } });
        const otherTeam = await db.team.create({ data: { name: 'Unrelated Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: viewer.id, role: 'member' },
            { teamId: team.id, accountId: publisher.id, role: 'admin' },
            { teamId: otherTeam.id, accountId: publisher.id, role: 'admin' },
        ] });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: publisher.id, metadata: '{}' } });
        const shared = '00000000-0000-4000-8000-000000000001';
        const owned = '00000000-0000-4000-8000-000000000002';
        const ownedOutsideTeam = '00000000-0000-4000-8000-000000000003';
        const foreignOutsideTeam = '00000000-0000-4000-8000-000000000004';
        const createdAt = new Date('2026-09-08T10:00:00Z');
        await db.machinePool.createMany({ data: [
            { id: shared, accountId: publisher.id, teamId: team.id },
            { id: owned, accountId: viewer.id, teamId: team.id },
            { id: ownedOutsideTeam, accountId: viewer.id, teamId: otherTeam.id },
            { id: foreignOutsideTeam, accountId: publisher.id, teamId: otherTeam.id },
        ].map(pool => ({ ...pool, name: storedPlainPrivateLabel('Pool'), createdAt })) });
        await db.machinePoolMember.create({ data: { poolId: shared, machineId: machine.id, priorityTier: 0 } });

        const io = { in: () => ({ fetchSockets: async () => [] }) };
        async function read(sharedWithTeamId?: string) {
            let aggregates = 0;
            const stopObserving = observePrismaRequests(db, { before: ({ model, action }) => {
                if (model === 'MachinePool' && action === 'findMany') aggregates++;
            } });
            try {
                const { pools } = await listMachinePools({ accountId: viewer.id, io, sharedWithTeamId });
                return { aggregates, pools };
            } finally {
                stopObserving();
            }
        }

        const sharedView = { pool: { id: shared, members: [] },
            access: { canManage: false, canResolve: false, canViewMembers: false } };
        const ownedView = { pool: { id: owned }, access: { canManage: true, canResolve: true, canViewMembers: true } };
        const unscoped = await read();
        expect(unscoped.pools).toMatchObject([sharedView, ownedView, { pool: { id: ownedOutsideTeam } }]);
        expect.soft(unscoped.aggregates).toBe(1);
        expect(await read(team.id)).toMatchObject({ aggregates: 1, pools: [
            { ...sharedView, sharedWithTeamScope: 'team' }, { ...ownedView, sharedWithTeamScope: 'team' },
        ] });

        await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: publisher.id } },
            data: { status: 'suspended' } });
        expect(await read()).toMatchObject({ aggregates: 1, pools: [ownedView, { pool: { id: ownedOutsideTeam } }] });
        expect(await read(team.id)).toMatchObject({ aggregates: 1, pools: [{ ...ownedView, sharedWithTeamScope: 'team' }] });

        await db.teamMembership.delete({ where: { teamId_accountId: { teamId: team.id, accountId: viewer.id } } });
        expect(await read()).toMatchObject({ aggregates: 1, pools: [ownedView, { pool: { id: ownedOutsideTeam } }] });
    });
});
