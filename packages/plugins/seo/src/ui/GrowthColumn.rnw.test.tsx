// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoGrowthColumn } from './GrowthColumn.js';
import { siteRows } from './model.js';
import { FATHOM, SITES } from './fixtures.testSupport.js';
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
