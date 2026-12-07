import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';

describe('Session retention notice delivery', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'retention-notice-delivery-' }); });
    afterAll(async () => { await harness.close(); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('records a first-served Account receipt only after a successful notice response', async () => {
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', undefined);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        await db.account.create({ data: { id: 'notice-reader' } });
        await db.session.create({ data: {
            id: 'notice-session', tag: 'notice-session', accountId: 'notice-reader', metadata: '{}',
            updatedAt: new Date(now - 60 * 86_400_000), lastActiveAt: new Date(now - 60 * 86_400_000),
        } });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        const leaving = () => app.inject({ method: 'GET', url: '/v2/sessions/leaving',
            headers: { 'x-test-user-id': 'notice-reader' } });
        const key = 'retention.session-notice.v1:notice-reader';
        try {
            expect((await leaving()).statusCode).toBe(404);
            expect(await db.simpleCache.findUnique({ where: { key } })).toBeNull();

            vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - 86_400_000).toISOString());
            const firstResponse = await leaving();
            expect(firstResponse.statusCode).toBe(200);
            await expect.poll(() => db.simpleCache.findUnique({ where: { key }, select: { value: true } })).not.toBeNull();
            const first = (await db.simpleCache.findUniqueOrThrow({ where: { key } })).value;
            const { firstServedAt } = JSON.parse(first);
            const deadline = firstServedAt + firstResponse.json().rule.noticeDays * 86_400_000;
            const expected = {
                rule: { floorAt: deadline },
                newestLeavesAt: deadline,
                sessions: [{ id: 'notice-session', leavesAt: deadline }],
            };
            expect(firstResponse.json()).toMatchObject(expected);
            const nextResponse = await leaving();
            expect(nextResponse.statusCode).toBe(200);
            expect(nextResponse.json()).toMatchObject(expected);
            await expect.poll(async () => (await db.simpleCache.findUniqueOrThrow({ where: { key } })).value).toBe(first);
        } finally { await app.close(); }
    });
});
