import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unwrapManagedMachineReadV1, type ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { storeOpaquePresetLaunch } from './managedMachineProjection';
import { getManagedMachine, getManagedMachineBatch, listManagedMachines } from './managedRead';

const homeId = `srv_${'d'.repeat(32)}`;

describe('what a computer was made for', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-creation-request-', initAuth: false, initEncrypt: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('tells the person whose Run a computer is made for which Run it is, and nobody it is shared with', async () => {
        const [owner, manager, viewer] = await Promise.all(['owner', 'manager', 'viewer'].map(() =>
            db.account.create({ data: { encryptionMode: 'plain' } })));
        const guest = await db.machine.create({ data: { id: randomUUID(), accountId: owner!.id, metadata: '{}', installationId: randomUUID() } });
        for (const [account, accessLevel] of [[manager!, 'admin'], [viewer!, 'view']] as const) {
            await db.machineGrant.create({ data: { machineId: guest.id, principalKind: 'account', accountId: account.id, accessLevel,
                createdByAccountId: owner!.id } });
        }
        const runId = randomUUID();
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: owner!.id, enrolledMachineId: guest.id,
            admittedActionRequestId: runId, admittedInput: { enrollmentAccountId: owner!.id, requestEnvelopeDigest: 'a'.repeat(64) },
            presetId: randomUUID(), presetRevision: 1, launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
                content: { t: 'plain', v: { v: 1, name: 'Always on' } } }),
            allocation: 'may-exist', creationState: 'active', desired: 'start', desiredWhen: 'now', retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false, intentRevision: 1 } });

        const reads = async (actorAccountId: string): Promise<(string | undefined)[]> => {
            const { machines } = await listManagedMachines({ actorAccountId, input: { homeId } });
            const { items } = await getManagedMachineBatch({ actorAccountId, input: { homeId, managedIds: [row.id] } });
            const rows: ManagedMachineReadV1[] = [...machines, ...items.flatMap(item => 'read' in item ? [item.read] : []),
                await getManagedMachine({ actorAccountId, input: { homeId, managedId: row.id } })];
            expect(rows).toHaveLength(3);
            return rows.map(read => unwrapManagedMachineReadV1(read).creationRequestId);
        };
        expect(await reads(owner!.id)).toEqual([runId, runId, runId]);
        expect(await reads(manager!.id)).toEqual([undefined, undefined, undefined]);
        expect(await reads(viewer!.id)).toEqual([undefined, undefined, undefined]);
    });
});
