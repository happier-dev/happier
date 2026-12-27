import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { isOwnMessageAskedByColleagueInTx } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { setSessionFollowSource } from './sessionFollowEdgeService';
import { setSessionManager } from './sessionManagerService';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-follow-set-by-', initEncrypt: true,
        env: { HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it('stores whether someone other than the receiving Session’s owner last set a follow or a lead', async () => {
    const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [owner, contributor] = [await account(), await account()];
    const session = async () => {
        const row = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: row.id, createdByAccountId: owner.id,
            accountId: contributor.id, accessLevel: 'edit' } });
        return row;
    };
    const [source, destination] = [await session(), await session()];
    const pair = { sourceSessionId: source.id, destinationSessionId: destination.id };
    const follow = async (accountId: string, preset: 'everything' | 'important') => {
        expect(await setSessionFollowSource({ ...pair, accountId, policy: { preset }, authentication })).toMatchObject({ ok: true });
        return (await db.sessionFollowEdge.findFirstOrThrow({ where: { ...pair, relation: 'follower' } })).setByAnotherPerson;
    };
    expect(await follow(contributor.id, 'important')).toBe(true);
    expect(await follow(owner.id, 'everything')).toBe(false);
    expect(await follow(contributor.id, 'important')).toBe(true);

    const lead = async (accountId: string, managerSessionId: string | null, expectedManagerSessionId: string | null) => {
        expect(await setSessionManager({ accountId, sessionId: source.id, managerSessionId, expectedManagerSessionId, authentication }))
            .toMatchObject({ ok: true });
        return (await db.sessionFollowEdge.findUnique({ where: { managerSourceSessionId: source.id } }))?.setByAnotherPerson;
    };
    expect(await lead(contributor.id, destination.id, null)).toBe(true);
    expect(await lead(owner.id, null, destination.id)).toBeUndefined();
    expect(await lead(owner.id, destination.id, null)).toBe(false);
});

it('attributes a Follow message to the person whose input started the reported work', async () => {
    const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const [owner, colleague] = [await account(), await account()];
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
    const write = async (seq: number, actorAccountId: string, acceptedTurnId: string | null) => {
        return await db.sessionMessage.create({ data: {
            sessionId: session.id, seq, localId: randomUUID(), messageRole: 'user', content: { t: 'plain', v: 'input' },
            acceptedTurnId, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId,
                sessionRelationship: actorAccountId === owner.id ? 'owner' : 'sharedEditor' },
        }, select: { id: true, localId: true, seq: true } });
    };
    const report = async (seq: number) => await db.sessionMessage.create({ data: {
        sessionId: session.id, seq, localId: randomUUID(), messageRole: 'agent', content: { t: 'plain', v: 'report' },
    }, select: { localId: true, seq: true } });
    const askedByColleague = (message: { localId: string | null; seq: number }) =>
        inTx(tx => isOwnMessageAskedByColleagueInTx(tx, {
            accountId: owner.id, sourceSessionId: session.id, sourceMessage: { ...message, localId: message.localId! },
        }));

    const colleagueInput = await write(1, colleague.id, null);
    expect(await askedByColleague(colleagueInput)).toBe(true);
    await db.sessionMessage.update({ where: { id: colleagueInput.id }, data: { acceptedTurnId: randomUUID() } });
    const first = await report(2);
    const second = await report(3);
    const ownerInput = await write(4, owner.id, randomUUID());
    expect(await askedByColleague(ownerInput)).toBe(false);
    expect(await askedByColleague(first)).toBe(true);
    expect(await askedByColleague(second)).toBe(true);
    expect(await askedByColleague(await report(5))).toBe(false);
});
