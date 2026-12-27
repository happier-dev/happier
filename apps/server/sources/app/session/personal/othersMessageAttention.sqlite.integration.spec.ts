import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { encodeSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { computeAccountActivityBadgeCounts } from '@/app/activity/accountActivityBadge';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { listSessionsForAccount } from '@/app/session/listing/service';
import { createV2SessionListServerTiming } from '@/app/session/listing/timing';
import { deletePendingMessage, enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readSessionAttentionSignalPageInTx } from './attentionQuery';
import { loadSessionViewerProjection } from './projection';

const authentication = createPresentUserSessionAccessAuthentication();

describe('a guest message waiting in a closed Session (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'others-message-attention-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    /** A message reaches the running Session, then its runner goes away before taking it. */
    async function sharedSession(ownerId: string, guestId: string) {
        const session = await db.session.create({ data: { accountId: ownerId, tag: randomUUID(), metadata: '{"v":1}',
            metadataLayoutVersion: 1, ownerMetadata: '{"t":"plain","v":{"v":1}}', encryptionMode: 'plain', active: true, currentStorageState: 'hosted' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: ownerId,
            accountId: guestId, accessLevel: 'edit' } });
        return session;
    }
    async function send(sessionId: string, actorUserId: string) {
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ actorUserId, authentication, sessionId, localId, requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'please look' } } } })).toMatchObject({ ok: true });
        return localId;
    }
    const close = (id: string) => db.session.update({ where: { id }, data: { active: false } });
    async function list(userId: string, limit = 50) {
        const page = await listSessionsForAccount({ userId, authentication, source: { kind: 'legacy', storage: 'active', limit },
            rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
        return new Map((page?.sessions ?? []).map(row => [row.id, row]));
    }
    async function detail(userId: string, sessionId: string) {
        let session: Record<string, unknown> = {};
        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}?accessProjectionVersion=1`,
                headers: { 'x-test-user-id': userId, 'x-happier-account-stored-content-protocol': '4' } });
            expect(response.statusCode, response.body).toBe(200);
            session = response.json().session;
        });
        return session;
    }
    const attention = async (accountId: string, sessionId: string) =>
        (await loadSessionViewerProjection({ accountId, sessionId, authentication }))?.attention;
    const badge = async (accountId: string) => (await computeAccountActivityBadgeCounts([accountId])).get(accountId) ?? 0;

    it('marks the Session for its owner in the list, the record and the badge until the message is taken back', async () => {
        const [owner, guest] = [await account(), await account()];
        const session = await sharedSession(owner.id, guest.id);
        const localId = await send(session.id, guest.id);
        // A live runner takes the message itself: the count is known, but nothing asks for the owner.
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingFromOthersCount: 1, viewer: { attention: { reasons: [] } } });

        await close(session.id);
        const marked = { pendingFromOthersCount: 1, pendingBlockedCount: 0,
            viewer: { attention: { needsAttention: true, primary: 'pending_blocked', reasons: ['pending_blocked'] } } };
        expect((await list(owner.id)).get(session.id)).toMatchObject(marked);
        expect(await detail(owner.id, session.id)).toMatchObject(marked);
        expect(await attention(owner.id, session.id)).toMatchObject(marked.viewer.attention);
        expect(await badge(owner.id)).toBe(1);

        // The guest learns neither the count nor a mark.
        for (const row of [(await list(guest.id)).get(session.id), await detail(guest.id, session.id)]) {
            expect(row).toMatchObject({ id: session.id });
            expect(row).not.toHaveProperty('pendingFromOthersCount');
            expect(row).not.toMatchObject({ viewer: { attention: { needsAttention: true } } });
        }
        expect(await badge(guest.id)).toBe(0);

        expect(await deletePendingMessage({ actorUserId: guest.id, authentication, sessionId: session.id, localId, withdraw: true }))
            .toMatchObject({ ok: true });
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingFromOthersCount: 0, viewer: { attention: { reasons: [] } } });
        expect(await attention(owner.id, session.id)).toMatchObject({ needsAttention: false });
        expect(await badge(owner.id)).toBe(0);
    });

    it('stays quiet for an archived Session and while its start is on its way', async () => {
        const [owner, guest] = [await account(), await account()];
        const session = await sharedSession(owner.id, guest.id);
        await send(session.id, guest.id);
        await close(session.id);
        await db.session.update({ where: { id: session.id }, data: { archivedAt: new Date() } });
        expect(await attention(owner.id, session.id)).toMatchObject({ needsAttention: false });
        expect(await badge(owner.id)).toBe(0);

        await db.session.update({ where: { id: session.id }, data: { archivedAt: null } });
        expect(await badge(owner.id)).toBe(1);
        // The owner sends too: their own message starts the Session on its Machine.
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: owner.id, sessionId: session.id, machineId: machine.id, data: 'test-key' } });
        expect(await enqueuePendingMessage({ actorUserId: owner.id, authentication, sessionId: session.id, localId: randomUUID(), targetMachineId: machine.id,
            requestedAction: { v: 1, kind: 'send_now' }, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'go on' } } } }))
            .toMatchObject({ ok: true });
        expect(await db.session.findUniqueOrThrow({ where: { id: session.id } })).toMatchObject({ pendingActivationStatus: 'waiting' });
        expect(await attention(owner.id, session.id)).toMatchObject({ needsAttention: false });
        expect(await badge(owner.id)).toBe(0);
    });

    it('does not count what the owner, their Automation or their Agent queued', async () => {
        const [owner, guest] = [await account(), await account()];
        const session = await sharedSession(owner.id, guest.id);
        await send(session.id, owner.id);
        const localId = await send(session.id, owner.id);
        await db.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId: session.id, localId } }, data: { authorAccountId: null } });
        await close(session.id);
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingCount: 2, pendingFromOthersCount: 0, viewer: { attention: { reasons: [] } } });
        expect(await badge(owner.id)).toBe(0);
    });

    it('does not count an answer that waits for the computer as a waiting message', async () => {
        const [owner, guest] = [await account(), await account()];
        const session = await sharedSession(owner.id, guest.id);
        await send(session.id, owner.id);
        await db.sessionPendingMessage.create({ data: { sessionId: session.id, localId: randomUUID(), authorAccountId: guest.id, position: 9,
            content: { t: 'plain', v: {} }, requestedAction: { v: 3, kind: 'respond_to_agent' } } });
        await close(session.id);
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingCount: 1, pendingFromOthersCount: 0, viewer: { attention: { reasons: [] } } });
        const signals = () => inTx(tx => readSessionAttentionSignalPageInTx(tx, { accountIds: [owner.id], now: new Date(), take: 10 }));
        expect(await signals()).toEqual([]);

        await send(session.id, guest.id);
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingFromOthersCount: 1 });
        expect(await signals()).toEqual([{ id: session.id }]);
    });

    it('marks an end-to-end encrypted Session the same way', async () => {
        const [ownerKeys, guestKeys] = [tweetnacl.box.keyPair(), tweetnacl.box.keyPair()];
        const encrypted = (keys: tweetnacl.BoxKeyPair) => db.account.create({ data: { ...createSignedAccountContentBinding(keys.publicKey), encryptionMode: 'e2ee' } });
        const [owner, guest] = [await encrypted(ownerKeys), await encrypted(guestKeys)];
        const ownerMetadata = encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: ownerKeys.secretKey }, randomBytes: tweetnacl.randomBytes, ownerMetadata: { v: 1 } }));
        const dataKey = tweetnacl.randomBytes(32);
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: 'opaque', metadataLayoutVersion: 1, ownerMetadata, encryptionMode: 'e2ee',
            active: true, currentStorageState: 'hosted', dataKeyEnvelopes: { create: [[owner.id, ownerKeys], [guest.id, guestKeys]].map(([id, keys]) => ({
                recipientAccountId: id as string, encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey,
                    recipientPublicKey: (keys as tweetnacl.BoxKeyPair).publicKey, randomBytes: tweetnacl.randomBytes })) })) } } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: guest.id, accessLevel: 'edit' } });
        expect(await enqueuePendingMessage({ actorUserId: guest.id, authentication, sessionId: session.id, localId: randomUUID(),
            requestedAction: { v: 1, kind: 'enqueue' }, messageRole: 'user', content: { t: 'encrypted', c: 'opaque-ciphertext' } })).toMatchObject({ ok: true });
        await close(session.id);
        expect((await list(owner.id)).get(session.id)).toMatchObject({ pendingFromOthersCount: 1, viewer: { attention: { primary: 'pending_blocked' } } });
        expect((await list(guest.id)).get(session.id)).not.toHaveProperty('pendingFromOthersCount');
    });

    it('reads the count once per page however many Sessions wait, and not at all when none does', async () => {
        const [owner, guest] = [await account(), await account()];
        const pageReads = async (limit: number) => {
            let reads = 0;
            const stop = observeSqliteRequests({ before: request => { if (request.model === 'SessionPendingMessage') reads += 1; } });
            try { const rows = await list(owner.id, limit); return { rows, reads }; } finally { stop(); }
        };
        const sessions = [];
        for (let index = 0; index < 6; index += 1) sessions.push(await sharedSession(owner.id, guest.id));
        await Promise.all(sessions.map(session => close(session.id)));
        const quiet = await pageReads(6);
        expect(quiet.rows.size).toBe(6);
        expect(quiet.reads).toBe(0);

        await db.session.updateMany({ where: { accountId: owner.id }, data: { active: true } });
        for (const session of sessions) await send(session.id, guest.id);
        await Promise.all(sessions.map(session => close(session.id)));
        const one = await pageReads(1);
        const six = await pageReads(6);
        expect([...six.rows.values()].map(row => row.pendingFromOthersCount)).toEqual([1, 1, 1, 1, 1, 1]);
        expect(six.reads).toBe(one.reads);
        expect(six.reads).toBe(1);
    });
});
