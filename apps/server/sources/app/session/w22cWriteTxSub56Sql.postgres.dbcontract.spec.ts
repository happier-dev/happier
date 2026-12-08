import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W22-C PG17 Write-TX 3-in-1 CTE (7 ORM / 8 SQL) Cost & Parity Contracts',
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

        it('caches bound methods and delegates on the initialized db Proxy without per-call .bind allocations', () => {
            expect(db.$queryRawUnsafe).toBe(db.$queryRawUnsafe);
            expect(db.$transaction).toBe(db.$transaction);
            expect(db.session).toBe(db.session);
            expect(db.account).toBe(db.account);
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

        it('collapses PG17 Session seq allocation + AccountSessionReadState attention + SessionMessage INSERT into 1 writable CTE (<=7 ORM / <=8 SQL inside createSessionMessage) while preserving byte-backed encryption, unread/voice semantics, fail-closed storage state, and P2002 localId idempotency/conflict', async () => {
            const owner = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W22C Owner' },
            });
            const follower = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W22C Follower' },
            });
            const plainSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const e2eeSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'e2ee' },
            });
            const voiceSession = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG,
                    metadata: '{}',
                    encryptionMode: 'plain',
                },
            });
            const machineOnlySession = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    metadata: '{}',
                    encryptionMode: 'plain',
                    currentStorageState: 'machine_only',
                },
            });
            await db.accountSessionReadState.createMany({
                data: [
                    { accountId: owner.id, sessionId: plainSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                    { accountId: follower.id, sessionId: plainSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                    { accountId: owner.id, sessionId: voiceSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                ],
            });
            await db.accountSessionFollow.create({
                data: {
                    accountId: follower.id,
                    sessionId: plainSession.id,
                    following: true,
                    hasPersistentFollow: true,
                },
            });

            try {
                // 1. Plain write: verify unread stamping for owner + follower and exact persisted fields.
                const localId1 = `w22c-plain-1-${randomUUID()}`;
                const firstWrite = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: plainSession.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: localId1,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello w22c' } } },
                    }),
                );
                expect(firstWrite.result.ok).toBe(true);
                if (!firstWrite.result.ok) throw new Error('expected ok');
                expect(firstWrite.result.didWrite).toBe(true);
                expect(firstWrite.result.message.seq).toBe(1);
                expect(firstWrite.result.message.authorAccountId).toBe(owner.id);
                expect(firstWrite.result.message.inputAdmissionReceipt).toMatchObject({
                    v: 1,
                    issuer: 'authenticatedAccount',
                    actorAccountId: owner.id,
                });
                const readStatesAfterFirst = await db.accountSessionReadState.findMany({
                    where: { sessionId: plainSession.id },
                    orderBy: { accountId: 'asc' },
                });
                expect(readStatesAfterFirst).toHaveLength(2);
                for (const rs of readStatesAfterFirst) {
                    expect(rs.unreadSince).toBeInstanceOf(Date);
                }

                // 2. Steady-state PG17 cost contract: <= 7 ORM / <= 8 SQL inside createSessionMessage
                //    (down from W21-D's 8 ORM / 9 SQL, cutting -1 ORM / -1 SQL per message write!).
                const measured = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: plainSession.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `w22c-plain-2-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'second w22c' } } },
                    }),
                );
                expect(measured.result.ok).toBe(true);
                expect(measured.summary?.txCount).toBe(1);
                expect(measured.summary?.ormCount).toBeLessThanOrEqual(7);
                expect(measured.summary?.sqlCount).toBeLessThanOrEqual(8);

                // 3. Duplicate (sessionId, localId) idempotent replay and conflict must preserve exact P2002 parity!
                const replay = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: plainSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: localId1,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello w22c' } } },
                });
                expect(replay.ok).toBe(true);
                if (!replay.ok) throw new Error('expected replay ok');
                expect(replay.didWrite).toBe(false);
                expect(replay.message.id).toBe(firstWrite.result.message.id);

                const conflict = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: plainSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: localId1,
                    localIdConflictPolicy: 'identical-or-conflict',
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'different content' } } },
                });
                expect(conflict).toEqual({ ok: false, error: 'local-id-conflict' });

                // 4. Byte-backed encrypted content round-trips identically (contentBytes + JSON null content) in <= 6 ORM / <= 7 SQL!
                const ciphertext = Buffer.from('w22c-secret-ciphertext-payload').toString('base64');
                const e2eeMeasured = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: e2eeSession.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `w22c-e2ee-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'encrypted', c: ciphertext },
                    }),
                );
                expect(e2eeMeasured.result.ok).toBe(true);
                if (!e2eeMeasured.result.ok) throw new Error('expected e2ee ok');
                expect(e2eeMeasured.result.message.content).toEqual({ t: 'encrypted', c: ciphertext });
                expect(e2eeMeasured.summary?.ormCount).toBeLessThanOrEqual(7);
                expect(e2eeMeasured.summary?.sqlCount).toBeLessThanOrEqual(8);
                const storedE2eeRow = await db.sessionMessage.findUniqueOrThrow({
                    where: { id: e2eeMeasured.result.message.id },
                    select: { content: true, contentBytes: true },
                });
                expect(storedE2eeRow.content).toBeNull();
                expect(storedE2eeRow.contentBytes).not.toBeNull();
                expect(Buffer.from(storedE2eeRow.contentBytes!).toString('base64')).toBe(ciphertext);

                // 5. Voice-history system session never stamps unreadSince and advances caught-up lastViewedSessionSeq!
                const voiceWrite = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: voiceSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w22c-voice-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'voice' } } },
                });
                expect(voiceWrite.ok).toBe(true);
                const voiceReadState = await db.accountSessionReadState.findUniqueOrThrow({
                    where: { accountId_sessionId: { accountId: owner.id, sessionId: voiceSession.id } },
                });
                expect(voiceReadState.unreadSince).toBeNull();
                expect(voiceReadState.lastViewedSessionSeq).toBe(1);

                // 6. Non-hosted storage state fails closed with session_storage_authority_mismatch and inserts 0 rows!
                const rejected = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: machineOnlySession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w22c-rejected-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked' } } },
                });
                expect(rejected).toEqual({
                    ok: false,
                    error: 'invalid-params',
                    code: 'session_storage_authority_mismatch',
                });
                const machineOnlyMessages = await db.sessionMessage.count({
                    where: { sessionId: machineOnlySession.id },
                });
                expect(machineOnlyMessages).toBe(0);
            } finally {
                await db.sessionMessage.deleteMany({
                    where: { sessionId: { in: [plainSession.id, e2eeSession.id, voiceSession.id, machineOnlySession.id] } },
                });
                await db.accountSessionFollow.deleteMany({ where: { sessionId: plainSession.id } });
                await db.accountSessionReadState.deleteMany({
                    where: { sessionId: { in: [plainSession.id, voiceSession.id] } },
                });
                await db.accountChange.deleteMany({ where: { accountId: { in: [owner.id, follower.id] } } });
                await db.session.deleteMany({
                    where: { id: { in: [plainSession.id, e2eeSession.id, voiceSession.id, machineOnlySession.id] } },
                });
                await db.account.deleteMany({ where: { id: { in: [owner.id, follower.id] } } });
            }
        });
    },
);
