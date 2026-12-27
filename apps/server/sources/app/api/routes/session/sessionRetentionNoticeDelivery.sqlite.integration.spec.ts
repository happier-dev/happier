import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPlainSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { encodeSessionStoredContent } from '@/storage/sessionMachineStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';
import { registerSessionListingRoutes } from './registerSessionListingRoutes';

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

    it.each([
        ['an empty answer that shows no notice', 'delete_inactive', -1, false],
        ['an empty answer after the removal of copies has begun', 'remove_cloud_copy', -1, false],
        ['an empty answer while the coming removal of copies is announced', 'remove_cloud_copy', 1, true],
    ] as const)('treats %s correctly before the first due Session', async (_name, mode, startsInDays, starts) => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now + startsInDays * dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', mode);
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = `notice-empty-${mode}-${startsInDays}`;
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        const receipt = () => db.simpleCache.findUnique({ where: { key: 'retention.session-notice.v1:' + accountId } });
        const leaving = async (query = '') => {
            const response = await app.inject({ method: 'GET', url: '/v2/sessions/leaving' + query, headers: { 'x-test-user-id': accountId } });
            expect(response.statusCode).toBe(200);
            await new Promise(resolve => setTimeout(resolve, 100));
            return response.json();
        };
        try {
            expect((await leaving('?projection=ids')).count).toBe(0);
            expect((await leaving()).count).toBe(0);
            expect(await receipt() !== null).toBe(starts);
            await db.session.create({ data: { id: accountId, accountId, tag: accountId, metadata: '{}', encryptionMode: 'plain',
                currentStorageState: 'hosted', updatedAt: new Date(now - 60 * dayMs), lastActiveAt: new Date(now - 60 * dayMs) } });
            expect((await leaving('?projection=ids')).count).toBe(1);
            await expect.poll(receipt).not.toBeNull();
        } finally { await app.close(); }
    });

    it('starts no notice time when the answer failed', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = 'notice-failed';
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        await db.session.create({ data: { id: accountId, accountId, tag: accountId, metadata: '{}', encryptionMode: 'plain',
            updatedAt: new Date(now - 60 * dayMs), lastActiveAt: new Date(now - 60 * dayMs) } });
        const app = createAuthenticatedTestApp();
        let fails = true;
        app.addHook('preSerialization', async (_request, _reply, payload) => {
            if (!fails) return payload;
            fails = false;
            throw new Error('serialization failed');
        });
        registerSessionLeavingRoutes(app);
        const receipt = () => db.simpleCache.findUnique({ where: { key: 'retention.session-notice.v1:' + accountId } });
        const leaving = () => app.inject({ method: 'GET', url: '/v2/sessions/leaving?projection=ids', headers: { 'x-test-user-id': accountId } });
        try {
            expect((await leaving()).statusCode).toBe(500);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(await receipt()).toBeNull();
            expect((await leaving()).statusCode).toBe(200);
            await expect.poll(receipt).not.toBeNull();
        } finally { await app.close(); }
    });

    it('answers the full page for a Session with separate owner metadata', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = 'notice-owner-metadata';
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        await db.session.create({ data: { id: accountId, accountId, tag: accountId, metadata: '{"v":1}', encryptionMode: 'plain',
            metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })),
            updatedAt: new Date(now - 60 * dayMs), lastActiveAt: new Date(now - 60 * dayMs) } });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        try {
            const response = await app.inject({ method: 'GET', url: '/v2/sessions/leaving', headers: { 'x-test-user-id': accountId } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ count: 1, sessions: [{ id: accountId, metadataLayoutVersion: 1 }] });
            await expect.poll(() => db.simpleCache.findUnique({ where: { key: 'retention.session-notice.v1:' + accountId } })).not.toBeNull();
        } finally { await app.close(); }
    });

    it('answers the full page with the encrypted content of an earlier layout', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = 'notice-stored-bytes';
        const content = {
            metadata: Buffer.from('sealed metadata').toString('base64'),
            agentState: Buffer.from('sealed agent state').toString('base64'),
        };
        await db.account.create({ data: { id: accountId } });
        await db.session.create({ data: encodeSessionStoredContent({ id: accountId, accountId, tag: accountId, ...content,
            encryptionMode: 'e2ee', updatedAt: new Date(now - 60 * dayMs), lastActiveAt: new Date(now - 60 * dayMs) }) });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        try {
            const response = await app.inject({ method: 'GET', url: '/v2/sessions/leaving', headers: { 'x-test-user-id': accountId } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ count: 1, sessions: [{ id: accountId, metadataLayoutVersion: 0, ...content }] });
        } finally { await app.close(); }
    });

    it('annotates ordinary list rows beyond the signed Leaving page and excludes a pinned row', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = 'notice-list-tail';
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const session = (id: string, daysAgo: number) => ({
            id, accountId, tag: id, metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted',
            updatedAt: new Date(now - daysAgo * dayMs), lastActiveAt: new Date(now - daysAgo * dayMs),
        });
        await db.session.createMany({ data: [
            ...Array.from({ length: 200 }, (_, index) => session('leaving-prefix-' + index, 80)),
            session('leaving-tail', 60), session('pinned-control', 40),
        ] });
        await db.sessionPin.create({ data: { accountId, sessionId: 'pinned-control' } });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        registerSessionListingRoutes(app);
        const get = (url: string) => app.inject({ method: 'GET', url, headers: { 'x-test-user-id': accountId } });
        try {
            const notice = await get('/v2/sessions/leaving?projection=ids&limit=200');
            expect(notice.statusCode).toBe(200);
            const { rule, count, sessions } = notice.json();
            expect(count).toBe(201);
            expect(sessions).toHaveLength(200);
            expect(sessions.some((row: { id: string }) => row.id === 'leaving-tail')).toBe(false);
            await expect.poll(() => db.simpleCache.findUnique({
                where: { key: 'retention.session-notice.v1:' + accountId },
            })).not.toBeNull();

            const listed = await get('/v2/sessions?limit=10');
            expect(listed.statusCode).toBe(200);
            const rows = listed.json().sessions as Array<{ id: string; cloudCopyLeavesAt?: number }>;
            expect(rows.find(row => row.id === 'leaving-tail')).toMatchObject({ cloudCopyLeavesAt: rule.floorAt });
            expect(rows.find(row => row.id === 'pinned-control')).not.toHaveProperty('cloudCopyLeavesAt');
            // A new signed rule is authoritative on the next ordinary refresh.
            vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '3');
            const renewed = await get('/v2/sessions/leaving?projection=ids&limit=200');
            expect(renewed.statusCode).toBe(200);
            const renewedFloor = renewed.json().rule.floorAt;
            expect(renewedFloor).toBeGreaterThan(rule.floorAt);
            await expect.poll(async () => JSON.parse((await db.simpleCache.findUniqueOrThrow({
                where: { key: 'retention.session-notice.v1:' + accountId },
            })).value).policyVersion).toContain(',3,30]');
            const refreshed = await get('/v2/sessions?limit=10');
            expect(refreshed.statusCode).toBe(200);
            expect(refreshed.json().sessions.find((row: { id: string }) => row.id === 'leaving-tail'))
                .toMatchObject({ cloudCopyLeavesAt: renewedFloor });
        } finally { await app.close(); }
    });

    it('agrees across pages and replaces the cohort after swapping indistinguishable tail rows', async () => {
        const dayMs = 86_400_000;
        const now = Date.now();
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(now - dayMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '1');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'delete_inactive');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
        const accountId = 'notice-whole-batch';
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        const at = new Date(now - 60 * dayMs);
        const row = (id: string) => ({
            id, accountId, tag: id, metadata: '{}', encryptionMode: 'plain',
            updatedAt: at, lastActiveAt: at,
        });
        await db.session.createMany({ data: [
            ...Array.from({ length: 200 }, (_, index) => row('head-' + index)),
            row('tail-a'), row('tail-b'), row('tail-d'),
        ] });
        const app = createAuthenticatedTestApp();
        registerSessionLeavingRoutes(app);
        const leaving = async (cursor?: string) => {
            const query = new URLSearchParams({ projection: 'ids', limit: '200', ...(cursor ? { cursor } : {}) });
            const response = await app.inject({ method: 'GET', url: '/v2/sessions/leaving?' + query,
                headers: { 'x-test-user-id': accountId } });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        try {
            const initial = await leaving();
            await expect.poll(() => db.simpleCache.findUnique({
                where: { key: 'retention.session-notice.v1:' + accountId },
            })).not.toBeNull();
            const first = await leaving();
            expect(first).toMatchObject({ count: 203, nextCursor: expect.any(String) });
            expect(first.sessions).toHaveLength(200);
            const tail = await leaving(first.nextCursor);
            expect(tail).toMatchObject({ count: 203, sessions: [{ id: 'tail-a' }, { id: 'tail-b' }, { id: 'tail-d' }] });
            expect(typeof first.batchId).toBe('string');
            expect(first.batchId).toBe(initial.batchId);
            expect(tail.batchId).toBe(first.batchId);

            await db.sessionPin.create({ data: { accountId, sessionId: 'tail-b' } });
            await db.session.create({ data: row('tail-c') });
            const replacement = await leaving();
            expect(replacement).toMatchObject({
                count: first.count, newestLeavesAt: first.newestLeavesAt, sessions: first.sessions,
            });
            expect(replacement.batchId).not.toBe(first.batchId);
        } finally { await app.close(); }
    });
});
