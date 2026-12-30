import { randomUUID } from 'node:crypto';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createMachineWithInstallationIdentityInTx } from '@/app/machines/machineMutations';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: 'cloud-team-machine-cap-', initAuth: false,
        env: { HAPPIER_PLANS__CONFIG: 'cloud', HAPPIER_DB_TX_MAX_RETRIES: '0' },
    });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('allows just one of two concurrent Cloud Team Machine registrations into the last available slot', async () => {
    const accounts = await Promise.all(Array.from({ length: 3 }, () => db.account.create({
        data: { publicKey: `pk-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true },
    })));
    const team = await db.team.create({ data: { name: 'Cloud Team concurrent machines', paidSeats: accounts.length } });
    await db.teamMembership.createMany({ data: accounts.map(account => ({
        accountId: account.id, teamId: team.id, status: 'active', role: 'member',
    })) });
    const perSeat = HAPPIER_CLOUD_PLANS_CATALOG_V1.team.registeredPersistentMachinesPerSeat;
    const limit = accounts.length * perSeat;
    const machineOwners = accounts.flatMap((account, index) =>
        Array<string>(index === 0 ? perSeat + 1 : perSeat - 1).fill(account.id));
    const metadata = encodePlainMachineStoredContent({ host: 'registration' });
    await db.machine.createMany({ data: machineOwners.map(accountId => ({
        id: randomUUID(), accountId, kind: 'persistent', metadata,
    })) });

    const results = await Promise.allSettled(accounts.slice(1).map(account => inTx(tx =>
        createMachineWithInstallationIdentityInTx(tx, {
            accountId: account.id, machineId: randomUUID(), kind: 'persistent', metadata,
            daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            installationIdentity: null, contentPublicKeyFingerprint: null, replacementReason: 'test',
        }), { isolationLevel: 'ReadCommitted' })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ code: 'registered_persistent_machines_limit', limit, current: limit }) },
    ]);
    expect(await db.machine.count({ where: { accountId: { in: accounts.map(account => account.id) } } })).toBe(limit);
});
