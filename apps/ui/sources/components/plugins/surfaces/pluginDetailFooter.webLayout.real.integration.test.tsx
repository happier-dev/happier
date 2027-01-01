// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { defineUiSurface, HAPPIER_PAGE_METRICS, Text } from '@happier-dev/plugin-ui';

import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import { HappierPageBarFrameProvider } from '../../../../../../packages/plugin-ui/src/presentation/layout/pageBarFrame';
import { SEO_ACTION_IDS } from '../../../../../../packages/plugins/seo/src/seoActionIds';
import { AUDIT, CARD_PAGES, CRAWLS, NOW as SEO_NOW, REPORT, SITES } from '../../../../../../packages/plugins/seo/src/ui/fixtures.testSupport';
import { CWV, LAB_RUN } from '../../../../../../packages/plugins/seo/src/ui/growthV2Fixtures.testSupport';
import { mountSeoSurface, type MountedSeo } from '../../../../../../packages/plugins/seo/src/ui/mount.test-support';
import { renderSurface as renderSeoSurface } from '../../../../../../packages/plugins/seo/src/ui/SeoSurface';
import { ACCOUNTS, NOW, PUBLISHED, SCHEDULED, ZONE } from '../../../../../../packages/plugins/social/src/ui/fixtures.testSupport';
import { projectSocialQueue } from '../../../../../../packages/plugins/social/src/ui/model';
import { SocialPostsPage } from '../../../../../../packages/plugins/social/src/ui/posts/SocialPostsPage';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const width = 390;
const height = 760;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

/** The phone page the App gives a plugin: its frame, and the App's own pinned bar. */
function Phone({ children }: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
        renderPagePinnedBar: (input) => <PagePinnedBar testID="foot" style={input.style as never}>{input.children}</PagePinnedBar>,
    }}>
        <View testID="page" style={{ width, height, overflow: 'hidden' }}><HappierPageBarFrameProvider>{children}</HappierPageBarFrameProvider></View>
    </PluginUiPresentationHostProviderInternal>;
}

let mounted: MountedSeo | undefined;
afterEach(async () => { await mounted?.dispose(); mounted = undefined; });

const measure = (end?: string) => measureWebLayout(document.body, {
    viewport: { width, height }, settle: (replay) => act(replay), ...(end === undefined ? {} : { scrollToEndTestId: end }),
});
const has = (text: string) => vi.waitFor(() => expect(document.body.textContent).toContain(text));
async function pressRow(part: string) {
    const row = (await mounted!.kit.getAllByRole('button')).find(({ name }) => name?.includes(part));
    expect(row, part).toBeDefined();
    await act(async () => { await mounted!.kit.press(row!); });
}
const tab = async (name: string) => { await act(async () => { await mounted!.kit.press(await mounted!.getByRole('tab', { name })); }); };

async function openSeo() {
    const answers: Record<string, unknown> = {
        [SEO_ACTION_IDS.sitesList]: { items: SITES, nextCursor: null },
        [SEO_ACTION_IDS.gscReport]: REPORT,
        [SEO_ACTION_IDS.audit]: AUDIT,
        [SEO_ACTION_IDS.pagesList]: { items: CARD_PAGES, nextCursor: null },
        [SEO_ACTION_IDS.cwvRead]: { ...CWV, lab: [LAB_RUN] },
        [SEO_ACTION_IDS.keywordsList]: { nextCursor: null, items: [{ id: 'core', name: 'Core product', terms: [
            { id: 't1', keyword: 'growth', priority: 3, source: 'gsc', targetUrl: 'https://fathom.dev/pricing' }] }],
            tracking: { gsc: null, bing: null } },
        [SEO_ACTION_IDS.gscInspect]: { inspectionResult: { indexStatusResult: { verdict: 'PASS',
            userCanonical: 'https://fathom.dev/pricing', googleCanonical: 'https://fathom.dev/plans', lastCrawlTime: '2026-12-02T06:14:00Z',
            sitemap: [], crawledAs: 'MOBILE', pageFetchState: 'SUCCESSFUL', indexingState: 'INDEXING_ALLOWED', robotsTxtState: 'ALLOWED' } } },
        [SEO_ACTION_IDS.sitePlacement]: { placement: { revision: 1, placement: { kind: 'machine', machineId: SITES[0]!.homeMachineId } }, rebindPending: false },
    };
    const history = new TextEncoder().encode(JSON.stringify({ items: CRAWLS, searchSyncedAt: SEO_NOW }));
    const surface: typeof renderSeoSurface = (context) => defineUiSurface(() => <Phone>{renderSeoSurface(context) as React.ReactNode}</Phone>)(context);
    mounted = await mountSeoSurface(surface, {
        executeAction: async ({ action }) => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id in answers) return json(answers[id]);
            throw new PluginError({ code: 'unexpected_action' });
        },
        readResource: async () => ({ contentType: 'application/json', bytes: history, digest: computePluginUiArtifactSha256DigestV1(history) }),
        readMachineDisplayName: async () => ({ status: 'ready' as const, displayName: 'dev-box-2' }),
    }, { siteId: SITES[0]!.id });
    await has('Crawl now');
    await measure();
}

const LONG = Array.from({ length: 14 }, (_, index) => ({ text: `Part ${index + 1}. Lumen 1.42 opens an issue on the exact lines it touches, so a review starts where the work is.` }));

async function openSocial(tabName: 'queue' | 'published' | 'calendar' | 'replies', open = true) {
    const post = { ...SCHEDULED.find(({ id }) => id === 'launch-thread')!, parts: LONG };
    const intents = new Proxy({}, { get: (_target, key) => typeof key === 'string' && /^(cancel|postNow|editWithAgent|openLink|openSettings|draftWithAgent)$/u.test(key) ? () => undefined : undefined });
    const surface = defineUiSurface(() => <Phone><SocialPostsPage accounts={ACCOUNTS} initialTab={tabName}
        queue={projectSocialQueue({ accounts: ACCOUNTS, posts: open ? [post] : Array.from({ length: 30 }, (_, index) => ({ ...post, id: `post-${index}` })), now: NOW, timeZone: ZONE }) as never}
        published={[{ ...PUBLISHED[0]!, parts: LONG }]}
        clock={{ now: NOW, timeZone: ZONE, locale: 'en-US' } as never} intents={intents as never}
        networkMark={(network) => <Text value={network} />} /></Phone>);
    mounted = await mountSeoSurface(surface, {});
    await measure();
    if (!open) return;
    await pressRow(tabName === 'replies' ? PUBLISHED[0]!.replies[0]!.author.name : 'Part 1');
    await has('Part 14');
}

const openLabRun = async () => {
    await act(async () => { document.querySelector<HTMLElement>('[data-testid^="seo-lab-row"]')!.click(); });
};
/** `foot`: the detail ends in buttons. `covers`: the detail is a dialog over the visible page. */
const DETAILS = [
    { name: 'a queued post', story: 'social.post.detail.launch-thread', foot: true, open: () => openSocial('queue') },
    { name: 'a queued post in the Calendar', story: 'social.post.detail.launch-thread', foot: true, open: () => openSocial('calendar') },
    { name: 'a published post', story: `social.published.detail.${PUBLISHED[0]!.id}`, open: () => openSocial('published') },
    { name: 'a reply to a post', story: `social.published.detail.${PUBLISHED[0]!.id}`, open: () => openSocial('replies') },
    { name: 'an SEO issue', story: 'seo-issue-detail', foot: true, open: async () => {
        await openSeo(); await tab('Audit'); await measure(); await pressRow('No social card'); await has('Affected pages');
    } },
    { name: 'a lab run', story: 'seo-lab-detail', foot: true, covers: true, open: async () => {
        await openSeo(); await tab('Speed'); await measure(); await openLabRun(); await has('Lab metrics');
    } },
    { name: 'an inspected address', story: 'seo-url-inspection', foot: true, covers: true, open: async () => {
        await openSeo(); await tab('Keywords'); await has('growth'); await measure(); await pressRow('growth'); await has('Google-selected canonical');
    } },
    { name: 'moving a site', story: 'seo-site-move', foot: true, covers: true, open: async () => {
        await openSeo(); await mounted!.pressByName('More site actions');
        await act(async () => { await mounted!.kit.press(await mounted!.getByRole('menuitem', { name: 'Move site' })); });
        await has('Move to Happier Cloud');
    } },
] as const satisfies readonly Readonly<{ name: string; story: string; foot?: true; covers?: true; open: () => Promise<void> }>[];

function markScroller(story: HTMLElement) {
    let scroller = story.parentElement;
    while (scroller && !/auto|scroll/u.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    expect(scroller, 'the story scrolls').not.toBeNull();
    scroller!.setAttribute('data-testid', 'scroller');
}

it.each(DETAILS)('keeps the end and the buttons of $name in reach on a phone', async (detail) => {
    await detail.open();
    await measure();
    const story = document.querySelector<HTMLElement>(`[data-testid="${detail.story}"]`)!;
    markScroller(story);
    const words = [...story.querySelectorAll<HTMLElement>('*')].filter((node) => node.childElementCount === 0
        && node.textContent!.trim() !== '' && !document.querySelector('[data-testid="foot"]')?.contains(node));
    words.at(-1)!.setAttribute('data-testid', 'last-line');
    document.querySelector('[role="dialog"]')?.setAttribute('data-testid', 'dialog');

    const start = await measure();
    const end = await measure('scroller');
    for (const layout of [start, end]) {
        const [area] = layout.rects.get('scroller')!;
        const foot = layout.rects.get('foot') ?? [];
        expect(foot).toHaveLength('foot' in detail ? 1 : 0);
        // The buttons end the page and the story's area ends at their line.
        expect(foot[0]?.bottom ?? height).toBeCloseTo(height, 0);
        expect(area!.bottom).toBeCloseTo(foot[0]?.top ?? height, 0);
        if ('covers' in detail) expect(layout.rects.get('dialog')![0]).toMatchObject({ top: 0, bottom: height });
    }
    const line = end.rects.get('foot')?.[0]?.top ?? height;
    expect(line - end.rects.get('last-line')![0]!.bottom).toBeGreaterThanOrEqual(12);
}, 90_000);

it('scrolls a long list of queued posts inside the phone page', async () => {
    await openSocial('queue', false);
    markScroller([...document.querySelectorAll<HTMLElement>('[data-testid="page"] *')].find((node) => node.childElementCount === 0 && node.textContent!.includes('Part 1'))!);
    const [area] = (await measure()).rects.get('scroller')!;
    expect(area!.bottom).toBeLessThanOrEqual(height + 0.5);
    expect(area!.scrollHeight).toBeGreaterThan(height);
});
