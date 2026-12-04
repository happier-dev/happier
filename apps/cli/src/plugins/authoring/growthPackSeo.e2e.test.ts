import type { LookupAddress, LookupAllOptions } from 'node:dns';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getActiveResourcesInfo } from 'node:process';
import { afterEach, expect, it, vi } from 'vitest';

import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue, TargetedContributionSnapshot } from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';

import { runDatabaseRetention } from '@/plugins/runtime/context/databaseRetention';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { plugin as seo } from '../../../../../packages/plugins/seo/src/manifest';
import { SEO_ACTION_IDS as ids } from '../../../../../packages/plugins/seo/src/seoActionIds';
import { seoDatabase } from '../../../../../packages/plugins/seo/src/database';
import { plugin as dataForSeo } from '../../../../../packages/plugins/seo-dataforseo/src/manifest';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';

const disposals: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    while (disposals.length) await disposals.pop()!();
    vi.restoreAllMocks();
});

it('crawls a streaming site twice, reads an enriched audit across SQLite cursors and shows host-pruned detail', async () => {
    const resolver: { lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]> } = dns;
    vi.spyOn(resolver, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const intervals = vi.spyOn(globalThis, 'setInterval');
    let regressed = false;
    const requests: Array<{ url: string; authorization?: string }> = [];
    // Long metadata makes the SQLite byte ceiling bind well before the row ceiling.
    const extra = Array.from({ length: 28 }, (_, index) => `/guide-${String(index).padStart(2, '0')}`);
    const sitemap = ['/', '/blocked', ...extra];
    const web = createServer((request, response) => {
        const url = request.url!;
        requests.push({ url, authorization: request.headers.authorization });
        if (url === '/robots.txt') {
            response.setHeader('content-type', 'text/plain');
            return response.end('User-agent: GPTBot\nDisallow: /\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /\n');
        }
        if (url === '/llms.txt') {
            response.setHeader('content-type', 'text/plain');
            return response.end('# Guides\n\n- [Removed](/missing)\n');
        }
        if (url === '/sitemap.xml') {
            response.setHeader('content-type', 'application/xml');
            return response.end(`<urlset>${sitemap.map(path => `<url><loc>${origin}${path}</loc></url>`).join('')}</urlset>`);
        }
        if (url === '/missing') {
            response.statusCode = 404;
            return response.end();
        }
        response.setHeader('content-type', 'text/html');
        if (url === '/blocked') {
            response.statusCode = 429;
            response.setHeader('cf-mitigated', 'challenge');
            return response.end('<!doctype html><title>Verify your browser</title>');
        }
        if (url !== '/') {
            const text = `${url} ${'content '.repeat(130)}`;
            return response.end(`<title>${text}</title><meta name="description" content="${text}">
                <meta property="og:title" content="Guide"><meta property="og:description" content="Read the guide">
                <meta property="og:image" content="/card.png"><h1>Guide</h1>
                <script type="application/ld+json">{"@type":"Article"}</script>`);
        }
        response.write(`<!doctype html><html><head><title>Growth</title><meta name="description" content="Growth guides">
            <meta property="og:title" content="Growth"><meta property="og:description" content="Growth guides">
            ${regressed ? '<meta name="robots" content="noindex">' : ''}</head><body>
            <!--$?--><template id="B:0"></template><h1>Loading guidance</h1><!--/$-->
            <!--$?--><template id="B:1"></template><p>Optional widget unavailable</p><!--/$-->`);
        return setImmediate(() => response.end(`
            <div hidden id="S:0"><h1>Growth &amp; search</h1></div>
            <script>$RC("B:0","S:0")</script><script>$RX("B:1","","Optional widget failed")</script>
            <script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"FAQPage"}]}</script></body></html>`));
    });
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    disposals.push(() => new Promise<void>((resolve, reject) => web.close(error => error ? reject(error) : resolve())));
    const address = web.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture failed to bind');
    const origin = `http://fathom.example:${address.port}`;
    const home = await mkdtemp(join(tmpdir(), 'happier-growth-seo-'));
    disposals.push(() => rm(home, { force: true, recursive: true }));
    const sqlite = createCaptureSqliteFixture(join(home, 'seo.sqlite'));
    disposals.push(sqlite.close);
    await sqlite.db.transaction(async tx => {
        for (const migration of seoDatabase.migrations) await migration.up(tx);
    });
    const boundedDb: typeof sqlite.db = {
        ...sqlite.db,
        async query<T extends import('@happier-dev/plugin-sdk/storage').DaemonDatabaseRow>(statement: string,
            bindings?: readonly import('@happier-dev/plugin-sdk/storage').DaemonDatabaseValue[]) {
            const rows = await sqlite.db.query<T>(statement, bindings);
            expect(rows.length).toBeLessThanOrEqual(limits.maximumResultRows);
            expect(Buffer.byteLength(JSON.stringify(rows)) - 2).toBeLessThanOrEqual(limits.maximumResultBytes);
            return rows;
        },
    };

    const { materialization, resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(seo.manifest.id);
    const placement = { chosenMachine: { machineId: materialization.machineId, installationId: 'fixture-installation' },
        requesterAccount: { accountId: 'growth-requester' } };
    const storage = createUnavailablePluginServices().storage;
    const rows = new Map<string, { rowId: string; revision: number; value: JsonValue }>();
    const accountStorage = { collection: () => ({
        async get(id: string) { return rows.get(id) ?? null; },
        async put(value: { id: string }) {
            const row = { rowId: value.id, revision: 1, value };
            rows.set(row.rowId, row);
            return row;
        },
    }) } as unknown as typeof storage.account;
    const providerSecret = 'dataforseo-fixture-secret';
    const basic = 'Basic ' + Buffer.from(`growth-fixture:${providerSecret}`).toString('base64');
    const logs: unknown[][] = [];
    const record = (...entries: unknown[]) => { logs.push(entries); };
    const logger = { debug: record, info: record, warn: record, error: record, diagnostic: record };
    const account = { service: { pluginId: dataForSeo.manifest.id, localId: 'dataforseo' }, accountId: 'research' };
    const request = vi.fn<NonNullable<PluginTestServicesFixture['http']>['request']>(
        async input => {
            expect(input.url).toBe('https://api.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live');
            expect(new Headers(input.headers).get('authorization')).toBe(basic);
            expect(JSON.parse(Buffer.from(input.body!).toString())).toEqual([{ target: 'fathom.example', item_types: ['organic'] }]);
            const items = ['/', '/guide-00'].map(path => ({
                keyword_data: { keyword: 'growth', location_code: 2840, language_code: 'en', keyword_info: { search_volume: 40 } },
                ranked_serp_element: { serp_item: { type: 'organic', url: origin + path } },
            }));
            return { status: 200, finalUrl: input.url, headers: {},
                body: Buffer.from(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] })) };
        });
    const unavailable = createUnavailablePluginServices();
    const contributor = await createPluginTestkit({ manifest: dataForSeo.manifest, module: dataForSeo, services: {
        connectedAccounts: { ...unavailable.connectedAccounts,
            async getBinding(purpose) {
                expect(purpose).toBe('dataforseo-audit');
                return { purpose, service: account.service, account, target: { kind: 'account', displayName: 'Research' } };
            },
            async materialize() { return { kind: 'httpHeaders', headers: { authorization: basic } }; },
        },
        http: { ...unavailable.http, request }, logger,
    } });
    disposals.push(() => contributor.dispose());
    const host = await createPluginTestkit({
        manifest: seo.manifest, module: seo, targetedContributionContributors: [contributor],
        resolveCurrentPluginMaterializationRef,
        services: { logger, storage: { ...storage, account: accountStorage, daemon: { ...storage.daemon, async database() { return boundedDb; } } },
            http: { ...unavailable.http, async request(input, options) {
                const url = new URL(input.url);
                expect(url.origin).toBe(origin);
                expect(input.redirect).toBe('manual');
                url.hostname = '127.0.0.1';
                const response = await fetch(url, { method: input.method, headers: input.headers,
                    redirect: input.redirect, signal: options?.signal });
                return { status: response.status, finalUrl: input.url, headers: Object.fromEntries(response.headers),
                    body: new Uint8Array(await response.arrayBuffer()) };
            } },
        },
    });
    disposals.push(() => host.dispose());

    const action = (id: string, input: JsonValue) => host.invokeAction(id, input, placement);
    const { site } = await action(ids.siteSave, { baseUrl: origin, displayName: 'Growth', serverId: 'home',
        homeMachineId: materialization.machineId }) as { site: { id: string } };
    const siteId = site.id;
    const first = await action(ids.crawlRun, { siteId }) as { crawlId: string };
    expect(first).toMatchObject({ state: 'succeeded', pagesTotal: sitemap.length });
    await expect(action(ids.crawlDiff, { siteId, crawlId: first.crawlId })).resolves.toMatchObject({ banners: ['first_crawl'] });
    const firstPage = await action(ids.pagesList, { siteId, crawlId: first.crawlId, limit: 1 });
    expect(firstPage).toMatchObject({ nextCursor: origin + '/', items: [{ url: origin + '/', h1: 'Growth & search',
        schemaTypes: ['FAQPage', 'WebPage'], ogImage: null }] });

    regressed = true;
    const second = await action(ids.crawlRun, { siteId }) as { crawlId: string };
    expect(second).toMatchObject({ state: 'succeeded', pagesTotal: sitemap.length });
    const start = sqlite.queryRows.length;
    const diff = (after?: string) => action(ids.crawlDiff, { siteId, crawlId: second.crawlId, ...(after ? { after } : {}) }) as
        Promise<{ previousCrawlId: string; nextCursor: string | null; changes: Array<{ code: string }>; banners: string[] }>;
    const firstDiff = await diff();
    expect(firstDiff.previousCrawlId).toBe(first.crawlId);
    expect(firstDiff.changes.map(change => change.code)).toEqual(['became_noindex']);
    expect(firstDiff.nextCursor).toBeTruthy();
    expect(sqlite.queryRows.length - start).toBe(2);
    const cursors = new Set<string>();
    for (let cursor = firstDiff.nextCursor; cursor;) {
        expect(cursors.has(cursor)).toBe(false);
        cursors.add(cursor);
        const next = await diff(cursor);
        expect(next.changes).toEqual([]);
        cursor = next.nextCursor;
    }

    // The testkit issues the real opaque operation handle from the two authored
    // manifests; only the observer transport is supplied at the SDK boundary.
    const catalog: NonNullable<PluginTestServicesFixture['targetedContributions']> = {
        ...unavailable.targetedContributions,
        observeForSelf<TContribution>(point: TargetedContributionPointRef<TContribution>) {
            return {
                async readCurrent() {
                    // This fixture serves the exact admitted entries for the requested point.
                    return host.readTargetedContributionFixture(point) as unknown as TargetedContributionSnapshot<TContribution>;
                },
                dispose() {},
            };
        },
    };
    const auditStart = sqlite.queryRows.length;
    const audit = await host.invokeAction(ids.audit, { siteId }, { ...placement, services: { targetedContributions: catalog } }) as {
        findings: Array<{ code: string; severity: string; urls: string[]; source?: string }>;
    };
    expect(audit).toMatchObject({ sourceErrors: [], crawl: { crawlId: second.crawlId }, detailPruned: false });
    expect(audit.findings.map(({ code, severity, urls, source }) => ({ code, severity, urls, ...(source ? { source } : {}) }))).toEqual([
        { code: 'sitemap_mismatch', severity: 'Warning', urls: [origin + '/'] },
        { code: 'noindex', severity: 'Critical', urls: [origin + '/'] },
        { code: 'missing_og_card', severity: 'Info', urls: [origin + '/'] },
        { code: 'retired_schema', severity: 'Info', urls: [origin + '/'] },
        { code: 'page_inconclusive', severity: 'Info', urls: [origin + '/blocked'] },
        { code: 'ai_search_bot_blocked', severity: 'Warning', urls: [origin + '/'] },
        { code: 'broken_llms_link', severity: 'Warning', urls: [origin + '/missing'] },
        { code: 'dataforseo_keyword_cannibalization', severity: 'Warning', urls: [origin + '/', origin + '/guide-00'], source: dataForSeo.manifest.id },
    ]);
    expect(audit).toMatchObject({ robots: { bots: expect.arrayContaining([
        { agent: 'GPTBot', purpose: 'training', allowed: false },
        { agent: 'OAI-SearchBot', purpose: 'search', allowed: false },
        { agent: 'ClaudeBot', purpose: 'training', allowed: false },
    ]) } });
    expect(sqlite.queryRows.length - auditStart).toBeGreaterThan(2);
    expect(request).toHaveBeenCalledTimes(1);

    const now = Date.now();
    await sqlite.db.execute('UPDATE crawl_pages SET fetched_at = 0 WHERE crawl_id = ?', [first.crawlId]);
    expect(await runDatabaseRetention({ database: sqlite.db, retention: seoDatabase.retention, days: 1, nowMs: now,
        maximumAffectedRows: limits.maximumAffectedRows, maximumResultRows: limits.maximumResultRows, operation: {} }))
        .toMatchObject({ pruned: sitemap.length });
    await expect(diff()).resolves.toMatchObject({ banners: ['detail_pruned'], changes: [], nextCursor: null });
    expect(requests.every(entry => entry.authorization === undefined)).toBe(true);
    const disk = await Promise.all((await readdir(home)).map(file => readFile(join(home, file))));
    for (const secret of [providerSecret, basic]) {
        expect(JSON.stringify({ audit, first, second, logs, requests, rows: [...rows.values()] })).not.toContain(secret);
        expect(disk.some(file => file.includes(secret))).toBe(false);
    }
    while (disposals.length) await disposals.pop()!();
    expect(intervals).not.toHaveBeenCalled();
    expect(getActiveResourcesInfo().filter(type => type === 'Timeout')).toEqual([]);
});
