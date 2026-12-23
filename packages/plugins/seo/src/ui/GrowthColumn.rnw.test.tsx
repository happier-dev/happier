// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoGrowthColumn } from './GrowthColumn.js';
import { EnvironmentSearchCard } from './EnvironmentSearchCard.js';
import { overviewKpis, siteRows } from './model.js';
import { FATHOM, REPORT, SITES } from './fixtures.testSupport.js';
import { mountSeo, type MountedSeo } from './mount.test-support.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

describe('the Growth column', () => {
  it('lists Sites with their one quiet fact and the Social rows the Social plugin supplies', async () => {
    const onSelect = vi.fn();
    const onSocial = vi.fn();
    mounted = await mountSeo(() => (
      <SeoGrowthColumn
        sites={siteRows(SITES, { [FATHOM.id]: 3 })}
        selectedId={FATHOM.id}
        onSelect={onSelect}
        onAddSite={() => {}}
        search=""
        onSearchChange={() => {}}
        social={{
          selectedId: null,
          onSelect: onSocial,
          rows: [
            { id: 'posts', title: 'Posts', detail: '3 need you' },
            { id: 'account-x', title: '@fathomdev', detail: 'X' },
          ],
        }}
      />
    ));
    const text = mounted.text();
    for (const fact of [
      'Growth',
      'Sites',
      'fathom.dev',
      'docs.fathom.dev',
      'Weekly crawl',
      'No Search Console',
      'Social',
      'Posts',
      '3 need you',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('docs.fathom.dev, Weekly crawl');
    expect(onSelect).toHaveBeenCalledWith('site-docs');
    await mounted.pressByName('Posts, 3 need you');
    expect(onSocial).toHaveBeenCalledWith('posts');
  });

  it('says where sites will appear before the first one', async () => {
    mounted = await mountSeo(() => (
      <SeoGrowthColumn
        sites={[]}
        selectedId={null}
        onSelect={() => {}}
        onAddSite={() => {}}
        search=""
        onSearchChange={() => {}}
        social={null}
      />
    ));
    expect(mounted.text()).toContain(
      'Sites you add appear here with their health and search trend.',
    );
  });
});

describe('the Environment Search card', () => {
  it('reads three measures, the critical line and its fix', async () => {
    const onFix = vi.fn();
    const onOpen = vi.fn();
    const kpis = overviewKpis(REPORT.daily, '28d').filter(
      (kpi) => kpi.id !== 'ctr',
    );
    mounted = await mountSeo(() => (
      <EnvironmentSearchCard
        kpis={kpis}
        description="Last 28 days from SEO · crawled after v1.42, today 11:42."
        critical={{
          count: 3,
          since: 'v1.41',
          lead: '/pricing is hidden from search',
          more: 2,
        }}
        onOpenInSeo={onOpen}
        onFix={onFix}
      />
    ));
    const text = mounted.text();
    for (const fact of [
      'Search',
      'Clicks',
      '11.7k',
      'Impressions',
      '462k',
      'Avg. position',
      '14.3',
      '3 critical',
      'since v1.41',
      '/pricing is hidden from search, and 2 more',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('Fix with agent');
    expect(onFix).toHaveBeenCalledTimes(1);
    await mounted.pressByName('Open in SEO');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
