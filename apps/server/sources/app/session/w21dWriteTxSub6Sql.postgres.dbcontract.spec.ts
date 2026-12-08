import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { withWebLatencyTrace } from '@/utils/webLatencyTrace';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W21-D Write-TX Sub-6.0 PG17 SQL Cost Contracts',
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

        it('Cut #1: acquireSessionAccountCursorLocksInTx collapses audience discovery + application_name + Account/Session fences into 1 PG17 CTE while setting local application_name and handling collective grants', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const destOwner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const sourceSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const destSession = await db.session.create({
                data: { accountId: destOwner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const teamSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const team = await db.team.create({ data: { name: `w21d-team-${randomUUID()}` } });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: teamMember.id, role: 'member' },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'team',
                    sessionId: teamSession.id,
                    teamId: team.id,
                    accessLevel: 'view',
                    effectiveAt: new Date(),
                },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceSessionId: sourceSession.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceSession.id }),
                    destinationSessionId: destSession.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                },
            });

            try {
                const requestId = randomUUID();
                let observedAppName = '';
                const captured = await withWebLatencyTrace(requestId, () =>
                    inTx(async (tx) => {
                        const res = await captureSqlTelemetry(() =>
                            acquireSessionAccountCursorLocksInTx(tx, [sourceSession.id], []),
                        );
                        const [row] = await tx.$queryRaw<Array<{ name: string }>>`SELECT current_setting('application_name') AS name`;
                        observedAppName = row?.name ?? '';
                        return res;
                    }, { isolationLevel: 'ReadCommitted', transactionClass: 'w21d-entry-lock' }),
                );
                expect([...captured.result].sort()).toEqual([owner.id, destOwner.id].sort());
                expect(observedAppName).toContain(requestId);
                // Must be exactly 1 ORM / 1 SQL statement inside the TX (collapsed audience + application_name + fences)!
                expect(captured.summary?.ormCount).toBe(1);
                expect(captured.summary?.sqlCount).toBe(1);

                // Collective team grant must fall back cleanly to the full membership horizon census.
                const teamAccounts = await inTx((tx) =>
                    acquireSessionAccountCursorLocksInTx(tx, [teamSession.id], []),
                );
                expect([...teamAccounts].sort()).toEqual([owner.id, teamMember.id].sort());
            } finally {
                await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: sourceSession.id } });
                await db.sessionGrant.deleteMany({ where: { sessionId: teamSession.id } });
                await db.teamMembership.deleteMany({ where: { teamId: team.id } });
                await db.team.delete({ where: { id: team.id } });
                await db.session.deleteMany({ where: { id: { in: [sourceSession.id, destSession.id, teamSession.id] } } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, destOwner.id, teamMember.id] } } });
            }
        });

        it('Cut #2: createSessionMessage drops PG17 write-TX to <=8 ORM / <=9 SQL while preserving unread stamping, caught-up cursor advance, voice-history tag, and storage-state fail-closed parity', async () => {
            const owner = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W21D Owner' },
            });
            const follower = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'W21D Follower' },
            });
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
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
                    { accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 0, unreadSince: null },
                    { accountId: follower.id, sessionId: session.id, lastViewedSessionSeq: 0, unreadSince: null },
                    { accountId: owner.id, sessionId: voiceSession.id, lastViewedSessionSeq: 0, unreadSince: null },
                ],
            });
            await db.accountSessionFollow.create({
                data: {
                    accountId: follower.id,
                    sessionId: session.id,
                    following: true,
                    hasPersistentFollow: true,
                },
            });

            try {
                // Warmup + verify unreadSince stamping for BOTH owner and active follower on an unread-affecting message.
                const firstWrite = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: session.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `w21d-1-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first' } } },
                    }),
                );
                expect(firstWrite.result.ok).toBe(true);
                const readStatesAfterFirst = await db.accountSessionReadState.findMany({
                    where: { sessionId: session.id },
                    orderBy: { accountId: 'asc' },
                });
                expect(readStatesAfterFirst).toHaveLength(2);
                for (const rs of readStatesAfterFirst) {
                    expect(rs.unreadSince).toBeInstanceOf(Date);
                }

                // Measured steady-state message write on PG17: must be <= 8 ORM / <= 9 SQL (down from 11 ORM / 12 SQL)!
                const measured = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: session.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `w21d-2-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'second' } } },
                    }),
                );
                expect(measured.result.ok).toBe(true);
                expect(measured.summary?.txCount).toBe(1);
                expect(measured.summary?.ormCount).toBeLessThanOrEqual(8);
                expect(measured.summary?.sqlCount).toBeLessThanOrEqual(9);

                // Voice-history system session never stamps unreadSince and advances caught-up lastViewedSessionSeq!
                const voiceWrite = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: voiceSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w21d-voice-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'voice' } } },
                });
                expect(voiceWrite.ok).toBe(true);
                const voiceReadState = await db.accountSessionReadState.findUniqueOrThrow({
                    where: { accountId_sessionId: { accountId: owner.id, sessionId: voiceSession.id } },
                });
                expect(voiceReadState.unreadSince).toBeNull();
                expect(voiceReadState.lastViewedSessionSeq).toBe(1);

                // Non-hosted storage state fails closed with session_storage_authority_mismatch!
                const rejected = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: machineOnlySession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `w21d-rejected-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'blocked' } } },
                });
                expect(rejected).toEqual({
                    ok: false,
                    error: 'invalid-params',
                    code: 'session_storage_authority_mismatch',
                });
            } finally {
                await db.sessionMessage.deleteMany({
                    where: { sessionId: { in: [session.id, voiceSession.id, machineOnlySession.id] } },
                });
                await db.accountSessionFollow.deleteMany({ where: { sessionId: session.id } });
                await db.accountSessionReadState.deleteMany({
                    where: { sessionId: { in: [session.id, voiceSession.id] } },
                });
                await db.accountChange.deleteMany({ where: { accountId: { in: [owner.id, follower.id] } } });
                await db.session.deleteMany({
                    where: { id: { in: [session.id, voiceSession.id, machineOnlySession.id] } },
                });
                await db.account.deleteMany({ where: { id: { in: [owner.id, follower.id] } } });
            }
        });
    },
);
