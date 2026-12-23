import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'managed-server-repair-', initEncrypt: true });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it('erases only the selected Account’s retained legacy Home repair credentials', async () => {
    await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', homeRole: 'owner' } });
    const createLegacyCredential = async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}', active: true } });
        await db.machineRepairCredential.create({
            data: { machineId: machine.id, publicKey: 'legacy-test-key', encryptedPrivateKey: new TextEncoder().encode('legacy-test-ciphertext') },
        });
        return { accountId: account.id, machineId: machine.id };
    };
    const owner = await createLegacyCredential();
    const bystander = await createLegacyCredential();

    await expect(deleteAccountForErasure({ accountId: owner.accountId })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    await expect(db.machineRepairCredential.count({ where: { machineId: owner.machineId } })).resolves.toBe(0);
    await expect(db.machineRepairCredential.count({ where: { machineId: bystander.machineId } })).resolves.toBe(1);
});
