// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoLinkGraph } from './Crawl.js';
import { receiptLine } from './crawlModel.js';
import { SeoLearning } from './Learning.js';
import { searchPageRow } from './model.js';
import { mountSeo, type MountedSeo } from './mount.test-support.js';
import { SeoReferrals } from './Referrals.js';
import { measured } from './sources.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

describe('a count of one', () => {
  it.each([
    { goalEvent: null, line: '1 visit · 1 sign-up' },
    { goalEvent: 'subscription', line: '1 visit · 1 conversion' },
  ])('reads as one under a post in Referrals: $line', async ({ goalEvent, line }) => {
    mounted = await mountSeo(() => (
      <SeoReferrals
        columns={[{ id: 'social', title: 'Social referrals', line: '', total: measured(4, 'analytics'), unit: 'visits', rows: [],
          signups: measured(1, 'analytics') }]}
        analyticsMissing={false}
        goalEvent={goalEvent}
        onOpenPost={vi.fn()}
        onAddAnalytics={vi.fn()}
        posts={[{ targetKey: 'post-launch', title: 'Launch', when: null, visits: measured(1, 'analytics'), signups: measured(1, 'analytics') }]}
      />
    ));
    expect(mounted.byTestId('seo-referral-posts')!.textContent).toMatch(new RegExp(`${line}(?!s)`, 'u'));
    expect(mounted.byTestId('seo-referrals-social')!.textContent).toContain(`${line.split(' · ')[1]} · 25.0%`);
  });

  it('reads as one in what a one-page crawl covered', async () => {
    mounted = await mountSeo(() => <SeoLinkGraph summary={[]} pages={1} onOpenIssue={vi.fn()} />);
    expect(mounted.text()).toContain('Read from the one page already crawled.');
  });

  it.each([
    [true, '1 page changed, but too few searches'],
    [false, '1 changed page compared'],
  ])('reads as one in Deploy impact (too few samples: %s)', async (insufficientSample, line) => {
    mounted = await mountSeo(() => (
      <SeoLearning offer={{ kind: 'unavailable' } as never} seatLine={null} machineName="dev-box-2" takeaways={null}
        result={{ kind: 'written', changedPages: 1, insufficientSample }} />
    ));
    expect(mounted.byTestId('seo-learning-result')!.textContent).toContain(line);
  });

  it('reads as one in an IndexNow receipt and in a page\'s impressions', () => {
    const host = { host: 'fathom.dev', submitted: 1, total: 1 };
    expect(receiptLine({ ...host, status: 'accepted' }).text).toBe('1 page · Accepted for processing');
    expect(receiptLine({ ...host, submitted: 0, status: 'partial' }).text).toBe('Partly sent · 0 of 1 page');
    expect(searchPageRow({ key: 'https://fathom.dev/', clicks: 1, impressions: 1, ctr: 1, position: 1 } as never).detail).toBe('1 impression');
  });
});
