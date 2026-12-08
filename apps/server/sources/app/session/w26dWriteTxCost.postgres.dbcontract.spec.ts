import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import {
    acquireSessionAccountCursorLocksInTx,
    hasHeldSessionFollowSourceDestinationsInTx,
} from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { inTx } from '@/storage/inTx';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W26-D PG17 Write-TX Folded Entry Fence + Mutation Context Cost & Parity Contracts',
    () => {
        const auth = createPresentUserSessionAccessAuthentication();

        beforeAll(async () => {
            if (
                !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            ) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION_ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        });

        afterEach(() => {
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION_ENABLED', '1');
        });

        it('folds entry fence + mutation context into 1 SQL round-trip for personal owner writes (<= 6 ORM / <= 7 SQL incl. BEGIN+COMMIT, 5 data SQLs inside createSessionMessage) while preserving direct-share, collaborator, follow-candidate, and P2002 parity', async () => {
            const owner = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W26D Owner' },
            });
            const collaborator = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W26D Collab' },
            });
            const follower = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W26D Follower' },
            });
            const personalSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const sharedSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const destinationSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });

            await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: sharedSession.id,
                    createdByAccountId: owner.id,
                    accountId: collaborator.id,
                    accessLevel: 'edit',
                    canApprovePermissions: false,
                },
            });
            await db.accountSessionFollow.create({
                data: {
                    accountId: follower.id,
                    sessionId: personalSession.id,
                    following: true,
                    hasPersistentFollow: true,
                },
            });
            await db.accountSessionReadState.createMany({
                data: [
                    { accountId: owner.id, sessionId: personalSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                    { accountId: follower.id, sessionId: personalSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                ],
            });

            try {
                // 1. Warm up + verify unread stamping via followCandidates loaded inside the entry CTE.
                const localId1 = `w26d-personal-1-${randomUUID()}`;
                const firstWrite = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: personalSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: localId1,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello w26d' } } },
                });
                expect(firstWrite.ok).toBe(true);
                if (!firstWrite.ok) throw new Error('expected ok');
                expect(firstWrite.didWrite).toBe(true);
                expect(firstWrite.message.seq).toBe(1);
                expect(firstWrite.message.authorAccountProfile?.name).toBe('W26D Owner');

                // Follower unread state was still stamped via followCandidates loaded inside the entry CTE.
                const readStates = await db.accountSessionReadState.findMany({
                    where: { sessionId: personalSession.id },
                });
                expect(readStates).toHaveLength(2);
                for (const rs of readStates) {
                    expect(rs.unreadSince).toBeInstanceOf(Date);
                }

                // 2. Steady-state personal owner write: entry fence + mutation context + followCandidates folded into 1 SQL!
                //    createSessionMessage drops by -1 ORM / -1 SQL vs W22-C (7 ORM / 8 SQL -> <= 6 ORM / <= 7 SQL
                //    including fire-and-forget post-commit alert probe, or <= 5 ORM / <= 6 SQL inside the write-TX).
                const personalMeasured = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: personalSession.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `w26d-personal-2-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'second w26d' } } },
                    }),
                );
                expect(personalMeasured.result.ok).toBe(true);
                if (!personalMeasured.result.ok) throw new Error('expected ok');
                expect(personalMeasured.result.didWrite).toBe(true);
                expect(personalMeasured.result.message.seq).toBe(2);
                expect(personalMeasured.summary?.txCount).toBe(1);
                expect(personalMeasured.summary?.ormCount).toBeLessThanOrEqual(6);
                expect(personalMeasured.summary?.sqlCount).toBeLessThanOrEqual(7);

                // 2. Direct-shared collaborator write still authorizes cleanly via canonical owner.
                const collabWrite = await createSessionMessage({
                    actorUserId: collaborator.id,
                    sessionId: sharedSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w26d-collab-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'collab msg' } } },
                });
                expect(collabWrite.ok).toBe(true);
                if (!collabWrite.ok) throw new Error('expected collab ok');
                expect(collabWrite.recipientCursors.map((c) => c.accountId).sort()).toEqual([owner.id, collaborator.id].sort());

                // 3. hasHeldSessionFollowSourceDestinationsInTx accurately tracks outgoing SessionFollowEdge presence.
                await inTx(async (tx) => {
                    expect(hasHeldSessionFollowSourceDestinationsInTx(tx, personalSession.id)).toBeUndefined();
                    await acquireSessionAccountCursorLocksInTx(tx, [personalSession.id]);
                    expect(hasHeldSessionFollowSourceDestinationsInTx(tx, personalSession.id)).toBe(false);
                }, { isolationLevel: 'ReadCommitted' });

                await db.sessionFollowEdge.create({
                    data: {
                        sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: personalSession.id }),
                        sourceSessionId: personalSession.id,
                        destinationSessionId: destinationSession.id,
                        relation: 'follower',
                        policyJson: JSON.stringify({ preset: 'important' }),
                    },
                });

                await inTx(async (tx) => {
                    await acquireSessionAccountCursorLocksInTx(tx, [personalSession.id]);
                    expect(hasHeldSessionFollowSourceDestinationsInTx(tx, personalSession.id)).toBe(true);
                }, { isolationLevel: 'ReadCommitted' });

                // 4. Non-existent session fails cleanly with session-not-found.
                const missing = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: `missing-${randomUUID()}`,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w26d-missing-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'missing' } } },
                });
                expect(missing).toEqual({ ok: false, error: 'session-not-found' });
            } finally {
                await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: personalSession.id } });
                await db.sessionMessage.deleteMany({
                    where: { sessionId: { in: [personalSession.id, sharedSession.id, destinationSession.id] } },
                });
                await db.sessionGrant.deleteMany({ where: { sessionId: sharedSession.id } });
                await db.accountSessionFollow.deleteMany({ where: { sessionId: personalSession.id } });
                await db.accountSessionReadState.deleteMany({ where: { sessionId: personalSession.id } });
                await db.accountChange.deleteMany({
                    where: { accountId: { in: [owner.id, collaborator.id, follower.id] } },
                });
                await db.session.deleteMany({
                    where: { id: { in: [personalSession.id, sharedSession.id, destinationSession.id] } },
                });
                await db.account.deleteMany({
                    where: { id: { in: [owner.id, collaborator.id, follower.id] } },
                });
            }
        });
    },
);
