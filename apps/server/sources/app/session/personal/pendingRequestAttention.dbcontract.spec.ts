import { randomUUID } from 'node:crypto';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { countSessionPersonalAttentionRowsInTx } from './queries';
import { loadSessionViewerProjection } from './projection';

describe('Native request Inbox attention across database providers', () => {
    let database: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'away-request-', initAuth: false });
    }, 180_000);
    afterAll(async () => { await database?.close(); });

    it('agrees across the Inbox index and the exact Session read for a retained publisher', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const homeId = randomUUID();
        const installationId = randomUUID();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId, metadata: '{}', active: false } });
        const lastActiveAt = new Date();
        const pending = { accountId, tag: randomUUID(), metadata: '{}', active: false, lastActiveAt, pendingUserActionRequestCount: 1 };
        const sessionId = randomUUID();
        await db.session.create({ data: {
            ...pending, id: sessionId, publisherGeneration: 1, publisherGenerationLastActiveAt: lastActiveAt,
            runtimeMachineTarget: { homeId, accountId, sessionId, machineId: machine.id, installationId },
        } });
        // Legacy pressure without an exact publisher and committed placement is not evidence of an outage.
        await db.session.create({ data: { ...pending, tag: randomUUID() } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = (viewerId: string) => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId: viewerId, authentication, where: {} }));
        const keepAnswer = (position: number) => db.sessionPendingMessage.create({ data: {
            sessionId, position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, content: { t: 'encrypted', c: 'answer' },
        } });
        const point = () => loadSessionViewerProjection({ accountId, sessionId, authentication });

        expect(await count(accountId)).toBe(1);
        expect(await count(outsider.id)).toBe(0);
        expect((await point())?.attention.reasons).toContain('user_action_required');
        await keepAnswer(1);
        expect(await count(accountId)).toBe(0);
        expect((await point())?.attention.reasons).not.toContain('user_action_required');

        await keepAnswer(2);
        await db.session.update({ where: { id: sessionId }, data: { pendingUserActionRequestCount: 2 } });
        expect(await count(accountId)).toBe(1);
        expect((await point())?.attention.reasons).toContain('user_action_required');

        await db.machine.update({ where: { id: machine.id }, data: { active: true } });
        expect(await count(accountId)).toBe(0);
        expect((await point())?.attention.reasons).not.toContain('user_action_required');
    });

    it('asks for the open question of a Session whose process was lost, however long ago, until it is answered or archived', async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const longAgo = new Date(Date.now() - 60 * 86_400_000);
        const issue = (code: string) => JSON.stringify({ v: 1, scope: 'primary_session', status: 'failed', code,
            source: 'stream_error', occurredAt: longAgo.getTime() });
        const lost = { accountId, metadata: 'ciphertext', active: false, lastActiveAt: longAgo, createdAt: longAgo, publisherGeneration: 1,
            latestTurnId: 'turn', latestTurnStatus: 'failed', lastRuntimeIssue: issue('session_host_lost') };
        const authentication = createPresentUserSessionAccessAuthentication();
        const count = () => inTx(tx => countSessionPersonalAttentionRowsInTx(tx, { accountId, authentication, where: {} }));
        const reasons = async (sessionId: string) => (await loadSessionViewerProjection({ accountId, sessionId, authentication }))?.attention.reasons;
        const keepAnswer = (sessionId: string, position: number) => db.sessionPendingMessage.create({ data: {
            sessionId, position, localId: randomUUID(), authorAccountId: accountId,
            requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, content: { t: 'encrypted', c: 'answer' },
        } });
        // A permission ended with its process, and another failure or a stopped turn leaves nothing to answer.
        for (const data of [
            { pendingPermissionRequestCount: 1 },
            { pendingUserActionRequestCount: 1, lastRuntimeIssue: issue('provider_error') },
            { pendingUserActionRequestCount: 1, latestTurnStatus: 'cancelled' },
        ]) {
            const closed = await db.session.create({ data: { ...lost, tag: randomUUID(), ...data } });
            expect(await reasons(closed.id)).toEqual([]);
        }
        expect(await count()).toBe(0);

        const asking = await db.session.create({ data: { ...lost, tag: randomUUID(), pendingUserActionRequestCount: 1 } });
        expect(await count()).toBe(1);
        expect(await reasons(asking.id)).toEqual(['user_action_required']);
        await keepAnswer(asking.id, 1);
        expect(await count()).toBe(0);
        expect(await reasons(asking.id)).toEqual([]);

        // Which of several requests an encrypted answer belongs to is unknown, so the Session stays until it is archived.
        const several = await db.session.create({ data: { ...lost, tag: randomUUID(), pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 1 } });
        await keepAnswer(several.id, 1);
        await keepAnswer(several.id, 2);
        expect(await count()).toBe(1);
        expect(await reasons(several.id)).toEqual(['user_action_required']);
        await db.session.update({ where: { id: several.id }, data: { archivedAt: new Date() } });
        expect(await count()).toBe(0);
        expect(await reasons(several.id)).toEqual([]);
    });
});
