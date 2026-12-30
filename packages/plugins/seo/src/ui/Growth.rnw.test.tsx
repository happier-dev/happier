// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoGrowthTab, type SeoGrowthProps } from './Growth.js';
import { growthView, type SeoGrowthFilters } from './model.js';
import { REPORT } from './fixtures.testSupport.js';
import { mountSeo, type MountedSeo } from './mount.test-support.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

const METRICS = {
  'codebase search tool': { volume: 2_900, difficulty: 41 },
  'search github repos by meaning': { volume: 720, difficulty: 33 },
  'sourcegraph alternative': { volume: 1_600, difficulty: 62 },
};

function props(
  over: Partial<SeoGrowthProps> = {},
  filters: SeoGrowthFilters = { minImpressions: 1_000, maxDifficulty: null },
): SeoGrowthProps {
  return {
    tab: 'opportunities',
    onTabChange: vi.fn(),
    search: '',
    onSearchChange: vi.fn(),
    filters,
    onFiltersChange: vi.fn(),
    view: growthView(REPORT, { filters, baseUrl: 'https://fathom.dev/' }),
    queries: [],
    searchPages: [],
    crawledPages: [],
    onOptimize: vi.fn(),
    onOpenPage: vi.fn(),
    playbooks: {
      siteName: 'fathom.dev',
      context: {
        path: '.agents/product-marketing.md',
        where: 'in fathom-web · updated Nov 26',
      },
      sources: [
        { id: 'built-in', title: 'Built-in', count: 4 },
        { id: 'marketing-playbooks', title: 'Editorial playbooks', count: 26 },
      ],
      total: 61,
      source: null,
      onSourceChange: vi.fn(),
      search: '',
      onSearchChange: vi.fn(),
      items: [
        {
          id: 'seo-growth',
          itemId: 'seo-growth',
          sourceId: 'built-in',
          skillId: 'seo-growth',
          title: 'Fix what the audit found',
          description: 'Turn the 3 critical issues into one pull request',
          sourceTitle: 'Built-in',
        },
        {
          id: 'seo-schema',
          itemId: 'seo-schema',
          sourceId: 'marketing-playbooks',
          skillId: null,
          title: 'Structured data',
          description: 'Add Product and FAQ markup where pages qualify',
          sourceTitle: 'Editorial playbooks',
        },
      ],
      loading: false,
      installing: null,
      addingUrl: false,
      onRun: vi.fn(),
      onInstall: vi.fn(),
      onAddUrl: vi.fn(),
      onEditContext: vi.fn(),
    },
    ...over,
  };
}

describe('Growth opportunities', () => {
  it('reads the three opportunity sections under the applied filter tokens', async () => {
    mounted = await mountSeo(() => <SeoGrowthTab {...props()} />);
    const text = mounted.text();
    for (const fact of [
      'Opportunities',
      'Queries',
      'Search pages',
      'Crawled pages',
      'Position',
      '4–20',
      'Impressions',
      'Over 1,000',
      'Close to page one',
      'codebase search tool',
      'Seen but rarely clicked',
      '/blog/grep-is-not-enough',
      '0.4% CTR',
      'Live but not found',
      '/integrations/jira',
    ]) {
      expect(text).toContain(fact);
    }
    // Without metrics there is no difficulty to filter by.
    expect(text).not.toContain('Difficulty');
  });

  it('lists the live pages Google did not report, without saying they had no impressions', async () => {
    const urls = ['a', 'b', 'c', 'd'].map(name => `https://fathom.dev/unreported/${name}`);
    const report = { ...REPORT, opportunities: { ...REPORT.opportunities, zeroImpressions: [], notInTopRows: urls } };
    const p = props();
    const filters = { minImpressions: 1_000, maxDifficulty: null };
    mounted = await mountSeo(() => <SeoGrowthTab {...p} view={growthView(report, { filters, baseUrl: 'https://fathom.dev/' })} />);
    const text = mounted.text();
    for (const fact of ['Outside the reported top pages', 'may still have had impressions', '/unreported/a', '/unreported/c', 'All 4']) {
      expect(text).toContain(fact);
    }
    expect(text).not.toContain('Live but not found');
    await mounted.pressByName('/unreported/a');
    expect(p.onOpenPage).toHaveBeenCalledWith(urls[0]);
  });

  it.each([[1200, 'press'], [390, 'press'], [1200, 'key']] as const)('opens the query filters from the search field at %s px (%s)', async (width, way) => {
    mounted = await mountSeo(() => <SeoGrowthTab {...props({}, { minImpressions: null, maxDifficulty: null })} />);
    mounted.measure('seo-close-to-page-one:stage', width);
    // The list's own Position 4–20 is not a filter somebody chose, so nothing is counted.
    expect(await mounted.queryByRole('button', { name: 'Filter' })).toBeDefined();
    expect(await mounted.openFilter('seo-close-to-page-one', way)).toContain('Impressions');
  });

  it('removes a token by its own ×, widening the list', async () => {
    const p = props();
    mounted = await mountSeo(() => <SeoGrowthTab {...p} />);
    await mounted.pressByName('Remove Impressions');
    expect(p.onFiltersChange).toHaveBeenCalledWith({
      minImpressions: null,
      maxDifficulty: null,
    });
  });

  it('keeps Volume and Difficulty in the queries as a dash until DataForSEO answers', async () => {
    mounted = await mountSeo(() => (
      <SeoGrowthTab {...props({ tab: 'queries', queries: [{ query: 'garden soil', position: '4.2', impressions: '1,000', clicks: '40' }] })} />
    ));
    const text = mounted.text();
    expect(text).toContain('Volume');
    expect(text).toContain('Difficulty');
    expect(text.split('—')).toHaveLength(3);
  });

  it('adds volume, difficulty and the Difficulty token when metrics are available', async () => {
    const filters = { minImpressions: 1_000, maxDifficulty: 40 };
    mounted = await mountSeo(() => (
      <SeoGrowthTab
        {...props(
          {
            view: growthView(REPORT, { filters, keywordMetrics: METRICS }),
          },
          filters,
        )}
      />
    ));
    mounted.measure('seo-close-to-page-one:stage', 1200);
    const text = mounted.text();
    for (const fact of [
      'Difficulty',
      'Easy, under 40',
      'search github repos by meaning',
      '720/mo',
    ]) {
      expect(text).toContain(fact);
    }
    expect(text).not.toContain('codebase search tool');
  });
});

describe('Playbooks', () => {
  it('lists the product context, the sources and each playbook with Run with agent or Install', async () => {
    const p = props();
    mounted = await mountSeo(() => <SeoGrowthTab {...p} />);
    const text = mounted.text();
    for (const fact of [
      'Playbooks',
      '.agents/product-marketing.md',
      'All',
      '61',
      'Editorial playbooks',
      '26',
      'Fix what the audit found',
      'seo-growth',
      'Installed',
      'Structured data',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('Run Fix what the audit found with agent');
    expect(p.playbooks.onRun).toHaveBeenCalledWith(p.playbooks.items[0]);
    await mounted.pressByName('Install Structured data');
    expect(p.playbooks.onInstall).toHaveBeenCalledWith(p.playbooks.items[1]);
    await mounted.pressByName('Add URL');
    expect(p.playbooks.onAddUrl).toHaveBeenCalledTimes(1);
    await mounted.pressByName('Edit with agent');
    expect(p.playbooks.onEditContext).toHaveBeenCalledTimes(1);
    await mounted.pressByName('Editorial playbooks 26');
    expect(p.playbooks.onSourceChange).toHaveBeenCalledWith(
      'marketing-playbooks',
    );
  });
});
