// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SeoAudit, type SeoAuditProps } from './Audit.js';
import {
  auditIssues,
  changeRows,
  diffBanners,
  missingTags,
  shareTags,
  type SeoIssue,
} from './model.js';
import { AUDIT, BOTS, CARD_PAGES, DIFF } from './fixtures.testSupport.js';
import { mountSeo, type MountedSeo } from './mount.test-support.js';

let mounted: MountedSeo | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

const issues = auditIssues(AUDIT);
const social = issues.find((issue) => issue.code === 'missing_og_card')!;

function props(over: Partial<SeoAuditProps> = {}): SeoAuditProps {
  return {
    mode: 'audit',
    onModeChange: vi.fn(),
    crawledLine: 'Crawled today at 11:42 · 412 pages',
    projectName: 'fathom-web',
    issues,
    noIssues: null,
    openIssueId: null,
    onOpenIssue: vi.fn(),
    search: '',
    onSearchChange: vi.fn(),
    severity: null,
    onSeverityChange: vi.fn(),
    detail: (issue: SeoIssue) => ({
      share:
        issue.code === 'missing_og_card'
          ? {
              author: { name: 'Fathom', handle: '@fathomdev' },
              text: 'Linear issues now open on the exact lines they touch.',
              card: {
                domain: 'fathom.dev',
                title: 'Linear integration · Fathom',
                description: 'Jump from any issue to the code it touches',
              },
            }
          : null,
      tags: issue.code === 'missing_og_card' ? shareTags(CARD_PAGES) : null,
      pages: issue.pages.map((url) => ({
        url,
        path: new URL(url).pathname,
        reason:
          missingTags(
            CARD_PAGES.find((page) => page.url === url) ?? CARD_PAGES[0]!,
          ) ?? issue.reason ?? issue.title,
        impressions: '1.1k impr.',
      })),
      bots: issue.source === 'AI Search' ? BOTS : null,
      }),
    onFix: vi.fn(),
    onPageAction: vi.fn(),
    diff: {
      deploy: 'v1.41 Pricing redesign',
      comparedWith: 'v1.40',
      banners: [],
      rows: changeRows(DIFF, 'https://fathom.dev/'),
      summary: '3 critical, 2 warnings, 14 pages added.',
      provenance:
        'Deployment dpl_7Hq2xA · commit 9c1e07b · crawled Nov 12, 14:11 on dev-box-2',
      onInvestigate: vi.fn(),
      onRecrawl: vi.fn(),
    },
    ...over,
  };
}

describe('the Severity filter', () => {
  it.each([
    ['audit', 1200, 'press'], ['audit', 390, 'press'], ['audit', 1200, 'key'],
    ['diff', 1200, 'press'], ['diff', 390, 'press'], ['diff', 1200, 'key'],
  ] as const)('opens from the search field in %s at %s px (%s)', async (mode, width, way) => {
    mounted = await mountSeo(() => <SeoAudit {...props({ mode })} />);
    mounted.measure(mode === 'audit' ? 'seo-audit:stage' : 'seo-diff:stage', width);
    expect(await mounted.openFilter(mode === 'audit' ? 'seo-audit' : 'seo-diff', way)).toContain('Severity');
  });
});

describe('the site audit', () => {
  it('scans as Critical and Warnings, extension checks led by their source', async () => {
    mounted = await mountSeo(() => <SeoAudit {...props()} />);
    mounted.measure('seo-audit:stage', 1200);
    const text = mounted.text();
    for (const fact of ['Site audit', 'Deploy diff', 'Crawled today at 11:42 · 412 pages', 'Critical', 'Warnings',
      'Hidden from search', 'Broken pages', 'No social card', '6 pages', 'AI Search', 'Not quotable by AI search', 'DataForSEO']) {
      expect(text).toContain(fact);
    }
  });

  it('keeps Info folded to its band until it is shown', async () => {
    mounted = await mountSeo(() => <SeoAudit {...props({ severity: ['Info'] })} />);
    mounted.measure('seo-audit:stage', 1200);
    expect(mounted.text()).toContain('Info');
    expect(mounted.text()).not.toContain('Retired rich results');
    await mounted.pressByName('Show, Info');
    expect(mounted.text()).toContain('Retired rich results');
  });

  it('never says there are no issues while a folded band holds one', async () => {
    mounted = await mountSeo(() => <SeoAudit {...props({
      issues: issues.filter((issue) => issue.severity === 'Info'),
      noIssues: <>No issues. Every page reads well.</>,
    })} />);
    mounted.measure('seo-audit:stage', 1200);
    expect(await mounted.queryByRole('button', { name: 'Show, Info' })).toBeDefined();
    expect(mounted.text()).not.toContain('No issues. Every page reads well.');
  });

  it('opens an issue beside the list: how a share looks, what the pages send, the pages, and one pinned fix', async () => {
    const p = props({ openIssueId: social.id });
    mounted = await mountSeo(() => <SeoAudit {...p} />);
    mounted.measure('seo-audit:stage', 1200);
    const text = mounted.text();
    for (const fact of [
      'How a share looks',
      'A bare link',
      'With a social card',
      'What the pages send',
      'og:image',
      'Falls back to summary',
      'Affected pages',
      '/integrations/linear',
      'Hidden from search',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('Fix 6 pages with agent');
    expect(p.onFix).toHaveBeenCalledWith(social, social.pages);
    await mounted.pressByName('Fix /integrations/linear with agent');
    expect(p.onPageAction).toHaveBeenCalledWith(
      'fix',
      'https://fathom.dev/integrations/linear',
    );
  });

  it('on a phone, the issue is the page: the list steps away and the fix stays pinned', async () => {
    mounted = await mountSeo(() => (
      <SeoAudit {...props({ openIssueId: social.id })} />
    ));
    mounted.measure('seo-audit:stage', 390);
    const text = mounted.text();
    expect(text).toContain('How a share looks');
    // The list steps away from what a reader can reach; the pushed detail leads with the way back.
    const reachable = JSON.stringify(await mounted.kit.queryAllByRole('button'));
    expect(reachable).toContain('"Back"');
    expect(reachable).not.toContain('Broken pages');
    expect(
      await mounted.queryByRole('button', { name: 'Fix 6 pages with agent' }),
    ).toBeDefined();
  });

  it('says an applied filter as a token, and removing it clears the filter', async () => {
    const p = props({ severity: ['Critical', 'Warning'] });
    mounted = await mountSeo(() => <SeoAudit {...p} />);
    mounted.measure('seo-audit:stage', 1200);
    expect(mounted.text()).toContain('Severity');
    expect(mounted.text()).toContain('Critical, Warning');
    await mounted.pressByName('Remove Severity');
    expect(p.onSeverityChange).toHaveBeenCalledWith(null);
  });

  it('reads the AI search robots matrix for the AI search issue', async () => {
    const ai = issues.find((issue) => issue.code === 'ai_answer_missing')!;
    mounted = await mountSeo(() => (
      <SeoAudit {...props({ openIssueId: ai.id })} />
    ));
    mounted.measure('seo-audit:stage', 1200);
    const text = mounted.text();
    expect(text).toContain('OAI-SearchBot');
    expect(text).toContain('Blocked');
  });
});

describe('the deploy diff', () => {
  it('lists what changed with before and after, and the agent investigation', async () => {
    const p = props({ mode: 'diff' });
    mounted = await mountSeo(() => <SeoAudit {...p} />);
    const text = mounted.text();
    for (const fact of [
      'v1.41 Pricing redesign',
      'v1.40',
      'What changed',
      '/pricing',
      'became hidden from search',
      'noindex',
      'Deployment dpl_7Hq2xA',
    ]) {
      expect(text).toContain(fact);
    }
    await mounted.pressByName('Investigate and draft fix PR');
    expect(p.diff.onInvestigate).toHaveBeenCalledTimes(1);
  });

  it('says a pruned older crawl as no longer kept, never as zero changes', async () => {
    const p = props({ mode: 'diff' });
    mounted = await mountSeo(() => (
      <SeoAudit
        {...p}
        diff={{
          ...p.diff,
          rows: [],
          banners: diffBanners(['detail_pruned']),
          summary: null,
        }}
      />
    ));
    const text = mounted.text();
    expect(text).toContain(
      'Page detail for this older crawl is no longer kept',
    );
    expect(text).not.toContain('0 changes');
    expect(text).not.toContain('What changed');
  });
});
