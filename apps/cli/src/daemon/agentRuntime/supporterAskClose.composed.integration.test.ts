import { randomUUID } from 'node:crypto';

import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { configuration } from '@/configuration';
import { createDaemonSessionAccountActionExecutor } from './createDaemonSessionAccountActionExecutor';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerStarAskRoutes } from '../../../../server/sources/app/supporter/starAsk';
import { db } from '../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';

async function createAccountWithDueStar() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const session = await db.session.create({
        data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: JSON.stringify({ t: 'plain', v: {} }),
        },
    });
    await db.sessionTurn.createMany({
        data: Array.from({ length: 5 }, () => ({
            sessionId: session.id, turnId: randomUUID(), status: 'completed', initiator: 'user',
            startedAt: 0n, updatedAt: 1n,
        })),
    });
    const observer = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    const agent = await createAccountTokenForTests(account.id, { kind: 'terminal', authority: 'account_automation' });
    return { sessionId: session.id, observer, agent };
}

describe('Supporter ask Actions from a detached Session', () => {
    let harness: Awaited<ReturnType<typeof createLightSqliteHarness>> | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-supporter-ask-agent-', initAuth: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('dismisses the requester’s due ask on their Home without an App responder', async () => {
        const requester = await createAccountWithDueStar();
        const other = await createAccountWithDueStar();

        await withAuthenticatedTestApp((app) => {
            registerSessionListingRoutes(app);
            registerStarAskRoutes(app, { ...process.env, HAPPIER_FEATURE_SUPPORTER__ENABLED: 'true' });
        }, async (app) => {
            const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            const readDue = async (observer: string) => {
                const response = await app.inject({
                    url: '/v1/account/asks', headers: { authorization: `Bearer ${observer}` },
                });
                expect(response.statusCode).toBe(200);
                return response.json();
            };
            const serverId = configuration.activeServerId;
            const close = (token: string) => createDaemonSessionAccountActionExecutor({
                token, serverId, serverHttpBaseUrl,
                createExecutor: () => createActionExecutor(createAccountServerActionDeps({
                    token, serverId, serverHttpBaseUrl,
                }) as ActionExecutorDeps),
            });
            const operation = {
                kind: 'action.execute', requestId: randomUUID(), actionId: 'supporter.ask.close',
                surface: 'agent', input: { ask: 'star' },
                witness: {
                    turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
                    agentStartCaller: { kind: 'session', sessionId: requester.sessionId, starterDepth: 0, turnDepth: 0 },
                },
            } satisfies Parameters<ReturnType<typeof createDaemonSessionAccountActionExecutor>>[0];
            const authority = { sessionId: requester.sessionId, isCurrent: async () => true };

            expect(await readDue(requester.observer)).toEqual({ due: 'star' });
            expect(await readDue(other.observer)).toEqual({ due: 'star' });
            expect(await close(other.agent)(operation, authority)).toMatchObject({
                ok: false, errorCode: 'target_unavailable', details: { reason: 'session_owner_missing' },
            });
            expect(await readDue(requester.observer)).toEqual({ due: 'star' });

            expect(await close(requester.agent)(operation, authority)).toMatchObject({ ok: true, result: { ok: true } });
            expect(await readDue(requester.observer)).toEqual({ due: null, starClosed: true });
            expect(await readDue(other.observer)).toEqual({ due: 'star' });
        }, { authentication: 'real' });
    });
});
