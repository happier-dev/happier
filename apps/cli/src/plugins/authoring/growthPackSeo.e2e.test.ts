import { generateKeyPairSync } from 'node:crypto';
import type { LookupAddress, LookupAllOptions } from 'node:dns';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import http, { createServer, type ClientRequest, type RequestOptions, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getActiveResourcesInfo } from 'node:process';
import { afterEach, expect, it, vi } from 'vitest';

import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue, TargetedContributionSnapshot } from '@happier-dev/plugin-sdk';
import type { TargetedContributionPointRef } from '@happier-dev/plugin-sdk/contributions';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';

import { runDatabaseRetention } from '@/plugins/runtime/context/databaseRetention';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { plugin as seo } from '../../../../../packages/plugins/seo/src/manifest';
import { SEO_ACTION_IDS as ids } from '../../../../../packages/plugins/seo/src/seoActionIds';
import { seoDatabase } from '../../../../../packages/plugins/seo/src/database';
import { gscAccount, GSC_API_ORIGIN, GSC_SERVICE, GSC_TOKEN_ORIGIN } from '../../../../../packages/plugins/seo/src/gscAccount';
import { DATAFORSEO_ACTION_IDS } from '../../../../../packages/plugins/seo-dataforseo/src/dataForSeoActionIds';
import { DATAFORSEO_ACCOUNT, DATAFORSEO_ORIGIN, DATAFORSEO_PURPOSE } from '../../../../../packages/plugins/seo-dataforseo/src/provider';
import { plugin as dataForSeo } from '../../../../../packages/plugins/seo-dataforseo/src/manifest';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';

const disposals: Array<() => void | Promise<void>> = [];
afterEach(async () => {
    while (disposals.length) await disposals.pop()!();
    vi.restoreAllMocks();
});

it('crawls a streaming site twice, reads an enriched audit across SQLite cursors and shows host-pruned detail', async () => {
    const resolver: { lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]> } = dns;
    const publicAnswer = [{ address: '93.184.216.34', family: 4 }];
    const lookup = vi.spyOn(resolver, 'lookup').mockResolvedValue(publicAnswer);
    const intervals = vi.spyOn(globalThis, 'setInterval');
    let regressed = false;
    let robotsRedirect: string | undefined;
    const requests: Array<{ url: string; authorization?: string }> = [];
    // Long metadata makes the SQLite byte ceiling bind well before the row ceiling.
    const extra = Array.from({ length: 28 }, (_, index) => `/guide-${String(index).padStart(2, '0')}`);
    const sitemap = ['/', '/blocked', '/missing', ...extra];
    const web = createServer((request, response) => {
        const url = request.url!;
        requests.push({ url, authorization: request.headers.authorization });
        if (url === '/robots.txt') {
            if (robotsRedirect) return response.writeHead(302, { location: robotsRedirect }).end();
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
            const headline = `Guide ${url.slice('/guide-'.length)}`;
            const article = JSON.stringify({ '@type': 'Article', headline,
                author: { '@type': 'Person', name: 'Guide writer' }, datePublished: '2026-12-01' });
            return response.end(`<title>${text}</title><meta name="description" content="${text}">
                <meta property="og:title" content="Guide"><meta property="og:description" content="Read the guide">
                <meta property="og:image" content="/card.png"><h1>${headline}</h1>
                <script type="application/ld+json">${article}</script>`);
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
    // The product calls this one overload; the spy would otherwise be typed by the last one.
    const sockets: { request(options: RequestOptions & { autoSelectFamily?: boolean }, receive?: (message: IncomingMessage) => void): ClientRequest } = http;
    const send = sockets.request;
    const connect = vi.spyOn(sockets, 'request').mockImplementation((options, receive) => {
        expect(options.hostname).toBe('fathom.example');
        expect(Number(options.port)).toBe(address.port);
        // Route only the validated fixture address to the local listener at the socket boundary.
        return send({ ...options, autoSelectFamily: false, lookup(hostname, _options, callback) {
            options.lookup!(hostname, { all: false }, (error, ip, family) => {
                expect(error).toBeNull();
                expect({ address: ip, family }).toEqual(publicAnswer[0]);
                callback(null, '127.0.0.1', 4);
            });
        } }, receive);
    });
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
    const account = { service: { pluginId: dataForSeo.manifest.id, localId: DATAFORSEO_ACCOUNT }, accountId: 'research' };
    const request = vi.fn<NonNullable<PluginTestServicesFixture['http']>['request']>(
        async input => {
            expect(new Headers(input.headers).get('authorization')).toBe(basic);
            expect(input.url).toBe(`${DATAFORSEO_ORIGIN}/v3/dataforseo_labs/google/keyword_overview/live`);
            expect(JSON.parse(Buffer.from(input.body!).toString())).toEqual([
                { keywords: ['growth'], location_code: 2840, language_code: 'en' },
            ]);
            const items = [{ keyword: 'growth', keyword_info: { search_volume: 40 }, keyword_properties: { keyword_difficulty: 9 } }];
            return { status: 200, finalUrl: input.url, headers: {},
                body: Buffer.from(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ items }] }] })) };
        });
    const unavailable = createUnavailablePluginServices();
    const unexpectedPlacement = async (): Promise<never> => { throw new Error('Unexpected Site placement'); };
    const gscRequests: string[] = [];
    const occurrenceId = 'seo-fixture-occurrence';
    const gscHttp = createStablePluginHttpHost({ adapter: {
        async request(input) {
            const target = new URL(input.url);
            gscRequests.push(target.origin);
            expect(input.method).toBe('POST');
            expect(input.redirect).toBe('manual');
            if (target.origin === GSC_TOKEN_ORIGIN) {
                expect(target.pathname).toBe('/token');
                return { status: 200, finalUrl: input.url, headers: {}, body: Buffer.from('{"access_token":"fixture-gsc-token"}') };
            }
            expect(target.origin).toBe(GSC_API_ORIGIN);
            expect(new Headers(input.headers).get('authorization')).toBe('Bearer fixture-gsc-token');
            return { status: 200, finalUrl: input.url, headers: {}, body: Buffer.from('{"rows":[]}') };
        },
        async openWebSocket() { throw new Error('Unexpected WebSocket'); },
    } }).bind({
        plugin: { id: seo.manifest.id, version: seo.manifest.version },
        contribution: { id: ids.gscSync, qualifiedId: `${seo.manifest.id}/actions/${ids.gscSync}` },
        occurrenceId, correlationId: 'seo-gsc-fixture', surface: 'agent',
        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
    }, createPluginInvocationServiceBinding(occurrenceId, 'seo-fixture-binding'));
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const serviceAccountMode = gscAccount.declaration.authentication.modes.find(mode => mode.kind === 'manual');
    if (!serviceAccountMode) throw new Error('Search Console no longer declares a service account mode');
    const contributor = await createPluginTestkit({ manifest: dataForSeo.manifest, module: dataForSeo, services: {
        connectedAccounts: { ...unavailable.connectedAccounts,
            async materialize(purpose, _input, options) {
                expect(purpose).toBe(DATAFORSEO_PURPOSE);
                expect(options?.expectedAccount).toEqual(account);
                return { kind: 'httpHeaders', headers: { authorization: basic } };
            },
        },
        http: { ...unavailable.http, request }, logger,
    } });
    disposals.push(() => contributor.dispose());
    const host = await createPluginTestkit({
        manifest: seo.manifest, module: seo, targetedContributionContributors: [contributor],
        resolveCurrentPluginMaterializationRef,
        services: { logger, storage: { ...storage, account: accountStorage, daemon: { ...storage.daemon, async database() { return boundedDb; } } },
            http: gscHttp,
            // This local site has no placement record on its Home yet.
            growthPlacement: { async read() { return null; }, eraseSite: unexpectedPlacement, create: unexpectedPlacement,
                move: unexpectedPlacement, importCloudPage: unexpectedPlacement, finishCloudImport: unexpectedPlacement,
                listSiteRows: unexpectedPlacement, countSiteRows: unexpectedPlacement },
            connectedAccounts: { ...unavailable.connectedAccounts, async materialize(_purpose, input, options) {
                return gscAccount.runtime.materialize!(input, {
                    signal: options?.signal ?? new AbortController().signal, services: { http: gscHttp },
                    configuration: { target: { modeId: serviceAccountMode.id } },
                    credentials: { async get(key: string) {
                        if (key === 'client_email') return 'seo@example.test';
                        return key === 'private_key' ? privateKey : null;
                    } },
                } as Parameters<NonNullable<typeof gscAccount.runtime.materialize>>[1], options);
            } },
        },
    });
    disposals.push(() => host.dispose());

    const action = (id: string, input: JsonValue) => host.invokeAction(id, input, placement);
    // The test host has no Machine relay, so history reads start where the Account's own read hands over to the Site's Machine.
    const read = (id: string, input: JsonValue) => host.invokeAction(id, input, { ...placement, surface: 'plugin' });
    const { site } = await action(ids.siteSave, { baseUrl: origin, displayName: 'Growth', serverId: 'home',
        homeMachineId: materialization.machineId, gscProperty: origin, gscConnectedAccountId: 'search' }) as { site: { id: string } };
    const siteId = site.id;
    const first = await action(ids.crawlRun, { siteId }) as { crawlId: string };
    expect(first).toMatchObject({ state: 'succeeded', pagesTotal: sitemap.length });
    await expect(read(ids.crawlDiffLocal, { siteId, crawlId: first.crawlId })).resolves.toMatchObject({ banners: ['first_crawl'] });
    const firstPage = await read(ids.pagesListLocal, { siteId, crawlId: first.crawlId, limit: 1 });
    expect(firstPage).toMatchObject({ nextCursor: origin + '/', items: [{ url: origin + '/', h1: 'Growth & search',
        schemaTypes: ['FAQPage', 'WebPage'], ogImage: null, ttfbMs: expect.any(Number) }] });

    regressed = true;
    const second = await action(ids.crawlRun, { siteId }) as { crawlId: string };
    expect(second).toMatchObject({ state: 'succeeded', pagesTotal: sitemap.length });
    const start = sqlite.queryRows.length;
    const diff = (after?: string) => read(ids.crawlDiffLocal, { siteId, crawlId: second.crawlId, ...(after ? { after } : {}) }) as
        Promise<{ previousCrawlId: string; nextCursor: string | null; changes: Array<{ code: string }>; banners: string[] }>;
    const firstDiff = await diff();
    expect(firstDiff.previousCrawlId).toBe(first.crawlId);
    expect(firstDiff.changes.filter(change => change.code !== 'ttfb_changed').map(change => change.code)).toEqual(['became_noindex']);
    expect(firstDiff.nextCursor).toBeTruthy();
    expect(sqlite.queryRows.length - start).toBe(2);
    const cursors = new Set<string>();
    for (let cursor = firstDiff.nextCursor; cursor;) {
        expect(cursors.has(cursor)).toBe(false);
        cursors.add(cursor);
        const next = await diff(cursor);
        expect(next.changes.filter(change => change.code !== 'ttfb_changed')).toEqual([]);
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
    const auditPlacement = { ...placement, surface: 'plugin' as const, services: { targetedContributions: catalog } };
    expect(await host.invokeAction(ids.auditLocal, { siteId }, auditPlacement)).toMatchObject({ extensions: [] });
    expect(request).not.toHaveBeenCalled();
    const audit = await host.invokeAction(ids.auditLocal, { siteId, includeExtensions: true }, auditPlacement) as {
        findings: Array<{ code: string; severity: string; urls: string[] }>;
    };
    expect(audit).toMatchObject({ sourceErrors: [], crawl: { crawlId: second.crawlId }, detailPruned: false });
    expect(audit.findings.map(({ code, severity, urls }) => ({ code, severity, urls }))).toEqual([
        { code: 'sitemap_mismatch', severity: 'Warning', urls: [origin + '/'] },
        { code: 'noindex', severity: 'Critical', urls: [origin + '/'] },
        { code: 'missing_og_card', severity: 'Info', urls: [origin + '/'] },
        { code: 'retired_schema', severity: 'Info', urls: [origin + '/'] },
        { code: 'page_inconclusive', severity: 'Info', urls: [origin + '/blocked'] },
        { code: 'http_error', severity: 'Critical', urls: [origin + '/missing'] },
        { code: 'sitemap_mismatch', severity: 'Warning', urls: [origin + '/missing'] },
        { code: 'ai_search_bot_blocked', severity: 'Warning', urls: [origin + '/'] },
        { code: 'broken_llms_link', severity: 'Warning', urls: [origin + '/missing'] },
    ]);
    expect(audit).toMatchObject({ extensions: [] });
    expect(audit).toMatchObject({ robots: { bots: expect.arrayContaining([
        { agent: 'GPTBot', purpose: 'training', allowed: false },
        { agent: 'OAI-SearchBot', purpose: 'ai_search', allowed: false },
        { agent: 'ClaudeBot', purpose: 'training', allowed: false },
    ]) } });
    expect(sqlite.queryRows.length - auditStart).toBeGreaterThan(2);
    await expect(host.invokeAction(ids.keywordMetric, { keyword: 'growth' }, auditPlacement)).resolves.toEqual({ metric: null });
    expect(request).not.toHaveBeenCalled();
    await expect(contributor.invokeAction(DATAFORSEO_ACTION_IDS.keywordMetrics, {
        credentialRef: account, keywords: ['growth'], locationCode: 2840, languageCode: 'en',
    }, placement)).resolves.toMatchObject({ keywords: [{ keyword: 'growth', searchVolume: 40, difficulty: 9 }] });
    expect(request).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalled();

    await expect(action(ids.gscSync, {
        siteId, connectedAccount: { service: { pluginId: seo.manifest.id, localId: GSC_SERVICE }, accountId: 'search' },
    })).resolves.toMatchObject({ dailyRows: 0, queries: 0, pages: 0 });
    expect(gscRequests[0]).toBe(GSC_TOKEN_ORIGIN);
    expect(new Set(gscRequests)).toEqual(new Set([GSC_TOKEN_ORIGIN, GSC_API_ORIGIN]));
    const network = seo.manifest.hostAccess?.required?.find(access => access.id === 'gsc-api');
    expect(network?.scope).toMatchObject({ targets: expect.arrayContaining([GSC_API_ORIGIN, GSC_TOKEN_ORIGIN]
        .map(origin => ({ kind: 'fixedOrigin', origin }))), methods: ['POST'] });

    for (const target of ['http://127.0.0.1', 'http://10.0.0.5']) {
        robotsRedirect = target;
        const before = connect.mock.calls.length;
        await expect(action(ids.crawlRun, { siteId })).rejects.toMatchObject({ code: 'site_address_disallowed' });
        expect(connect.mock.calls.length - before).toBe(1);
    }
    // A crawl keeps the public address it checked first, so a later private answer is never asked for or used.
    robotsRedirect = '/rebound-robots';
    const lookups = lookup.mock.calls.length;
    lookup.mockResolvedValueOnce(publicAnswer).mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    await expect(action(ids.crawlRun, { siteId })).resolves.toMatchObject({ state: 'failed', pagesTotal: 0 });
    expect(lookup.mock.calls.length - lookups).toBe(1);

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
}, 20_000);
