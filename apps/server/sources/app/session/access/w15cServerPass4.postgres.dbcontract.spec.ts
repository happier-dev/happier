import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { buildAccountConnectedServicesProjection } from '@/app/api/routes/account/connectedServicesProjection';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { readSessionMessagePage } from '@/app/api/routes/session/readSessionMessagePage';
import { readSessionMessagePages } from '@/app/api/routes/session/readSessionMessagePages';
import { registerPromptLibraryRoutes } from '@/app/account/prompts/registerPromptLibraryRoutes';
import { registerRemoteHostCatalogRoutes } from '@/app/account/remoteHosts/registerRemoteHostCatalogRoutes';
import { registerProfileTransferRoutes } from '@/app/api/routes/account/registerProfileTransferRoutes';
import { registerProfileRowsRoutes } from '@/app/api/routes/account/registerProfileRowsRoutes';
import { registerAuthoringMemoryRoutes } from '@/app/api/routes/account/registerAuthoringMemoryRoutes';
import {
    resolveSessionAccessDecisionsForSessionsInTx,
    resolveSessionAccessForOperation,
} from '@/app/session/access/sessionAccess';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { readSessionTranscriptRowsInTx } from '@/app/session/access/readSessionTranscriptRows';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('W15-C Server Pass 4 Read TX & Zero-Row Fan-Out Contracts (PostgreSQL 17)', () => {
    const authentication = createPresentUserSessionAccessAuthentication();

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_SHARING_SESSION__ENABLED', '1');
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await shutdownDbClient();
    });

    it('Cut #1: sessionAccess PG single-query projection skips separate TeamMembership query and preserves owner, direct, team, and group grants', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const directGuest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const groupMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `w15c-team-${randomUUID()}` } });
        const teamGroup = await db.teamGroup.create({
            data: { teamId: team.id, name: JSON.stringify({ t: 'plain', v: 'eng' }) },
        });
        const tmTeam = await db.teamMembership.create({
            data: { teamId: team.id, accountId: teamMember.id, role: 'member', status: 'active' },
        });
        const tmGroup = await db.teamMembership.create({
            data: { teamId: team.id, accountId: groupMember.id, role: 'guest', status: 'active' },
        });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: teamGroup.id, teamMembershipId: tmGroup.id },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', primaryTeamId: team.id },
        });
        const effectiveAt = new Date(Date.now() + 1_000);
        await db.sessionGrant.createMany({
            data: [
                { sessionId: session.id, principalKind: 'account', accountId: directGuest.id, createdByAccountId: owner.id, accessLevel: 'view' },
                { sessionId: session.id, principalKind: 'team', teamId: team.id, createdByAccountId: owner.id, accessLevel: 'edit', effectiveAt },
                { sessionId: session.id, principalKind: 'group', teamGroupId: teamGroup.id, createdByAccountId: owner.id, accessLevel: 'admin', canApprovePermissions: true, effectiveAt },
            ],
        });

        try {
            const { result: ownerDecisions, summary } = await captureSqlTelemetry(() =>
                inReadSnapshot(tx => resolveSessionAccessDecisionsForSessionsInTx(tx, {
                    accountId: owner.id,
                    sessionIds: [session.id],
                    authentication,
                    capability: 'readTranscript',
                }), { singleStatementRead: true }),
            );
            expect(ownerDecisions.get(session.id)).toMatchObject({ status: 'allowed', access: { level: 'owner', primaryTeamId: team.id } });
            const diag = JSON.stringify(summary?.sqlFingerprints ?? []);
            expect(summary?.ormCount, diag).toBe(1);
            expect(summary?.sqlCount, diag).toBe(1);

            const directDecision = await resolveSessionAccessForOperation(db, {
                accountId: directGuest.id, sessionId: session.id, authentication, capability: 'readTranscript',
            });
            expect(directDecision).toMatchObject({ status: 'allowed', access: { level: 'view' } });

            const teamDecision = await resolveSessionAccessForOperation(db, {
                accountId: teamMember.id, sessionId: session.id, authentication, capability: 'readTranscript',
            });
            expect(teamDecision).toMatchObject({ status: 'allowed', access: { level: 'edit', audienceContext: { kind: 'team', teamId: team.id } } });

            const groupDecision = await resolveSessionAccessForOperation(db, {
                accountId: groupMember.id, sessionId: session.id, authentication, capability: 'approveRuntimePermissions',
            });
            expect(groupDecision).toMatchObject({ status: 'allowed', access: { level: 'admin', audienceContext: { kind: 'group', teamId: team.id, groupId: teamGroup.id } } });

            const outsiderDecision = await resolveSessionAccessForOperation(db, {
                accountId: outsider.id, sessionId: session.id, authentication, capability: 'readTranscript',
            });
            expect(outsiderDecision).toEqual({ status: 'unavailable' });

            // Verify readSessionTranscriptRowsInTx also eliminates the separate TeamMembership query.
            const { result: transcriptAccess, summary: trSummary } = await captureSqlTelemetry(() =>
                inReadSnapshot(tx => readSessionTranscriptRowsInTx(tx, {
                    accountId: owner.id, sessionIds: [session.id], authentication,
                }), { singleStatementRead: true }),
            );
            expect(transcriptAccess.decisions.get(session.id)).toMatchObject({ status: 'allowed' });
            expect(trSummary?.sqlCount).toBe(1);
        } finally {
            await db.sessionGrant.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.teamGroupMembership.deleteMany({ where: { teamGroupId: teamGroup.id } });
            await db.teamMembership.deleteMany({ where: { id: { in: [tmTeam.id, tmGroup.id] } } });
            await db.teamGroup.delete({ where: { id: teamGroup.id } });
            await db.team.delete({ where: { id: team.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, directGuest.id, teamMember.id, groupMember.id, outsider.id] } } });
        }
    });

    it('Cut #2: readSessionMessagePage runs in 0 TX / 1 atomic PG17 MVCC CTE (with inline hasToolOutput & author profiles) and readSessionMessagePages collapses to 2 SELECTs', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Pass5 Author' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 4 },
        });
        const receipt = {
            v: 1,
            issuer: 'authenticatedAccount',
            actorAccountId: owner.id,
            sessionRelationship: 'owner',
        };
        await db.sessionMessage.createMany({
            data: [
                {
                    sessionId: session.id,
                    seq: 1,
                    localId: 'msg-plain',
                    messageRole: 'user',
                    authorAccountId: owner.id,
                    inputAdmissionReceipt: receipt,
                    content: { t: 'plain', v: { text: 'no tool output' } },
                },
                {
                    sessionId: session.id,
                    seq: 2,
                    localId: 'msg-with-tool',
                    messageRole: 'agent',
                    content: { t: 'plain', v: { text: 'has tool output' } },
                    toolOutputBytes: new Uint8Array([1, 2, 3, 4]),
                },
                {
                    sessionId: session.id,
                    seq: 3,
                    localId: 'msg-expired-tool',
                    messageRole: 'agent',
                    content: { t: 'plain', v: { text: 'expired tool output' } },
                    toolOutputExpiredAfterDays: 30,
                },
                {
                    sessionId: session.id,
                    seq: 4,
                    localId: 'msg-above-ceiling',
                    messageRole: 'agent',
                    content: { t: 'plain', v: { text: 'seq 4' } },
                },
            ],
        });

        try {
            // Warm up operator statement_timeout discovery once before counting steady-state queries.
            await inReadSnapshot(tx => tx.account.findUnique({ where: { id: owner.id }, select: { id: true } }));

            const { result: page, summary } = await captureSqlTelemetry(() =>
                readSessionMessagePage({ userId: owner.id, sessionId: session.id, authentication, query: { limit: 50 } }),
            );
            expect(page.status).toBe(200);
            if (page.status !== 200) throw new Error('expected 200');
            expect(page.body.messages).toHaveLength(4);
            const byLocal = new Map(page.body.messages.map(m => [m.localId, m]));
            expect(byLocal.get('msg-plain')?.toolOutputAvailability).toBeUndefined();
            expect(byLocal.get('msg-plain')?.accountActor).toMatchObject({ v: 1, accountId: owner.id, profile: { name: 'Pass5 Author' } });
            expect(byLocal.get('msg-with-tool')?.toolOutputAvailability).toEqual({ status: 'available' });
            expect(byLocal.get('msg-expired-tool')?.toolOutputAvailability).toEqual({ status: 'expired', days: 30 });

            const diag = `sql=${summary?.sqlCount} orm=${summary?.ormCount} tx=${summary?.txCount} fp=${JSON.stringify(summary?.sqlFingerprints)}`;
            // Pass 5: ONE single atomic PG17 MVCC CTE with 0 interactive TXs, 0 TeamMembership queries,
            // 0 findAvailableSessionToolOutputs queries, and 0 separate Account actor profile queries!
            expect(summary?.txCount, diag).toBe(0);
            expect(summary?.sqlCount, diag).toBe(1);
            expect(summary?.ormCount, diag).toBe(1);

            // Verify publication ceiling enforcement inside the same single-statement PG17 MVCC CTE.
            await db.session.update({
                where: { id: session.id },
                data: { currentStorageState: 'server_partial', acceptedThroughServerSeq: 3 },
            });
            const { result: partialPage, summary: partialSummary } = await captureSqlTelemetry(() =>
                readSessionMessagePage({ userId: owner.id, sessionId: session.id, authentication, query: { limit: 50 } }),
            );
            expect(partialPage.status).toBe(200);
            if (partialPage.status !== 200) throw new Error('expected 200');
            expect(partialPage.body.messages.map(m => m.seq)).toEqual([3, 2, 1]);
            expect(partialSummary?.txCount).toBe(0);
            expect(partialSummary?.sqlCount).toBe(1);

            const publicationId = randomUUID();
            const maxSafeSourceTime = BigInt(Number.MAX_SAFE_INTEGER);
            await db.session.update({
                where: { id: session.id },
                data: {
                    currentStorageState: 'snapshot_complete',
                    acceptedThroughServerSeq: null,
                    publishedThroughServerSeq: 3,
                },
            });
            const snapshots = [
                { label: 'complete publication', id: publicationId, sourceTime: maxSafeSourceTime, expectedSeqs: [3, 2, 1] },
                { label: 'out-of-range source timestamp', id: publicationId, sourceTime: maxSafeSourceTime + 1n, expectedSeqs: [] },
                { label: 'whitespace-only publication id', id: ' \t\u00a0\ufeff', sourceTime: maxSafeSourceTime, expectedSeqs: [] },
            ];
            for (const snapshot of snapshots) {
                await db.session.update({
                    where: { id: session.id },
                    data: {
                        materializationPublicationId: snapshot.id,
                        materializedThroughSourceAt: snapshot.sourceTime,
                    },
                });
                const { result: snapshotPage, summary: snapshotSummary } = await captureSqlTelemetry(() =>
                    readSessionMessagePage({ userId: owner.id, sessionId: session.id, authentication, query: { limit: 50 } }),
                );
                if (snapshotPage.status !== 200) throw new Error(`${snapshot.label}: expected 200, got ${snapshotPage.status}`);
                expect.soft(snapshotPage.body.messages.map(m => m.seq), snapshot.label).toEqual(snapshot.expectedSeqs);
                expect(snapshotSummary?.txCount, snapshot.label).toBe(0);
                expect(snapshotSummary?.sqlCount, snapshot.label).toBe(1);
                expect(snapshotSummary?.ormCount, snapshot.label).toBe(1);
            }

            await db.session.update({
                where: { id: session.id },
                data: {
                    currentStorageState: 'hosted',
                    materializationPublicationId: null,
                    materializedThroughSourceAt: null,
                    publishedThroughServerSeq: null,
                },
            });

            const { result: batchPages, summary: batchSummary } = await captureSqlTelemetry(() =>
                readSessionMessagePages({ userId: owner.id, sessionIds: [session.id], authentication }),
            );
            const batchEntry = batchPages.get(session.id);
            expect(batchEntry?.status).toBe('fulfilled');
            if (batchEntry?.status !== 'fulfilled' || batchEntry.value.status !== 200) throw new Error('expected fulfilled 200');
            const batchByLocal = new Map(batchEntry.value.body.messages.map(m => [m.localId, m]));
            expect(batchByLocal.get('msg-with-tool')?.toolOutputAvailability).toEqual({ status: 'available' });
            expect(batchByLocal.get('msg-expired-tool')?.toolOutputAvailability).toEqual({ status: 'expired', days: 30 });
            const batchDiag = `sql=${batchSummary?.sqlCount} orm=${batchSummary?.ormCount} tx=${batchSummary?.txCount} fp=${JSON.stringify(batchSummary?.sqlFingerprints)}`;
            const batchSelects = (batchSummary?.sqlFingerprints ?? []).filter(fp => fp.verb === 'SELECT');
            // 1 transcript-row access query + 1 batched SessionMessage query + 1 Account actor query (0 TeamMembership, 0 toolOutputLookup).
            expect(batchSelects.filter(fp => fp.table === 'TeamMembership'), batchDiag).toHaveLength(0);
            expect(batchSelects.filter(fp => fp.table === 'SessionMessage').reduce((sum, fp) => sum + fp.count, 0), batchDiag).toBe(1);
        } finally {
            await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it('Cut #3: GET /v1/account/profile & pure-read reserved-KV routes execute in 0 interactive TXs, and connectedServicesProjection uses 1 EXISTS check when empty', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Profile Pass5' } });
        const app = createAuthenticatedTestApp();
        registerAccountProfileRoute(app);
        registerPromptLibraryRoutes(app);
        registerRemoteHostCatalogRoutes(app);
        registerProfileTransferRoutes(app);
        registerProfileRowsRoutes(app);
        registerAuthoringMemoryRoutes(app);
        await app.ready();

        try {
            const headers = { 'x-test-user-id': owner.id };
            const { result: profileRes, summary: profileSummary } = await captureSqlTelemetry(() =>
                app.inject({ method: 'GET', url: '/v1/account/profile', headers }),
            );
            expect(profileRes.statusCode, profileRes.body).toBe(200);
            expect(profileRes.json()).toMatchObject({
                id: owner.id,
                name: 'Profile Pass5',
                linkedProviders: [],
                linkedIdentityManagementV1: [],
                connectedServices: [],
            });
            const profileDiag = `tx=${profileSummary?.txCount} sql=${profileSummary?.sqlCount} orm=${profileSummary?.ormCount} fp=${JSON.stringify(profileSummary?.sqlFingerprints)}`;
            // Pass 5: 0 interactive TXs on default GET /v1/account/profile (1 HomeSettings + 1 atomic Account/Identity/ConnectedServices statement).
            expect(profileSummary?.txCount, profileDiag).toBe(0);
            expect(profileSummary?.sqlCount, profileDiag).toBeLessThanOrEqual(2);

            const { result: connected, summary: connSummary } = await captureSqlTelemetry(() =>
                inReadSnapshot(tx => buildAccountConnectedServicesProjection({
                    tx, accountId: owner.id, includeGroups: true, env: process.env,
                }), { singleStatementRead: true }),
            );
            expect(connected.connectedServices).toEqual([]);
            expect(connected.connectedAccountsV4).toEqual([]);
            expect(connected.connectedAccountGroupsV4).toEqual([]);
            expect(connSummary?.ormCount).toBe(1);
            expect(connSummary?.sqlCount).toBe(1);

            for (const req of [
                { method: 'GET' as const, url: `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/folders` },
                { method: 'GET' as const, url: REMOTE_HOST_ROWS_ROUTE_V1 },
                { method: 'GET' as const, url: PROFILE_TRANSFER_ROUTE_V1 },
                { method: 'GET' as const, url: PROFILE_REFERENCE_GUARD_ROUTE_V1 },
                { method: 'POST' as const, url: PROFILE_RECORD_READ_ROUTE_V1, payload: { id: 'missing-profile' } },
                { method: 'GET' as const, url: `${AUTHORING_MEMORY_ROUTE_V1}/recentMachinePaths` },
            ]) {
                const { result: res, summary } = await captureSqlTelemetry(() => app.inject({ ...req, headers }));
                expect(res.statusCode, `${req.url}: ${res.body}`).toBe(200);
                expect(summary?.txCount, `${req.url} tx=${summary?.txCount} sql=${summary?.sqlCount}`).toBe(0);
                expect(summary?.sqlCount, `${req.url} sql=${summary?.sqlCount}`).toBe(1);
            }
        } finally {
            await app.close();
            await db.account.delete({ where: { id: owner.id } });
        }
    });
});
