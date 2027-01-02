import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { buildAgentEventLocalId, sealSessionDataKeyBundleV0, SESSION_ALLOWED_ACTION_EVENT_LOCAL_ID_PREFIX as prefix } from '@happier-dev/protocol';
import { encodeBase64 } from 'privacy-kit';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';

export async function assertAllowedActionsReadContract(provider: string) {
    const account = (encryptionMode: 'plain' | 'e2ee' = 'plain') =>
        db.account.create({ data: { publicKey: randomUUID(), encryptionMode } });
    const [owner, guest, stranger, encryptedOwner] = await Promise.all([account(), account(), account(), account('e2ee')]);
    const makeSession = (accountId: string, encryptionMode = 'plain') => db.session.create({
        data: { accountId, encryptionMode, tag: randomUUID(), metadata: '{}', seq: 14_000 },
    });
    const sessions = await Promise.all(Array.from({ length: 20 }, () => makeSession(owner.id)));
    const [long, second, child] = sessions;
    await db.session.update({ where: { id: child.id }, data: { metadata: JSON.stringify({ forkV1: { v: 1, parentSessionId: long.id, parentCutoffSeqInclusive: 13_725 } }) } });
    const encrypted = await makeSession(encryptedOwner.id, 'e2ee');
    await db.sessionGrant.create({
        data: { sessionId: second.id, principalKind: 'account', accountId: guest.id,
            createdByAccountId: owner.id, accessLevel: 'view' },
    });
    const createdAt = new Date('2026-01-01T10:00:00.001Z');
    const later = new Date(createdAt.getTime() + 1);
    const content = { t: 'plain' as const, v: { deliberately: 'opaque to Home' } };
    for (let offset = 0; offset < 13_724; offset += 400) {
        await db.sessionMessage.createMany({
            data: Array.from({ length: Math.min(400, 13_724 - offset) }, (_, index) => {
                const seq = offset + index + 1;
                return { sessionId: long.id, seq, localId: 'other:' + seq, content, messageRole: 'event', createdAt: later };
            }),
        });
    }
    const e2eeContent = { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0({
        role: 'agent', content: { type: 'event', id: 'private', data: {
            type: 'allowed-action', v: 1, actionId: 'session.edit', title: 'Private edit', settledAtMs: 1, outcome: 'done',
        } },
    }, new Uint8Array(32).fill(17))) };
    await db.sessionMessage.createMany({ data: [
        { id: 'plain-b', sessionId: long.id, seq: 13_725, localId: prefix + 'b', content, messageRole: 'event', createdAt },
        { id: 'plain-a', sessionId: second.id, seq: 1, localId: prefix + 'a', content, messageRole: 'event', createdAt },
        { id: 'plain-0-child', sessionId: child.id, seq: 1, localId: prefix + 'child', content, messageRole: 'event', createdAt },
        { sessionId: long.id, seq: 13_726, localId: prefix.toUpperCase() + 'b', content, messageRole: 'event', createdAt: later },
        { sessionId: long.id, seq: 13_727, localId: prefix + 'agent', content, messageRole: 'agent', createdAt: later },
        { sessionId: long.id, seq: 13_728, localId: prefix, content, messageRole: 'event', createdAt: later },
        { id: 'encrypted', sessionId: encrypted.id, seq: 1, localId: buildAgentEventLocalId('allowed-action', ['encrypted']),
            content: e2eeContent, messageRole: 'event', createdAt },
    ] });
    const headers = async (id: string, authority: 'present_user' | 'account_automation' = 'present_user') => ({
        authorization: 'Bearer ' + await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' }),
        ...(authority === 'account_automation' ? { [AUTHORITY_CEILING_HEADER_V1]: authority } : {}),
        'x-happier-account-stored-content-protocol': '4',
    });
    const [ownerHeaders, guestHeaders, strangerHeaders, encryptedHeaders, automationHeaders] = await Promise.all([
        headers(owner.id), headers(guest.id), headers(stranger.id), headers(encryptedOwner.id), headers(owner.id, 'account_automation'),
    ]);
    await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
        const request = (sessionIds: string[], allowedActions: object, authHeaders = ownerHeaders) =>
            app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers: authHeaders,
                payload: { sessionIds, includeSnapshot: false, allowedActions } });
        const read = async (...input: Parameters<typeof request>) => {
            const response = await request(...input);
            expect(response.statusCode, response.body).toBe(200);
            return response.json().allowedActions;
        };
        const ids = [long.id, second.id];
        const first = await read(ids, { limit: 1 });
        expect(first.rows).toMatchObject([{ id: 'plain-b', content, encryptionMode: 'plain' }]);
        expect(first.nextCursor).toEqual({ rowId: 'plain-b', createdAtMs: createdAt.getTime() });
        const next = await read(ids, { limit: 1, before: first.nextCursor });
        expect(next.rows).toMatchObject([{ id: 'plain-a' }]);
        expect(next.nextCursor).toBeNull();
        expect((await read([child.id], {})).rows).toMatchObject([{ id: 'plain-0-child' }]);
        expect((await read(ids, {}, guestHeaders)).rows).toMatchObject([{ id: 'plain-a' }]);
        expect(await read(ids, {}, strangerHeaders)).toEqual({ rows: [], nextCursor: null });
        expect((await request(ids, {}, automationHeaders)).statusCode).toBe(403);
        expect((await request(ids, {}, { ...ownerHeaders, authorization: '' })).statusCode).toBe(401);
        expect((await read([encrypted.id], {}, encryptedHeaders)).rows).toMatchObject([
            { id: 'encrypted', encryptionMode: 'e2ee', content: e2eeContent, opening: { viewerRole: 'owner', dataEncryptionKey: null } },
        ]);

        const measure = async (sessionIds: string[]) => {
            const start = performance.now();
            const { result, summary } = await captureSqlTelemetry(() => read(sessionIds, { limit: 1 }));
            expect(result.rows).toMatchObject([{ id: 'plain-b' }]);
            return { ms: Math.round((performance.now() - start) * 100) / 100, sql: summary?.sqlCount };
        };
        // Include only admitted Sessions in both comparisons and use the same warmed route and limit.
        const twenty = sessions.map(session => session.id);
        const twoCost = await measure(ids);
        const twentyCost = await measure(twenty);
        expect(twoCost.sql).toBeDefined();
        expect(twentyCost.sql).toBe(twoCost.sql);
        console.info(JSON.stringify({ provider, otherEventRows: 13_724, twoSessions: twoCost, twentySessions: twentyCost }));
    }, { authentication: 'real' });
}
