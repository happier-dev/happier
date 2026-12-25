import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { eventRouter } from '@/app/events/eventRouter';
import { createFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { machineUpdateHandler } from './machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from './machineSocketInstallationProof';

describe("a computer tells a guest's App that something waits for him", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-operation-wake-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => { await harness?.close(); });

    const account = (encryptionMode: 'plain' | 'e2ee' = 'plain') => db.account.create({ data: { publicKey: randomUUID(), encryptionMode } });

    async function computer(ownerId: string, guestIds: readonly string[]) {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: ownerId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        for (const accountId of guestIds) expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: ownerId, machineId: machine.id,
            principal: { kind: 'account', accountId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        return machine;
    }

    /** What reaches people's Apps when this computer's own connection sends the wake. */
    async function wake(owner: Readonly<{ id: string; tokenEpoch: number }>, place: Readonly<{ id: string; installationId: string | null }>, accountId: string, machineId = place.id) {
        const sent = vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => {});
        const socket = createFakeSocket({ data: { clientType: 'machine-scoped', machineId: place.id, authAuthority: 'present_user',
            tokenEpoch: owner.tokenEpoch, [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: place.installationId } });
        machineUpdateHandler(owner.id, socket as unknown as Socket, {
            operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const payload = { type: 'action-operation-updated', machineId, content: { t: 'waiting_changed', accountId, operationId: 'operation-1' } };
        await getSocketHandler(socket, 'action-operation-updated')(payload);
        return { payload, sent: sent.mock.calls.map(([event]) => event) };
    }

    it.each(['plain', 'e2ee'] as const)("reaches only the guest it names (%s guest)", async mode => {
        const [owner, guest, other] = [await account(), await account(mode), await account()];
        const place = await computer(owner.id, [guest.id, other.id]);
        const { payload, sent } = await wake(owner, place, guest.id);
        expect(sent).toEqual([{ userId: guest.id, payload, recipientFilter: { type: 'user-scoped-only' } }]);
    });

    it('tells nobody who has no access to this computer, nothing to its owner, and nothing about another computer', async () => {
        const [owner, guest, stranger] = [await account(), await account(), await account()];
        const [place, other] = [await computer(owner.id, []), await computer(owner.id, [guest.id])];
        expect((await wake(owner, place, stranger.id)).sent).toEqual([]);
        expect((await wake(owner, place, owner.id)).sent).toEqual([]);
        expect((await wake(owner, place, guest.id)).sent).toEqual([]);
        expect((await wake(owner, place, guest.id, other.id)).sent).toEqual([]);
    });
});
