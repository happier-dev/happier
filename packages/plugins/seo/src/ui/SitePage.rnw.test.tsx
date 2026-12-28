// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoFirstRun, SeoSitePage } from './SitePage.js';
import {
  SeoDeployPopoverBody,
  SeoOverview,
  type SeoOverviewHistory,
  type SeoOverviewProps,
} from './Overview.js';
import {
  auditIssues,
  chartDays,
  crawlRows,
  deployMarkers,
  overviewKpis,
  siteHeader,
  siteHealth,
} from './model.js';
import {
  AUDIT,
  CRAWLS,
  DEPLOY_CRITICAL,
  DEPLOY_LABELS,
  FATHOM,
  NOW,
  REPORT,
} from './fixtures.testSupport.js';
import { mountSeo, type MountedSeo } from './mount.test-support.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

const header = siteHeader(FATHOM, {
  environmentName: 'Production',
  projectName: 'fathom-web',
  machineName: 'dev-box-2',
  machineOnline: true,
  latestFinalDate: REPORT.latestFinalDate,
});
const issues = auditIssues(AUDIT);
const days = chartDays(REPORT.daily, '28d');
const ready: SeoOverviewHistory = {
  kind: 'ready',
  kpis: overviewKpis(REPORT.daily, '28d'),
  days,
  markers: deployMarkers(REPORT, days, {
    labels: DEPLOY_LABELS,
    critical: DEPLOY_CRITICAL,
    now: NOW,
  }),
  finalThrough: 'Sun, Nov 29',
  health: siteHealth(AUDIT, issues),
  healthLine: 'From the crawl after v1.42, today at 11:40. 412 pages.',
  crawls: crawlRows(CRAWLS, {
    labels: DEPLOY_LABELS,
    critical: DEPLOY_CRITICAL,
    now: NOW,
  }),
};

function overview(over: Partial<SeoOverviewProps> = {}): SeoOverviewProps {
  return {
    period: '28d',
    onPeriodChange: vi.fn(),
    device: 'all',
    onDeviceChange: vi.fn(),
    history: ready,
    running: null,
    onOpenDeployDiff: vi.fn(),
    onOpenAudit: vi.fn(),
    onOpenIssue: vi.fn(),
    onOpenCrawl: vi.fn(),
    onFixCritical: vi.fn(),
    onRecrawl: vi.fn(),
    ...over,
  };
}

function page(props: SeoOverviewProps, onCrawlNow = vi.fn()) {
  return () => (
    <SeoSitePage
      header={header}
      tab="overview"
      onTabChange={() => {}}
      onCrawlNow={onCrawlNow}
      crawling={props.running !== null}
      menu={[]}
      overview={<SeoOverview {...props} />}
      audit={null}
      growth={null}
    />
  );
}

describe('the site page', () => {
  it('leads with the site, its facts and the three tabs; Overview reads the numbers, chart, health and crawls', async () => {
    const onCrawlNow = vi.fn();
    mounted = await mountSeo(page(overview(), onCrawlNow));
    const text = mounted.text();
    for (const fact of [
      'fathom.dev',
      'Production · fathom-web',
      'History on dev-box-2',
      'Search Console through Nov 29',
      'Overview',
      'Audit',
      'Growth',
      '11.7k',
      '462k',
      '2.5%',
      '14.3',
      'Final data through Sun, Nov 29',
      'Site health',
      '398',
      'Crawls and deploys',
      'After v1.42 deploy',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('Crawl now');
    expect(onCrawlNow).toHaveBeenCalledTimes(1);
  });

  it('only offers switches for the Clicks and Impressions series', async () => {
    mounted = await mountSeo(page(overview()));
    const search = mounted.byTestId('seo-search-card')!;
    const switches = [...search.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(switches.map(tile => tile.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/^Clicks /), expect.stringMatching(/^Impressions /),
    ]);
    for (const [id, value] of [['ctr', '2.5%'], ['position', '14.3']]) {
      const tile = mounted.byTestId(`seo-kpi-${id}`);
      expect(tile?.textContent).toContain(value);
      expect(tile?.querySelector('[aria-hidden="true"]')).not.toBeNull();
    }
    const plotNames = () => mounted!.byTestId('seo-overview-chart')?.getAttribute('aria-label')?.split('; ').at(-1);
    await act(async () => switches[0]!.click());
    expect(switches[0]?.getAttribute('aria-checked')).toBe('false');
    expect(plotNames()).toMatch(/Impressions [\d,.]+/);
    expect(plotNames()).not.toMatch(/Clicks [\d,.]+/);
    await act(async () => switches[1]!.click());
    expect(switches[1]?.getAttribute('aria-checked')).toBe('false');
    expect(mounted.byTestId('seo-overview-chart')).toBeNull();
    await act(async () => switches[0]!.click());
    expect(plotNames()).toMatch(/Clicks [\d,.]+/);
    expect(plotNames()).not.toMatch(/Impressions [\d,.]+/);
  });

  it('marks each deploy on the plot by its version', async () => {
    mounted = await mountSeo(page(overview()));
    // The plot exists once the chart has its width, as after the platform's first layout pass.
    mounted.measure('seo-overview-chart', 900);
    for (const name of ['v1.40 Docs search', 'v1.41 Pricing redesign', 'v1.42 Search filters']) {
      expect(await mounted.queryByRole('button', { name })).toBeDefined();
    }
  });

  it("reads a deploy's popover as version and title with ↗, commit and time, then its two stats", async () => {
    const onOpen = vi.fn();
    const marker = ready.kind === 'ready' ? ready.markers[1]! : null;
    mounted = await mountSeo(() => <SeoDeployPopoverBody marker={marker!} onOpen={onOpen} />);
    const text = mounted.text();
    for (const fact of ['v1.41', 'Pricing redesign', '9c1e07b', '3', 'critical issues']) expect(text).toContain(fact);
    expect(await mounted.queryByRole('button', { name: 'Open deploy diff' })).toBeDefined();
    await mounted.pressByName('Open deploy diff');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('offers the agent fix for the critical pages and the audit beside it', async () => {
    const props = overview();
    mounted = await mountSeo(page(props));
    await mounted.pressByName('Fix 3 critical with agent');
    expect(props.onFixCritical).toHaveBeenCalledTimes(1);
    await mounted.pressByName('Open audit');
    expect(props.onOpenAudit).toHaveBeenCalledTimes(1);
  });

  it('says a running crawl on one live line while the last numbers stay', async () => {
    mounted = await mountSeo(
      page(
        overview({
          running: { label: 'Crawling after v1.42', done: 212, total: 412 },
        }),
      ),
    );
    const text = mounted.text();
    expect(text).toContain('212 of 412 pages');
    expect(text).toContain('398');
    expect(text).toContain('11.7k');
  });

  it('says where history lives when its Machine is offline, never an empty chart', async () => {
    mounted = await mountSeo(
      page(
        overview({
          history: {
            kind: 'offline',
            machine: 'dev-box-2',
            lastSeen: 'today at 08:14',
          },
        }),
      ),
    );
    const text = mounted.text();
    expect(text).toContain('History lives on dev-box-2, currently offline.');
    expect(text).not.toContain('11.7k');
    expect(
      await mounted.queryByRole('button', { name: 'v1.41 Pricing redesign' }),
    ).toBeUndefined();
  });

  it('passes a typed read failure through with Retry', async () => {
    const onRetry = vi.fn();
    mounted = await mountSeo(
      page(
        overview({
          history: {
            kind: 'failed',
            title: 'Search history could not be read',
            failure: { status: 'error', code: 'gsc_invalid_filter', message: 'Something went wrong', retryable: false },
            onRetry,
          },
        }),
      ),
    );
    expect(mounted.text()).toContain('Search history could not be read');
    await mounted.pressByName('Retry');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('the first run', () => {
  it('is the firstRun scene with Add a site and one quiet alternative', async () => {
    const onAddSite = vi.fn();
    mounted = await mountSeo(() => (
      <SeoFirstRun onAddSite={onAddSite} onConnectDeployments={() => {}} />
    ));
    expect(mounted.text()).toContain('See how search finds your site');
    // The firstRun scene is drawn by the host's scene renderer, which this test host does not install.
    await mounted.pressByName('Add a site');
    expect(onAddSite).toHaveBeenCalledTimes(1);
  });
});
