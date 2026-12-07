import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    decodeBase64,
    encodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import {
    listMachineAccessGrantsInTx,
    readAccessibleMachineOpeningsInTx,
    removeMachineAccessGrantInTx,
    setMachineAccessGrantInTx,
} from '@/app/machines/machineAccess';

function countModels<T>(run: () => Promise<T>): Promise<{
    value: T;
    requests: Array<{ model: string | undefined; action: string; args: unknown }>;
}> {
    const requests: Array<{ model: string | undefined; action: string; args: unknown }> = [];
    const stop = observeSqliteRequests({
        before: request => {
            requests.push({ model: request.model, action: request.action, args: request.args });
        },
    });
    return run().then(
        value => {
            stop();
            return { value, requests };
        },
        error => {
            stop();
            throw error;
        },
    );
}

describe('Machines Server Wave 3 Perf Cost Contracts (SQLite — W3-9)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-mach-server-perf-w3-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machineKeyEnvelope.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function createE2eeAccount(name: string) {
        const keyPair = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keyPair.publicKey);
        const account = await db.account.create({
            data: {
                encryptionMode: 'e2ee',
                name,
                ...binding,
            },
        });
        return { account, keyPair };
    }

    async function createE2eeMachine(owner: { account: { id: string }; keyPair: tweetnacl.BoxKeyPair }) {
        const rawDataKey = new Uint8Array(32).fill(7);
        const ownerEnvelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: rawDataKey,
            recipientPublicKey: owner.keyPair.publicKey,
            randomBytes: size => new Uint8Array(randomBytes(size)),
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.account.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodeBase64(new Uint8Array([1, 2, 3, 4])),
                daemonState: encodeBase64(new Uint8Array([5, 6, 7, 8])),
                dataEncryptionKey: new Uint8Array(ownerEnvelope),
            },
        });
        return { machine, rawDataKey };
    }

    it('W3-9a: readAccessibleMachineOpeningsInTx skips MachineGrant queries for owned machines', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                active: true,
                installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: 'owned-host' }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            },
        });

        const measured = await countModels(() => inTxModule.inReadSnapshot(tx =>
            readAccessibleMachineOpeningsInTx(tx, {
                actorAccountId: owner.id,
                machineIds: [machine.id],
                includeManagedWakeAvailability: false,
            }),
        ));

        expect(measured.value.get(machine.id)?.owned).toBe(true);
        const grantReads = measured.requests.filter(r => r.model === 'MachineGrant');
        expect(grantReads).toHaveLength(0);
        const machineQueriesWithGrantsInclude = measured.requests.filter(r =>
            r.model === 'Machine'
            && Boolean((r.args as { include?: { grants?: unknown } } | undefined)?.include?.grants),
        );
        expect(machineQueriesWithGrantsInclude).toHaveLength(0);
    });

    it('W3-9b: listMachineAccessGrantsInTx folds Account (3->1) and MachineKeyEnvelope (2->1) batch reads', async () => {
        const owner = await createE2eeAccount('Owner');
        const manager = await createE2eeAccount('Manager');
        const memberA = await createE2eeAccount('Member A');
        const memberB = await createE2eeAccount('Member B');
        const { machine } = await createE2eeMachine(owner);

        await db.machineGrant.createMany({
            data: [
                { machineId: machine.id, principalKind: 'account', accountId: manager.account.id, accessLevel: 'admin', createdByAccountId: owner.account.id },
                { machineId: machine.id, principalKind: 'account', accountId: memberA.account.id, accessLevel: 'view', createdByAccountId: owner.account.id },
                { machineId: machine.id, principalKind: 'account', accountId: memberB.account.id, accessLevel: 'view', createdByAccountId: owner.account.id },
            ],
        });

        const measured = await countModels(() => inTxModule.inReadSnapshot(tx =>
            listMachineAccessGrantsInTx(tx, { actorAccountId: manager.account.id, machineId: machine.id }),
        ));

        expect('grants' in measured.value).toBe(true);
        if ('grants' in measured.value) {
            expect(measured.value.canManage).toBe(true);
            expect(measured.value.grants).toHaveLength(3);
            expect(measured.value.currentRequesterDisplayIdentities?.length).toBeGreaterThanOrEqual(4);
        }

        const accountReads = measured.requests.filter(r => r.model === 'Account' && r.action.startsWith('find'));
        const envelopeReads = measured.requests.filter(r => r.model === 'MachineKeyEnvelope' && r.action.startsWith('find'));
        expect(accountReads).toHaveLength(1);
        expect(envelopeReads).toHaveLength(1);
    });

    it('W3-9c/d: setMachineAccessGrantInTx and removeMachineAccessGrantInTx reuse validated principal and post-publish role graph', async () => {
        const owner = await createE2eeAccount('Owner');
        const grantee = await createE2eeAccount('Grantee');
        const { machine } = await createE2eeMachine(owner);

        await db.userRelationship.createMany({
            data: [
                { fromUserId: owner.account.id, toUserId: grantee.account.id, status: 'friend' },
                { fromUserId: grantee.account.id, toUserId: owner.account.id, status: 'friend' },
            ],
        });

        const setMeasured = await countModels(() => inTxModule.inTx(tx =>
            setMachineAccessGrantInTx(tx, {
                actorAccountId: owner.account.id,
                machineId: machine.id,
                principal: { kind: 'account', accountId: grantee.account.id },
                level: 'view',
            }),
        ));

        expect(setMeasured.value).toMatchObject({ kind: 'saved', readiness: 'key_pending', canPrepareKeys: true });
        // Post-publish should NOT re-read Machine via readFactsInTx (only initial managerInTx + impact capture/apply reads).
        const setMachineFindUnique = setMeasured.requests.filter(r => r.model === 'Machine' && r.action === 'findUnique');
        expect(setMachineFindUnique).toHaveLength(1);
        // Should NOT re-query Account via findUniqueOrThrow after validateResourceGrantPrincipalInTx.
        const setAccountFindUnique = setMeasured.requests.filter(r => r.model === 'Account' && r.action === 'findUniqueOrThrow');
        expect(setAccountFindUnique).toHaveLength(0);

        const removeMeasured = await countModels(() => inTxModule.inTx(tx =>
            removeMachineAccessGrantInTx(tx, {
                actorAccountId: owner.account.id,
                machineId: machine.id,
                principal: { kind: 'account', accountId: grantee.account.id },
            }),
        ));

        expect(removeMeasured.value).toEqual({ kind: 'removed', effectiveAccess: 'none' });
        // Post-publish should NOT re-run resolveEffectiveMachineRoleInTx (Machine.findMany in readMachineRoleGraphForMachinesInTx).
        // Before: readFactsInTx (findUnique) + capture (findMany) + apply (findMany) + custody (findMany) + resolveEffectiveMachineRoleInTx (findMany).
        // After: no trailing resolveEffectiveMachineRoleInTx Machine.findMany.
        const removeMachineFindMany = removeMeasured.requests.filter(r => r.model === 'Machine' && r.action === 'findMany');
        expect(removeMachineFindMany).toHaveLength(3);
    });
});
