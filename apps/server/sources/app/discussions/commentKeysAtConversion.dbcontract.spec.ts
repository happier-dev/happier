import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readAccountPqModeConversionBindingInTx, readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { migrateArtifactAccountEncryptionInTx } from '@/app/artifacts/artifactWriteService';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { matchDiscussionAccountEncryptionMigrationPostStateInTx, migrateDiscussionAccountEncryptionInTx, readDiscussionAccountEncryptionInventoryInTx } from './accountEncryptionMigration';
import { createDiscussion } from './mutations';
import { getDiscussion, listDiscussions } from './queries';

let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => { database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-comment-keys-', initEncrypt: true }); }, 180_000);
afterAll(async () => { await database?.close(); });

it('keeps the comments on an own Document readable for people who are invited after encryption was turned on', async () => {
    const authentication = createPresentUserSessionAccessAuthentication();
    const [owner, reader, outsider] = [await createRotatedE2eeAccount(), await createRotatedE2eeAccount(), await createRotatedE2eeAccount()];
    const proof = await inTx(tx => readCurrentAccountPqBindingInTx(tx, owner.accountId));
    if (!proof) throw new Error('Missing current owner binding');
    await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: 'plain' } });
    const target = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.accountId, proof.proof));
    if (!target) throw new Error('Missing conversion recipient');
    const targetRecipient = projectVerifiedOtherResourceRecipientV1(target.binding);
    const kem = await loadXWingDraft11();
    const sealOwn = (purpose: 'artifact' | 'discussion') => prepareVerifiedOtherResourceRecipientEnvelopeV1({
        recipient: targetRecipient, purpose, dataKey: tweetnacl.randomBytes(32), kem, randomBytes: tweetnacl.randomBytes }).encryptedDataKey;
    const plain = (value: object) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
    const { id: artifactId } = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.accountId, kind: deriveArtifactStoredKindV1({ kind: 'markdown' }),
        header: plain({ title: 'Plan', kind: 'markdown' }), body: plain({ body: 'Plan' }), headerVersion: 1, bodyVersion: 1,
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
    const doc = { ref: { kind: 'doc' as const, artifactId, serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 1 } };
    const text = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Clearer?' }] };
    const title = { t: 'plain' as const, v: { v: 1 as const, title: 'Thread' } };
    const start = async (firstMessage: object, anchor?: { kind: 'doc'; doc: typeof doc }) => {
        const created = await createDiscussion({ authentication, actorAccountId: owner.accountId, request: { creationLocalId: randomUUID(), titleContent: title, ...(anchor ? { anchor } : {}),
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: text }, mentionedAccountIds: [], ...firstMessage } } });
        if (!created.ok) throw new Error(created.error);
        return created.value.discussion.id;
    };
    const comment = await start({ replyTarget: { kind: 'doc_passage', doc }, content: { t: 'plain', v: { kind: 'doc_passage_comment', content: text,
        passage: { ...doc, range: { start: 0, end: 4 }, quote: 'Plan' } } } }, { kind: 'doc', doc });
    const talk = await start({});
    const inventory = await inTx(tx => readDiscussionAccountEncryptionInventoryInTx(tx, { accountId: owner.accountId, authentication }));
    expect(new Map(inventory.items.map(item => [item.discussionId, 'recipients' in item ? item.commentedArtifactId : null])))
        .toEqual(new Map([[comment, artifactId], [talk, undefined]]));

    const wrappedKey = privacyKit.encodeBase64(tweetnacl.randomBytes(120));
    const directive = (wrapped: Readonly<Record<string, string>>) => ({ items: inventory.items.map(item => ({
        discussionId: item.discussionId, expectedDataEncryptionKey: item.dataEncryptionKey, dataEncryptionKey: threadKeys.get(item.discussionId)!,
        expectedTitleContent: item.titleContent, titleContent: { t: 'encrypted' as const, c: 'opaque-title' }, recipientKeyEnvelopes: [],
        messages: item.messages.map(message => ({ id: message.id, expectedContent: message.content, content: { t: 'encrypted' as const, c: 'opaque-message' } })),
        ...(wrapped[item.discussionId] ? { artifactWrappedKey: wrapped[item.discussionId] } : {}) })) });
    const threadKeys = new Map(inventory.items.map(item => [item.discussionId, sealOwn('discussion')]));
    const convert = (wrapped: Readonly<Record<string, string>>) => inTx(async tx => {
        const item = { artifactId, expectedHeaderVersion: 1, expectedBodyVersion: 1, expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: privacyKit.encodeBase64(Uint8Array.of(2, 1)), body: privacyKit.encodeBase64(Uint8Array.of(2, 2)), dataEncryptionKey: sealOwn('artifact'),
            recipientKeyEnvelopes: [], revisions: [], blobs: [] };
        expect(await migrateArtifactAccountEncryptionInTx({ tx, accountId: owner.accountId, fromMode: 'plain', toMode: 'e2ee', targetRecipient,
            directive: { action: 'migrate', items: [item] } })).toEqual({ status: 'applied' });
        const result = await migrateDiscussionAccountEncryptionInTx(tx, { accountId: owner.accountId, authentication, fromMode: 'plain', toMode: 'e2ee',
            targetRecipient, directive: directive(wrapped) });
        if (result.status !== 'applied') throw new Error(result.status);
        await tx.account.update({ where: { id: owner.accountId }, data: { encryptionMode: 'e2ee' } });
    });
    // Only a comment on an item takes a key that is sealed with an item's key.
    await expect(convert({ [talk]: wrappedKey })).rejects.toThrow('migration_incomplete');
    await convert({ [comment]: wrappedKey });
    const replay = (wrapped: Readonly<Record<string, string>>) => inTx(tx => matchDiscussionAccountEncryptionMigrationPostStateInTx(tx,
        { accountId: owner.accountId, toMode: 'e2ee', directive: directive(wrapped) }));
    expect(await replay({ [comment]: wrappedKey })).toEqual({ status: 'matched' });
    expect(await replay({})).toEqual({ status: 'mismatch' });

    // Invited only now: the item's key is all they get, and it opens the earlier comment.
    const itemKey = await sealEnrolledRecipientKey(reader.accountId, tweetnacl.randomBytes(32), 'artifact');
    await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: reader.accountId, accessLevel: 'view', createdByAccountId: owner.accountId } });
    await db.artifactKeyEnvelope.create({ data: { artifactId, recipientAccountId: reader.accountId, encryptedDataKey: privacyKit.decodeBase64(itemKey.encryptedDataKey),
        recipientContentPublicKeyFingerprint: itemKey.recipientContentPublicKeyFingerprint } });
    const listed = await listDiscussions({ authentication, actorAccountId: reader.accountId, anchorDocArtifactId: artifactId });
    expect(listed).toMatchObject({ ok: true, value: { discussions: [{ id: comment, keyReadiness: true, dataEncryptionKey: null,
        artifactKey: { wrappedDiscussionKey: wrappedKey, encryptedArtifactKey: itemKey.encryptedDataKey } }] } });
    for (const [actorAccountId, discussionId] of [[outsider.accountId, comment], [reader.accountId, talk]] as const)
        expect(await getDiscussion({ authentication, actorAccountId, discussionId })).toMatchObject({ ok: false, error: 'discussion_not_found' });
}, 120_000);
