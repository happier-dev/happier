import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { growthGscDimensionRowId, growthGscDimensionRowPrefix, growthGscSyncStateRowId } from '@happier-dev/protocol/growth/gscRowsV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { seoHistoryRowId, transferPrefix } from '../../../../../packages/plugins/seo/src/crawlRepository';
import { hostedIndexNowReceiptRow } from '../../../../../packages/plugins/seo/src/indexNowHistory';
import { createHostedGrowthStore, type GrowthRow } from './growthStore';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'growth-crawl-rows-', initAuth: false, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

async function site(destination: { kind: 'cloud' } | { kind: 'machine'; machineId: string }) {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    if (destination.kind === 'machine') {
        await db.machine.create({ data: { id: destination.machineId, accountId: owner.id, metadata: 'test' } });
    }
    await expect(store.createPlacement(siteId, destination)).resolves.toMatchObject({ ok: true, revision: 1 });
    return { store, siteId };
}

const prefix = 'https://crawl.example/' + 'a'.repeat(240);
const page = (crawlId: string, url: string): GrowthRow => ({
    kind: 'crawlPage', id: JSON.stringify([crawlId, url]), value: { crawlId, page: { url } },
});
const link = (crawlId: string, sourceUrl: string, targetUrl: string): GrowthRow => ({
    kind: 'crawlLink', id: JSON.stringify([crawlId, sourceUrl, targetUrl]), value: { crawlId, sourceUrl, targetUrl },
});
const crawlPrefix = (crawlId: string) => JSON.stringify([crawlId]).slice(0, -1) + ',';

it('settles and replaces long crawl members with full URLs and stable ID paging', async () => {
    const { store, siteId } = await site({ kind: 'cloud' });
    const crawlId = randomUUID();
    const otherCrawlId = randomUUID();
    const short = page(crawlId, 'https://crawl.example/');
    const first = page(crawlId, prefix + '1');
    const second = page(crawlId, prefix + '3');
    const last = page(crawlId, 'https://crawl.example/b');
    const edge = link(crawlId, prefix + '1', prefix + '3');
    const other = link(otherCrawlId, prefix + '1', prefix + '3');
    const write = (id: string, rows: GrowthRow[]) => inTx(tx => store.writeCrawlRowsInTx(tx, siteId, 1, id, rows));
    await expect(write(crawlId, [last, second, short, edge, first])).resolves.toEqual({ ok: true });
    await expect(write(otherCrawlId, [other])).resolves.toEqual({ ok: true });

    const selection = { idPrefix: crawlPrefix(crawlId) };
    const list = (take: number, afterId?: string) => store.listPlacedSiteRows(siteId, 'crawlPage', { ...selection, take, afterId });
    await expect(list(2)).resolves.toEqual([short, first]);
    await expect(list(2, first.id)).resolves.toEqual([second, last]);
    await expect(list(2, page(crawlId, prefix + '2').id)).resolves.toEqual([second, last]);
    await expect(list(2, last.id)).resolves.toEqual([]);
    await expect(store.listPlacedSiteRows(siteId, 'crawlPage', { ids: [second.id, short.id, first.id] }))
        .resolves.toEqual([short, first, second]);
    await expect(store.readSiteRow(siteId, 'crawlLink', edge.id)).resolves.toEqual(edge);
    await expect(store.countPlacedSiteRows(siteId, 'crawlPage', selection.idPrefix)).resolves.toBe(4);
    const urlPrefix = JSON.stringify([crawlId, prefix + '3']).slice(0, -2);
    await expect(store.listPlacedSiteRows(siteId, 'crawlPage', { idPrefix: urlPrefix, take: 2 })).resolves.toEqual([second]);
    await expect(store.countPlacedSiteRows(siteId, 'crawlPage', urlPrefix)).resolves.toBe(1);

    await expect(write(crawlId, [second])).resolves.toEqual({ ok: true });
    await expect(list(5)).resolves.toEqual([second]);
    await expect(store.readSiteRow(siteId, 'crawlLink', edge.id)).resolves.toBeNull();
    await expect(store.readSiteRow(siteId, 'crawlLink', other.id)).resolves.toEqual(other);
});

it('imports and reads long SEO history page and link IDs during Machine to Cloud transfer', async () => {
    const { store, siteId } = await site({ kind: 'machine', machineId: randomUUID() });
    await expect(store.beginMove(siteId, 1, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 2 });
    const crawlId = randomUUID();
    const exportedPage = (url: string): GrowthRow => ({ kind: 'seoHistory',
        id: seoHistoryRowId('crawl_pages', crawlId, url), value: { table: 'crawl_pages', row: { crawl_id: crawlId, url } } });
    const first = exportedPage(prefix + '1');
    const second = exportedPage(prefix + '2');
    const edge: GrowthRow = { kind: 'seoHistory', id: seoHistoryRowId('crawl_links', crawlId, prefix + '1', prefix + '2'),
        value: { table: 'crawl_links', row: { crawl_id: crawlId, source_url: prefix + '1', target_url: prefix + '2' } } };
    for (const row of [edge, second, first, first]) {
        await expect(store.importCloudPage(siteId, 2, [row])).resolves.toEqual({ ok: true });
    }
    await expect(store.finishCloudImport(siteId, 2)).resolves.toEqual({ ok: true });
    await expect(store.finishMove(siteId, 2)).resolves.toMatchObject({ ok: true, revision: 3 });
    const idPrefix = transferPrefix('crawl_pages', crawlId);
    await expect(store.listPlacedSiteRows(siteId, 'seoHistory', { idPrefix, take: 1 })).resolves.toEqual([first]);
    await expect(store.listPlacedSiteRows(siteId, 'seoHistory', { idPrefix, afterId: first.id, take: 1 })).resolves.toEqual([second]);
    await expect(store.countPlacedSiteRows(siteId, 'seoHistory', idPrefix)).resolves.toBe(2);
    await expect(store.listPlacedSiteRows(siteId, 'seoHistory', { ids: [second.id] })).resolves.toEqual([second]);
    await expect(store.readSiteRow(siteId, 'seoHistory', edge.id)).resolves.toEqual(edge);
});

it('compares and sets the same long SEO receipt that an exact read returns', async () => {
    const { store, siteId } = await site({ kind: 'cloud' });
    const host = ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60), 'example'].join('.');
    const deployId = randomUUID();
    const first = hostedIndexNowReceiptRow(siteId, deployId, host, { host, status: 'unconfirmed', submitted: 1, total: 1 });
    const next = hostedIndexNowReceiptRow(siteId, deployId, host, { host, status: 'accepted', submitted: 1, total: 1 });
    const cas = (expected: typeof first | null, row: typeof first) =>
        inTx(tx => store.compareAndSetSeoReceiptInTx(tx, siteId, 1, expected, row));
    await expect(cas(null, first)).resolves.toBe(true);
    await expect(cas(first, next)).resolves.toBe(true);
    await expect(cas(first, first)).resolves.toBe(false);
    await expect(store.readSiteRow(siteId, 'seoHistory', next.id)).resolves.toEqual(next);
});

it('keeps a Search Console snapshot with a long address and replaces it as its window advances', async () => {
    const { store, siteId } = await site({ kind: 'cloud' });
    const property = prefix + '/';
    const current = { windowStart: '2026-01-29', windowEnd: '2026-02-25' };
    const next = { windowStart: '2026-02-26', windowEnd: '2026-03-25' };
    const metrics = { clicks: 4, impressions: 32, ctr: 0.125, position: 11 };
    const page = { ...metrics, dimension: 'page' as const, key: property + 'article' };
    const query = { ...metrics, dimension: 'query' as const, key: 'search '.repeat(45) + 'report' };
    const write = (window: typeof current, syncedAt: number) => inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, {
        property, window, latestFinalDate: window.windowEnd, syncedAt, daily: [], dimensions: [page, query],
    }));
    const read = (value: typeof page | typeof query, window: typeof current) => store.readSiteRow(siteId, 'gscDimension',
        growthGscDimensionRowId(growthGscDimensionRowPrefix(property, value.dimension, window), value.key));
    await expect(write(current, 2)).resolves.toEqual({ ok: true });
    await expect(read(page, current)).resolves.toMatchObject({ value: { ...page, ...current } });
    await expect(write(next, 3)).resolves.toEqual({ ok: true });
    await expect(store.readSiteRow(siteId, 'site', growthGscSyncStateRowId(property))).resolves.toMatchObject({ value: next });
    await expect(read(page, current)).resolves.toBeNull();
    await expect(read(query, current)).resolves.toMatchObject({ value: { ...query, ...current } });
    await expect(read(query, next)).resolves.toMatchObject({ value: { ...query, ...next } });
    await expect(read(page, next)).resolves.toMatchObject({ value: { ...page, ...next } });
});
