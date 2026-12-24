/**
 * Lab-like fixtures (Growth Pack lab R3, fathom.dev) in the exact shapes the SEO Actions return, so composition tests
 * and specimens run the real view model over realistic data.
 */
import type { Site } from '../sites.js';
import type { SeoAuditRead, SeoBot, SeoCrawl, SeoDiff, SeoReport } from './model.js';

export const NOW = Date.UTC(2026, 11, 2, 19, 42);
const at = (date: string, time = '11:42') => Date.parse(`${date}T${time}:00Z`);

export const FATHOM: Site = {
  id: 'site-fathom',
  displayName: 'fathom.dev',
  baseUrl: 'https://fathom.dev/',
  homeMachineId: 'machine-dev-box-2',
  serverId: 'server-main',
  environmentId: 'env-production',
  gscProperty: 'sc-domain:fathom.dev',
  gscConnectedAccountId: 'gsc-fathom',
  noSitemapPageLimit: 500,
  createdAt: at('2026-09-01'),
  updatedAt: at('2026-11-26'),
};
export const SITES: readonly Site[] = [
  FATHOM,
  {
    ...FATHOM,
    id: 'site-docs',
    displayName: 'docs.fathom.dev',
    baseUrl: 'https://docs.fathom.dev/',
    environmentId: null,
  },
  {
    ...FATHOM,
    id: 'site-adalin',
    displayName: 'adalin.dev',
    baseUrl: 'https://adalin.dev/',
    gscProperty: null,
    gscConnectedAccountId: null,
  },
];

const crawl = (
  over: Partial<SeoCrawl> & Pick<SeoCrawl, 'crawlId' | 'startedAt'>,
): SeoCrawl => ({
  siteId: FATHOM.id,
  trigger: 'deploy',
  environmentId: 'env-production',
  deploymentId: null,
  receiptRevision: 1,
  deploymentObservedAt: null,
  commitSha: null,
  servingUrl: FATHOM.baseUrl,
  discovery: 'sitemap',
  sitemapStatus: 'present',
  truncated: false,
  state: 'succeeded',
  failureCode: null,
  finishedAt: null,
  pagesTotal: 412,
  pages2xx: 405,
  pages3xx: 3,
  pages4xx: 2,
  pages5xx: 0,
  pagesFetchError: 0,
  pagesNoindex: 7,
  ...over,
});
export const CRAWLS: readonly SeoCrawl[] = [
  crawl({
    crawlId: 'crawl-142',
    startedAt: at('2026-12-02', '11:40'),
    deploymentId: 'dpl-142',
    commitSha: '4f2a91c0d1e',
  }),
  crawl({
    crawlId: 'crawl-weekly',
    startedAt: at('2026-11-29', '06:00'),
    trigger: 'schedule',
    pagesTotal: 409,
  }),
  crawl({
    crawlId: 'crawl-141',
    startedAt: at('2026-11-12', '14:05'),
    deploymentId: 'dpl-141',
    commitSha: '9c1e07b5aa2',
    pagesTotal: 404,
  }),
  crawl({
    crawlId: 'crawl-140',
    startedAt: at('2026-11-05', '10:12'),
    deploymentId: 'dpl-140',
    commitSha: '2d8b41e3f40',
    pagesTotal: 398,
  }),
];
export const DEPLOY_LABELS = {
  'dpl-142': { version: 'v1.42', title: 'Search filters' },
  'dpl-141': { version: 'v1.41', title: 'Pricing redesign' },
  'dpl-140': { version: 'v1.40', title: 'Docs search' },
} as const;
export const DEPLOY_CRITICAL = {
  'crawl-142': 3,
  'crawl-weekly': 3,
  'crawl-141': 3,
  'crawl-140': 0,
} as const;

/** 56 final days (Oct 5 – Nov 29): 11.7k clicks and 462k impressions in the last 28. */
function days() {
  const rows: SeoReport['daily'][number][] = [];
  for (let index = 0; index < 56; index++) {
    const date = new Date(Date.UTC(2026, 9, 5) + index * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const recent = index >= 28;
    // A weekly rhythm that sums to zero over each 28-day window, so the totals are the lab's.
    const wave = Math.sin((2 * Math.PI * index) / 7) * 60;
    const clicks = Math.round((recent ? 418 : 354) + wave);
    const impressions = Math.round((recent ? 16_500 : 15_138) + wave * 30);
    rows.push({
      date,
      clicks,
      impressions,
      ctr: clicks / impressions,
      position: recent ? 14.3 : 16.1,
    });
  }
  return rows;
}

const query = (
  key: string,
  position: number,
  impressions: number,
  clicks: number,
) => ({
  key,
  position,
  impressions,
  clicks,
  ctr: clicks / impressions,
  windowStart: '2026-11-02',
  windowEnd: '2026-11-29',
  incomplete: false,
});
const page = (path: string, impressions: number, ctr: number) => ({
  key: `https://fathom.dev${path}`,
  position: 9,
  impressions,
  clicks: Math.round(impressions * ctr),
  ctr,
  windowStart: '2026-11-02',
  windowEnd: '2026-11-29',
  incomplete: false,
});
const strikingDistance = [
  query('codebase search tool', 8.4, 12_100, 96),
  query('sourcegraph alternative', 9.3, 6_800, 51),
  query('semantic code search', 11.2, 9_400, 38),
  query('search github repos by meaning', 6.1, 4_000, 61),
  query('monorepo code search', 14.7, 3_200, 9),
  query('find function across repositories', 17.9, 2_600, 4),
  query('code search api', 19.2, 640, 2),
];
const lowCtr = [
  page('/blog/grep-is-not-enough', 31_400, 0.004),
  page('/docs/self-hosting', 18_900, 0.007),
  page('/compare/sourcegraph', 9_200, 0.009),
];

export const REPORT: SeoReport = {
  daily: days(),
  latestFinalDate: '2026-11-29',
  queries: strikingDistance,
  pages: [...lowCtr, page('/', 120_000, 0.03)],
  deploys: [
    {
      crawlId: 'crawl-140',
      deploymentId: 'dpl-140',
      startedAt: at('2026-11-05', '18:12'),
      commitSha: '2d8b41e3f40',
      impressionsChange: null,
      finishedAt: null,
      deploymentObservedAt: null,
    },
    {
      crawlId: 'crawl-141',
      deploymentId: 'dpl-141',
      startedAt: at('2026-11-12', '22:05'),
      commitSha: '9c1e07b5aa2',
      impressionsChange: 9,
      finishedAt: null,
      deploymentObservedAt: null,
    },
    {
      crawlId: 'crawl-142',
      deploymentId: 'dpl-142',
      startedAt: at('2026-11-26', '19:40'),
      commitSha: '4f2a91c0d1e',
      impressionsChange: null,
      finishedAt: null,
      deploymentObservedAt: null,
    },
  ],
  opportunities: {
    strikingDistance,
    lowCtr,
    zeroImpressions: [
      'https://fathom.dev/integrations/jira',
      'https://fathom.dev/customers/kite-labs',
      'https://fathom.dev/docs/cli/flags',
    ],
    notInTopRows: [],
    zeroImpressionsCoverage: 'reported_top_rows',
  },
  deployComparison: null,
};

const finding = (
  code: string,
  severity: 'Critical' | 'Warning' | 'Info',
  paths: readonly string[],
  kind: 'fix' | 'review' = 'fix',
) => ({
  code,
  kind,
  severity,
  message: code,
  urls: paths.map((path) => `https://fathom.dev${path}`),
});
export const SOCIAL_PATHS = [
  '/integrations/linear',
  '/integrations/jira',
  '/integrations/slack',
  '/security',
  '/customers/arcadia',
  '/customers/kite-labs',
];
export const BOTS = [
      { agent: 'OAI-SearchBot', purpose: 'ai_search', allowed: false },
      { agent: 'Claude-SearchBot', purpose: 'ai_search', allowed: true },
      { agent: 'PerplexityBot', purpose: 'ai_search', allowed: true },
      { agent: 'GPTBot', purpose: 'training', allowed: false },
    ] satisfies SeoBot[];
export const AUDIT: SeoAuditRead = {
  crawl: CRAWLS[0]!,
  sourceErrors: [],
  robots: {
    status: 'present',
    bots: [...BOTS],
  },
  llms: null,
  detailPruned: false,
  graphCoverage: { status: 'observed', unobservedTargets: 0 },
  analysis: { status: 'done', edgeEvidenceComplete: true, pages: [] },
  findings: [
    finding('noindex', 'Critical', ['/pricing']),
    finding('http_error', 'Critical', ['/docs/webhooks', '/docs/legacy-api']),
    ...SOCIAL_PATHS.map((path) =>
      finding('missing_og_card', 'Warning', [path], 'review'),
    ),
    finding('missing_meta_description', 'Warning', [
      '/security',
      '/changelog',
      '/about',
      '/careers',
    ]),
    finding('duplicate_title', 'Warning', [
      '/blog',
      '/blog/page/2',
      '/blog/page/3',
    ]),
    finding('retired_schema', 'Info', ['/docs/faq'], 'review'),
    finding('no_static_json_ld', 'Info', ['/', '/pricing'], 'review'),
  ],
  extensions: [
    {
      ...finding('ai_answer_missing', 'Warning', [
        '/docs',
        '/docs/install',
        '/docs/search',
        '/docs/api',
        '/docs/cli',
      ]),
      message: 'Not quotable by AI search',
      source: 'AI Search',
    },
    {
      ...finding('gsc_keyword_cannibalization', 'Warning', [
        '/pricing',
        '/compare/plans',
      ]),
      source: 'DataForSEO',
    },
  ],
};

export const CARD_PAGES = SOCIAL_PATHS.map((path, index) => ({
  url: `https://fathom.dev${path}`,
  title: 'Fathom',
  metaDescription: null,
  ogTitle: 'Fathom',
  ogDescription:
    index < 2 ? 'Jump from any issue to the code it touches' : null,
  ogImage: null,
}));

export const DIFF: SeoDiff = {
  crawlId: 'crawl-141',
  previousCrawlId: 'crawl-140',
  banners: [],
  counts: { critical: 3, warning: 2, info: 14 },
  nextCursor: null,
  changes: [
    {
      code: 'became_noindex',
      severity: 'Critical',
      url: 'https://fathom.dev/pricing',
      previous: null,
      current: null,
    },
    {
      code: 'became_error',
      severity: 'Critical',
      url: 'https://fathom.dev/docs/webhooks',
      previous: null,
      current: null,
    },
    {
      code: 'title_changed',
      severity: 'Warning',
      url: 'https://fathom.dev/features',
      previous: null,
      current: null,
    },
    {
      code: 'page_added',
      severity: 'Info',
      url: 'https://fathom.dev/changelog/1-41',
      previous: null,
      current: null,
    },
  ],
};
