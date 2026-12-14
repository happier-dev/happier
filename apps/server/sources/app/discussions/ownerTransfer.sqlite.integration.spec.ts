import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveDiscussionMutationEqualityTagV1, serializeDiscussionMutationEqualityIntentV1 } from '@happier-dev/protocol/discussions/equality';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import {
    DiscussionCreateResponseV1Schema,
    DiscussionDetailsResponseV1Schema,
    DiscussionMessagesResponseV1Schema,
} from '@happier-dev/protocol/discussions/api';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { inTx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { prepareDiscussionOwnerTransferRequestV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { DiscussionAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/discussions/access';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { openSessionStoredContent, sealSessionStoredContent } from '../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';

describe('Discussion ownership transfer with enrolled Accounts', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-discussion-owner-transfer-', initAuth: false,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('lets both rotated Accounts open the messages after transferring ownership and excludes an outsider', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 163 });
        const outsider = await createRotatedE2eeAccount({ seed: 165 });
        const dataKey = tweetnacl.randomBytes(32);
        const kem = await loadXWingDraft11();
        const sealKey = async (accountId: string) => {
            const admission = await inTx(tx => readAccountSealRecipientInTx(tx, accountId));
            if (admission.kind !== 'other') throw new Error('Expected the current Account recipient');
            return prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: admission.recipient, dataKey,
                purpose: 'discussion', kem, randomBytes: tweetnacl.randomBytes });
        };
        const ownerEnvelope = await sealKey(owner.accountId);
        const seal = (payload: Parameters<typeof sealSessionStoredContent>[0]['payload']) => sealSessionStoredContent({
            mode: 'e2ee', ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' }, payload,
        });
        const equality = (canonicalIntent: string) => ({
            kind: 'e2eeTag' as const, tag: deriveDiscussionMutationEqualityTagV1({ dataKey, canonicalIntent }),
        });
        const message = (text: string) => {
            const content: DiscussionMessageContentV1 = { v: 1, parts: [{ t: 'text', text }] };
            const intent = { localId: randomUUID(), content, mentionedAccountIds: [] };
            return { intent, request: { ...intent, content: seal(content),
                requestEqualityEvidenceV1: equality(serializeDiscussionMutationEqualityIntentV1({ kind: 'post', ...intent })) } };
        };
        const headers = (accountId: string) => ({
            'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '2',
        });
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const prepare = async (discussionId: string, accountId: string) => {
                const censusResponse = await app.inject({ method: 'GET', url: `/v1/discussions/${discussionId}/data-key/recipients`,
                    headers: headers(owner.accountId) });
                expect(censusResponse.statusCode, censusResponse.body).toBe(200);
                const census = DiscussionAccessRecipientCensusResponseV1Schema.parse(censusResponse.json());
                if (!census.callerDataEncryptionKey) throw new Error('Expected the current owner slot');
                const opened = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(census.callerDataEncryptionKey),
                    recipient: owner.currentRecipient, purpose: 'discussion', kem });
                if (!opened) throw new Error('Expected the outgoing owner to open the current slot');
                return await prepareDiscussionOwnerTransferRequestV1({ discussionId, accountId, ownerAccountId: owner.accountId,
                    homeId: await getOrCreateServerIdentityId(), openedKey: { dataKey: opened, dataEncryptionKey: census.callerDataEncryptionKey },
                    census, readOwnAccountXWingPublicKey: async () => owner.currentRecipient.publicKey, randomBytes: tweetnacl.randomBytes,
                });
            };
            let prepared: { discussionId: string; request: Awaited<ReturnType<typeof prepare>> } | undefined;
            const successor = await createRotatedE2eeAccount({ seed: 164, beforeRotation: async accountId => {
                await makeShareEligibleForTest(owner.accountId, [accountId, outsider.accountId]);
                const title = { v: 1 as const, title: 'Private discussion' };
                const first = message('Before transfer');
                const participants = [{ kind: 'account' as const, accountId }];
                const created = await app.inject({ method: 'POST', url: '/v1/discussions', headers: headers(owner.accountId),
                    payload: { creationLocalId: randomUUID(), titleContent: seal(title),
                        creationEqualityEvidenceV1: equality(serializeDiscussionMutationEqualityIntentV1({
                            kind: 'create', title, participants, firstMessage: first.intent,
                        })), dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                        expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
                        participants, recipientKeyEnvelopes: [await sealKey(accountId)], firstMessage: first.request },
                });
                expect(created.statusCode, created.body).toBe(200);
                const { discussion } = DiscussionCreateResponseV1Schema.parse(created.json());
                prepared = { discussionId: discussion.id, request: await prepare(discussion.id, accountId) };
            } });
            if (!prepared) throw new Error('Expected a transfer prepared before the successor rotated');
            const { discussionId, request } = prepared;
            const url = `/v1/discussions/${discussionId}`;
            const snapshot = () => db.discussion.findUniqueOrThrow({ where: { id: discussionId }, select: {
                ownerAccountId: true, dataEncryptionKey: true,
                grants: { orderBy: { id: 'asc' } }, keyEnvelopes: { orderBy: { recipientAccountId: 'asc' } },
            } });
            const before = await snapshot();
            const stale = await app.inject({ method: 'PUT', url: `${url}/owner`, headers: headers(owner.accountId), payload: request });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(stale.json()).toEqual({ error: 'recipient_key_unavailable' });
            expect(await snapshot()).toEqual(before);
            const currentEnvelope = await sealKey(successor.accountId);
            const repaired = await app.inject({ method: 'PUT', url: `${url}/data-key/envelopes`, headers: headers(owner.accountId),
                payload: { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey, recipientKeyEnvelopes: [currentEnvelope] } });
            expect(repaired.statusCode, repaired.body).toBe(200);
            expect(before.keyEnvelopes.find(row => row.recipientAccountId === successor.accountId)?.recipientContentPublicKeyFingerprint)
                .not.toBe(currentEnvelope.recipientContentPublicKeyFingerprint);
            const transferred = await app.inject({ method: 'PUT', url: `${url}/owner`, headers: headers(owner.accountId), payload: request });
            expect(transferred.statusCode, transferred.body).toBe(200);
            if (!request.e2ee) throw new Error('Expected an encrypted transfer');
            expect(request.e2ee.outgoingOwnerEnvelope.encryptedDataKey).not.toBe(ownerEnvelope.encryptedDataKey);
            const after = await snapshot();
            expect(after.keyEnvelopes.find(row => row.recipientAccountId === owner.accountId)?.encryptedDataKey)
                .toEqual(decodeBase64(request.e2ee.outgoingOwnerEnvelope.encryptedDataKey));
            const posted = await app.inject({ method: 'POST', url: `${url}/messages`, headers: headers(successor.accountId),
                payload: message('After transfer').request });
            expect(posted.statusCode, posted.body).toBe(200);
            for (const [member, access] of [[owner, 'admin'], [successor, 'owner']] as const) {
                const details = await app.inject({ method: 'GET', url, headers: headers(member.accountId) });
                expect(details.statusCode, details.body).toBe(200);
                const row = DiscussionDetailsResponseV1Schema.parse(details.json()).discussion;
                expect(row).toMatchObject({ access, keyReadiness: true, ownerAccountId: successor.accountId });
                const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(row.dataEncryptionKey!),
                    recipient: member.currentRecipient, purpose: 'discussion', kem });
                if (!key) throw new Error('Expected the current Account to open the Discussion key');
                const response = await app.inject({ method: 'GET', url: `${url}/messages`, headers: headers(member.accountId) });
                expect(response.statusCode, response.body).toBe(200);
                const messages = DiscussionMessagesResponseV1Schema.parse(response.json()).messages;
                expect([...messages].sort((a, b) => a.seq - b.seq).map(entry => openSessionStoredContent({
                    mode: 'e2ee', ctx: { encryptionKey: key, encryptionVariant: 'dataKey' }, content: entry.content,
                }))).toEqual(['Before transfer', 'After transfer'].map(text => ({ v: 1, parts: [{ t: 'text', text }] })));
            }
            const denied = await app.inject({ method: 'GET', url: `${url}/messages`, headers: headers(outsider.accountId) });
            expect(denied.statusCode).toBe(404);
        });
    });
});
