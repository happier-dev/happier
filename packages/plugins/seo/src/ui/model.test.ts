import { describe, expect, it } from 'vitest';
import { seoCheck } from '../checkRegistry.js';
import {
  auditIssues,
  chartDays,
  comparisonWindow,
  crawlRows,
  deployMarkers,
  diffBanners,
  fixCriticalIntent,
  fixIssueIntent,
  formatCompact,
  formatDay,
  formatMoment,
  searchDay,
  growthView,
  overviewKpis,
  queryRow,
  searchPageRow,
  shareTags,
  siteHealth,
  siteRows,
} from './model.js';
import type { SeoReport } from '../gsc.js';
import { formatPercent } from './sources.js';
import { formatSpeed } from './speedModel.js';
import { ENGLISH_WORDS } from './words.js';
import {
  AUDIT,
  CARD_PAGES,
  CRAWLS,
  DEPLOY_CRITICAL,
  DEPLOY_LABELS,
  FATHOM,
  NOW,
  REPORT,
  SITES,
} from './fixtures.testSupport.js';

it('uses the local date and clock for moments, and preserves Search Console dates', () => {
  const localMidnight = new Date(2026, 11, 28, 0, 0);
  const localMorning = new Date(2026, 11, 28, 0, 24);
  const localYesterday = new Date(2026, 11, 27, 23, 24);
  expect(formatMoment(+localMorning, +localMidnight, { ...ENGLISH_WORDS, locale: 'en-GB' })).toBe('Today, 00:24');
  expect(formatMoment(+localYesterday, +localMidnight, { ...ENGLISH_WORDS, locale: 'en-GB' })).not.toContain('Today');
  expect(formatDay('2026-12-28', 'en-GB')).toBe('28 Dec');
  expect(searchDay(Date.parse('2026-12-28T02:00:00Z'))).toBe('2026-12-27');
});

describe('the Overview numbers', () => {
  it('writes every number in the language of the App', () => {
    const french = { ...ENGLISH_WORDS, locale: 'fr' };
    const plain = (value: string | null | undefined) => value?.replace(/[\u00a0\u202f]/gu, ' ');
    expect(overviewKpis(REPORT.daily, '28d', french).map(kpi => plain(kpi.value))).toEqual(['11,7k', '462k', '2,5 %', '14,3']);
    const row = { key: 'k', clicks: 12_345, impressions: 1_250, ctr: 0.0264, position: 8.6 } as unknown as SeoReport['queries'][number];
    expect(queryRow(row, { volume: 2_900, difficulty: 41 } as never, french)).toMatchObject({ position: '8,6', impressions: '1,3k', volume: '2,9k/mo' });
    expect(searchPageRow(row, undefined, french).fact).toBe('2,6% CTR');
    expect(plain(growthView(REPORT, { filters: { minImpressions: null, maxDifficulty: null } }, french).siteCtr)).toMatch(/^\d+,\d %$/u);
    expect(plain(formatPercent(0.0264, 'fr'))).toBe('2,6 %');
    expect([formatSpeed('lcp', 2_100, 'fr'), formatSpeed('lcp', 12_340, 'fr'), formatSpeed('cls', 0.1, 'fr'), formatSpeed('inp', 258, 'fr')])
      .toEqual(['2,1 s', '12,3 s', '0,10', '258 ms']);
    expect([formatSpeed('lcp', 2_100), formatSpeed('lcp', 3_000), formatSpeed('lcp', 2_340), formatPercent(0.0264)])
      .toEqual(['2.1 s', '3.0 s', '2.34 s', '2.6%']);
  });

  it('calls a change that shows as zero neither better nor worse', () => {
    const daily = Array.from({ length: 56 }, (_, index) => ({
      date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
      clicks: 1_000 + (index < 28 ? 1 : 0), impressions: 10_000, ctr: 0.1, position: index < 28 ? 8.6 : 8.64,
    }));
    expect(overviewKpis(daily, '28d').map(kpi => [kpi.change, kpi.improved]))
      .toEqual([['0%', null], ['0%', null], ['0.0 pt', null], ['0.0', null]]);
  });

  it('totals the last 28 final days against the 28 before', () => {
    const kpis = overviewKpis(REPORT.daily, '28d');
    expect(
      kpis.map((kpi) => [kpi.id, kpi.value, kpi.change, kpi.improved]),
    ).toEqual([
      ['clicks', '11.7k', '18%', true],
      ['impressions', '462k', '9%', true],
      ['ctr', '2.5%', '0.2 pt', true],
      ['position', '14.3', '1.8', true],
    ]);
    expect(kpis[0]!.spark).toHaveLength(28);
  });

  it.each([
    ['7d', 7, '70'],
    ['16m', 486, '4.9k'],
  ] as const)('compares %s only once both windows have final data', (period, days, clicks) => {
    const daily = Array.from({ length: 2 * days }, (_, index) => ({
      date: new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10),
      clicks: 10, impressions: 100, ctr: 0.1, position: 4,
    }));
    const partial = daily.slice(0, days + 1);
    expect(comparisonWindow(partial, period)).toBeNull();
    const kpis = overviewKpis(partial, period);
    expect(kpis[0]!.value).toBe(clicks);
    expect(kpis.map(kpi => kpi.change)).toEqual([null, null, null, null]);
    expect(comparisonWindow(daily, period)).not.toBeNull();
    expect(overviewKpis(daily, period).map(kpi => kpi.change)).toEqual(['0%', '0%', '0.0 pt', '0.0']);
    // A final day without rows for the selected country stays missing.
    const sparse = daily.filter((_, index) => index % 2 === 0);
    expect(overviewKpis(sparse, period, undefined, daily)[0]!.spark).toContain(null);
    expect(overviewKpis([], period, undefined, daily).map(kpi => kpi.change)).toEqual([null, null, null, null]);
  });

  it('places each deploy on the Search Console day it falls on, inside the plotted days only', () => {
    const days = chartDays(REPORT.daily, '28d');
    const markers = deployMarkers(REPORT, days, {
      labels: DEPLOY_LABELS,
      critical: DEPLOY_CRITICAL,
      now: NOW,
    });
    expect(
      markers.map((marker) => [
        marker.version,
        days[marker.day]!.id,
        marker.critical,
      ]),
    ).toEqual([
      ['v1.40', '2026-11-05', 0],
      ['v1.41', '2026-11-12', 3],
      ['v1.42', '2026-11-26', 3],
    ]);
    expect(markers[1]).toMatchObject({
      title: 'Pricing redesign',
      commit: '9c1e07b',
    });
    // v1.42's after-window runs past the last final day: no comparison rather than a partial one.
    expect(markers[2]!.impressionsChange).toBeNull();
    expect(
      deployMarkers(REPORT, chartDays(REPORT.daily, '7d'), { now: NOW }).map(
        (marker) => marker.version,
      ),
    ).toEqual(['4f2a91c']);
  });
});

describe('audit issues', () => {
  const issues = auditIssues(AUDIT);

  it('merges per-page findings into one issue per check, most severe first, extension checks carrying their source', () => {
    expect(
      issues
        .slice(0, 3)
        .map((issue) => [issue.severity, issue.title, issue.pages.length]),
    ).toEqual([
      ['Critical', 'Broken pages', 2],
      ['Critical', 'Hidden from search', 1],
      ['Warning', 'No social card', 6],
    ]);
    expect(
      issues.find((issue) => issue.code === 'gsc_keyword_cannibalization'),
    ).toMatchObject({ source: 'DataForSEO', severity: 'Warning' });
    expect(issues.filter((issue) => issue.severity === 'Info')).toHaveLength(2);
  });

  it('explains a built-in redirect finding and keeps contributed findings readable', () => {
    const urls = ['https://example.test/old', 'https://example.test/new'];
    const findings = auditIssues({
      ...AUDIT,
      findings: [{ code: 'redirect_chain', kind: 'review', severity: 'Warning', message: 'Redirect chain observed.', urls }],
      extensions: [{ code: 'custom_check', kind: 'review', severity: 'Info', message: 'Custom advice.', urls, source: 'Example integration' }],
    });
    expect(findings).toEqual([
      expect.objectContaining({ code: 'redirect_chain', reason: expect.any(String), pages: urls }),
      expect.objectContaining({ code: 'custom_check', title: 'Custom advice.', reason: null, source: 'Example integration' }),
    ]);
  });

  it('says site health from the latest crawl without counting a page twice', () => {
    const health = siteHealth(AUDIT, issues)!;
    expect(health).toMatchObject({
      total: 412,
      indexable: 398,
      critical: 3,
      criticalIssues: 2,
    });
    expect(
      health.fine + health.warnings + health.critical + health.excluded,
    ).toBe(412);
    expect(health.top.map((issue) => issue.code)).toEqual([
      'http_error',
      'noindex',
    ]);
    expect(
      siteHealth({ crawl: null, findings: [], extensions: [] }, []),
    ).toBeNull();
  });

  it('counts redirect hops as exclusions and gives overlapping findings the effective severity', () => {
    const urls = ['https://example.test/first', 'https://example.test/hop', 'https://example.test/target'];
    const audit: typeof AUDIT = {
      ...AUDIT,
      crawl: { ...CRAWLS[0]!, pagesTotal: 3, pages2xx: 1, pagesNoindex: 0 },
      extensions: [],
      findings: [{
        code: 'redirect_chain', kind: 'review', severity: 'Warning', message: 'Redirect chain observed.', urls,
        evidence: urls.map((url, index) => ({ kind: 'page', url, statusCode: index === 2 ? 200 : 301 })),
      }],
    };
    const findings = auditIssues(audit);
    expect(findings[0]!.pages).toEqual(urls);
    expect(siteHealth(audit, findings)).toMatchObject({ warnings: 1, critical: 0, excluded: 2, fine: 0 });
    const overlap: typeof AUDIT = { ...audit, findings: [...audit.findings, {
      code: 'missing_title', kind: 'review', severity: 'Critical', message: 'Title missing.', urls: urls.slice(-1),
      evidence: [{ kind: 'page', url: urls[2]!, statusCode: 200 }],
    }] };
    expect(siteHealth(overlap, auditIssues(overlap))).toMatchObject({ warnings: 0, critical: 1, excluded: 2, fine: 0 });
  });

  it('reads which card tags the affected pages send', () => {
    expect(
      shareTags(CARD_PAGES).map((row) => [row.tag, row.reading, row.count]),
    ).toEqual([
      ['og:image', 'Missing', '6 of 6'],
      ['og:description', 'Missing', '4 of 6'],
      ['twitter:card', 'Falls back to summary', '6 of 6'],
      ['og:title', 'Present', '6 of 6'],
    ]);
  });

  it('hands only the selected page to branded Open Graph remediation', () => {
    const issue = issues.find(({ code }) => code === 'missing_og_card')!;
    const page = 'https://fathom.dev/integrations/linear';
    const intent = fixIssueIntent({ name: FATHOM.displayName }, issue, [page]);
    expect(intent.skill).toBe('seo-growth');
    expect(intent.prompt.split(page)).toHaveLength(2);
    expect(intent.prompt).not.toContain('https://fathom.dev/integrations/jira');
    expect(intent.prompt).toContain('happier.design');
    expect(intent.prompt).toContain('DESIGN.md');
    expect(intent.prompt).toContain('og:image');
    expect(intent.prompt).toMatch(/public asset URL/i);
  });

  it('asks the agent through the seo-growth skill with the issue and its pages', () => {
    const intent = fixIssueIntent({ name: FATHOM.displayName }, issues[2]!);
    expect(intent.skill).toBe('seo-growth');
    expect(intent.prompt).toContain('https://fathom.dev/integrations/linear');
  });

  it('tells the agent which site it is, what is wrong and what to change', () => {
    const issue = issues.find(({ code }) => code === 'noindex')!;
    const check = seoCheck('noindex')!;
    for (const { prompt } of [fixIssueIntent({ name: FATHOM.displayName }, issue), fixCriticalIntent({ name: FATHOM.displayName }, [issue])]) {
      expect(prompt).toContain(FATHOM.displayName);
      expect(prompt).not.toContain(FATHOM.id);
      expect(prompt).toContain(check.why);
      expect(prompt).toContain(check.fix);
    }
  });
});

describe('sites, crawls and banners', () => {
  it('gives each column row its one quiet fact', () => {
    expect(
      siteRows(SITES, { [FATHOM.id]: 3 }).map((row) => [
        row.name,
        row.mark,
        row.state?.text,
        row.state?.tone,
      ]),
    ).toEqual([
      ['fathom.dev', 'F', '3 critical', 'danger'],
      ['docs.fathom.dev', 'D', 'Weekly crawl', 'secondary'],
      ['adalin.dev', 'A', 'No Search Console', 'secondary'],
    ]);
  });

  it('names deploy crawls by their version and says failures in words', () => {
    const rows = crawlRows(
      [
        ...CRAWLS,
        {
          ...CRAWLS[0]!,
          crawlId: 'crawl-failed',
          state: 'failed',
          failureCode: 'site_unreachable',
        },
      ],
      { labels: DEPLOY_LABELS, critical: DEPLOY_CRITICAL, now: NOW },
    );
    expect(rows[0]).toMatchObject({
      title: 'After v1.42 deploy',
      subtitle: expect.stringContaining(' · 412 pages · 4f2a91c'),
      state: { text: '3 critical' },
    });
    expect(rows[1]!.title).toBe('Scheduled crawl');
    expect(rows[3]!.state).toEqual({ text: 'No changes', tone: 'secondary' });
    expect(rows[4]!.state).toEqual({
      text: 'Site did not answer',
      tone: 'danger',
    });
  });

  it('says a pruned crawl as kept-no-longer, never as zero changes', () => {
    expect(
      diffBanners(['detail_pruned', 'unknown']).map((banner) => banner.title),
    ).toEqual(['Page detail for this older crawl is no longer kept']);
  });

  it('says after how many pages a crawl stopped, also when the site has a sitemap', () => {
    expect(diffBanners(['truncated'], undefined, 5_000)).toMatchObject([{
      title: 'Crawl stopped at the page limit',
      description: 'Pages read: 5,000. The comparison may leave out others.',
    }]);
  });
});

describe('Growth', () => {
  it('applies the impressions and difficulty filters, difficulty only when keyword metrics are present', () => {
    const all = growthView(REPORT, {
      filters: { minImpressions: null, maxDifficulty: null },
    });
    expect(all.closeToPageOneTotal).toBe(7);
    expect(all.keywordMetrics).toBe(false);
    const filtered = growthView(REPORT, {
      filters: { minImpressions: 1_000, maxDifficulty: 40 },
      keywordMetrics: {
        'codebase search tool': { volume: 2_900, difficulty: 41 },
        'search github repos by meaning': { volume: 720, difficulty: 33 },
      },
    });
    expect(
      filtered.closeToPageOne.map((row) => [
        row.query,
        row.volume,
        row.difficulty,
      ]),
    ).toEqual([['search github repos by meaning', '720/mo', 33]]);
    expect(all.lowCtr[0]).toMatchObject({
      path: '/blog/grep-is-not-enough',
      fact: '0.4% CTR',
    });
  });

  it('formats counts compactly', () => {
    expect([
      formatCompact(11_700),
      formatCompact(462_000),
      formatCompact(948),
      formatCompact(1_250_000),
    ]).toEqual(['11.7k', '462k', '948', '1.3M']);
  });
});
