import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { sessionPendingRoutes } from './pendingRoutes';

describe('Session hot routes SQL cost cuts (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hot-routes-sql-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 180_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('reads Pending activation and placement together only for an admitted Machine target', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', pendingCount: 1, pendingVersion: 1 },
        });
        const receipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' } as const;
        const content = { t: 'plain', v: { text: 'queued' } } as const;
        const pending = await db.sessionPendingMessage.create({ data: {
            sessionId: session.id, localId: 'input', status: 'queued', position: 0, content,
            requestedAction: { v: 1, kind: 'enqueue' }, messageRole: 'user', authorAccountId: owner.id,
            inputAdmissionReceipt: receipt,
        } });
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            const read = async () => {
                const { result, summary } = await captureSqlTelemetry(() => app.inject({
                    method: 'GET', url: `/v2/sessions/${session.id}/pending`,
                    headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                }));
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toMatchObject({ pending: [{ localId: 'input', content,
                    accountActor: { accountId: owner.id }, status: 'queued' }] });
                expect(result.json().pending[0]).not.toHaveProperty('activationHoldReason');
                const selects = (table: string) => summary?.sqlFingerprints
                    ?.filter(fp => fp.verb === 'SELECT' && fp.table === table)
                    .reduce((count, fp) => count + fp.count, 0);
                return { sql: summary?.sqlCount, orm: summary?.ormCount, tx: summary?.txCount,
                    session: selects('Session'), keys: selects('AccessKey') };
            };
            const ordinary = await read();
            await db.sessionPendingMessage.update({ where: { id: pending.id }, data: {
                inputAdmissionReceipt: { ...receipt, admittedTarget: {
                    accountId: owner.id, sessionId: session.id, homeId: 'home', machineId: 'missing', installationId: 'old',
                } },
            } });
            const stale = await read();
            console.info('PENDING_READ_SQL', JSON.stringify({ ordinary, stale }));
            expect(ordinary).toMatchObject({ session: 1, keys: 0, tx: 0 });
            expect(stale).toMatchObject({ session: 2, keys: 1, tx: 1 });
        });
    });

    it('skips Team membership reads for legacy detail admission while retaining Team transcript access', async () => {
        const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const owner = await account();
        const member = await account();
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
        } });
        const team = await db.team.create({ data: { name: randomUUID() } });
        await db.teamMembership.create({ data: {
            teamId: team.id, accountId: member.id, role: 'member', sessionAccessStartsAt: null,
        } });
        await db.sessionGrant.create({ data: {
            principalKind: 'team', teamId: team.id, sessionId: session.id, accessLevel: 'view', effectiveAt: new Date(),
        } });

        await withAuthenticatedTestApp(app => {
            registerSessionListingRoutes(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const headers = { 'x-test-user-id': member.id, 'x-happier-account-stored-content-protocol': '4' };
            const read = async (accountId: string, query = '') => {
                const { result, summary } = await captureSqlTelemetry(() => app.inject({
                    method: 'GET', url: `/v2/sessions/${session.id}${query}`, headers: { ...headers, 'x-test-user-id': accountId },
                }));
                const memberships = summary?.sqlFingerprints
                    ?.filter(entry => entry.verb === 'SELECT' && entry.table === 'TeamMembership')
                    .reduce((count, entry) => count + entry.count, 0);
                return { status: result.statusCode, memberships, sql: summary?.sqlCount, orm: summary?.ormCount };
            };
            const runtime = await read(owner.id, '?projection=runtime-snapshot');
            const denied = await read(member.id);
            const effective = await read(member.id, '?accessProjectionVersion=1');
            const combined = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [session.id], includeTurns: false, includeMessages: true } });
            expect(combined.statusCode, combined.body).toBe(200);
            expect(combined.json().results).toMatchObject([{ detail: { status: 404 }, messages: { status: 200 } }]);
            await db.sessionGrant.create({ data: {
                principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: member.id, accessLevel: 'view',
            } });
            const direct = await read(member.id);
            console.info('DETAIL_MEMBERSHIP_SQL', JSON.stringify({ runtime, denied, effective, direct }));
            expect(effective.status).toBe(200);
            expect({ runtime, denied, direct }).toMatchObject({
                runtime: { status: 200, memberships: 0 },
                denied: { status: 404, memberships: 0 },
                // Admitted viewer detail still resolves the Team grant's recipients for collaborator facts.
                direct: { status: 200, memberships: 1 },
            });
        });
    });

    it('reads personal relations for viewer detail but skips them for the same runtime snapshot', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionPin.create({ data: { sessionId: session.id, accountId: owner.id } });

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const read = (query: string) => captureSqlTelemetry(() => app.inject({
                method: 'GET',
                url: `/v2/sessions/${session.id}${query}`,
                headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
            }));
            const full = await read('');
            const runtime = await read('?projection=runtime-snapshot');
            expect(full.result.statusCode, full.result.body).toBe(200);
            expect(full.result.json().session.viewer.relevance.reasons).toContain('pinned_by_me');
            expect(runtime.result.statusCode, runtime.result.body).toBe(200);
            expect(runtime.result.json().session).toMatchObject({ id: session.id, metadata: '{}' });
            expect(runtime.result.json().session).not.toHaveProperty('viewer');

            const personalTables = ['AccountSessionFollow', 'AccountSessionReadState', 'SessionAttentionStanding', 'SessionMessage', 'SessionPin'];
            const personalReads = (capture: typeof full) => capture.summary?.sqlFingerprints
                ?.filter(entry => entry.verb === 'SELECT' && entry.table && personalTables.includes(entry.table))
                .map(entry => entry.table).sort();
            console.info('HOT_ROUTE_DETAIL_VIEWER_SQL', JSON.stringify({
                full: full.summary?.sqlCount, runtime: runtime.summary?.sqlCount, personalReads: personalReads(runtime),
            }));
            expect(personalReads(full)).toEqual(expect.arrayContaining(personalTables));
            expect(personalReads(runtime)).toEqual([]);
        });
    });

    it('skips SessionPendingMessage and duplicate Session activation reads on GET /v2/sessions/:sessionId when idle, while preserving them when active', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Detail Owner', username: 'detail-owner' },
        });
        const idleSession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        const runTargetSession = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                // Run-targeted pending messages increment pendingVersion while keeping main pendingCount=0.
                pendingVersion: 1,
                pendingCount: 0,
            },
        });
        await db.sessionPendingMessage.create({
            data: {
                sessionId: runTargetSession.id,
                localId: 'run-target-1',
                targetExecutionRunId: 'run-a',
                position: 0,
                messageRole: 'user',
                authorAccountId: owner.id,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'queued for run' } } },
                requestedAction: { v: 1, kind: 'enqueue' },
                status: 'queued',
            },
        });
        const waitingSession = await db.session.create({
            data: {
                accountId: owner.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                pendingActivationRequestId: 'req-wait-1',
                pendingActivationRequestedAt: new Date(),
                pendingActivationStatus: 'waiting',
                pendingCount: 1,
                pendingVersion: 1,
            },
        });

        await withAuthenticatedTestApp(registerSessionListingRoutes, async (app) => {
            const headers = {
                'x-test-user-id': owner.id,
                'x-happier-account-stored-content-protocol': '4',
            };
            // Warmup to avoid one-time table/statement setup noise.
            const warmup = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${idleSession.id}?accessProjectionVersion=1`,
                headers,
            });
            expect(warmup.statusCode, warmup.body).toBe(200);

            const { result: idleRes, summary: idleSql } = await captureSqlTelemetry(() =>
                app.inject({
                    method: 'GET',
                    url: `/v2/sessions/${idleSession.id}?accessProjectionVersion=1`,
                    headers,
                }),
            );
            expect(idleRes.statusCode, idleRes.body).toBe(200);
            expect(idleRes.json().session).toMatchObject({
                id: idleSession.id,
                pendingExecutionRunIds: [],
            });
            expect(idleRes.json().session).not.toHaveProperty('pendingActivationAuthorization');

            expect(idleSql).toBeDefined();
            if (!idleSql) throw new Error('Expected SQL telemetry summary');
            const fingerprints = idleSql.sqlFingerprints ?? [];
            const pendingTargetReads = fingerprints
                .filter((entry) => entry.verb === 'SELECT' && entry.table === 'SessionPendingMessage')
                .reduce((sum, entry) => sum + entry.count, 0);
            const sessionReads = fingerprints
                .filter((entry) => entry.verb === 'SELECT' && entry.table === 'Session')
                .reduce((sum, entry) => sum + entry.count, 0);
            console.info('HOT_ROUTE_DETAIL_IDLE_SQL', JSON.stringify({
                ormCount: idleSql.ormCount,
                sqlCount: idleSql.sqlCount,
                txCount: idleSql.txCount,
                pendingTargetReads,
                sessionReads,
            }));
            expect(pendingTargetReads).toBe(0);
            expect(sessionReads).toBe(1);

            const runTargetRes = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${runTargetSession.id}?accessProjectionVersion=1`,
                headers,
            });
            expect(runTargetRes.statusCode, runTargetRes.body).toBe(200);
            expect(runTargetRes.json().session).toMatchObject({
                id: runTargetSession.id,
                pendingExecutionRunIds: ['run-a'],
            });

            const waitingRes = await app.inject({
                method: 'GET',
                url: `/v2/sessions/${waitingSession.id}?accessProjectionVersion=1`,
                headers,
            });
            expect(waitingRes.statusCode, waitingRes.body).toBe(200);
            expect(waitingRes.json().session).toMatchObject({
                id: waitingSession.id,
                pendingActivationAuthorization: {
                    requestId: 'req-wait-1',
                    status: 'waiting',
                },
            });
        });
    });

    it('reuses the already-loaded owner Account display profile in createSessionMessage instead of re-reading Account', async () => {
        const owner = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: 'plain',
                name: 'Message Owner',
                firstName: 'Message',
                lastName: 'Owner',
                username: 'msg-owner',
            },
        });
        const collaborator = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: 'plain',
                name: 'Session Collaborator',
                firstName: 'Session',
                lastName: 'Collaborator',
                username: 'msg-collab',
            },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: session.id,
                createdByAccountId: owner.id,
                accountId: collaborator.id,
                accessLevel: 'edit',
            },
        });

        const authContext = {
            env: process.env,
            authority: 'present_user' as const,
            authenticationEvidence: undefined,
        };
        const ownerAuth = {
            authentication: authContext,
            inputAdmission: 'authenticatedAccount' as const,
            actorUserId: owner.id,
            sessionId: session.id,
        };
        // Warmup
        const warmup = await createSessionMessage({
            ...ownerAuth,
            localId: `warmup-${randomUUID()}`,
            messageRole: 'user' as const,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'warmup' } } },
        });
        expect(warmup.ok).toBe(true);

        const { result: ownerMsg, summary: ownerSql } = await captureSqlTelemetry(() =>
            createSessionMessage({
                ...ownerAuth,
                localId: `owner-${randomUUID()}`,
                messageRole: 'user' as const,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
            }),
        );
        expect(ownerMsg.ok).toBe(true);
        if (!ownerMsg.ok) throw new Error('Expected owner message write to succeed');
        expect(ownerMsg.message.authorAccountProfile).toMatchObject({
            id: owner.id,
            name: 'Message Owner',
            username: 'msg-owner',
        });

        expect(ownerSql).toBeDefined();
        if (!ownerSql) throw new Error('Expected SQL telemetry summary');
        const accountReads = (ownerSql.sqlFingerprints ?? [])
            .filter((entry) => entry.verb === 'SELECT' && entry.table === 'Account')
            .reduce((sum, entry) => sum + entry.count, 0);
        console.info('HOT_ROUTE_CREATE_MSG_SQL', JSON.stringify({
            ormCount: ownerSql.ormCount,
            sqlCount: ownerSql.sqlCount,
            txCount: ownerSql.txCount,
            accountReads,
        }));
        // Before this optimization, owner message writes ran 4 SQLite Account SELECTs (2 Prisma
        // relation loads for Session.account, 1 markAccountChanged read, plus 1 redundant
        // readSurvivingSessionMessageAuthorInTx lookup -> ormCount=19, sqlCount=28). Reusing the
        // already-loaded Session.account display profile cuts that standalone Account lookup (-1 ORM / -1 SQL).
        expect(accountReads).toBe(3);
        expect(ownerSql.ormCount).toBeLessThanOrEqual(18);

        // Non-owner collaborator still resolves their own Account display profile.
        const collabMsg = await createSessionMessage({
            authentication: authContext,
            inputAdmission: 'authenticatedAccount' as const,
            actorUserId: collaborator.id,
            sessionId: session.id,
            localId: `collab-${randomUUID()}`,
            messageRole: 'user' as const,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hi from collab' } } },
        });
        expect(collabMsg.ok).toBe(true);
        if (!collabMsg.ok) throw new Error('Expected collaborator message write to succeed');
        expect(collabMsg.message.authorAccountProfile).toMatchObject({
            id: collaborator.id,
            name: 'Session Collaborator',
            username: 'msg-collab',
        });
    });
});
