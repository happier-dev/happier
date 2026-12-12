import { ACCOUNT_PLAN_GET_ACTION_ID, SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_RETENTION_SUMMARY_PATH_V1, SessionRetentionSummaryV1Schema } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createRouteTestBuilder } from '@/app/api/testkit/routeTestBuilder';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';

import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';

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
});
