import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionOrganizationSnapshotRequestSchema } from '@happier-dev/protocol/sessions/organization/snapshot';
import { buildSessionFollowRulePhysicalKeyV1, SessionFollowRuleStoredRowV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { parseAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { readAccountChangesPage } from '@/app/changes/readAccountChangesPage';
import { eventRouter } from '@/app/events/eventRouter';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { projectAccountFollowRuleReceiverCounts, readAccountFollowRuleProjectionRowsInTx } from '@/app/session/follow/accountFollowRuleService';
import { fetchSessionOrganizationSnapshot } from '@/app/session/organization/organizationQueries';
import { reorderSessionOrganization } from '@/app/session/organization/organizationOrdering';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import {
    getLatestSessionSystemRecord,
    getSessionSystemRecord,
    listSessionSystemRecords,
    upsertSessionSystemRecord,
} from '@/app/session/systemRecords/sessionSystemRecordService';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { prepareSessionAccountCursorLocks } from './acquireSessionAccountCursorLocksInTx';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('W14-A Server Pass 3 SQL & Pool-Hold Contracts (PostgreSQL 17)', () => {
    const authentication = createPresentUserSessionAccessAuthentication();
    const legacyCompatibility = evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilityHttpHeadersV1({}));
    const v4Compatibility = evaluateAccountStoredContentCompatibility(parseAccountStoredContentCompatibilityHttpHeadersV1({
        'x-happier-account-stored-content-protocol': '4',
    }));

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await shutdownDbClient();
    });

    it('Cut #1: emitPendingChanged runs in 0 interactive transactions and 1 SQL statement on PG17', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: 'pg-run-1',
                targetExecutionRunId: 'run_pg_1',
                position: 0,
                status: 'queued',
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: 'hello pg' },
                requestedAction: { v: 1, kind: 'enqueue' },
            },
        });
        const emitted: unknown[] = [];
        const spy = vi.spyOn(eventRouter, 'emitUpdate').mockImplementation((input) => { emitted.push(input); });
        try {
            const { summary } = await captureSqlTelemetry(() => emitPendingChanged({
                sessionId: session.id,
                changedByAccountId: owner.id,
                pendingCount: 1,
                pendingVersion: 3,
                recipientCursors: [{ accountId: owner.id, cursor: 11 }],
            }));
            expect(emitted).toHaveLength(1);
            expect(emitted[0]).toMatchObject({
                userId: owner.id,
                payload: { body: { t: 'pending-changed', sid: session.id, pendingExecutionRunIds: ['run_pg_1'] } },
            });
            expect(summary?.txCount).toBe(0);
            expect(summary?.ormCount).toBe(1);
            expect(summary?.sqlCount).toBe(1);
        } finally {
            spy.mockRestore();
            await db.sessionPendingMessage.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it('Cut #2: prepareSessionAccountCursorLocks uses 0 interactive TX and 1 CTE statement for personal & direct-shared sessions, and falls back coherently for team-shared sessions', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const directGuest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const teamSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: session.id,
                principalKind: 'account',
                accountId: directGuest.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
            },
        });
        const team = await db.team.create({ data: { name: `w14a-${randomUUID()}` } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: teamMember.id, role: 'member', status: 'active' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: teamSession.id,
                principalKind: 'team',
                teamId: team.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                effectiveAt: new Date(),
            },
        });

        try {
            // Direct-shared / personal session: 0 interactive TX, 1 SQL statement!
            const directPrepared = await captureSqlTelemetry(() => prepareSessionAccountCursorLocks([session.id], [owner.id]));
            expect(directPrepared.summary?.txCount).toBe(0);
            expect(directPrepared.summary?.ormCount).toBe(1);
            expect(directPrepared.summary?.sqlCount).toBe(1);

            // Applying the prepared fence locks both owner & directGuest without re-reading.
            const lockedDirect = await inTx(async tx => {
                await directPrepared.result(tx);
                return true;
            }, { isolationLevel: 'ReadCommitted' });
            expect(lockedDirect).toBe(true);

            // Team-shared session falls back to repeatable-read membership census and succeeds cleanly.
            const teamPrepared = await captureSqlTelemetry(() => prepareSessionAccountCursorLocks([teamSession.id], [owner.id]));
            expect(teamPrepared.summary?.txCount).toBe(1);
            await inTx(async tx => {
                await teamPrepared.result(tx);
            }, { isolationLevel: 'ReadCommitted' });
        } finally {
            await db.sessionGrant.deleteMany({ where: { sessionId: { in: [session.id, teamSession.id] } } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.session.deleteMany({ where: { id: { in: [session.id, teamSession.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, directGuest.id, teamMember.id] } } });
        }
    });

    it('Cut #3: readAccountChangesPage collapses Account + AccountChange + Floor re-read + SessionPendingMessage into 1 atomic MVCC statement on PG17', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: 'chg-run-1',
                targetExecutionRunId: 'run_chg_1',
                position: 0,
                status: 'queued',
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: 'run input' },
                requestedAction: { v: 1, kind: 'enqueue' },
            },
        });
        const sessionCursor = await inTx(tx => markAccountChanged(tx, {
            accountId: owner.id,
            kind: 'session',
            entityId: session.id,
            hint: { pendingCount: 1, pendingVersion: 1 },
        })).then(pub => pub.resolveCursor());

        try {
            // Non-caught-up legacy read with session change + pending run target: 1 SQL statement, 0 TX!
            const legacyPage = await captureSqlTelemetry(() => readAccountChangesPage({
                accountId: owner.id,
                after: 0,
                limit: 50,
                compatibility: legacyCompatibility,
                readAuthentication: () => authentication,
            }));
            expect(legacyPage.result).toMatchObject({
                status: 'ok',
                page: {
                    nextCursor: sessionCursor,
                    changes: [{
                        cursor: sessionCursor,
                        kind: 'session',
                        entityId: session.id,
                        hint: { pendingCount: 1, pendingVersion: 1, pendingExecutionRunIds: ['run_chg_1'] },
                    }],
                },
            });
            expect(legacyPage.summary?.txCount).toBe(0);
            expect(legacyPage.summary?.ormCount).toBe(1);
            expect(legacyPage.summary?.sqlCount).toBe(1);

            // Caught-up V4 read: 1 SQL statement, 0 TX!
            const caughtUp = await captureSqlTelemetry(() => readAccountChangesPage({
                accountId: owner.id,
                after: sessionCursor,
                limit: 50,
                compatibility: v4Compatibility,
                readAuthentication: () => authentication,
            }));
            expect(caughtUp.result).toMatchObject({
                status: 'ok',
                page: { changes: [], nextCursor: sessionCursor, full: false },
            });
            expect(caughtUp.summary?.txCount).toBe(0);
            expect(caughtUp.summary?.ormCount).toBe(1);
            expect(caughtUp.summary?.sqlCount).toBe(1);

            // Future cursor -> cursor-gone in 1 SQL statement!
            const future = await captureSqlTelemetry(() => readAccountChangesPage({
                accountId: owner.id,
                after: sessionCursor + 5,
                limit: 50,
                compatibility: v4Compatibility,
                readAuthentication: () => authentication,
            }));
            expect(future.result).toMatchObject({ status: 'cursor-gone', reason: 'cursor-in-future' });
            expect(future.summary?.sqlCount).toBe(1);
        } finally {
            await db.sessionPendingMessage.deleteMany({ where: { sessionId: session.id } });
            await db.accountChange.deleteMany({ where: { accountId: owner.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it('Cut #4 & #5: follow-rule projection, system-records list, and session-organization snapshot meet PG17 SQL bounds', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.userKVStore.create({
            data: {
                accountId: owner.id,
                key: buildSessionFollowRulePhysicalKeyV1('pg-rule-1'),
                version: 1,
                value: new TextEncoder().encode(JSON.stringify(SessionFollowRuleStoredRowV1Schema.parse({
                    version: 1,
                    receiver: { kind: 'session', sessionId: session.id },
                    content: { t: 'plain', v: { v: 1, enabled: true, filter: normalizeSessionListFilterV1(), policy: { preset: 'important' } } },
                }))),
            },
        });
        await db.sessionOrganizationCheckpoint.create({ data: { accountId: owner.id, version: 7 } });
        await db.sessionOrganizationFolder.create({
            data: { accountId: owner.id, folderKey: 'inbox', folderHash: 'hash-inbox' },
        });

        try {
            // Cut #4: Follow rule projection = 1 ORM query inside inReadSnapshot (down from 3).
            const followMeasured = await captureSqlTelemetry(() => inReadSnapshot(tx =>
                readAccountFollowRuleProjectionRowsInTx(tx, { accountId: owner.id, authentication })));
            expect(projectAccountFollowRuleReceiverCounts(followMeasured.result)).toEqual(new Map([[session.id, 1]]));
            expect(followMeasured.summary?.ormCount).toBe(1);

            // Cut #5A -> Pass 6: System records list = 0 TX, 1 SQL statement on PG17!
            const sysRecMeasured = await captureSqlTelemetry(() => listSessionSystemRecords({
                actorUserId: owner.id,
                sessionId: session.id,
                authentication,
            }));
            expect(sysRecMeasured.result).toEqual({ ok: true, records: [], nextCursor: null });
            expect(sysRecMeasured.summary?.txCount).toBe(0);
            expect(sysRecMeasured.summary?.ormCount).toBe(1);
            expect(sysRecMeasured.summary?.sqlCount).toBe(1);

            // Cut #5B -> Pass 6: Organization snapshot = 0 TX, 1 SQL statement on PG17!
            const orgMeasured = await captureSqlTelemetry(() => fetchSessionOrganizationSnapshot({
                accountId: owner.id,
                request: SessionOrganizationSnapshotRequestSchema.parse({}),
                authentication,
            }));
            expect(orgMeasured.result.version).toBe(7);
            expect(orgMeasured.result.folders).toHaveLength(1);
            expect(orgMeasured.summary?.txCount).toBe(0);
            expect(orgMeasured.summary?.ormCount).toBe(1);
            expect(orgMeasured.summary?.sqlCount).toBe(1);
        } finally {
            await db.sessionOrganizationFolder.deleteMany({ where: { accountId: owner.id } });
            await db.sessionOrganizationCheckpoint.deleteMany({ where: { accountId: owner.id } });
            await db.userKVStore.deleteMany({ where: { accountId: owner.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it('Pass 6 Cut #1: sessionSystemRecordService list/get/latest collapse to 0 interactive TX and 1 MVCC CTE statement on PG17 with team fallback', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const directGuest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'e2ee' },
        });
        const teamSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'e2ee' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: session.id,
                principalKind: 'account',
                accountId: directGuest.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
            },
        });
        const team = await db.team.create({ data: { name: `w14a-p6-sr-${randomUUID()}` } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: teamMember.id, role: 'member', status: 'active' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: teamSession.id,
                principalKind: 'team',
                teamId: team.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                effectiveAt: new Date(),
            },
        });

        try {
            const up1 = await upsertSessionSystemRecord({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                kind: 'workflow_run.v1',
                localId: 'run-1',
                content: { t: 'encrypted', c: 'ciphertext-first' },
                authentication,
            });
            expect(up1.ok).toBe(true);
            const up2 = await upsertSessionSystemRecord({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                kind: 'workflow_run.v1',
                localId: 'run-2',
                content: { t: 'encrypted', c: 'ciphertext-second' },
                authentication,
            });
            expect(up2.ok).toBe(true);
            const upTeam = await upsertSessionSystemRecord({
                actorUserId: owner.id,
                sessionId: teamSession.id,
                namespace: 'activity',
                kind: 'workflow_run.v1',
                localId: 'team-run-1',
                content: { t: 'encrypted', c: 'ciphertext-team' },
                authentication,
            });
            expect(upTeam.ok).toBe(true);

            // Owner list + cursor pagination: 0 TX, 1 SQL each!
            const page1 = await captureSqlTelemetry(() => listSessionSystemRecords({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                limit: 1,
                authentication,
            }));
            const page1Result = page1.result;
            expect(page1Result.ok).toBe(true);
            if (!page1Result.ok) throw new Error('expected ok');
            expect(page1Result.records).toHaveLength(1);
            expect(page1Result.nextCursor).toBeTruthy();
            expect(page1.summary?.txCount).toBe(0);
            expect(page1.summary?.ormCount).toBe(1);
            expect(page1.summary?.sqlCount).toBe(1);

            const page2 = await captureSqlTelemetry(() => listSessionSystemRecords({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                limit: 1,
                cursor: page1Result.nextCursor!,
                authentication,
            }));
            const page2Result = page2.result;
            expect(page2Result.ok).toBe(true);
            if (!page2Result.ok) throw new Error('expected ok');
            expect(page2Result.records).toHaveLength(1);
            expect(page2Result.records[0]!.localId).not.toBe(page1Result.records[0]!.localId);
            expect(page2Result.nextCursor).toBeNull();
            expect(page2.summary?.txCount).toBe(0);
            expect(page2.summary?.ormCount).toBe(1);
            expect(page2.summary?.sqlCount).toBe(1);

            // Owner get: 0 TX, 1 SQL!
            const getMeasured = await captureSqlTelemetry(() => getSessionSystemRecord({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                localId: 'run-1',
                authentication,
            }));
            expect(getMeasured.result).toMatchObject({ ok: true, record: { localId: 'run-1' } });
            expect(getMeasured.summary?.txCount).toBe(0);
            expect(getMeasured.summary?.ormCount).toBe(1);
            expect(getMeasured.summary?.sqlCount).toBe(1);

            // Owner latest: 0 TX, 1 SQL!
            const latestMeasured = await captureSqlTelemetry(() => getLatestSessionSystemRecord({
                actorUserId: owner.id,
                sessionId: session.id,
                namespace: 'activity',
                kind: 'workflow_run.v1',
                authentication,
            }));
            expect(latestMeasured.result.ok).toBe(true);
            if (!latestMeasured.result.ok) throw new Error('expected ok');
            expect(latestMeasured.result.record).not.toBeNull();
            expect(latestMeasured.summary?.txCount).toBe(0);
            expect(latestMeasured.summary?.ormCount).toBe(1);
            expect(latestMeasured.summary?.sqlCount).toBe(1);

            // Direct-shared guest sees owner-scoped activity records in 0 TX, 1 SQL!
            const guestList = await captureSqlTelemetry(() => listSessionSystemRecords({
                actorUserId: directGuest.id,
                sessionId: session.id,
                namespace: 'activity',
                authentication,
            }));
            expect(guestList.result.ok).toBe(true);
            if (!guestList.result.ok) throw new Error('expected ok');
            expect(guestList.result.records.map(r => r.localId).sort()).toEqual(['run-1', 'run-2']);
            expect(guestList.summary?.txCount).toBe(0);
            expect(guestList.summary?.ormCount).toBe(1);
            expect(guestList.summary?.sqlCount).toBe(1);

            // Unauthorized stranger: 404 session-not-found in 0 TX, 1 SQL!
            const strangerList = await captureSqlTelemetry(() => listSessionSystemRecords({
                actorUserId: stranger.id,
                sessionId: session.id,
                authentication,
            }));
            expect(strangerList.result).toEqual({ ok: false, error: 'session-not-found' });
            expect(strangerList.summary?.txCount).toBe(0);
            expect(strangerList.summary?.ormCount).toBe(1);
            expect(strangerList.summary?.sqlCount).toBe(1);

            // Team-shared member falls back to captureReadSnapshot cleanly and sees team-run-1.
            const teamList = await listSessionSystemRecords({
                actorUserId: teamMember.id,
                sessionId: teamSession.id,
                namespace: 'activity',
                authentication,
            });
            expect(teamList.ok).toBe(true);
            if (!teamList.ok) throw new Error('expected ok');
            expect(teamList.records.map(r => r.localId)).toEqual(['team-run-1']);
        } finally {
            await db.sessionSystemRecord.deleteMany({ where: { sessionId: { in: [session.id, teamSession.id] } } });
            await db.sessionGrant.deleteMany({ where: { sessionId: { in: [session.id, teamSession.id] } } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.session.deleteMany({ where: { id: { in: [session.id, teamSession.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, directGuest.id, stranger.id, teamMember.id] } } });
        }
    });

    it('Pass 6 Cut #2: fetchSessionOrganizationSnapshot collapses all account + Session-joined reads into 0 interactive TX and 1 MVCC CTE statement on PG17', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const otherOwner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const ownedActive = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const ownedArchived = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', archivedAt: new Date() },
        });
        const sharedActive = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const unsharedOther = await db.session.create({
            data: { accountId: otherOwner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: sharedActive.id,
                principalKind: 'account',
                accountId: owner.id,
                createdByAccountId: otherOwner.id,
                accessLevel: 'view',
            },
        });
        const team = await db.team.create({ data: { name: `w14a-p6-org-${randomUUID()}` } });
        await db.sessionOrganizationCheckpoint.create({ data: { accountId: owner.id, version: 12 } });
        const folder = await db.sessionOrganizationFolder.create({
            data: { accountId: owner.id, folderKey: 'work', folderHash: 'hash-work' },
        });
        const tag = await db.sessionOrganizationTag.create({
            data: { accountId: owner.id, tagKey: 'urgent', tagHash: 'hash-urgent' },
        });
        await db.sessionOrganizationLabel.create({
            data: { accountId: owner.id, labelKind: 'workspace', scopeKey: 'ws-1', scopeHash: 'hash-ws-1' },
        });
        await db.sessionPin.createMany({
            data: [
                { accountId: owner.id, sessionId: ownedActive.id, sortKey: 'a', listPinned: true, railPinned: false },
                { accountId: owner.id, sessionId: ownedArchived.id, sortKey: 'b', listPinned: true, railPinned: false },
                { accountId: owner.id, sessionId: sharedActive.id, sortKey: 'c', listPinned: true, railPinned: true },
                { accountId: owner.id, sessionId: unsharedOther.id, sortKey: 'd', listPinned: true, railPinned: false },
            ],
        });
        await db.sessionFolderAssignment.createMany({
            data: [
                { accountId: owner.id, sessionId: ownedActive.id, folderId: folder.id },
                { accountId: owner.id, sessionId: ownedArchived.id, folderId: folder.id },
                { accountId: owner.id, sessionId: unsharedOther.id, folderId: folder.id },
            ],
        });
        await db.sessionTagAssignment.createMany({
            data: [
                { accountId: owner.id, sessionId: sharedActive.id, tagId: tag.id },
                { accountId: owner.id, sessionId: unsharedOther.id, tagId: tag.id },
            ],
        });
        const futureRemind = new Date(Date.now() + 3_600_000);
        await db.sessionAttentionStanding.createMany({
            data: [
                { accountId: owner.id, sessionId: ownedActive.id, standing: true, remindAt: futureRemind },
                { accountId: owner.id, sessionId: ownedArchived.id, standing: true },
                { accountId: owner.id, sessionId: unsharedOther.id, standing: true },
            ],
        });
        await db.sessionAppearance.createMany({
            data: [
                { accountId: owner.id, sessionId: ownedActive.id, displayDbValue: JSON.stringify({ t: 'plain', v: { title: 'Active' } }) },
                { accountId: owner.id, sessionId: ownedArchived.id, displayDbValue: JSON.stringify({ t: 'plain', v: { title: 'Archived' } }) },
            ],
        });

        let shortcut: { query: string; args: unknown[] } | undefined;
        const read = () => {
            shortcut = undefined;
            return captureSqlTelemetry(() => fetchSessionOrganizationSnapshot({
                accountId: owner.id,
                request: SessionOrganizationSnapshotRequestSchema.parse({
                    includeAllFolderAssignments: true,
                    includeAllTagAssignments: true,
                    includeAttentionStandings: true,
                    includeSessionAppearances: true,
                }),
                authentication,
            }));
        };
        const rawQuery = db.$queryRawUnsafe;
        db.$queryRawUnsafe = new Proxy(rawQuery, {
            apply(target, receiver, args: [string, ...unknown[]]) {
                const [query, ...values] = args;
                shortcut ??= { query, args: values };
                return Reflect.apply(target, receiver, args);
            },
        });
        type ExplainPlan = { 'Node Type': string; 'Actual Loops': number; Plans?: ExplainPlan[] };
        const executedAggregates = (plan: ExplainPlan): number =>
            (plan['Node Type'] === 'Aggregate' ? plan['Actual Loops'] : 0)
            + (plan.Plans ?? []).reduce((total, child) => total + executedAggregates(child), 0);
        const measureShortcutAggregates = async () => {
            if (!shortcut) throw new Error('Expected the organization snapshot shortcut to issue SQL');
            const statement = shortcut;
            const explain = await rawQuery<Array<{ 'QUERY PLAN': Array<{ Plan: ExplainPlan }> }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${statement.query}`, ...statement.args,
            );
            return executedAggregates(explain[0]!['QUERY PLAN'][0]!.Plan);
        };

        try {
            const fullMeasured = await read();

            expect(fullMeasured.summary?.txCount).toBe(0);
            expect(fullMeasured.summary?.ormCount).toBe(1);
            expect(fullMeasured.summary?.sqlCount).toBe(1);

            const snap = fullMeasured.result;
            expect(snap.version).toBe(12);
            expect(snap.folders).toHaveLength(1);
            expect(snap.tags).toHaveLength(1);
            expect(snap.labels).toHaveLength(1);
            // Pins: only readable unarchived (ownedActive + sharedActive; excludes ownedArchived & unsharedOther)
            expect(snap.pins.map(p => p.sessionId)).toEqual([ownedActive.id, sharedActive.id]);
            // Folder assignments: readable including archived (ownedActive + ownedArchived; excludes unsharedOther)
            expect(snap.folderAssignments.map(a => a.sessionId).sort()).toEqual([ownedActive.id, ownedArchived.id].sort());
            // Tag assignments: readable (sharedActive; excludes unsharedOther)
            expect(snap.tagAssignments).toEqual([{ sessionId: sharedActive.id, tagIds: [tag.id] }]);
            // Attention standings: readable unarchived, future remindAt suppresses standing when includeAttentionReminderTimes is false
            expect(snap.attentionStandings).toHaveLength(1);
            expect(snap.attentionStandings![0]).toMatchObject({ sessionId: ownedActive.id, standing: false });
            // Appearances: readable unarchived only
            expect(snap.sessionAppearances).toHaveLength(1);
            expect(snap.sessionAppearances![0]!.sessionId).toBe(ownedActive.id);

            expect(await measureShortcutAggregates()).toBeGreaterThan(0);

            await db.teamMembership.create({
                data: { teamId: team.id, accountId: owner.id, role: 'member', status: 'active' },
            });
            const teamMeasured = await read();
            const teamAggregates = await measureShortcutAggregates();
            expect(teamMeasured.result).toEqual(snap);
            expect(teamMeasured.summary?.txCount).toBe(1);
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });

            const order = { itemKind: 'workspace', itemKey: 'server_1:/private/project', sortKey: 'a0' } as const;
            const saved = await reorderSessionOrganization({
                accountId: owner.id,
                request: { scopeKind: 'workspace', scopeKey: 'server_1', entries: [order] },
                authentication,
            });
            expect(saved).toMatchObject({ orderEntries: [{ scopeKind: 'workspace', scopeKey: 'server_1', ...order }] });
            const ordered = await read();
            const orderAggregates = await measureShortcutAggregates();
            expect(ordered.result).toEqual({
                ...snap, version: snap.version + 1,
                orderEntries: [{ scopeKind: 'workspace', scopeKey: 'server_1', ...order }],
            });
            expect(ordered.summary?.txCount).toBe(1);
            expect({ teamAggregates, orderAggregates }).toEqual({ teamAggregates: 0, orderAggregates: 0 });
        } finally {
            db.$queryRawUnsafe = rawQuery;
            await db.sessionOrganizationOrderEntry.deleteMany({ where: { accountId: owner.id } });
            await db.sessionAppearance.deleteMany({ where: { accountId: owner.id } });
            await db.sessionAttentionStanding.deleteMany({ where: { accountId: owner.id } });
            await db.sessionTagAssignment.deleteMany({ where: { accountId: owner.id } });
            await db.sessionFolderAssignment.deleteMany({ where: { accountId: owner.id } });
            await db.sessionPin.deleteMany({ where: { accountId: owner.id } });
            await db.sessionOrganizationLabel.deleteMany({ where: { accountId: owner.id } });
            await db.sessionOrganizationTag.deleteMany({ where: { accountId: owner.id } });
            await db.sessionOrganizationFolder.deleteMany({ where: { accountId: owner.id } });
            await db.sessionOrganizationCheckpoint.deleteMany({ where: { accountId: owner.id } });
            await db.sessionGrant.deleteMany({ where: { sessionId: sharedActive.id } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.session.deleteMany({ where: { id: { in: [ownedActive.id, ownedArchived.id, sharedActive.id, unsharedOther.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, otherOwner.id] } } });
        }
    });

    it('Pass 6 Cut #3: GET /v2/sessions/:sessionId/pending collapses to 0 interactive TX and 1 MVCC CTE statement on PG17 with team fallback', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', firstName: 'Ada', username: `ada_${randomUUID().slice(0, 8)}` },
        });
        const directGuest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', pendingVersion: 4 },
        });
        const teamSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', pendingVersion: 2 },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: session.id,
                principalKind: 'account',
                accountId: directGuest.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
            },
        });
        const team = await db.team.create({ data: { name: `w14a-p6-pend-${randomUUID()}` } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: teamMember.id, role: 'member', status: 'active' },
        });
        await db.sessionGrant.create({
            data: {
                sessionId: teamSession.id,
                principalKind: 'team',
                teamId: team.id,
                createdByAccountId: owner.id,
                accessLevel: 'view',
                effectiveAt: new Date(),
            },
        });
        await db.sessionPendingMessage.createMany({
            data: [
                {
                    sessionId: session.id,
                    localId: 'q-1',
                    position: 0,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    inputAdmissionReceipt: {
                        v: 1,
                        issuer: 'authenticatedAccount',
                        actorAccountId: owner.id,
                        sessionRelationship: 'owner',
                    },
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'queued msg' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    localId: 'd-visible',
                    position: 1,
                    status: 'discarded',
                    discardedAt: new Date(1_700_000_000_000),
                    discardedReason: 'resume_failed',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'discarded visible' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: session.id,
                    localId: 'd-hidden',
                    position: 2,
                    status: 'discarded',
                    discardedAt: new Date(1_700_000_000_500),
                    discardedReason: 'resent_as_new',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'discarded hidden' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
                {
                    sessionId: teamSession.id,
                    localId: 't-1',
                    position: 0,
                    status: 'queued',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'team queued' } } },
                    requestedAction: { v: 1, kind: 'enqueue' },
                },
            ],
        });

        const route = createRouteTestBuilder({
            method: 'GET',
            path: '/v2/sessions/:sessionId/pending',
            defaultRequest: { authAuthority: 'present_user' },
            registerRoutes(app) {
                sessionPendingRoutes(app as any);
            },
        });

        try {
            // 1) Owner includeDiscarded=false: 0 TX, 1 SQL, only queued row, hydrated actor, NO pendingVersion.
            const queuedOnly = await captureSqlTelemetry(() => route.invoke({
                userId: owner.id,
                params: { sessionId: session.id },
                query: {},
            }));
            expect(queuedOnly.result.reply.statusCode).toBe(200);
            expect(queuedOnly.result.response).toMatchObject({
                pending: [{
                    localId: 'q-1',
                    status: 'queued',
                    accountActor: { accountId: owner.id },
                }],
            });
            expect('pendingVersion' in (queuedOnly.result.response as Record<string, unknown>)).toBe(false);
            expect(queuedOnly.summary?.txCount).toBe(0);
            expect(queuedOnly.summary?.ormCount).toBe(1);
            expect(queuedOnly.summary?.sqlCount).toBe(1);

            // 2) Owner includeDiscarded=true: 0 TX, 1 SQL, queued + visible discarded (no hidden), pendingVersion: 4.
            const withDiscarded = await captureSqlTelemetry(() => route.invoke({
                userId: owner.id,
                params: { sessionId: session.id },
                query: { includeDiscarded: 'true' },
            }));
            expect(withDiscarded.result.reply.statusCode).toBe(200);
            const discBody = withDiscarded.result.response as { pending: Array<{ localId: string }>; pendingVersion?: number };
            expect(discBody.pending.map(p => p.localId)).toEqual(['q-1', 'd-visible']);
            expect(discBody.pendingVersion).toBe(4);
            expect(withDiscarded.summary?.txCount).toBe(0);
            expect(withDiscarded.summary?.ormCount).toBe(1);
            expect(withDiscarded.summary?.sqlCount).toBe(1);

            // 3) Direct-shared guest: 0 TX, 1 SQL!
            const guestPending = await captureSqlTelemetry(() => route.invoke({
                userId: directGuest.id,
                params: { sessionId: session.id },
                query: { includeDiscarded: 'true' },
            }));
            expect(guestPending.result.reply.statusCode).toBe(200);
            expect((guestPending.result.response as { pending: Array<{ localId: string }> }).pending.map(p => p.localId))
                .toEqual(['q-1', 'd-visible']);
            expect(guestPending.summary?.txCount).toBe(0);
            expect(guestPending.summary?.ormCount).toBe(1);
            expect(guestPending.summary?.sqlCount).toBe(1);

            // 4) Unauthorized stranger: 404 in 0 TX, 1 SQL!
            const strangerPending = await captureSqlTelemetry(() => route.invoke({
                userId: stranger.id,
                params: { sessionId: session.id },
                query: {},
            }));
            expect(strangerPending.result.reply.statusCode).toBe(404);
            expect(strangerPending.summary?.txCount).toBe(0);
            expect(strangerPending.summary?.ormCount).toBe(1);
            expect(strangerPending.summary?.sqlCount).toBe(1);

            // 5) Team-shared member falls back cleanly to listPendingMessages.
            const teamPending = await route.invoke({
                userId: teamMember.id,
                params: { sessionId: teamSession.id },
                query: { includeDiscarded: 'true' },
            });
            expect(teamPending.reply.statusCode).toBe(200);
            expect((teamPending.response as { pending: Array<{ localId: string }>; pendingVersion?: number }).pending.map(p => p.localId))
                .toEqual(['t-1']);
            expect((teamPending.response as { pendingVersion?: number }).pendingVersion).toBe(2);
        } finally {
            await db.sessionPendingMessage.deleteMany({ where: { sessionId: { in: [session.id, teamSession.id] } } });
            await db.sessionGrant.deleteMany({ where: { sessionId: { in: [session.id, teamSession.id] } } });
            await db.teamMembership.deleteMany({ where: { teamId: team.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.session.deleteMany({ where: { id: { in: [session.id, teamSession.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, directGuest.id, stranger.id, teamMember.id] } } });
        }
    });
});
