import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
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
