import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computeSessionLeavesAt } from '@happier-dev/protocol';
import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';

import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { recordDeliveredSessionRetentionNotice } from '@/app/retention/sessionRetentionNoticeDelivery';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

const DAY_MS = 86_400_000;

const BASE_QUERY: SessionListQueryV1 = {
    v: 1,
    storage: 'active',
    includeInactive: true,
    scope: 'my_work',
    attention: 'any',
    audiences: { include: [], exclude: [] },
    tagIds: { include: [], exclude: [] },
    includeAttention: true,
    limit: 50,
};

type ListedSessionRow = Readonly<{
    id: string;
    cloudCopyLeavesAt?: number;
}>;

type RetentionQueryObservation = {
    entitlementSql: number;
    noticeCacheReads: number;
    secondarySessionReads: number;
    secondarySessionQueriedIds: string[][];
};

function extractRetentionSessionQueriedIds(args: unknown): string[] | null {
    if (!args || typeof args !== 'object') return null;
    const { where, select } = args as {
        where?: Record<string, unknown>;
        select?: Record<string, unknown>;
    };
    if (!where || !select || typeof where !== 'object' || typeof select !== 'object') return null;
    if (!('sessionPins' in where)) return null;
    const selectKeys = Object.keys(select).sort();
    if (selectKeys.length !== 3 || selectKeys[0] !== 'id' || selectKeys[1] !== 'lastActiveAt' || selectKeys[2] !== 'updatedAt') {
        return null;
    }
    const idFilter = where.id as { in?: unknown } | undefined;
    return Array.isArray(idFilter?.in)
        ? idFilter.in.filter((value): value is string => typeof value === 'string')
        : [];
}

function observeRetentionQueries(): { counts: RetentionQueryObservation; stop: () => void } {
    const counts: RetentionQueryObservation = {
        entitlementSql: 0,
        noticeCacheReads: 0,
        secondarySessionReads: 0,
        secondarySessionQueriedIds: [],
    };
    const stop = observeSqliteRequests({
        before: request => {
            if (
                request.action === 'queryRaw'
                && typeof request.rawSql === 'string'
                && request.rawSql.includes('effectivePlanId')
            ) {
                counts.entitlementSql += 1;
                return;
            }
            if (request.model === 'SimpleCache' && request.action === 'findUnique') {
                const key = (request.args as { where?: { key?: unknown } } | undefined)?.where?.key;
                if (typeof key === 'string' && key.startsWith('retention.session-notice.v1:')) {
                    counts.noticeCacheReads += 1;
                }
                return;
            }
            if (request.model === 'Session' && request.action === 'findMany') {
                const queriedIds = extractRetentionSessionQueriedIds(request.args);
                if (queriedIds !== null) {
                    counts.secondarySessionReads += 1;
                    counts.secondarySessionQueriedIds.push(queriedIds);
                }
            }
        },
    });
    return { counts, stop };
}

function buildCompatibilityHeaders(userId: string): Record<string, string> {
    return {
        'x-test-user-id': userId,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(
            CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        ),
    };
}

function stubRemoveCloudCopyRetentionEnv(startsAtMs: number): void {
    vi.stubEnv('HAPPIER_SERVER_RETENTION__ENABLED', 'true');
    vi.stubEnv('HAPPIER_SERVER_RETENTION__DRY_RUN', 'false');
    vi.stubEnv('HAPPIER_SERVER_RETENTION__STARTS_AT', new Date(startsAtMs).toISOString());
    vi.stubEnv('HAPPIER_SERVER_RETENTION__NOTICE_DAYS', '7');
    vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__MODE', 'remove_cloud_copy');
    vi.stubEnv('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS', '30');
}

describe('Session listing retention notice deduplication and pre-filtering (SQLite, routes)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-list-retention-dedup-',
            initAuth: false,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('runs zero retention DB queries on active-only and structurally ineligible listings', async () => {
        const now = Date.now();
        stubRemoveCloudCopyRetentionEnv(now - DAY_MS);

        const [viewer, other] = await Promise.all([
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
        ]);

        const staleAt = new Date(now - 60 * DAY_MS);
        const recentAt = new Date(now - 1_000);
        const createSession = (accountId: string, extra: Record<string, unknown> = {}) => db.session.create({
            data: {
                accountId,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadataLayoutVersion: 1,
                metadata: '{"v":1}',
                ownerMetadata: '{"t":"plain","v":{"v":1}}',
                currentStorageState: 'hosted',
                ...extra,
            },
        });

        // Every seeded row is structurally ineligible for remove_cloud_copy retention:
        // active, owner-pinned, non-owned shared, already cloudCopyLeftAt, or machine_only.
        const activeRecent = await createSession(viewer.id, {
            active: true,
            updatedAt: recentAt,
            lastActiveAt: recentAt,
            meaningfulActivityAt: recentAt,
        });
        const activeStale = await createSession(viewer.id, {
            active: true,
            updatedAt: staleAt,
            lastActiveAt: staleAt,
            meaningfulActivityAt: staleAt,
        });
        const pinnedStale = await createSession(viewer.id, {
            active: false,
            updatedAt: staleAt,
            lastActiveAt: staleAt,
            meaningfulActivityAt: staleAt,
        });
        await db.sessionPin.create({ data: { accountId: viewer.id, sessionId: pinnedStale.id } });

        const sharedStale = await createSession(other.id, {
            active: false,
            updatedAt: staleAt,
            lastActiveAt: staleAt,
            meaningfulActivityAt: staleAt,
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: sharedStale.id,
                accountId: viewer.id,
                createdByAccountId: other.id,
                accessLevel: 'view',
            },
        });

        await createSession(viewer.id, {
            active: false,
            cloudCopyLeftAt: new Date(now - 5 * DAY_MS),
            updatedAt: staleAt,
            lastActiveAt: staleAt,
            meaningfulActivityAt: staleAt,
        });
        await createSession(viewer.id, {
            active: false,
            currentStorageState: 'machine_only',
            updatedAt: staleAt,
            lastActiveAt: staleAt,
            meaningfulActivityAt: staleAt,
        });

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const headers = buildCompatibilityHeaders(viewer.id);

            // 1. Active-only filtered listing (`includeInactive: false`)
            const activeQueryObs = observeRetentionQueries();
            const activeQuery = await app.inject({
                method: 'POST',
                url: '/v2/sessions/query',
                headers,
                payload: { ...BASE_QUERY, includeInactive: false, includeAttention: false },
            }).finally(activeQueryObs.stop);
            expect(activeQuery.statusCode, activeQuery.body).toBe(200);
            const activeQueryRows = activeQuery.json().sessions as ListedSessionRow[];
            expect(activeQueryRows.map(row => row.id)).toEqual(expect.arrayContaining([activeRecent.id, activeStale.id]));
            for (const row of activeQueryRows) {
                expect(row.cloudCopyLeavesAt).toBeUndefined();
            }
            expect(activeQueryObs.counts.entitlementSql).toBe(0);
            expect(activeQueryObs.counts.noticeCacheReads).toBe(0);
            expect(activeQueryObs.counts.secondarySessionReads).toBe(0);

            // 2. Ordinary listing over exclusively active/pinned/shared/already-left/machine-only sessions
            const ordinaryObs = observeRetentionQueries();
            const ordinary = await app.inject({
                method: 'GET',
                url: '/v2/sessions?limit=50',
                headers,
            }).finally(ordinaryObs.stop);
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            const ordinaryRows = ordinary.json().sessions as ListedSessionRow[];
            expect(ordinaryRows.length).toBe(6);
            for (const row of ordinaryRows) {
                expect(row.cloudCopyLeavesAt).toBeUndefined();
            }
            expect(ordinaryObs.counts.entitlementSql).toBe(0);
            expect(ordinaryObs.counts.noticeCacheReads).toBe(0);
            expect(ordinaryObs.counts.secondarySessionReads).toBe(0);

            // 3. Combined active-only query + ordinaryPage over the same structurally ineligible corpus
            const combinedObs = observeRetentionQueries();
            const combined = await app.inject({
                method: 'POST',
                url: '/v2/sessions/query',
                headers,
                payload: {
                    ...BASE_QUERY,
                    includeInactive: false,
                    includeAttention: false,
                    ordinaryPage: { limit: 50, includeAttention: true, includeActive: true },
                },
            }).finally(combinedObs.stop);
            expect(combined.statusCode, combined.body).toBe(200);
            expect(combinedObs.counts.entitlementSql).toBe(0);
            expect(combinedObs.counts.noticeCacheReads).toBe(0);
            expect(combinedObs.counts.secondarySessionReads).toBe(0);

            // 4. Dedicated active route
            const activeRouteObs = observeRetentionQueries();
            const activeRoute = await app.inject({
                method: 'GET',
                url: '/v2/sessions/active?limit=50',
                headers,
            }).finally(activeRouteObs.stop);
            expect(activeRoute.statusCode, activeRoute.body).toBe(200);
            expect((activeRoute.json().sessions as ListedSessionRow[]).map(row => row.id)).toContain(activeRecent.id);
            expect(activeRouteObs.counts.entitlementSql).toBe(0);
            expect(activeRouteObs.counts.noticeCacheReads).toBe(0);
            expect(activeRouteObs.counts.secondarySessionReads).toBe(0);
        });
    });

    it('deduplicates readAccountLeavingNoticeInTx across filtered + ordinaryPage and skips secondary Session scans on 20 recent inactive sessions', async () => {
        const now = Date.now();
        stubRemoveCloudCopyRetentionEnv(now - DAY_MS);

        const viewer = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });

        // 20 recent inactive hosted sessions (1-2 days old, well above the 23-day cutoff).
        for (let index = 0; index < 20; index++) {
            const recent = new Date(now - (1 + index * 0.05) * DAY_MS);
            await db.session.create({
                data: {
                    accountId: viewer.id,
                    tag: `recent-inactive-${index}-${randomUUID()}`,
                    encryptionMode: 'plain',
                    metadataLayoutVersion: 1,
                    metadata: '{"v":1}',
                    ownerMetadata: '{"t":"plain","v":{"v":1}}',
                    currentStorageState: 'hosted',
                    active: false,
                    updatedAt: recent,
                    lastActiveAt: recent,
                    meaningfulActivityAt: recent,
                },
            });
        }

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const headers = buildCompatibilityHeaders(viewer.id);
            const obs = observeRetentionQueries();
            const response = await app.inject({
                method: 'POST',
                url: '/v2/sessions/query',
                headers,
                payload: {
                    ...BASE_QUERY,
                    ordinaryPage: { limit: 50, includeAttention: true },
                },
            }).finally(obs.stop);

            expect(response.statusCode, response.body).toBe(200);
            const parsed = SessionListQueryResponseV1Schema.parse(response.json());
            expect(parsed.sessions).toHaveLength(20);
            expect(parsed.ordinary?.sessionIds).toHaveLength(20);
            for (const row of parsed.sessions) {
                expect(row.cloudCopyLeavesAt).toBeUndefined();
            }

            // Same-transaction deduplication: at most 1 entitlement SQL + 1 SimpleCache read,
            // and 0 secondary Session retention scans because all 20 hosted rows are newer than cutoff.
            expect(obs.counts.entitlementSql).toBeLessThanOrEqual(1);
            expect(obs.counts.noticeCacheReads).toBeLessThanOrEqual(1);
            expect(obs.counts.secondarySessionReads).toBe(0);
        });
    });

    it('preserves byte-identical cloudCopyLeavesAt parity across filtered and ordinaryPage with single-tx notice dedup', async () => {
        const now = Date.now();
        const startsAt = now - DAY_MS;
        const firstServedAt = now - 2 * DAY_MS;
        stubRemoveCloudCopyRetentionEnv(startsAt);

        const [viewer, other] = await Promise.all([
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
        ]);

        // Pre-record the Account's retention notice window so floorAt is deterministic across requests.
        await recordDeliveredSessionRetentionNotice(
            { mode: 'remove_cloud_copy', startsAt, noticeDays: 7, retentionDays: 30 },
            viewer.id,
            new Date(firstServedAt),
        );
        const expectedFloorAt = firstServedAt + 7 * DAY_MS;
        const rule = { retentionDays: 30, noticeDays: 7, floorAt: expectedFloorAt };

        const createSession = (accountId: string, extra: Record<string, unknown> = {}) => db.session.create({
            data: {
                accountId,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadataLayoutVersion: 1,
                metadata: '{"v":1}',
                ownerMetadata: '{"t":"plain","v":{"v":1}}',
                currentStorageState: 'hosted',
                active: false,
                ...extra,
            },
        });

        // 1. Stale unpinned hosted session (24 days old -> activity + 30d = now + 6d > floorAt = now + 5d)
        const staleHostedAt = now - 24 * DAY_MS;
        const staleHosted = await createSession(viewer.id, {
            updatedAt: new Date(staleHostedAt),
            lastActiveAt: new Date(staleHostedAt),
            meaningfulActivityAt: new Date(staleHostedAt),
        });

        // 2. Stale owner-pinned hosted session (must be excluded in memory and omit cloudCopyLeavesAt)
        const staleAt = now - 60 * DAY_MS;
        const stalePinned = await createSession(viewer.id, {
            updatedAt: new Date(staleAt),
            lastActiveAt: new Date(staleAt),
            meaningfulActivityAt: new Date(staleAt),
        });
        await db.sessionPin.create({ data: { accountId: viewer.id, sessionId: stalePinned.id } });

        // 3. Stale hosted session pinned by ANOTHER Account (not in viewer's pinned_by_me; DB sessionPins:{none:{}} still excludes it)
        const stalePinnedByOther = await createSession(viewer.id, {
            updatedAt: new Date(staleAt),
            lastActiveAt: new Date(staleAt),
            meaningfulActivityAt: new Date(staleAt),
        });
        await db.sessionPin.create({ data: { accountId: other.id, sessionId: stalePinnedByOther.id } });

        // 4. Stale snapshot_complete session whose projected recency (materializedThroughSourceAt) is RECENT,
        //    while DB updatedAt/lastActiveAt are STALE -> must STILL receive exact cloudCopyLeavesAt!
        const staleSnapshot = await createSession(viewer.id, {
            currentStorageState: 'snapshot_complete',
            materializationPublicationId: 'pub-snapshot-parity-1',
            materializedThroughSourceAt: BigInt(now - DAY_MS),
            publishedThroughServerSeq: 2,
            seq: 2,
            updatedAt: new Date(staleAt),
            lastActiveAt: new Date(staleAt),
        });

        // 5. Stale shared (non-owned) session (must be excluded in memory and omit cloudCopyLeavesAt)
        const staleShared = await createSession(other.id, {
            updatedAt: new Date(staleAt),
            lastActiveAt: new Date(staleAt),
            meaningfulActivityAt: new Date(staleAt),
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: staleShared.id,
                accountId: viewer.id,
                createdByAccountId: other.id,
                accessLevel: 'view',
            },
        });

        // 6. Recent hosted session (must be excluded by cutoff pre-filter and omit cloudCopyLeavesAt)
        const recentAt = now - DAY_MS;
        const recentHosted = await createSession(viewer.id, {
            updatedAt: new Date(recentAt),
            lastActiveAt: new Date(recentAt),
            meaningfulActivityAt: new Date(recentAt),
        });

        const expectedHostedLeavesAt = computeSessionLeavesAt(staleHostedAt, rule);
        const expectedSnapshotLeavesAt = computeSessionLeavesAt(staleAt, rule);
        expect(expectedHostedLeavesAt).toBeGreaterThan(expectedFloorAt);
        expect(expectedSnapshotLeavesAt).toBe(expectedFloorAt);

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const headers = buildCompatibilityHeaders(viewer.id);

            // Standalone GET /v2/sessions baseline
            const standaloneOrdinary = await app.inject({
                method: 'GET',
                url: '/v2/sessions?includeAttention=true&limit=50',
                headers,
            });
            expect(standaloneOrdinary.statusCode, standaloneOrdinary.body).toBe(200);
            const standaloneOrdinaryRows = standaloneOrdinary.json().sessions as ListedSessionRow[];

            // Combined POST /v2/sessions/query with ordinaryPage inside one snapshot transaction
            const obs = observeRetentionQueries();
            const combined = await app.inject({
                method: 'POST',
                url: '/v2/sessions/query',
                headers,
                payload: {
                    ...BASE_QUERY,
                    ordinaryPage: { limit: 50, includeAttention: true },
                },
            }).finally(obs.stop);
            expect(combined.statusCode, combined.body).toBe(200);

            const parsed = SessionListQueryResponseV1Schema.parse(combined.json());
            expect(parsed.ordinary).toBeDefined();

            const filteredRows = parsed.sessions as ListedSessionRow[];
            const combinedById = new Map<string, ListedSessionRow>([
                ...filteredRows.map(row => [row.id, row] as const),
                ...(parsed.ordinary!.sessions as ListedSessionRow[]).map(row => [row.id, row] as const),
            ]);
            const ordinaryFromCombined = parsed.ordinary!.sessionIds.map(id => combinedById.get(id)!);

            const assertDeadlines = (rows: readonly ListedSessionRow[]) => {
                const byId = new Map(rows.map(row => [row.id, row]));
                expect(byId.get(staleHosted.id)?.cloudCopyLeavesAt).toBe(expectedHostedLeavesAt);
                expect(byId.get(staleSnapshot.id)?.cloudCopyLeavesAt).toBe(expectedSnapshotLeavesAt);
                expect(byId.get(stalePinned.id)?.cloudCopyLeavesAt).toBeUndefined();
                expect(byId.get(stalePinnedByOther.id)?.cloudCopyLeavesAt).toBeUndefined();
                expect(byId.get(staleShared.id)?.cloudCopyLeavesAt).toBeUndefined();
                expect(byId.get(recentHosted.id)?.cloudCopyLeavesAt).toBeUndefined();
            };

            assertDeadlines(filteredRows);
            assertDeadlines(ordinaryFromCombined);
            assertDeadlines(standaloneOrdinaryRows);

            // Byte-identical cloudCopyLeavesAt map between combined ordinaryPage and standalone GET /v2/sessions.
            expect(ordinaryFromCombined.map(row => [row.id, row.cloudCopyLeavesAt ?? null])).toEqual(
                standaloneOrdinaryRows.map(row => [row.id, row.cloudCopyLeavesAt ?? null]),
            );

            // Single-transaction deduplication: readAccountLeavingNoticeInTx runs at most once.
            expect(obs.counts.entitlementSql).toBe(1);
            expect(obs.counts.noticeCacheReads).toBe(1);

            // Secondary Session queries only target genuine pre-filtered candidates (never owner-pinned, shared, or recent hosted).
            expect(obs.counts.secondarySessionQueriedIds.length).toBeGreaterThan(0);
            for (const queriedIds of obs.counts.secondarySessionQueriedIds) {
                expect(queriedIds).toContain(staleHosted.id);
                expect(queriedIds).toContain(staleSnapshot.id);
                expect(queriedIds).toContain(stalePinnedByOther.id);
                expect(queriedIds).not.toContain(stalePinned.id);
                expect(queriedIds).not.toContain(staleShared.id);
                expect(queriedIds).not.toContain(recentHosted.id);
            }
        });
    });
});
