import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import {
    ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema,
} from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { decodeBase64 } from '@/encryption/base64';
import { sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storage';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

import { buildNewArtifactUpdate } from '../../../../../server/sources/app/events/artifactEventPayloadBuilders';
import { fetchAndApplyArtifactChanges, type ArtifactDataKeyCache } from '../artifacts/syncArtifacts';
import { handleUpdateContainer } from './socket';
import { parseUpdateContainer } from './socketParse';

const id = '11111111-1111-4111-8111-999999999901';
const title = 'Result ready';
const noticeHint = ACCOUNT_NOTICE_ARTIFACT_KIND_V1;

async function throughSocket(encryption: Encryption, artifactDataKeys: ArtifactDataKeyCache, event: unknown) {
    const updateData = parseUpdateContainer(event);
    if (!updateData) throw new Error('Expected an admitted Artifact announcement');
    await handleUpdateContainer({
        updateData, encryption, artifactDataKeys,
        applySessions: vi.fn(), fetchSessions: vi.fn(), applyMessages: vi.fn(), onSessionVisible: vi.fn(),
        isSessionMessagesLoaded: () => false, getSessionMaterializedMaxSeq: () => 0,
        markSessionMaterializedMaxSeq: vi.fn(), onMessageGapDetected: vi.fn(), assumeUsers: async () => {},
        invalidateMachines: vi.fn(), invalidateSessions: vi.fn(), invalidateArtifacts: vi.fn(),
        invalidateFriends: vi.fn(), invalidateFeed: vi.fn(), invalidateAutomations: vi.fn(), log: { log: vi.fn() },
    });
}

describe('new Artifact announcements through the App socket', () => {
    it.each([
        { name: 'a classified Inbox notice', notice: true, hint: noticeHint, opens: true },
        { name: 'an Inbox notice without a hint', notice: true, hint: undefined, opens: false },
        { name: 'an Inbox notice with a different kind hint', notice: true, hint: 'document.v1', opens: false },
        { name: 'an unclassified document', notice: false, hint: undefined, opens: true },
        { name: 'a document classified without a hint', notice: false, hint: null, opens: true },
    ])('stores the first socket view of $name', async ({ notice, hint, opens }) => {
        const previous = storage.getState();
        const writes: DecryptedArtifact[] = [];
        const unsubscribe = storage.subscribe((state, before) => {
            const row = state.artifacts[id];
            if (row && row !== before.artifacts[id]) writes.push(row);
        });
        try {
            const encryption = await Encryption.create(tweetnacl.randomBytes(32));
            const dataKey = tweetnacl.randomBytes(32);
            const codec = new ArtifactEncryption(dataKey);
            const content = AccountNoticeArtifactBodyV1Schema.parse({
                v: 1, type: 'update', resolved: false, body: 'A new result is ready',
                source: { kind: 'host', topic: 'notify_me', actionRequestId: id },
            });
            const header = notice
                ? AccountNoticeArtifactHeaderV1Schema.parse({ ...content, kind: noticeHint, title, status: 'open' })
                : { title };
            const recipientPublicKey = notice ? await encryption.readOwnAccountXWingPublicKey() : null;
            if (notice && !recipientPublicKey) throw new Error('Expected the Account recipient key');
            const envelope = recipientPublicKey
                ? sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'account-notice', dataKey,
                    recipientPublicKey, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes })
                : await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' });
            const stored = {
                id, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: new Date(1), updatedAt: new Date(1),
                header: decodeBase64(await sealArtifactHeader(codec, id, header, { ownerAccountId: 'owner' }), 'base64'),
                body: decodeBase64(await codec.encryptBody({ body: notice ? JSON.stringify(content) : 'A document' }), 'base64'),
                dataEncryptionKey: envelope,
                ...(hint === undefined ? {} : { kindHint: hint }),
            };
            const event = buildNewArtifactUpdate(stored, 1, 'new-item');
            const artifactDataKeys: ArtifactDataKeyCache = new Map();

            await throughSocket(encryption, artifactDataKeys, JSON.parse(JSON.stringify(event)));

            expect(writes).toHaveLength(1);
            if (opens) {
                expect(writes[0]).toMatchObject({ id, title, isDecrypted: true, rawHeader: header });
            } else {
                expect(writes[0]).toMatchObject({
                    id, title: null, header: null, isDecrypted: false,
                    availability: { kind: 'locked', reason: 'decryption_failed' },
                });
            }
            if (hint === undefined) expect(writes[0]).not.toHaveProperty('kindHint');
            else expect(writes[0]).toHaveProperty('kindHint', hint);

            if (!opens) {
                const row = {
                    id, kindHint: noticeHint, ownerAccountId: 'owner', access: 'owner',
                    encryptionMode: 'e2ee', publicAudience: 'none',
                    header: event.body.header, headerVersion: 1, body: event.body.body, bodyVersion: 1,
                    seq: 1, createdAt: 1, updatedAt: 1, dataEncryptionKey: event.body.dataEncryptionKey,
                };
                await fetchAndApplyArtifactChanges({
                    artifactIds: [id], credentials: { token: 'notice-read-fixture' }, encryption, artifactDataKeys,
                    request: async (path, init) => {
                        expect(path).toBe('/v1/artifacts/read');
                        return createArtifactReadBatchHttpResponse(JSON.parse(String(init?.body)), artifactId =>
                            ({ artifactId, ok: true, artifact: row, recipientCensus: null }));
                    },
                    getCurrentArtifacts: () => storage.getState().artifacts,
                    applyArtifacts: storage.getState().applyArtifacts, deleteArtifact: storage.getState().deleteArtifact,
                });
                expect(writes).toHaveLength(2);
                expect(writes[1]).toMatchObject({ id, title, kindHint: noticeHint, isDecrypted: true, rawHeader: header });
            }
        } finally {
            unsubscribe();
            storage.setState(previous);
        }
    });
});
