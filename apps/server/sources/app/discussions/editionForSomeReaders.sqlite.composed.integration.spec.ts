import { afterAll, assert, beforeAll, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildReturnedTaskEditionPart, readDiscussionReturnedEditions } from '@happier-dev/protocol/discussions/content';
import { DISCUSSION_AUDIENCE_ACCEPT_V1, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createDiscussion } from './mutations';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-edition-some-readers-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it('takes a post whose copy only some readers of a plain Discussion hold, and keeps that copy from the one without a key', async () => {
    const reader = async () => {
        const { accountId, currentRecipient } = await createRotatedE2eeAccount();
        return { id: accountId, currentRecipient };
    };
    const [sarah, tom] = [await reader(), await reader()];
    const content = tweetnacl.box.keyPair();
    const ella = await db.account.create({ data: { ...createSignedAccountContentBinding(content.publicKey), encryptionMode: 'e2ee' } });
    const nora = await db.account.create({ data: { encryptionMode: 'plain' } });
    for (const [name, { id }] of [['Sarah', sarah], ['Tom', tom], ['Ella', ella], ['Nora', nora]] as const) await db.account.update({ where: { id }, data: { name } });
    await makeShareEligibleForTest(nora.id, [ella.id, sarah.id, tom.id]);
    await makeShareEligibleForTest(ella.id, [nora.id, sarah.id, tom.id]);
    const created = await createDiscussion({ authentication: createPresentUserSessionAccessAuthentication(), actorAccountId: nora.id, request: {
        creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Market stall' } },
        participants: [ella, sarah, tom].map(({ id }) => ({ kind: 'account' as const, accountId: id })),
        firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Hello' }] } }, mentionedAccountIds: [] },
    } });
    assert(created.ok);
    const discussionUrl = `/v1/discussions/${created.value.discussion.id}`;

    await withAuthenticatedTestApp(app => { artifactsRoutes(app); registerDiscussionRoutes(app); }, async app => {
        const send = async (accountId: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers: Record<string, string> = {}) =>
            await app.inject({ method, url, ...(payload ? { payload } : {}), headers: { 'x-test-user-id': accountId,
                'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION), ...headers } });
        const accepted = async (...input: Parameters<typeof send>) => {
            const response = await send(...input);
            expect(response.statusCode, `${input[1]} ${input[2]}: ${response.body}`).toBe(200);
            return response.json();
        };

        // Ella's copy, sealed to herself, then given to Sarah and Tom alone.
        const copyId = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: content.publicKey, randomBytes: tweetnacl.randomBytes })));
        const opaque = (words: string) => privacyKit.encodeBase64(new Uint8Array(Buffer.from(words)));
        await accepted(ella.id, 'POST', '/v1/artifacts', { id: copyId, header: opaque('sealed header'), body: opaque('sealed body'), dataEncryptionKey: ownerKey });
        for (const { id } of [sarah, tom]) await accepted(ella.id, 'PUT', `/v1/artifacts/${copyId}/access/grants`,
            { artifactId: copyId, principal: { kind: 'account', accountId: id }, accessLevel: 'view' });
        const census = await accepted(ella.id, 'GET', `/v1/artifacts/${copyId}/access/recipients`) as {
            recipients: { recipientAccountId: string }[] };
        // It names Ella herself too, and never Nora.
        expect(census.recipients.map(row => row.recipientAccountId).sort()).toEqual([ella.id, sarah.id, tom.id].sort());
        const current = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [sarah.id, tom.id]));
        const recipientKeyEnvelopes = await Promise.all([sarah.id, tom.id].map(async recipientAccountId => ({ recipientAccountId,
            ...await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current.get(recipientAccountId)!.recipient },
                purpose: 'artifact', dataKey, randomBytes: tweetnacl.randomBytes }) })));
        expect((await accepted(ella.id, 'POST', `/v1/artifacts/${copyId}/access/key-envelopes`,
            { artifactId: copyId, expectedDataEncryptionKey: ownerKey, recipientKeyEnvelopes })).appliedRecipientAccountIds.sort()).toEqual([sarah.id, tom.id].sort());

        // The audience Ella reviewed names Nora too, and the Home takes the post.
        const { audiencePreview } = DiscussionParticipantsListResponseV1Schema.parse(await accepted(ella.id, 'GET', `${discussionUrl}/participants`, undefined, { accept: DISCUSSION_AUDIENCE_ACCEPT_V1 }));
        expect(audiencePreview!.namedReaders.map(row => row.accountId)).toEqual(expect.arrayContaining([sarah.id, tom.id, nora.id]));
        expect(audiencePreview!.homeReadable).toBe(true);
        await accepted(ella.id, 'POST', `${discussionUrl}/messages`, { localId: crypto.randomUUID(), mentionedAccountIds: [], reviewedAudience: audiencePreview!.reviewedAudience,
            content: { t: 'plain', v: { v: 1, parts: [buildReturnedTaskEditionPart(copyId, 'Stock list')] } } });

        // Everybody reads the message, and only Sarah and Tom open what it names.
        const kem = await loadXWingDraft11();
        for (const account of [sarah, tom, nora]) {
            const { messages } = await accepted(account.id, 'GET', `${discussionUrl}/messages`);
            expect(messages.flatMap((message: { content: { v: never } }) => readDiscussionReturnedEditions(message.content.v)))
                .toEqual([expect.objectContaining({ artifactId: copyId, title: 'Stock list' })]);
        }
        for (const account of [sarah, tom]) {
            const copy = await accepted(account.id, 'GET', `/v1/artifacts/${copyId}`);
            expect(copy.body).toBe(opaque('sealed body'));
            const opened = openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(copy.dataEncryptionKey), recipient: account.currentRecipient, purpose: 'artifact', kem });
            expect(Buffer.from(opened!).equals(Buffer.from(dataKey))).toBe(true);
        }
        for (const path of ['', '/revisions/1', '/access/recipients', '/access/grants']) {
            const refused = await send(nora.id, 'GET', `/v1/artifacts/${copyId}${path}`);
            expect(refused.statusCode, `${path}: ${refused.body}`).toBe(404);
            expect(refused.body).not.toContain(ownerKey);
        }
        expect((await accepted(nora.id, 'POST', '/v1/artifacts/read', { artifactIds: [copyId] })).items).toEqual([expect.objectContaining({ artifactId: copyId, ok: false, status: 404 })]);
        expect((await db.artifactKeyEnvelope.findMany({ where: { artifactId: copyId }, select: { recipientAccountId: true } })).map(row => row.recipientAccountId).sort())
            .toEqual([sarah.id, tom.id].sort());
        expect(await db.artifactGrant.count({ where: { artifactId: copyId, accountId: nora.id } })).toBe(0);
    });
}, 60_000);
