import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'message-reaction-erasure-' });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('erases an Account’s reactions on foreign messages and every reaction on its deleted messages', async () => {
    const erased = await db.account.create({ data: { encryptionMode: 'plain' } });
    const survivor = await db.account.create({ data: { encryptionMode: 'plain' } });
    const ownedSession = await db.session.create({ data: { accountId: erased.id, tag: randomUUID(), metadata: '{}' } });
    const foreignSession = await db.session.create({ data: { accountId: survivor.id, tag: randomUUID(), metadata: '{}' } });
    const ownedMessage = await db.sessionMessage.create({ data: {
        sessionId: ownedSession.id, seq: 1, content: { t: 'plain', v: {} },
    } });
    const foreignMessage = await db.sessionMessage.create({ data: {
        sessionId: foreignSession.id, seq: 1, content: { t: 'plain', v: {} },
    } });
    const ownedDiscussion = await db.discussion.create({ data: {
        ownerAccountId: erased.id, encryptionMode: 'plain', creationLocalId: randomUUID(),
        dataEncryptionKey: new Uint8Array(), creationEqualityEvidenceV1: {},
        titleContent: { t: 'plain', v: { v: 1, title: 'Erased' } }, lastMessageAt: new Date(),
        messages: { create: {
            id: foreignMessage.id, localId: randomUUID(), seq: 1, requestEqualityEvidenceV1: {},
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Erased' }] } },
        } },
    }, include: { messages: { select: { id: true } } } });

    const equalityToken = 'A'.repeat(43);
    const differentlyCasedToken = `a${equalityToken.slice(1)}`;
    const reaction = { equalityToken, encryptedPayload: { t: 'plain', v: { kind: 'unicode', emoji: '👍' } } };
    await db.messageReaction.createMany({ data: [
        { ...reaction, targetKind: 'session_message', targetId: ownedMessage.id, actorId: survivor.id },
        { ...reaction, targetKind: 'session_message', targetId: foreignMessage.id, actorId: erased.id },
        { ...reaction, targetKind: 'session_message', targetId: foreignMessage.id, actorId: survivor.id },
        { ...reaction, targetKind: 'session_message', targetId: foreignMessage.id, actorId: survivor.id, equalityToken: differentlyCasedToken },
        { ...reaction, targetKind: 'discussion_message', targetId: ownedDiscussion.messages[0]!.id, actorId: survivor.id },
    ] });

    await expect(deleteAccountForErasure({ accountId: erased.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    const storedReactions = await db.messageReaction.findMany({
        where: { actorId: { in: [erased.id, survivor.id] } },
        select: { targetKind: true, targetId: true, actorId: true, equalityToken: true },
    });
    expect(new Set(storedReactions)).toEqual(new Set([equalityToken, differentlyCasedToken].map(token => ({
        targetKind: 'session_message', targetId: foreignMessage.id, actorId: survivor.id, equalityToken: token,
    }))));
});
