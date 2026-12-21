import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeSessionLeavesAt } from '@happier-dev/protocol';
import { SESSION_RETENTION_SUMMARY_PATH_V1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { registerSessionLeavingRoutes } from './registerSessionLeavingRoutes';

const DAY_MS = 86_400_000;

interface LeavingPageBody {
    rule: { retentionDays: number; noticeDays: number; floorAt: number };
    count: number;
    newestLeavesAt: number | null;
    batchId: string | null;
    sessions: Array<{ id: string; leavesAt: number; archivedAt?: number | null }>;
    nextCursor: string | null;
}

const SESSION_READ_ACTIONS = new Set(["findMany", "findFirst", "findUnique", "count", "aggregate", "groupBy"]);
function isRawSessionSelect(sql: string): boolean {
    return /\bSELECT\b/i.test(sql) && /\bFROM\s+(?:\\?["`]?main\\?["`]?\.)?\\?["`]?Session\\?["`]?(?:\s|\\n|$)/i.test(sql);
}

describe('GET /v2/sessions/leaving single-scan fast path and single-row aggregate (SQLite integration)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'leaving-single-scan-cost-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    async function measureLeavingRequest<T>(fn: () => Promise<T>): Promise<{
        result: T;
        sessionSelectStatements: number;
        summaryQueries: number;
        summaryRowsPerQuery: number[];
        totalSummaryRows: number;
    }> {
        let sessionSelectStatements = 0;
        const summaryRowsPerQuery: number[] = [];
        const stop = observeSqliteRequests({
            after(request, result) {
                const rawSql = request.rawSql ?? (request.action === 'queryRaw' ? JSON.stringify(request.args) : '');
                const isModelSessionRead = request.model === 'Session' && SESSION_READ_ACTIONS.has(request.action);
                const isRawSessionSummary = request.action === 'queryRaw' && isRawSessionSelect(rawSql);
                if (isModelSessionRead || isRawSessionSummary) {
                    sessionSelectStatements += 1;
                }
                const isLegacyUnboundedSummary = request.model === 'Session'
                    && request.action === 'findMany'
                    && typeof (request.args as { take?: unknown } | undefined)?.take !== 'number';
                if (isLegacyUnboundedSummary || isRawSessionSummary) {
                    summaryRowsPerQuery.push(Array.isArray(result) ? result.length : 0);
                }
            },
        });
        try {
            const result = await fn();
            const totalSummaryRows = summaryRowsPerQuery.reduce((sum, rows) => sum + rows, 0);
            return {
                result,
                sessionSelectStatements,
                summaryQueries: summaryRowsPerQuery.length,
                summaryRowsPerQuery,
                totalSummaryRows,
            };
        } finally {
            stop();
        }
    }

    function stubRetentionEnv(startsAtMs: number): void {
        vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(startsAtMs).toISOString());
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '60');
        vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '30');
        vi.stubEnv('HAPPIER_PLANS__CONFIG', undefined);
    }

    it('uses a single Session SELECT (2 -> 1) on single-page leaving cohorts for both projection=ids and full projection', async () => {
        const nowMs = Date.now();
        const startsAtMs = nowMs - 10 * DAY_MS;
        stubRetentionEnv(startsAtMs);

        const ownerId = `leaving-single-${randomUUID()}`;
        const emptyOwnerId = `leaving-empty-${randomUUID()}`;
        const outsiderId = `leaving-other-${randomUUID()}`;
        await db.account.createMany({ data: [{ id: ownerId }, { id: emptyOwnerId }, { id: outsiderId }] });

        const noticeIdentity = {
            mode: 'remove_cloud_copy' as const,
            startsAt: startsAtMs,
            noticeDays: 30,
            retentionDays: 60,
        };
        await recordDeliveredSessionRetentionNotice(noticeIdentity, ownerId, new Date(nowMs - 40 * DAY_MS));
        await recordDeliveredSessionRetentionNotice(noticeIdentity, emptyOwnerId, new Date(nowMs - 40 * DAY_MS));

        const baseActivityMs = nowMs - 55 * DAY_MS;
        const newestLastActiveMs = nowMs - 45 * DAY_MS;
        const expectedIds = ['sp-01', 'sp-02', 'sp-03', 'sp-04', 'sp-05'];

        for (let index = 0; index < expectedIds.length; index++) {
            const id = expectedIds[index]!;
            const updatedAt = new Date(baseActivityMs + index * 60_000);
            const lastActiveAt = index === 2 ? new Date(newestLastActiveMs) : new Date(baseActivityMs + index * 30_000);
            await db.session.create({
                data: {
                    id,
                    tag: id,
                    seq: 2,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: index % 2 === 0 ? 'hosted' : 'snapshot_complete',
                    updatedAt,
                    lastActiveAt,
                },
            });
        }

        // Non-eligible control sessions that must be excluded by the leaving predicate.
        const staleAt = new Date(baseActivityMs);
        await db.session.createMany({
            data: [
                {
                    id: 'sp-pinned',
                    tag: 'sp-pinned',
                    seq: 2,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: staleAt,
                    lastActiveAt: staleAt,
                },
                {
                    id: 'sp-active',
                    tag: 'sp-active',
                    seq: 2,
                    metadata: '{}',
                    accountId: ownerId,
                    active: true,
                    currentStorageState: 'hosted',
                    updatedAt: staleAt,
                    lastActiveAt: staleAt,
                },
                {
                    id: 'sp-moved',
                    tag: 'sp-moved',
                    seq: 2,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'machine_only',
                    cloudCopyLeftAt: staleAt,
                    updatedAt: staleAt,
                    lastActiveAt: staleAt,
                },
                {
                    id: 'sp-direct-empty',
                    tag: 'direct:v1:empty-control',
                    seq: 0,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: staleAt,
                    lastActiveAt: staleAt,
                },
                {
                    id: 'sp-outsider',
                    tag: 'sp-outsider',
                    seq: 2,
                    metadata: '{}',
                    accountId: outsiderId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: staleAt,
                    lastActiveAt: staleAt,
                },
            ],
        });
        await db.sessionPin.create({ data: { accountId: ownerId, sessionId: 'sp-pinned' } });

        const expectedNewestLeavesAt = computeSessionLeavesAt(newestLastActiveMs, {
            retentionDays: 60,
            noticeDays: 30,
            floorAt: startsAtMs,
        });

        await withAuthenticatedTestApp(registerSessionLeavingRoutes, async (app) => {
            const idsMeasured = await measureLeavingRequest(() =>
                app.inject({
                    method: 'GET',
                    url: '/v2/sessions/leaving?projection=ids&limit=50',
                    headers: { 'x-test-user-id': ownerId },
                }),
            );
            expect(idsMeasured.result.statusCode, idsMeasured.result.body).toBe(200);
            const idsBody = idsMeasured.result.json() as LeavingPageBody;
            expect(idsMeasured.sessionSelectStatements).toBe(1);
            expect(idsMeasured.summaryQueries).toBe(0);
            expect(idsBody.count).toBe(5);
            expect(idsBody.newestLeavesAt).toBe(expectedNewestLeavesAt);
            expect(typeof idsBody.batchId).toBe('string');
            expect(idsBody.batchId!.length).toBeGreaterThan(0);
            expect(idsBody.nextCursor).toBeNull();
            expect(idsBody.sessions.map((row) => row.id)).toEqual(expectedIds);

            const fullMeasured = await measureLeavingRequest(() =>
                app.inject({
                    method: 'GET',
                    url: '/v2/sessions/leaving?limit=50',
                    headers: { 'x-test-user-id': ownerId },
                }),
            );
            expect(fullMeasured.result.statusCode, fullMeasured.result.body).toBe(200);
            const fullBody = fullMeasured.result.json() as LeavingPageBody;
            expect(fullMeasured.sessionSelectStatements).toBe(1);
            expect(fullMeasured.summaryQueries).toBe(0);
            expect(fullBody.count).toBe(5);
            expect(fullBody.newestLeavesAt).toBe(expectedNewestLeavesAt);
            expect(fullBody.batchId).toBe(idsBody.batchId);
            expect(fullBody.nextCursor).toBeNull();
            expect(fullBody.sessions.map((row) => row.id)).toEqual(expectedIds);

            const emptyMeasured = await measureLeavingRequest(() =>
                app.inject({
                    method: 'GET',
                    url: '/v2/sessions/leaving?projection=ids&limit=50',
                    headers: { 'x-test-user-id': emptyOwnerId },
                }),
            );
            expect(emptyMeasured.result.statusCode, emptyMeasured.result.body).toBe(200);
            expect(emptyMeasured.sessionSelectStatements).toBe(1);
            expect(emptyMeasured.summaryQueries).toBe(0);
            expect(emptyMeasured.result.json()).toMatchObject({
                count: 0,
                newestLeavesAt: null,
                batchId: null,
                sessions: [],
                nextCursor: null,
            });
        });
    });

    it('reads strictly 1 aggregate summary row per page across multi-page pagination (125 -> 5) and rotates batchId on any mid-drain cohort change', async () => {
        const nowMs = Date.now();
        const startsAtMs = nowMs - 10 * DAY_MS;
        stubRetentionEnv(startsAtMs);

        const ownerId = `leaving-multi-${randomUUID()}`;
        const outsiderId = `leaving-multi-other-${randomUUID()}`;
        await db.account.createMany({ data: [{ id: ownerId }, { id: outsiderId }] });

        const noticeIdentity = {
            mode: 'remove_cloud_copy' as const,
            startsAt: startsAtMs,
            noticeDays: 30,
            retentionDays: 60,
        };
        await recordDeliveredSessionRetentionNotice(noticeIdentity, ownerId, new Date(nowMs - 40 * DAY_MS));

        const oldestActivityMs = nowMs - 58 * DAY_MS;
        const newestUpdatedMs = nowMs - 42 * DAY_MS;
        const expectedIds = Array.from({ length: 25 }, (_, index) => `mp-${String(index).padStart(2, '0')}`);

        for (let index = 0; index < expectedIds.length; index++) {
            const id = expectedIds[index]!;
            const isNewest = index === expectedIds.length - 1;
            const updatedAt = new Date(isNewest ? newestUpdatedMs : oldestActivityMs + index * 60_000);
            const lastActiveAt = new Date(oldestActivityMs + index * 30_000);
            await db.session.create({
                data: {
                    id,
                    tag: id,
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: index % 3 === 0 ? 'snapshot_complete' : 'hosted',
                    updatedAt,
                    lastActiveAt,
                },
            });
        }

        // Control rows excluded from the leaving cohort.
        const controlAt = new Date(oldestActivityMs);
        await db.session.createMany({
            data: [
                {
                    id: 'mp-ctrl-pinned',
                    tag: 'mp-ctrl-pinned',
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: controlAt,
                    lastActiveAt: controlAt,
                },
                {
                    id: 'mp-ctrl-active',
                    tag: 'mp-ctrl-active',
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: true,
                    currentStorageState: 'hosted',
                    updatedAt: controlAt,
                    lastActiveAt: controlAt,
                },
                {
                    id: 'mp-ctrl-direct-empty',
                    tag: 'direct:v1:multi-empty',
                    seq: 0,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: controlAt,
                    lastActiveAt: controlAt,
                },
                {
                    id: 'mp-ctrl-moved',
                    tag: 'mp-ctrl-moved',
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'machine_only',
                    cloudCopyLeftAt: controlAt,
                    updatedAt: controlAt,
                    lastActiveAt: controlAt,
                },
                {
                    id: 'mp-ctrl-outsider',
                    tag: 'mp-ctrl-outsider',
                    seq: 1,
                    metadata: '{}',
                    accountId: outsiderId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: controlAt,
                    lastActiveAt: controlAt,
                },
            ],
        });
        await db.sessionPin.create({ data: { accountId: ownerId, sessionId: 'mp-ctrl-pinned' } });

        const expectedNewestLeavesAt = computeSessionLeavesAt(newestUpdatedMs, {
            retentionDays: 60,
            noticeDays: 30,
            floorAt: startsAtMs,
        });

        await withAuthenticatedTestApp(registerSessionLeavingRoutes, async (app) => {
            const getPage = async (query: string) => {
                const measured = await measureLeavingRequest(() =>
                    app.inject({
                        method: 'GET',
                        url: `/v2/sessions/leaving?${query}`,
                        headers: { 'x-test-user-id': ownerId },
                    }),
                );
                expect(measured.result.statusCode, measured.result.body).toBe(200);
                return { ...measured, body: measured.result.json() as LeavingPageBody };
            };

            const drainedIds: string[] = [];
            const pageBatchIds: Array<string | null> = [];
            const pageCursors: Array<string | null> = [];
            let totalSummaryQueries = 0;
            let totalSummaryRows = 0;
            let maxSummaryRowsPerPage = 0;
            let cursor: string | null = null;

            for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
                pageCursors.push(cursor);
                const query = cursor
                    ? `projection=ids&limit=5&cursor=${encodeURIComponent(cursor)}`
                    : 'projection=ids&limit=5';
                const page = await getPage(query);
                expect(page.summaryQueries).toBe(1);
                totalSummaryQueries += page.summaryQueries;
                totalSummaryRows += page.totalSummaryRows;
                maxSummaryRowsPerPage = Math.max(maxSummaryRowsPerPage, ...page.summaryRowsPerQuery);

                expect(page.body.count).toBe(25);
                expect(page.body.newestLeavesAt).toBe(expectedNewestLeavesAt);
                expect(page.body.sessions).toHaveLength(5);
                drainedIds.push(...page.body.sessions.map((row) => row.id));
                pageBatchIds.push(page.body.batchId);
                cursor = page.body.nextCursor;
            }

            expect(cursor).toBeNull();
            expect(drainedIds).toEqual(expectedIds);
            expect(totalSummaryQueries).toBe(5);
            expect(maxSummaryRowsPerPage).toBe(1);
            expect(totalSummaryRows).toBe(5);

            const baselineBatchId = pageBatchIds[0];
            expect(typeof baselineBatchId).toBe('string');
            expect(baselineBatchId!.length).toBeGreaterThan(0);
            expect(new Set(pageBatchIds)).toEqual(new Set([baselineBatchId]));

            // Full projection multi-page page 1 also uses the 1-row SQL aggregate and matches batchId.
            const fullPage1 = await getPage('limit=5');
            expect(fullPage1.summaryQueries).toBe(1);
            expect(fullPage1.summaryRowsPerQuery).toEqual([1]);
            expect(fullPage1.body.batchId).toBe(baselineBatchId);

            // Single-page read of the same 25-session cohort runs 1 Session SELECT (0 summary queries)
            // and produces the exact same batchId as every multi-page response.
            const singlePageAll = await getPage('projection=ids&limit=50');
            expect(singlePageAll.sessionSelectStatements).toBe(1);
            expect(singlePageAll.summaryQueries).toBe(0);
            expect(singlePageAll.body.count).toBe(25);
            expect(singlePageAll.body.batchId).toBe(baselineBatchId);

            // Mid-drain mutation checks while reading page 3 (cursor after page 2).
            const page3Query = `projection=ids&limit=5&cursor=${encodeURIComponent(pageCursors[2]!)}`;

            // 1. Bump updatedAt on already-passed page-1 session (mp-00) without changing MAX(updatedAt) or count.
            await db.session.update({
                where: { id: 'mp-00' },
                data: { updatedAt: new Date(oldestActivityMs + 1_000) },
            });
            const afterUpdatedAtBump = await getPage(page3Query);
            expect(afterUpdatedAtBump.summaryRowsPerQuery).toEqual([1]);
            expect(afterUpdatedAtBump.body.count).toBe(25);
            expect(afterUpdatedAtBump.body.newestLeavesAt).toBe(expectedNewestLeavesAt);
            expect(afterUpdatedAtBump.body.batchId).not.toBe(baselineBatchId);

            // 2. Bump lastActiveAt on already-passed page-1 session (mp-00) without changing MAX(lastActiveAt) or count.
            await db.session.update({
                where: { id: 'mp-00' },
                data: {
                    updatedAt: new Date(oldestActivityMs + 1_000),
                    lastActiveAt: new Date(oldestActivityMs + 1_000),
                },
            });
            const afterLastActiveBump = await getPage(page3Query);
            expect(afterLastActiveBump.summaryRowsPerQuery).toEqual([1]);
            expect(afterLastActiveBump.body.count).toBe(25);
            expect(afterLastActiveBump.body.newestLeavesAt).toBe(expectedNewestLeavesAt);
            expect(afterLastActiveBump.body.batchId).not.toBe(afterUpdatedAtBump.body.batchId);

            // 3. Pin an already-passed page-1 session (mp-01).
            await db.sessionPin.create({ data: { accountId: ownerId, sessionId: 'mp-01' } });
            const afterPin = await getPage(page3Query);
            expect(afterPin.summaryRowsPerQuery).toEqual([1]);
            expect(afterPin.body.count).toBe(24);
            expect(afterPin.body.batchId).not.toBe(afterLastActiveBump.body.batchId);

            // 4. Add a new leaving session mid-drain.
            await db.session.create({
                data: {
                    id: 'mp-99',
                    tag: 'mp-99',
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: new Date(oldestActivityMs),
                    lastActiveAt: new Date(oldestActivityMs),
                },
            });
            const afterAdd = await getPage(page3Query);
            expect(afterAdd.summaryRowsPerQuery).toEqual([1]);
            expect(afterAdd.body.count).toBe(25);
            expect(afterAdd.body.batchId).not.toBe(afterPin.body.batchId);

            // 5. Remove a leaving session mid-drain.
            await db.session.delete({ where: { id: 'mp-02' } });
            const afterRemove = await getPage(page3Query);
            expect(afterRemove.summaryRowsPerQuery).toEqual([1]);
            expect(afterRemove.body.count).toBe(24);
            expect(afterRemove.body.batchId).not.toBe(afterAdd.body.batchId);

            // 6. Swap an already-passed session (mp-03) for an equal-length, equal-timestamp replacement (mp-0x).
            const swappedTarget = await db.session.findUniqueOrThrow({
                where: { id: 'mp-03' },
                select: { updatedAt: true, lastActiveAt: true },
            });
            await db.sessionPin.create({ data: { accountId: ownerId, sessionId: 'mp-03' } });
            await db.session.create({
                data: {
                    id: 'mp-0x',
                    tag: 'mp-0x',
                    seq: 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: swappedTarget.updatedAt,
                    lastActiveAt: swappedTarget.lastActiveAt,
                },
            });
            const afterSwap = await getPage(page3Query);
            expect(afterSwap.summaryRowsPerQuery).toEqual([1]);
            expect(afterSwap.body.count).toBe(24);
            expect(afterSwap.body.newestLeavesAt).toBe(expectedNewestLeavesAt);
            expect(afterSwap.body.batchId).not.toBe(afterRemove.body.batchId);
        });
    });

    it('counts pinnedOlderThanCutoff in SQL without transferring old pinned Session rows on retention summary', async () => {
        const nowMs = Date.now();
        stubRetentionEnv(nowMs - 200 * DAY_MS);

        const ownerId = `acct-summary-${randomUUID()}`;
        await db.account.create({ data: { id: ownerId, publicKey: `pk-${ownerId}` } });

        // 15 pinned sessions older than both the 30-day summary window and the 60-day retention cutoff.
        for (let i = 0; i < 15; i += 1) {
            const id = `old-pinned-${i}`;
            const oldAt = new Date(nowMs - (90 + i) * DAY_MS);
            await db.session.create({
                data: {
                    id,
                    tag: id,
                    seq: i + 1,
                    metadata: '{}',
                    accountId: ownerId,
                    active: false,
                    currentStorageState: 'hosted',
                    updatedAt: oldAt,
                    lastActiveAt: oldAt,
                },
            });
            await db.sessionPin.create({ data: { accountId: ownerId, sessionId: id } });
        }

        // 2 recent sessions inside the 30-day window (1 pinned, 1 unpinned).
        const recentAt = new Date(nowMs - 5 * DAY_MS);
        await db.session.create({
            data: {
                id: 'recent-pinned',
                tag: 'recent-pinned',
                seq: 3,
                metadata: '{}',
                accountId: ownerId,
                active: false,
                currentStorageState: 'hosted',
                updatedAt: recentAt,
                lastActiveAt: recentAt,
            },
        });
        await db.sessionPin.create({ data: { accountId: ownerId, sessionId: 'recent-pinned' } });
        await db.session.create({
            data: {
                id: 'recent-plain',
                tag: 'recent-plain',
                seq: 7,
                metadata: '{}',
                accountId: ownerId,
                active: false,
                currentStorageState: 'hosted',
                updatedAt: new Date(nowMs - 4 * DAY_MS),
                lastActiveAt: new Date(nowMs - 4 * DAY_MS),
            },
        });

        await withAuthenticatedTestApp(registerSessionLeavingRoutes, async (app) => {
            const findManyRowCounts: number[] = [];
            const stop = observeSqliteRequests({
                after(request, result) {
                    if (request.model === 'Session' && request.action === 'findMany') {
                        findManyRowCounts.push(Array.isArray(result) ? result.length : 0);
                    }
                },
            });
            try {
                const res = await app.inject({
                    method: 'GET',
                    url: SESSION_RETENTION_SUMMARY_PATH_V1,
                    headers: { 'x-test-user-id': ownerId },
                });
                expect(res.statusCode).toBe(200);
                const body = res.json() as {
                    sessions: number;
                    ticks: Array<{ pinned: boolean }>;
                    pinnedOlderThanCutoff: number;
                };
                expect(body.pinnedOlderThanCutoff).toBe(15);
                expect(body.sessions).toBe(2);
                expect(body.ticks).toHaveLength(2);
                // Old pinned sessions must be counted in SQL, not transferred in Session.findMany (17 -> 2 rows).
                expect(findManyRowCounts).toEqual([2]);
            } finally {
                stop();
            }
        });
    });
});
