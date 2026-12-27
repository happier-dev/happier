import { afterEach, describe, expect, it } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import { accountDefinition, readAuditExtensions } from './accountActions.js';
import type { AuditSourceError } from './audit.js';
import { finalizeGrowthHistoryImport } from './crawlRepository.js';
import { seoDatabase } from './database.js';
import { SEO_ACTION_IDS } from './seoActionIds.js';
import type { Site } from './sites.js';

const opened: Array<ReturnType<typeof createCaptureSqliteFixture>> = [];
afterEach(async () => {
    while (opened.length) await opened.pop()!.close();
});

function createConcurrencyTracker() {
    let inFlight = 0;
    let maxInFlight = 0;
    const tick = () => new Promise<void>(resolve => setImmediate(resolve));
    return {
        get maxInFlight() {
            return maxInFlight;
        },
        async track<T>(fn: () => Promise<T>): Promise<T> {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await tick();
                return await fn();
            } finally {
                inFlight -= 1;
            }
        },
    };
}

function makeSite(id: string): Site {
    return {
        id,
        name: 'Example',
        baseUrl: 'https://example.com/',
        homeMachineId: 'machine-1',
        sitemapUrls: [],
        crawlIntervalHours: 24,
        maxPages: 100,
        requestDelayMs: 0,
        respectRobots: true,
        checkPolicy: {},
        createdAt: 1000,
        updatedAt: 1000,
    };
}

describe('SEO audit, placement, and growth import performance cost contracts (W15)', () => {
    it('overlaps readSite and readHistoryPlacement in audit while preserving seo_site_not_found error precedence', async () => {
        const tracker = createConcurrencyTracker();
        const site = makeSite('site-overlap');
        const context = {
            signal: new AbortController().signal,
            invokedAtMs: 5000,
            services: {
                storage: {
                    account: {
                        collection: () => ({
                            get: (id: string) => tracker.track(async () => id === site.id ? { rowId: id, revision: 1, value: site } : null),
                        }),
                    },
                },
                growthPlacement: {
                    read: () => tracker.track(async () => ({ placement: { kind: 'cloud' as const } })),
                    listSiteRows: async () => [],
                },
            },
        } as unknown as PluginAccountActionContext;

        const auditAction = accountDefinition.actions[SEO_ACTION_IDS.audit]!;
        const result = await auditAction.run({ siteId: site.id }, context);
        expect(result).toEqual({ crawl: null, findings: [], extensions: [], sourceErrors: [] });
        expect(tracker.maxInFlight).toBe(2);

        const missingSiteContext = {
            signal: new AbortController().signal,
            invokedAtMs: 5000,
            services: {
                storage: {
                    account: {
                        collection: () => ({
                            get: async () => null,
                        }),
                    },
                },
            },
        } as unknown as PluginAccountActionContext;
        await expect(auditAction.run({ siteId: 'missing-site' }, missingSiteContext))
            .rejects.toMatchObject({ code: 'seo_site_not_found' });
    });

    it('fans out targeted SEO audit extensions concurrently while preserving contributor order and sourceErrors', async () => {
        const tracker = createConcurrencyTracker();
        const site = makeSite('site-ext');
        const contributors = ['plugin.a', 'plugin.b', 'plugin.c', 'plugin.d'];
        const sourceErrors: AuditSourceError[] = [];
        const context = {
            signal: new AbortController().signal,
            invokedAtMs: 5000,
            services: {
                targetedContributions: {
                    observeForSelf: async () => ({
                        readCurrent: async () => ({
                            contributions: contributors.map(pluginId => ({
                                contributor: { pluginId },
                                operations: { audit: { pluginId, localId: 'audit' } },
                            })),
                        }),
                        dispose() {},
                    }),
                },
                actions: {
                    executeAdmittedTargetedOperation: (operation: { pluginId: string }) => tracker.track(async () => {
                        if (operation.pluginId === 'plugin.c') {
                            throw new Error('extension_c_failed');
                        }
                        return {
                            findings: [{
                                check: `check-${operation.pluginId}`,
                                severity: 'warning' as const,
                                title: `Title ${operation.pluginId}`,
                                url: 'https://example.com/',
                            }],
                        };
                    }),
                },
            },
        } as unknown as PluginAccountActionContext;

        const { extensions, auditExtensionsAvailable } = await readAuditExtensions(site, 'crawl-1', context, sourceErrors, true);
        expect(auditExtensionsAvailable).toBe(true);
        // All 4 contributors execute concurrently in one parallel wave (1 -> 4).
        expect(tracker.maxInFlight).toBe(4);
        // Deterministic contributor order is preserved for both findings and sourceErrors.
        expect(extensions.map(entry => entry.source)).toEqual(['plugin.a', 'plugin.b', 'plugin.d']);
        expect(sourceErrors).toHaveLength(1);
        expect(sourceErrors[0]!.source).toBe('plugin.c');
    });

    it('aggregates N imported legacy crawls in one batched GROUP BY SQL query instead of N per-crawl scans', async () => {
        const fixture = createCaptureSqliteFixture();
        opened.push(fixture);
        for (const migration of seoDatabase.migrations) await migration.up(fixture.db);
        const db = fixture.db;

        const siteId = 'site-w15-batch';
        const crawlCount = 12;
        for (let c = 0; c < crawlCount; c += 1) {
            const crawlId = `crawl-${String(c).padStart(2, '0')}`;
            const expectedTotal = c === 11 ? 99 : 4; // crawl-11 is incomplete (4 stored vs 99 expected)
            await db.execute(
                `INSERT INTO crawls(id,site_id,trigger,serving_url,state,started_at,pages_total,graph_observed)
                 VALUES (?,?,'manual','https://example.com/','succeeded',?,?,0)`,
                [crawlId, siteId, 1000 + c, expectedTotal],
            );
            for (let p = 0; p < 4; p += 1) {
                const statusCode = p === 0 ? 200 : p === 1 ? 301 : p === 2 ? 404 : 500;
                const fetchError = p === 3 ? 'timeout' : null;
                const robotsMeta = c === 5 && p === 0
                    ? 'noindex\u00a0nofollow'
                    : p === 2
                        ? 'noindex, follow'
                        : 'index, follow';
                await db.execute(
                    `INSERT INTO crawl_pages(crawl_id,url,status_code,fetch_error,robots_meta,in_sitemap,schema_types,json_ld,fetched_at)
                     VALUES (?,?,?,?,?,1,'[]','absent',?)`,
                    [crawlId, `https://example.com/c${c}/p${p}`, statusCode, fetchError, robotsMeta, 2000 + p],
                );
            }
            if (c % 2 === 0) {
                await db.execute(
                    `INSERT INTO crawl_links(crawl_id,source_url,target_url) VALUES (?,?,?)`,
                    [crawlId, `https://example.com/c${c}/p0`, `https://example.com/c${c}/p1`],
                );
            }
        }

        let queryCalls = 0;
        const instrumented: DaemonDatabase = {
            ...db,
            async query(sql, params, options) {
                queryCalls += 1;
                return await db.query(sql, params, options);
            },
        };

        await finalizeGrowthHistoryImport(instrumented, siteId, new AbortController().signal);

        // Before: 1 crawl-list query + 12 per-crawl aggregate queries + 1 exotic-robots query = 14 queries.
        // After: 1 batched GROUP BY query + 1 exotic-robots query (for crawl-05 only) = 2 queries.
        expect(queryCalls).toBeLessThanOrEqual(2);

        const rows = await db.query<{
            id: string;
            pages_2xx: number;
            pages_3xx: number;
            pages_4xx: number;
            pages_5xx: number;
            pages_fetch_error: number;
            pages_noindex: number;
            graph_observed: number;
        }>(`SELECT id, pages_2xx, pages_3xx, pages_4xx, pages_5xx, pages_fetch_error, pages_noindex, graph_observed
            FROM crawls WHERE site_id=? ORDER BY id`, [siteId]);
        expect(rows).toHaveLength(crawlCount);
        for (let c = 0; c < crawlCount; c += 1) {
            const row = rows[c]!;
            if (c === 11) {
                // Incomplete crawl must be skipped untouched.
                expect(row).toEqual({
                    id: 'crawl-11',
                    pages_2xx: 0,
                    pages_3xx: 0,
                    pages_4xx: 0,
                    pages_5xx: 0,
                    pages_fetch_error: 0,
                    pages_noindex: 0,
                    graph_observed: 0,
                });
            } else {
                expect(row).toEqual({
                    id: `crawl-${String(c).padStart(2, '0')}`,
                    pages_2xx: 1,
                    pages_3xx: 1,
                    pages_4xx: 1,
                    pages_5xx: 1,
                    pages_fetch_error: 1,
                    pages_noindex: c === 5 ? 2 : 1,
                    graph_observed: c % 2 === 0 ? 1 : 0,
                });
            }
        }
    });
});
