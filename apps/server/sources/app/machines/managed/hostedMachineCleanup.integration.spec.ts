import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    eraseHostedMachinesForAccount,
    listHostedManagedMachineIdsForAccountInTx,
} from './hostedMachineCleanup';

const homeId = 'srv_hosted_cleanup_test_home_001';
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-machine-cleanup-' });
}, 120_000);

afterEach(async () => {
    await harness?.close();
});

async function createManagedRow(overrides: Partial<Parameters<typeof db.managedMachine.create>[0]['data']> & {
    custodianAccountId: string;
}) {
    return await db.managedMachine.create({
        data: {
            homeId,
            controllerMachineId: null,
            controllerInstallationId: null,
            admittedActionRequestId: randomUUID(),
            admittedInput: { v: 1 },
            launch: {},
            retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: true,
            presetId: randomUUID(),
            presetRevision: 1,
            presetConfigurationRevision: 1,
            presetSetupRevision: 1,
            allocation: 'bound',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId: randomUUID(), resourceRevision: 1 },
            ...overrides,
        },
    });
}

it('lists only current-Home hosted managed Machine IDs eligible for automatic erasure', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const controller = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });

    const eligible = await createManagedRow({ custodianAccountId: account.id });
    await createManagedRow({ custodianAccountId: account.id, homeId: 'srv_other_home_00000000000000002' });
    await createManagedRow({
        custodianAccountId: account.id,
        controllerMachineId: controller.id,
        controllerInstallationId: randomUUID(),
    });
    await createManagedRow({ custodianAccountId: account.id, presetId: null });
    await createManagedRow({ custodianAccountId: account.id, allocation: 'confirmed-absent' });
    await createManagedRow({ custodianAccountId: account.id, bootstrapCredentialRef: { kind: 'inline' } });
    await createManagedRow({ custodianAccountId: otherAccount.id });

    const env = { HAPPIER_SERVER_IDENTITY_ID: homeId };
    const listed = await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, account.id, env));
    expect(listed).toEqual([eligible.id]);
    expect(await inTx(tx => listHostedManagedMachineIdsForAccountInTx(tx, account.id, {}))).toEqual([]);
});

it('allows self-host erasure without a Home ID only when the retired Account has no hosted Machine custody', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain', status: 'disabled' } });

    expect(await eraseHostedMachinesForAccount(account.id, {})).toBe(true);

    await createManagedRow({ custodianAccountId: account.id });
    expect(await eraseHostedMachinesForAccount(account.id, {})).toBe(false);
});
