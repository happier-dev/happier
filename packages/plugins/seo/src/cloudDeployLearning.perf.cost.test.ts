import { describe, expect, it } from 'vitest';
import type { GrowthRow } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';

import { cloudCrawlRows, createCrawlRecord } from './crawlRepository.js';
import { readCloudDeployLearningDocument } from './deployLearning.js';
import { readHostedDeployLearning } from './hostedDeployLearningRead.js';

const DAY_MS = 86_400_000;

function makePage(url: string, title: string, fetchedAt: number) {
    return {
        url,
        statusCode: 200,
        fetchError: null,
        redirectUrl: null,
        title,
        metaDescription: `Description for ${title}`,
        canonicalUrl: url,
        h1: title,
        robotsMeta: 'index,follow',
        inSitemap: true,
        ogTitle: null,
        ogDescription: null,
        ogImage: null,
        schemaTypes: ['WebPage'],
        jsonLd: 'absent' as const,
        canonicalStatus: 200,
        ttfbMs: 30,
        fetchedAt,
    };
}

function buildCrawlGrowthRows(crawlId: string, deploymentId: string, observedAt: number, pageCount: number, titlePrefix: string): GrowthRow[] {
    const pages = Array.from({ length: pageCount }, (_, i) => {
        const padded = String(i).padStart(4, '0');
        return makePage(`https://example.test/p-${padded}`, `${titlePrefix}-${padded}`, observedAt);
    });
    const record = createCrawlRecord(
        crawlId,
        {
            trigger: 'deploy',
            environmentId: null,
            deploymentId,
            receiptRevision: 1,
            deploymentObservedAt: observedAt,
            commitSha: null,
            servingUrl: 'https://example.test/',
            startedAt: observedAt,
            finishedAt: observedAt + 5_000,
        },
        {
            state: 'succeeded',
            failureCode: null,
            discovery: 'sitemap',
            sitemapStatus: 'present',
            truncated: false,
            robots: null,
            llms: null,
            pages,
            links: new Map(),
        },
    );
    return cloudCrawlRows(record);
}

describe('SEO Cloud Deploy Learning cost contracts', () => {
    it('counts each unique crawl once, diffs eligible deploys concurrently, and preserves deploy order', async () => {
        const invokedAtMs = Date.UTC(2026, 11, 19, 12, 0, 0);
        const pageCount = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows + 5;
        const rows: GrowthRow[] = [
            // Baseline before the 28-day window
            ...buildCrawlGrowthRows('crawl-0', 'deploy-0', invokedAtMs - 30 * DAY_MS, pageCount, 'v0'),
            // Three eligible deploys inside [invokedAtMs - 28d, invokedAtMs - 14d]
            ...buildCrawlGrowthRows('crawl-1', 'deploy-1', invokedAtMs - 25 * DAY_MS, pageCount, 'v1'),
            ...buildCrawlGrowthRows('crawl-2', 'deploy-2', invokedAtMs - 20 * DAY_MS, pageCount, 'v2'),
            ...buildCrawlGrowthRows('crawl-3', 'deploy-3', invokedAtMs - 16 * DAY_MS, pageCount, 'v3'),
        ];

        const byKind = new Map<string, GrowthRow[]>();
        for (const row of rows) {
            const list = byKind.get(row.kind) ?? [];
            list.push(row);
            byKind.set(row.kind, list);
        }
        for (const list of byKind.values()) list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

        let countSiteRowsCalls = 0;
        const inFlightPagePrefixes = new Set<string>();
        let maxConcurrentPagePrefixes = 0;

        const history = {
            async listSiteRows(
                _siteId: string,
                rowKind: string,
                page: Readonly<{ take: number; idPrefix?: string; afterId?: string }>,
            ) {
                if (rowKind === 'crawlPage' && page.idPrefix) {
                    inFlightPagePrefixes.add(page.idPrefix);
                    if (inFlightPagePrefixes.size > maxConcurrentPagePrefixes) {
                        maxConcurrentPagePrefixes = inFlightPagePrefixes.size;
                    }
                    await new Promise<void>(resolve => setTimeout(resolve, 10));
                    inFlightPagePrefixes.delete(page.idPrefix);
                }
                const all = byKind.get(rowKind) ?? [];
                const filtered = all.filter(row =>
                    (!page.idPrefix || row.id.startsWith(page.idPrefix))
                    && (!page.afterId || row.id > page.afterId),
                );
                return filtered.slice(0, page.take);
            },
            async countSiteRows(_siteId: string, rowKind: string, idPrefix?: string) {
                countSiteRowsCalls += 1;
                const all = byKind.get(rowKind) ?? [];
                return all.filter(row => !idPrefix || row.id.startsWith(idPrefix)).length;
            },
        };

        const controller = new AbortController();
        const doc = await readCloudDeployLearningDocument({
            siteId: 'site-1',
            invokedAtMs,
            signal: controller.signal,
            history: history as never,
        });

        expect(doc).not.toBeNull();
        expect(doc!.changedPages).toBe(3 * pageCount);
        const pos3 = doc!.markdown.indexOf('## deploy-3');
        const pos2 = doc!.markdown.indexOf('## deploy-2');
        const pos1 = doc!.markdown.indexOf('## deploy-1');
        expect(pos3).toBeGreaterThan(0);
        expect(pos2).toBeGreaterThan(pos3);
        expect(pos1).toBeGreaterThan(pos2);
        // 4 unique crawls (crawl-0..crawl-3): must count each once instead of 2 * 3 deploys * 2 pages = 12.
        expect(countSiteRowsCalls).toBe(4);
        // Overlapping eligible deploys must keep >=3 distinct crawlPage prefixes in flight simultaneously
        // (a serial deploy loop only ever reads 2 prefixes at once: current + previous).
        expect(maxConcurrentPagePrefixes).toBeGreaterThanOrEqual(3);
    });

    it.each([undefined, 'retained-review'])('reads only one list and one detail after 52 quiet runs (review: %s)', async (artifactId) => {
        let listReads = 0;
        let detailReads = 0;
        const finishedAt = Date.UTC(2026, 11, 26);
        const result = await readHostedDeployLearning(
            [{ siteId: 'site-1', set: { automationId: 'weekly-review' } }] as never,
            {
                listRuns: async ({ cursor }: { cursor?: string }) => {
                    listReads++;
                    const index = cursor === undefined ? 0 : Number(cursor);
                    return {
                        runs: [{ id: String(index), finishedAt: new Date(finishedAt - 7 * DAY_MS * index).toISOString(), machineId: null }],
                        ...(index < 51 ? { nextCursor: String(index + 1) } : {}),
                    };
                },
                getRun: async ({ runId }: { runId: string }) => {
                    detailReads++;
                    return { result: { status: 'no_eligible_deploys', ...(runId === '0' && artifactId
                        ? { artifactId, artifactCreatedAt: finishedAt - 52 * 7 * DAY_MS } : {}) } };
                },
                listArtifacts: async () => { throw new Error('No Machine Artifact to compare'); },
            } as never,
            new AbortController().signal,
            new Map(),
        );
        expect({ listReads, detailReads }).toEqual({ listReads: 1, detailReads: 1 });
        expect(result.get('site-1')).toEqual({ status: 'no_eligible_deploys', ...(artifactId ? { artifactId } : {}) });
    });

    it('batches machine-artifact recency header checks into a single artifact.list RPC across sites', async () => {
        const artifactListCalls: string[][] = [];
        const schedules = ['site-1', 'site-2', 'site-3', 'site-4'].map((siteId, idx) => ({
            siteId,
            set: { automationId: `auto-${idx + 1}` },
        }));
        const machineArtifacts = new Map<string, string | undefined>([
            ['site-1', 'machine-art-1'],
            ['site-2', 'machine-art-2'],
            ['site-3', 'machine-art-3'],
            ['site-4', 'machine-art-4'],
        ]);

        const read = async (action: string, input: Record<string, unknown>) => {
            if (action === 'workflow.run.list') {
                const autoId = String(input.automationId);
                return {
                    runs: [{
                        id: `run-${autoId}`,
                        finishedAt: '2026-12-18T12:00:00.000Z',
                        machineId: null,
                    }],
                };
            }
            if (action === 'workflow.run.get') {
                const runId = String(input.runId);
                return {
                    result: {
                        status: 'written',
                        artifactId: `hosted-${runId}`,
                        changedPages: 3,
                        insufficientSample: false,
                    },
                };
            }
            if (action === 'artifact.list') {
                const ids = (input.artifactIds as string[]) ?? [];
                artifactListCalls.push(ids);
                const runTime = Date.parse('2026-12-18T12:00:00.000Z');
                return {
                    items: ids.map(artifactId => ({
                        artifactId,
                        // site-2's machine artifact is newer than the hosted run and must supersede it.
                        createdAt: artifactId === 'machine-art-2' ? runTime + 60_000 : runTime - 60_000,
                    })),
                };
            }
            throw new Error(`Unexpected action ${action}`);
        };

        const controller = new AbortController();
        const result = await readHostedDeployLearning(
            schedules as never,
            {
                listRuns: (input: Record<string, unknown>) => read('workflow.run.list', input),
                getRun: (input: Record<string, unknown>) => read('workflow.run.get', input),
                listArtifacts: (input: Record<string, unknown>) => read('artifact.list', input),
            } as never,
            controller.signal,
            machineArtifacts,
        );

        expect(artifactListCalls).toHaveLength(1);
        expect([...artifactListCalls[0]!].sort()).toEqual([
            'machine-art-1',
            'machine-art-2',
            'machine-art-3',
            'machine-art-4',
        ]);
        expect(result.has('site-1')).toBe(true);
        expect(result.has('site-2')).toBe(false);
        expect(result.has('site-3')).toBe(true);
        expect(result.has('site-4')).toBe(true);
    });
});
