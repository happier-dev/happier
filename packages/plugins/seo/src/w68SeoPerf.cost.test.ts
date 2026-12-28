import { afterEach, describe, expect, it, vi } from "vitest";

import { createCrawlRecord, type CrawlHeader } from "./crawlRepository.js";
import { indexNowReceipts, type SeoIndexNowReceiptRow } from "./ui/crawlModel.js";
type SeoDeployRef = Parameters<typeof indexNowReceipts>[1][number];
import { formatCount } from "./ui/sources.js";
import { queryRow, type SeoReport } from "./ui/model.js";
import { reportSearch } from "./gsc.js";
import type { Page } from "./crawler.js";
import type { Site } from "./sites.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makePageWithEdges(edgeCount: number): Page {
  return {
    url: "https://example.com/pricing",
    statusCode: 200,
    fetchError: null,
    redirectUrl: null,
    title: "Pricing",
    metaDescription: "Simple pricing",
    canonicalUrl: "https://example.com/pricing",
    h1: "Pricing",
    robotsMeta: null,
    inSitemap: true,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    schemaTypes: [],
    jsonLd: [],
    canonicalStatus: 200,
    ttfbMs: 42,
    fetchedAt: 1_700_000_000_000,
    analysis: {
      canonicals: ["https://example.com/pricing"],
      hreflang: [],
      edges: Array.from({ length: edgeCount }, (_, i) => ({
        target: `https://example.com/p/${i}`,
        rel: null,
        anchor: `Link ${i}`,
        inMain: i % 2 === 0,
      })),
      emptyShell: false,
      schemaIssues: [],
      contentDigest: "abc123",
      fingerprint: 42,
    },
  };
}

describe("W68-PLUGINS-CHAN-P7 SEO performance cost contracts", () => {
  it("createCrawlRecord avoids O(E^2) JSON serialization and per-edge TextEncoder construction", () => {
    const fittingPage = makePageWithEdges(40);
    const overflowingPage = makePageWithEdges(250);
    const header: CrawlHeader = {
      trigger: "manual",
      environmentId: null,
      deploymentId: null,
      receiptRevision: null,
      deploymentObservedAt: null,
      commitSha: null,
      servingUrl: "https://example.com",
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_001_000,
    };

    const OrigEncoder = globalThis.TextEncoder;
    let encoderCalls = 0;
    vi.stubGlobal("TextEncoder", vi.fn(function (this: unknown) {
      encoderCalls += 1;
      return new OrigEncoder();
    }));
    const stringifySpy = vi.spyOn(JSON, "stringify");

    const record = createCrawlRecord("crawl-1", header, {
      state: "succeeded",
      failureCode: null,
      discovery: "sitemap",
      sitemapStatus: "present",
      truncated: false,
      robots: null,
      llms: null,
      pages: [fittingPage, overflowingPage],
      links: [],
    });

    expect(record.pages).toHaveLength(2);
    expect(record.pages[0]?.analysis?.edges).toHaveLength(40);
    expect(record.pages[0]?.analysis?.edgesTruncated).toBeUndefined();
    const retainedEdges = record.pages[1]!.analysis!.edges!;
    expect(retainedEdges.length).toBeGreaterThan(0);
    expect(retainedEdges).toEqual(overflowingPage.analysis!.edges!.slice(0, retainedEdges.length));
    expect(retainedEdges.length).toBeLessThan(overflowingPage.analysis!.edges!.length);
    expect(record.pages[1]?.analysis?.edgesTruncated).toBe(true);
    // On HEAD: constructs 103 TextEncoders (40 + 63) and calls JSON.stringify >= 412 times.
    // After: 0 TextEncoders and O(1) + O(log E) JSON.stringify calls (<= 48).
    expect(encoderCalls).toBe(0);
    expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(48);
  });

  it("indexNowReceipts indexes deploys once instead of O(R*D) linear deploys.find scans", () => {
    let deployIdReads = 0;
    const deploys: SeoDeployRef[] = Array.from({ length: 60 }, (_, i) => {
      const id = `dep-${i}`;
      return {
        get deploymentId() {
          deployIdReads += 1;
          return id;
        },
        commitSha: `abcdef012345${i}`,
        startedAt: 1_700_000_000_000 + i * 1_000,
        deploymentObservedAt: 1_700_000_000_500 + i * 1_000,
      };
    });
    const rows: SeoIndexNowReceiptRow[] = Array.from({ length: 180 }, (_, i) => ({
      key: `dep-${i % 60}`,
      deploymentId: `dep-${i % 60}`,
      host: `host-${Math.floor(i / 60)}.example`,
      status: "submitted",
      submitted: 10,
      total: 10,
      httpStatus: 200,
    }));

    const receipts = indexNowReceipts(rows, deploys);
    expect(receipts).toHaveLength(60);
    expect(receipts[0]?.hosts).toHaveLength(3);
    // On HEAD: deploys.find runs twice per receipt (~3660 getter reads); indexed Map reads each deploy once (60).
    expect(deployIdReads).toBeLessThanOrEqual(80);
  });

  it("queryRow and formatCount use cached Hermes-safe Intl.NumberFormat instead of per-call toLocaleString", () => {
    const toLocaleSpy = vi.spyOn(Number.prototype, "toLocaleString");
    const row = {
      key: "happier cli",
      clicks: 12_345,
      impressions: 98_765,
      ctr: 0.125,
      position: 4.2,
    } as unknown as SeoReport["queries"][number];

    for (let i = 0; i < 100; i += 1) {
      expect(queryRow(row).clicks).toBe("12,345");
      expect(formatCount(12_345)).toBe("12,345");
    }
    // On HEAD: calls Number.prototype.toLocaleString 200 times.
    expect(toLocaleSpy).toHaveBeenCalledTimes(0);

    // Hermes safety: resets cache on constructor swap and degrades safely when Intl.NumberFormat is absent.
    const OrigNF = Intl.NumberFormat;
    let swappedCount = 0;
    const SwappedNF = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      swappedCount += 1;
      return new OrigNF(...args);
    } as unknown as typeof Intl.NumberFormat;
    vi.stubGlobal("Intl", { ...Intl, NumberFormat: SwappedNF });
    expect(formatCount(12_345)).toBe("12,345");
    expect(formatCount(98_765)).toBe("98,765");
    expect(swappedCount).toBe(1);
    vi.stubGlobal("Intl", undefined);
    expect(formatCount(12_345)).toBe("12345");
  });

  it("reportSearch overlaps independent database dimension/daily/unobserved/deploy queries", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("AS latest") || sql.includes("MAX(")) return [{ latest: "2026-12-01" }];
        if (sql.includes("SELECT property FROM")) return [{ property: "sc-domain:example.com" }];
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return [];
      }),
      execute: vi.fn(),
      transaction: vi.fn(),
    } as unknown as Parameters<typeof reportSearch>[2];
    const site: Site = {
      id: "site-1",
      displayName: "Example",
      baseUrl: "https://example.com",
      serverId: "srv-1",
      homeMachineId: "m-1",
      environmentId: null,
      gscProperty: "sc-domain:example.com",
      gscConnectedAccountId: "acct-1",
      noSitemapPageLimit: 50,
      createdAt: 0,
      updatedAt: 0,
    };
    const context = {
      signal: new AbortController().signal,
      services: {
        connectedAccounts: { materialize: vi.fn() },
        http: { request: vi.fn() },
      },
    } as unknown as Parameters<typeof reportSearch>[1];

    await reportSearch({ siteId: "site-1" }, context, db, site);
    // On HEAD: daily, queries, pages, unobserved, deploys execute serially (maxInFlight === 1).
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
