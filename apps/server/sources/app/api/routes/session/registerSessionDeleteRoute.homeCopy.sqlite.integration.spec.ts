import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { SESSION_RETENTION_COPY_DELETE_PATH_V1 } from '@happier-dev/protocol/retention/sessionLeavingV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { finishUsageCountDiscovery, querySettledUsage, seedCountedUsageReport } from '@/app/usage/counted/usageCount.testkit';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';

import { authRoutes } from '../auth/authRoutes';
import { registerSessionDeleteRoute } from './registerSessionDeleteRoute';

/** The Session metadata and tags the released 0.2 command line wrote for a "Direct" Session. */
function released02Metadata(remoteSessionId: string) {
    return JSON.stringify({
        path: '/home/person/project', host: 'laptop', machineId: 'laptop-1', flavor: 'claude', claudeSessionId: remoteSessionId,
        directSessionV1: {
            v: 1, providerId: 'claude', machineId: 'laptop-1', remoteSessionId,
            source: { kind: 'claudeConfig', configDir: null, projectId: null }, linkedAtMs: 1_780_000_000_000,
        },
    });
}

describe('deleting the Home’s copy of a conversation that stays with the Agent', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'session-home-copy-', initAuth: true, initEncrypt: true });
        await finishUsageCountDiscovery();
    }, 120_000);
    afterAll(async () => { await harness.close(); });

    async function seed(accountId: string, id: string, data: Readonly<Record<string, unknown>> = {}) {
        await db.session.create({ data: {
            id, accountId, tag: id, active: false, seq: 2, metadata: released02Metadata(`remote-${id}`), ...data,
            messages: { create: [1, 2].map(seq => ({ seq, localId: `${id}-${seq}`, content: { t: 'encrypted', c: `row-${seq}` } })) },
        } });
    }
    const messages = (sessionId: string) => db.sessionMessage.count({ where: { sessionId } });

    it.each(['plain', 'e2ee'])('removes the rows, sharing and link of an owner’s 0.2 Session and keeps the Session on their computer (%s)', async encryptionMode => {
        const owner = `owner-${encryptionMode}`;
        const friend = `friend-${encryptionMode}`;
        const [fresh, takenOver, other, theirs] = ['fresh', 'taken-over', 'other', 'theirs'].map(name => `${name}-${encryptionMode}`);
        await db.account.createMany({ data: [{ id: owner, encryptionMode }, { id: friend, encryptionMode }] });
        // A new Direct Session kept its ordinary tag; one begun outside and taken over has the outside tag.
        await seed(owner, fresh, { encryptionMode });
        await seed(owner, takenOver, { encryptionMode, tag: `direct:v1:${takenOver}` });
        await seed(owner, other, { encryptionMode });
        await seed(friend, theirs, { encryptionMode });
        for (const sessionId of [fresh, theirs]) await db.sessionGrant.create({ data: {
            sessionId, principalKind: 'account', accountId: sessionId === fresh ? friend : owner,
            accessLevel: 'view', createdByAccountId: sessionId === fresh ? owner : friend,
        } });
        await db.publicSessionShare.create({ data: {
            sessionId: fresh, createdByUserId: owner, tokenHash: Buffer.from(`link-${encryptionMode}`), keyDerivation: 'fragment_v1',
        } });

        // The owner's computer keeps the conversation; the friend's computer only read the Home's copy.
        for (const accountId of [owner, friend]) {
            await db.machine.create({ data: { id: `computer-${accountId}`, accountId, metadata: '{}', metadataVersion: 1 } });
            await db.accessKey.create({ data: { accountId, machineId: `computer-${accountId}`, sessionId: fresh, data: 'key' } });
        }

        await withAuthenticatedTestApp(app => registerSessionDeleteRoute(app), async app => {
            const remove = (sessionId: string) => app.inject({
                method: 'DELETE', url: SESSION_RETENTION_COPY_DELETE_PATH_V1.replace(':sessionId', sessionId),
                headers: { 'x-test-user-id': owner },
            });
            const answer = await remove(fresh);
            expect(answer.statusCode, answer.body).toBe(200);
            expect((await remove(takenOver)).statusCode).toBe(200);
            // Somebody else's Session, even one this person can read, is not theirs to empty.
            expect((await remove(theirs)).statusCode).toBe(404);
        });

        expect(await messages(fresh)).toBe(0);
        expect(await messages(takenOver)).toBe(0);
        expect(await db.sessionGrant.count({ where: { sessionId: fresh } })).toBe(0);
        expect(await db.publicSessionShare.count({ where: { sessionId: fresh } })).toBe(0);
        // Without it, the next message would find no computer to go on with the conversation.
        expect(await db.accessKey.findMany({ where: { sessionId: fresh }, select: { machineId: true } })).toEqual([{ machineId: `computer-${owner}` }]);
        for (const id of [fresh, takenOver]) {
            const kept = await db.session.findUniqueOrThrow({ where: { id } });
            expect(kept).toMatchObject({ accountId: owner, currentStorageState: 'machine_only', metadata: released02Metadata(`remote-${id}`) });
            expect(kept.cloudCopyLeftAt).not.toBeNull();
        }
        expect(await messages(other)).toBe(2);
        expect(await messages(theirs)).toBe(2);
        expect(await db.sessionGrant.count({ where: { sessionId: theirs } })).toBe(1);
        expect((await db.session.findUniqueOrThrow({ where: { id: other } })).currentStorageState).toBe('hosted');
    });

    it('is refused to a terminal, another person’s computer and an API token, which never ask the computer first', async () => {
        const { id: accountId } = await db.account.create({ data: { id: 'signed-in-owner', encryptionMode: 'plain' } });
        await seed(accountId, 'signed-in');
        await withAuthenticatedTestApp(app => { authRoutes(app); registerSessionDeleteRoute(app); }, async app => {
            const person = await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
            const otherComputer = await app.inject({
                method: 'POST', url: ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, headers: bearer(person), payload: { machineId: 'studio' },
            });
            const refused = {
                terminal: await auth.createToken(accountId, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' }),
                otherComputer: otherComputer.json().token as string,
                apiToken: (await auth.createApiToken({ accountId, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(accountId, 'full'), grant: API_TOKEN_FULL_GRANT_V1 })).token,
            };
            const remove = (token: string) => app.inject({
                method: 'DELETE', url: SESSION_RETENTION_COPY_DELETE_PATH_V1.replace(':sessionId', 'signed-in'), headers: bearer(token),
            });
            for (const [signIn, token] of Object.entries(refused)) {
                expect.soft((await remove(token)).statusCode, signIn).toBe(403);
                expect.soft(await messages('signed-in'), signIn).toBe(2);
            }
            expect((await remove(person)).statusCode).toBe(200);
            expect(await messages('signed-in')).toBe(0);
        }, { authentication: 'real' });
    });

    it('takes the usage 0.2 reported for the Session out of the person’s totals, as the App says', async () => {
        await db.account.create({ data: { id: 'usage-owner', encryptionMode: 'plain' } });
        await seed('usage-owner', 'used');
        // The only usage record released 0.2 keeps.
        await seedCountedUsageReport({ data: { accountId: 'usage-owner', sessionId: 'used', key: 'claude-session',
            data: { tokens: { total: 120, input: 100, output: 20 }, cost: { total: 3 } } } });
        const total = async () => (await querySettledUsage('usage-owner', UsageAnalyticsQueryRequestSchema.parse({}))).totals.tokens.total;
        const before = await total();
        await withAuthenticatedTestApp(app => registerSessionDeleteRoute(app), async app => {
            expect((await app.inject({ method: 'DELETE', url: SESSION_RETENTION_COPY_DELETE_PATH_V1.replace(':sessionId', 'used'),
                headers: { 'x-test-user-id': 'usage-owner' } })).statusCode).toBe(200);
        });
        expect([before, await total()]).toEqual([120, 0]);
    });

    it('removes nothing while the Session runs or a message still waits in it', async () => {
        await db.account.create({ data: { id: 'busy-owner', encryptionMode: 'plain' } });
        await seed('busy-owner', 'running', { active: true });
        await seed('busy-owner', 'waiting', { pendingCount: 1 });
        await withAuthenticatedTestApp(app => registerSessionDeleteRoute(app), async app => {
            for (const [sessionId, error] of [['running', 'Session is active'], ['waiting', 'Session delete condition was lost']]) {
                const answer = await app.inject({
                    method: 'DELETE', url: SESSION_RETENTION_COPY_DELETE_PATH_V1.replace(':sessionId', sessionId!),
                    headers: { 'x-test-user-id': 'busy-owner' },
                });
                expect([answer.statusCode, answer.json()]).toEqual([409, { error }]);
                expect(await messages(sessionId!)).toBe(2);
            }
        });
    });
});
