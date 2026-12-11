import { describe, expect, it, vi } from 'vitest';
import { growthRowSchema } from '@happier-dev/plugin-sdk/protocol';
import { cloudCrawlRows, createCrawlRecord } from './crawlRepository.js';

function makePages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    url: `https://example.test/page-${i}`,
    statusCode: 200,
    fetchError: null,
    redirectUrl: null,
    title: `Page ${i}`,
    metaDescription: `Desc ${i}`,
    canonicalUrl: `https://example.test/page-${i}`,
    h1: `Heading ${i}`,
    robotsMeta: 'index,follow',
    inSitemap: true,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    schemaTypes: ['WebPage'],
    jsonLd: [{ '@type': 'WebPage', name: `Page ${i}` }],
    canonicalStatus: 200,
    ttfbMs: 42,
    fetchedAt: 1_700_000_000_000 + i,
    analysis: {
      canonicals: [`https://example.test/page-${i}`],
      edges: [
        { target: `https://example.test/page-${(i + 1) % count}`, rel: null, nofollow: false, text: 'next' },
      ],
      edgesTruncated: false,
      optionalUndefined: undefined as unknown as string,
    },
  }));
}

describe('SEO cloudCrawlRows cost contract (W88-P6 W6)', () => {
  it('projects crawl pages without JSON.parse round-trips while preserving exact schema-valid output', () => {
    const pages = makePages(120);
    const links = new Map<string, Set<string>>([
      ['https://example.test/page-0', new Set(['https://example.test/page-1'])],
    ]);
    const record = createCrawlRecord(
      'crawl-w88',
      {
        trigger: 'manual',
        environmentId: null,
        deploymentId: null,
        receiptRevision: null,
        deploymentObservedAt: null,
        commitSha: null,
        servingUrl: 'https://example.test/',
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_005_000,
      },
      {
        state: 'succeeded',
        failureCode: null,
        discovery: 'sitemap',
        sitemapStatus: 'ok',
        truncated: false,
        robots: null,
        llms: null,
        pages: pages as never,
        links,
      },
    );

    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const rows = cloudCrawlRows(record);
      expect(rows).toHaveLength(1 + 120 + 1);
      expect(parseSpy).toHaveBeenCalledTimes(0);

      // Verify schema equivalence & undefined stripping on sample rows
      expect(growthRowSchema.parse(rows[0])).toEqual(rows[0]);
      expect(growthRowSchema.parse(rows[1])).toEqual(rows[1]);
      const pageValue = (rows[1]!.value as { page: { analysis?: Record<string, unknown> } }).page;
      expect(pageValue.analysis).toBeDefined();
      expect('optionalUndefined' in pageValue.analysis!).toBe(false);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
