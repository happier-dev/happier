import { afterEach, describe, expect, it } from 'vitest';
import type { DaemonDatabase, DaemonDatabaseReadTransaction, DaemonDatabaseTransaction } from '@happier-dev/plugin-sdk/storage';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import { seoDatabase } from './database.js';
import { importGrowthHistoryPage } from './growthHistoryTransfer.js';

const opened: Array<ReturnType<typeof createCaptureSqliteFixture>> = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

async function createMeasuredDb() {
  const fixture = createCaptureSqliteFixture();
  opened.push(fixture);
  for (const migration of seoDatabase.migrations) await migration.up(fixture.db);
  const counts = { query: 0, execute: 0 };
  const wrapTx = (tx: DaemonDatabaseTransaction): DaemonDatabaseTransaction => ({
    async query(sql, params, options) {
      counts.query += 1;
      return await tx.query(sql, params, options);
    },
    async execute(sql, params, options) {
      counts.execute += 1;
      return await tx.execute(sql, params, options);
    },
  });
  const db: DaemonDatabase = {
    async query(sql, params, options) {
      counts.query += 1;
      return await fixture.db.query(sql, params, options);
    },
    async execute(sql, params, options) {
      counts.execute += 1;
      return await fixture.db.execute(sql, params, options);
    },
    async readTransaction<T>(fn: (tx: DaemonDatabaseReadTransaction) => Promise<T>, options?: { signal?: AbortSignal }) {
      return await fixture.db.readTransaction(async (tx) => await fn({
        async query(sql, params, queryOptions) {
          counts.query += 1;
          return await tx.query(sql, params, queryOptions);
        },
      }), options);
    },
    async transaction<T>(fn: (tx: DaemonDatabaseTransaction) => Promise<T>, options?: { signal?: AbortSignal }) {
      return await fixture.db.transaction(async (tx) => await fn(wrapTx(tx)), options);
    },
  };
  return { db, raw: fixture.db, counts };
}

describe('importGrowthHistoryPage SQL batching and crawl-owner memoization cost contract (W73)', () => {
  it('batches crawl_pages inserts and caches crawl ownership lookups instead of issuing 2*N queries', async () => {
    const { db, raw, counts } = await createMeasuredDb();
    const siteId = 'site-w73';
    const crawlId = 'crawl-w73';
    const signal = new AbortController().signal;

    await raw.execute(
      `INSERT INTO crawls(id,site_id,trigger,serving_url,state,started_at,pages_total)
       VALUES (?,?, 'manual','https://example.com/','succeeded',100,120)`,
      [crawlId, siteId],
    );

    const rows = Array.from({ length: 120 }, (_, i) => ({
      kind: 'crawlPage' as const,
      id: JSON.stringify([crawlId, `https://example.com/page-${i}`]),
      value: {
        crawlId,
        page: {
          url: `https://example.com/page-${i}`,
          statusCode: 200,
          fetchError: null,
          redirectUrl: null,
          title: `Page ${i}`,
          metaDescription: null,
          canonicalUrl: null,
          h1: null,
          robotsMeta: null,
          inSitemap: true,
          ogTitle: null,
          ogDescription: null,
          ogImage: null,
          schemaTypes: [],
          jsonLd: 'absent' as const,
          canonicalStatus: null,
          ttfbMs: 10,
          fetchedAt: 1000 + i,
        },
      },
    }));

    counts.query = 0;
    counts.execute = 0;
    await importGrowthHistoryPage(db, siteId, rows, signal);

    expect(counts.query).toBeLessThan(10);
    expect(counts.execute).toBeLessThan(10);
    const inserted = await raw.query<{ total: number }>('SELECT count(*) AS total FROM crawl_pages');
    expect(inserted).toEqual([{ total: 120 }]);
  });
});
