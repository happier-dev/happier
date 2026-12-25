import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    projectSessionSharedMetadataV1,
} from '@happier-dev/protocol';
import { ACCOUNT_PLAN_GET_ACTION_ID, SESSION_ORGANIZATION_PIN_SET_ACTION_ID_V1, SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1, SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_RETENTION_SUMMARY_PATH_V1, SessionRetentionSummaryV1Schema } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { makeExternalSessionHistoricalImportBatchIdV1 } from '@happier-dev/protocol/sessions/external/operationActionsV1';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 } from '@happier-dev/protocol/sessions/organization/batch';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { readSessionRetentionNoticeDeadline, recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';
import { runRetentionSweep } from '@/app/retention/runtime/runRetentionSweep';
import { executeExternalSessionHistoricalImportCommand } from '@/app/session/externalSessionHistoricalImportCommand';

import { registerSessionArchiveRoutes } from './registerSessionArchiveRoutes';
import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionOrganizationRoutes } from './registerSessionOrganizationRoutes';

describe('session retention routes', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'session-leaving-', initAuth: true, initEncrypt: true }); });
    afterAll(async () => { await harness.close(); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('serves the same Account retention summary through scoped HTTP and MCP without a connected app', async () => {
        const actionId = SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1;
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.session.create({ data: {
            accountId: owner.id, tag: 'retention-summary', seq: 3, metadata: '{}',
        } });
        const signed = await auth.createToken(owner.id, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const issuePat = async (id: typeof actionId | typeof ACCOUNT_PLAN_GET_ACTION_ID) => (await auth.createApiToken({
            accountId: owner.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, 'Retention summary parity'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [id] } },
        })).token;
        const [scoped, unscoped] = await Promise.all([issuePat(actionId), issuePat(ACCOUNT_PLAN_GET_ACTION_ID)]);
        const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

        await withAuthenticatedTestApp(app => {
            registerSessionLeavingRoutes(app);
            registerExternalActionRoutes(app);
            registerRemoteMcpRoutes(app);
        }, async app => {
            const native = await app.inject({ url: SESSION_RETENTION_SUMMARY_PATH_V1, headers: bearer(signed) });
            expect(native.statusCode).toBe(200);
            const summary = SessionRetentionSummaryV1Schema.parse(native.json());
            expect(summary).toMatchObject({ sessions: 1, ticks: [{ messages: 3 }] });

            const invoke = (token: string) => app.inject({
                method: 'POST', url: `/v1/actions/${actionId}`, headers: bearer(token),
                payload: { v: 1, requestId: crypto.randomUUID(), input: {} },
            });
            const accepted = await invoke(scoped);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json(), accepted.body).toMatchObject({ execution: { ok: true, result: summary } });
            const denied = await invoke(unscoped);
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toMatchObject({ error: 'credential_scope_denied' });

            const tool = await app.inject(remoteMcpTestRequest({
                method: 'POST', url: '/mcp', headers: bearer(scoped),
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
                    params: { name: getActionSpec(actionId).bindings?.mcpToolName, arguments: {} } },
            }));
            expect(tool.statusCode, tool.body).toBe(200);
            const { result } = tool.json();
            expect(result.isError, tool.body).toBeUndefined();
            expect(JSON.parse(result.content[0].text)).toEqual(summary);
        }, { authentication: 'real' });
    });

    it('pages only the owner’s leaving rows and does not mark a pin or a moved row as leaving', async () => {
        const now = Date.now();
        const dayMs = 86_400_000;
        const startsAt = now + dayMs;
        const activity = new Date(now - 62 * dayMs);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(startsAt).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '60');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '30');

        await db.account.createMany({ data: [{ id: 'viewer' }, { id: 'other' }] });
        await recordDeliveredSessionRetentionNotice({
            mode: 'remove_cloud_copy', startsAt, noticeDays: 30, retentionDays: 60,
        }, 'viewer', new Date(now - 30 * dayMs));
        for (const id of ['due-a', 'due-b', 'kept', 'moved', 'shared']) {
            await db.session.create({ data: {
                id, tag: id, seq: 2, metadata: '{}', accountId: id === 'shared' ? 'other' : 'viewer',
                updatedAt: activity, lastActiveAt: activity, cloudCopyLeftAt: id === 'moved' ? activity : null,
                currentStorageState: id === 'moved' ? 'machine_only' : id === 'due-b' ? 'snapshot_complete' : 'hosted',
            } });
        }
        await db.sessionPin.create({ data: { sessionId: 'kept', accountId: 'viewer' } });
        await db.sessionGrant.create({ data: {
            sessionId: 'shared', principalKind: 'account', accountId: 'viewer', accessLevel: 'view', createdByAccountId: 'other',
        } });

        const leaving = createRouteTestBuilder({ method: 'GET', path: '/v2/sessions/leaving', registerRoutes: app => registerSessionLeavingRoutes(app as unknown as Parameters<typeof registerSessionLeavingRoutes>[0]) });
        const first = await leaving.invoke({ userId: 'viewer', query: { limit: 1 } });
        expect(first.response).toMatchObject({
            count: 2, newestLeavesAt: startsAt, sessions: [{ id: 'due-a', leavesAt: startsAt }], nextCursor: expect.any(String),
        });
        const cursor = (first.response as { nextCursor: string }).nextCursor;
        expect((await leaving.invoke({ userId: 'viewer', query: { cursor, limit: 1 } })).response).toMatchObject({
            count: 2, sessions: [{ id: 'due-b', leavesAt: startsAt }], nextCursor: null,
        });

        const summary = createRouteTestBuilder({ method: 'GET', path: '/v2/sessions/retention-summary', registerRoutes: app => registerSessionLeavingRoutes(app as unknown as Parameters<typeof registerSessionLeavingRoutes>[0]) });
        expect((await summary.invoke({ userId: 'viewer' })).response).toMatchObject({
            sessions: 3,
            pinnedOlderThanCutoff: 1,
            ticks: [
                { atMs: activity.getTime(), messages: 2, pinned: false, leaving: true },
                { atMs: activity.getTime(), messages: 2, pinned: false, leaving: true },
                { atMs: activity.getTime(), messages: 2, pinned: true, leaving: false },
            ],
        });

        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'true');
        await withAuthenticatedTestApp(registerSessionLeavingRoutes, async app => {
            const preview = await app.inject({ url: '/v2/sessions/leaving', headers: { 'x-test-user-id': 'viewer' } });
            expect(preview.statusCode).toBe(200);
            expect(preview.json()).toMatchObject({ count: 2, rule: { floorAt: startsAt } });
        });
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');

        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        expect((await leaving.invoke({ userId: 'viewer' })).response).toMatchObject({
            count: 3, sessions: [{ id: 'due-a' }, { id: 'due-b' }, { id: 'moved' }],
        });
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'true');
        await withAuthenticatedTestApp(registerSessionLeavingRoutes, async app => {
            const preview = await app.inject({ url: '/v2/sessions/retention-summary', headers: { 'x-test-user-id': 'viewer' } });
            expect(preview.statusCode).toBe(200);
            expect(preview.json()).toMatchObject({ sessions: 4, pinnedOlderThanCutoff: 1 });
            expect(preview.json().ticks.filter((tick: { leaving: boolean }) => tick.leaving)).toHaveLength(3);
        });

        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'false');
        expect((await leaving.invoke({ userId: 'viewer' })).reply.statusCode).toBe(404);
    });

    it('keeps the known grace deadline as the notice floor when the account lapses to Free', async () => {
        const now = Date.now();
        const day = 86_400_000;
        const expiresAt = new Date(now - 10 * day);
        const activity = new Date(now - 85 * day);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - 60 * day).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '60');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '30');
        vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify({
            v: 1, graceDays: 14, teams: null, supporter: null,
            plans: [{
                id: 'plus', name: 'Plus',
                limits: { sessionRetentionDays: 365, subagentRetentionDays: 30, pinnedSessions: 500,
                    toolOutputRetentionDays: null, artifactStorageBytes: null },
                prices: [{ interval: 'month', amountMinor: 699, currency: 'usd' }],
            }],
        }));
        await db.account.create({ data: { id: 'paid', plan: 'plus', planEndsAt: expiresAt } });
        await recordDeliveredSessionRetentionNotice({
            mode: 'delete_inactive', startsAt: now - 60 * day, noticeDays: 30, retentionDays: 60,
        }, 'paid', new Date(now - 31 * day));
        await db.session.create({ data: {
            id: 'paid-history', tag: 'paid-history', seq: 1, metadata: '{}', accountId: 'paid',
            updatedAt: activity, lastActiveAt: activity,
        } });
        const leaving = createRouteTestBuilder({
            method: 'GET', path: '/v2/sessions/leaving',
            registerRoutes: app => registerSessionLeavingRoutes(app as unknown as Parameters<typeof registerSessionLeavingRoutes>[0]),
        });
        const invoke = () => leaving.invoke({ userId: 'paid' });
        const graceEndsAt = expiresAt.getTime() + 14 * day;
        expect((await invoke()).response).toMatchObject({
            rule: { retentionDays: 60, floorAt: graceEndsAt },
            sessions: [{ id: 'paid-history', leavesAt: graceEndsAt }],
        });

        const lapsedAt = new Date(now - 15 * day);
        await db.account.update({ where: { id: 'paid' }, data: { planEndsAt: lapsedAt } });
        expect((await invoke()).response).toMatchObject({
            rule: { retentionDays: 60, floorAt: lapsedAt.getTime() + 14 * day },
            sessions: [{ id: 'paid-history', leavesAt: lapsedAt.getTime() + 14 * day }],
        });

        await db.account.update({ where: { id: 'paid' }, data: { plan: 'unknown' } });
        expect((await invoke()).reply.statusCode).toBe(404);
    });

    it('reads the Account notice receipt once per leaving page after the first served notice', async () => {
        const now = Date.now();
        const dayMs = 86_400_000;
        const startsAt = now + dayMs;
        const activity = new Date(now - 62 * dayMs);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(startsAt).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '60');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '30');
        const identity = { mode: 'remove_cloud_copy' as const, startsAt, noticeDays: 30, retentionDays: 60 };

        await db.account.createMany({ data: [{ id: 'receipt-served' }, { id: 'receipt-fresh' }] });
        await recordDeliveredSessionRetentionNotice(identity, 'receipt-served', new Date(now - 30 * dayMs));
        for (const accountId of ['receipt-served', 'receipt-fresh']) {
            for (const suffix of ['a', 'b']) {
                await db.session.create({ data: {
                    id: `${accountId}-${suffix}`, tag: `${accountId}-${suffix}`, seq: 2, metadata: '{}', accountId,
                    updatedAt: activity, lastActiveAt: activity, currentStorageState: 'hosted',
                } });
            }
        }

        const receiptRequests: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'SimpleCache' && JSON.stringify(request.args).includes('retention.session-notice')) receiptRequests.push(request.action);
        } });
        try {
            await withAuthenticatedTestApp(registerSessionLeavingRoutes, async app => {
                const read = async (userId: string, query: string) => {
                    const response = await app.inject({ url: `/v2/sessions/leaving?${query}`, headers: { 'x-test-user-id': userId } });
                    expect(response.statusCode).toBe(200);
                    return response.json() as { count: number; sessions: Array<{ id: string }>; nextCursor: string | null };
                };
                const first = await read('receipt-served', 'limit=1');
                const second = await read('receipt-served', `limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
                expect([...first.sessions, ...second.sessions].map(row => row.id)).toEqual(['receipt-served-a', 'receipt-served-b']);
                expect(second.nextCursor).toBeNull();
                // A post-response receipt write starts after the reply finishes; let any such follow-up reach the database.
                await new Promise(resolve => setTimeout(resolve, 100));
                expect(receiptRequests).toEqual(['findUnique', 'findUnique']);

                receiptRequests.length = 0;
                await read('receipt-fresh', 'projection=ids');
                await expect.poll(async () => (await readSessionRetentionNoticeDeadline(identity, 'receipt-fresh', new Date(now + dayMs))).recorded)
                    .toBe(true);
                expect(receiptRequests.filter(action => action !== 'findUnique')).toHaveLength(1);
            });
        } finally { stop(); }
    });

    it('serves a second notice and sweeps the same Session after publishing its native history again', async () => {
        const now = new Date('2026-12-13T12:00:00Z');
        const dayMs = 86_400_000;
        const retentionDays = 60;
        const noticeDays = 1;
        const startsAt = now.getTime() - dayMs;
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(startsAt).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', String(retentionDays));
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', String(noticeDays));
        vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
        try {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const activity = new Date(now.getTime() - (retentionDays + 2) * dayMs);
            const content = { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Keep my native history' } } };
            const session = await db.session.create({ data: {
                accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
                metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata: {} })),
                ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })),
                currentStorageState: 'hosted', seq: 1, updatedAt: activity, lastActiveAt: activity,
                messages: { create: { seq: 1, content } },
            } });
            const sweep = (at: Date) => runRetentionSweep({ policy: readRetentionPolicyFromEnv(process.env), env: process.env, now: at });
            const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
                CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            );
            await withAuthenticatedTestApp(app => {
                registerSessionLeavingRoutes(app);
                registerSessionListingRoutes(app);
            }, async app => {
                const read = async (url: string) => {
                    const signed = await auth.createToken(owner.id, undefined,
                        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                    const response = await app.inject({ url, headers: { ...compatibilityHeaders, authorization: `Bearer ${signed}` } });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const notice = () => read('/v2/sessions/leaving?projection=ids');
                const firstNotice = await notice();
                expect(firstNotice).toMatchObject({ sessions: [{ id: session.id }] });
                const nextDay = now.getTime() + noticeDays * dayMs;
                expect(firstNotice.rule.floorAt).toBe(nextDay);
                const identity = { mode: 'remove_cloud_copy' as const, startsAt, noticeDays, retentionDays };
                const firstSweepAt = new Date(nextDay + 1);
                await expect.poll(async () => (await readSessionRetentionNoticeDeadline(identity, owner.id, firstSweepAt)).deadline).toBe(nextDay);
                vi.setSystemTime(firstSweepAt);
                await sweep(firstSweepAt);
                const detail = () => read(`/v2/sessions/${session.id}`);
                const moved = { id: session.id, currentStorageState: 'machine_only', cloudCopyLeftAt: firstSweepAt.getTime() };
                expect(await detail()).toMatchObject({ session: moved });
                expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);

                const claim = { sessionId: session.id, operationId: crypto.randomUUID(), operationClaimId: crypto.randomUUID() };
                const execute = (command: unknown) => executeExternalSessionHistoricalImportCommand({
                    actorUserId: owner.id, transportMachineId: 'native-history-fixture', command,
                    limits: { maxItems: 100, maxSerializedBytes: 1_000_000 },
                });
                await expect(execute({ v: 1, kind: 'begin', claim, expectedRevision: 0,
                    expectedPriorStableStorage: { state: 'machine_only' },
                })).resolves.toMatchObject({ kind: 'ready' });
                const localId = 'historical-user-turn';
                const appended = await execute({ v: 1, kind: 'batch', claim, expectedRevision: 0,
                    batchId: makeExternalSessionHistoricalImportBatchIdV1([localId]),
                    items: [{ localId, sidechainId: null, messageRole: 'user', content, sourceCreatedAtMs: activity.getTime() }],
                });
                if (appended.kind !== 'batch_accepted') throw new Error(JSON.stringify(appended));
                expect(await detail()).toMatchObject({ session: { ...moved, currentStorageState: 'server_partial' } });
                await expect(execute({ v: 1, kind: 'finalize', claim, expectedRevision: 0,
                    expectedAcceptedThroughServerSeq: appended.acceptedThroughServerSeq,
                })).resolves.toMatchObject({ kind: 'finalized' });
                const restored = await detail();
                expect(restored).toMatchObject({ session: { id: session.id, currentStorageState: 'snapshot_complete' } });
                expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { content: true } }))
                    .toEqual([{ content }]);

                const secondSweepAt = new Date(firstSweepAt.getTime() + (retentionDays + 2) * dayMs);
                vi.setSystemTime(secondSweepAt);
                expect(await notice()).toMatchObject({ sessions: [{ id: session.id }] });
                expect(restored.session).not.toHaveProperty('cloudCopyLeftAt');
                await sweep(secondSweepAt);
                expect(await detail()).toMatchObject({ session: { ...moved, cloudCopyLeftAt: secondSweepAt.getTime() } });
                expect(await db.sessionMessage.count({ where: { sessionId: session.id } })).toBe(0);
            }, { authentication: 'real' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses Keep with a Read-only key and allows status reads only for its named Session', async () => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const archivedAt = new Date();
        const [inScope, outOfScope] = await Promise.all([0, 1].map(() => db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
            active: false, currentStorageState: 'hosted', archivedAt,
        } })));
        const { token } = await auth.createApiToken({
            accountId: owner.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, 'Read-only for one Session'),
            grant: {
                ...API_TOKEN_FULL_GRANT_V1,
                approve: false,
                approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID },
                targets: { sessions: [inScope.id], machines: [] },
            },
        });
        const headers = {
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            authorization: `Bearer ${token}`,
        };

        await withAuthenticatedTestApp(app => {
            registerSessionLeavingRoutes(app);
            registerSessionListingRoutes(app);
            registerExternalActionRoutes(app);
        }, async app => {
            const keep = await app.inject({
                method: 'POST', url: `/v1/actions/${SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1}`, headers,
                payload: { v: 1, requestId: crypto.randomUUID(), input: { sessionId: inScope.id } },
            });
            expect(keep.statusCode, keep.body).toBe(403);
            expect(keep.json()).toMatchObject({ error: 'credential_scope_denied' });
            await expect(db.session.findUniqueOrThrow({
                where: { id: inScope.id }, select: { archivedAt: true },
            })).resolves.toEqual({ archivedAt });

            const readStatus = (sessionId: string) => app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}?projection=status`, headers,
            });
            const allowed = await readStatus(inScope.id);
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json()).toMatchObject({ session: { id: inScope.id, archivedAt: archivedAt.getTime() } });

            const denied = await readStatus(outOfScope.id);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ error: 'credential_scope_denied' });
        }, { authentication: 'real' });
    });

    it('keeps an archived leaving Session atomically and leaves a quota-refused Session archived and due', async () => {
        const now = new Date();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', now.toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '1');
        vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
        vi.stubEnv('HAPPIER_SESSION_PINS__MAX', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');

        const [owner, outsider] = await Promise.all([0, 1].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        const [first, second] = await Promise.all([0, 1].map(() => db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
            active: false, currentStorageState: 'hosted',
        } })));
        const sign = (accountId: string) => auth.createToken(accountId, undefined,
            { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const [sessionToken, foreignToken, pinOnly, keepOnly] = await Promise.all([
            sign(owner.id), sign(outsider.id), auth.createApiToken({
                accountId: owner.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(owner.id, 'Pin only, no archive authority'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [SESSION_ORGANIZATION_PIN_SET_ACTION_ID_V1] },
                    targets: { sessions: [first.id], machines: [] } },
            }),
            auth.createApiToken({
                accountId: owner.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(owner.id, 'Keep one owned Session'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1] },
                    targets: { sessions: [first.id], machines: [] } },
            }),
        ]);
        const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
            CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        );
        const bearer = (token = sessionToken) => ({ ...compatibilityHeaders, authorization: `Bearer ${token}` });

        await withAuthenticatedTestApp(app => {
            registerSessionArchiveRoutes(app);
            registerSessionLeavingRoutes(app);
            registerSessionListingRoutes(app);
            registerSessionOrganizationRoutes(app);
            registerExternalActionRoutes(app);
            registerRemoteMcpRoutes(app);
        }, async app => {
            const read = async (url: string) => {
                const response = await app.inject({ url, headers: bearer() });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const archive = async (id: string) => {
                const response = await app.inject({ method: 'POST', url: `/v2/sessions/${id}/archive`, headers: bearer(), payload: {} });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().archivedAt;
            };
            const keep = (id: string, token?: string) => app.inject({
                method: 'POST', url: `/v2/sessions/${id}/retention/keep`, headers: bearer(token),
            });
            const leaving = () => read('/v2/sessions/leaving');
            const detail = (id: string) => read(`/v2/sessions/${id}`);
            const pins = async () => (await read('/v2/session-organization')).snapshot.pins;

            const firstArchivedAt = await archive(first.id);
            expect((await leaving()).sessions).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: first.id, archivedAt: firstArchivedAt }),
            ]));
            expect((await read('/v2/sessions/leaving?projection=ids')).sessions).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: first.id, archivedAt: firstArchivedAt }),
            ]));

            const accepted = await keep(first.id);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ pin: { sessionId: first.id, listPinned: true } });
            expect((await detail(first.id)).session.archivedAt ?? null).toBeNull();
            expect(await pins()).toEqual([expect.objectContaining({ sessionId: first.id, listPinned: true })]);
            expect((await leaving()).sessions).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: first.id })]));

            const secondArchivedAt = await archive(second.id);
            const pin = await app.inject({ method: 'POST', url: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, headers: bearer(),
                payload: { sessionIds: [second.id], op: { kind: 'pin', request: { pinned: true } } } });
            expect(pin.statusCode, pin.body).toBe(200);
            expect(pin.json()).toMatchObject({ results: [{ sessionId: second.id, ok: false, error: 'session-not-found' }] });

            const refused = await keep(second.id);
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1, details: { limit: 1 } });
            expect((await detail(second.id)).session.archivedAt).toBe(secondArchivedAt);
            expect((await leaving()).sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: second.id, archivedAt: secondArchivedAt })]));

            const rearchivedAt = await archive(first.id);
            const scoped = await keep(first.id, pinOnly.token);
            expect(scoped.statusCode, scoped.body).toBe(403);
            expect(scoped.json()).toEqual({ error: 'credential_scope_denied' });
            expect((await keep(first.id, foreignToken)).statusCode).toBe(404);
            expect((await detail(first.id)).session.archivedAt).toBe(rearchivedAt);

            for (const operation of ['archive', 'unarchive']) {
                const ordinaryArchiveAction = await app.inject({
                    method: 'POST', url: `/v2/sessions/${first.id}/${operation}`, headers: bearer(keepOnly.token),
                });
                expect(ordinaryArchiveAction.statusCode, ordinaryArchiveAction.body).toBe(403);
                expect(ordinaryArchiveAction.json()).toEqual({ error: 'credential_scope_denied' });
            }
            expect((await keep(second.id, keepOnly.token)).statusCode).toBe(403);
            const invoked = await keep(first.id, keepOnly.token);
            expect(invoked.statusCode, invoked.body).toBe(200);
            expect(invoked.json()).toMatchObject({ pin: { sessionId: first.id, listPinned: true } });
            expect((await detail(first.id)).session.archivedAt ?? null).toBeNull();

            // The SDK sends Keep as an untargeted clear envelope: the Session has no Machine, and Home executes it.
            const keepAction = (token: string, sessionId: string) => app.inject({
                method: 'POST', url: `/v1/actions/${SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1}`, headers: bearer(token),
                payload: { v: 1, requestId: crypto.randomUUID(), input: { sessionId } },
            });
            await archive(first.id);
            const executed = await keepAction(keepOnly.token, first.id);
            expect(executed.statusCode, executed.body).toBe(200);
            expect(executed.json(), executed.body).toMatchObject({
                execution: { ok: true, result: { pin: { sessionId: first.id, listPinned: true } } },
            });
            expect((await detail(first.id)).session.archivedAt ?? null).toBeNull();

            await archive(first.id);
            const tool = await app.inject(remoteMcpTestRequest({
                method: 'POST', url: '/mcp', headers: bearer(keepOnly.token),
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
                    name: getActionSpec(SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1).bindings?.mcpToolName,
                    arguments: { sessionId: first.id },
                } },
            }));
            expect(tool.statusCode, tool.body).toBe(200);
            expect(tool.json().result.isError, tool.body).toBeUndefined();
            expect((await detail(first.id)).session.archivedAt ?? null).toBeNull();

            // A token limited to one Session keeps no other, though its Account owns both.
            const outsideToken = await keepAction(keepOnly.token, second.id);
            expect(outsideToken.statusCode, outsideToken.body).toBe(403);
            expect((await detail(second.id)).session.archivedAt).toBe(secondArchivedAt);

            // Another person's Keep-only token, even one naming this Session, keeps nothing of the owner's.
            const lastArchivedAt = await archive(first.id);
            const foreignKeepOnly = await auth.createApiToken({
                accountId: outsider.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(outsider.id, 'Keep a Session of another person'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, approve: false, actions: { families: [], ids: [SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1] },
                    targets: { sessions: [first.id], machines: [] } },
            });
            const foreign = await keepAction(foreignKeepOnly.token, first.id);
            expect([403, 404].includes(foreign.statusCode) || foreign.json().execution?.ok === false, foreign.body).toBe(true);
            expect((await detail(first.id)).session.archivedAt).toBe(lastArchivedAt);
        }, { authentication: 'real' });
    });
});
