// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { Collection, useDetailPageLead, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { CoreCollectionScope } from './CoreCollectionScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/dev/reactNativeReanimatedStub', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

installWebLayoutBridge();

/**
 * A pushed detail whose story carries its title keeps only the way back in its band; the item's quiet controls stand
 * once, on the title's line (e72363cf16c). The band is one row high: on a wide page (REV-F P4, PR Session tab at
 * 1440) it grew into half the detail's height, the way back floating in a blank band above the title.
 */
type Entry = Readonly<{ key: string; title: string }>;
const entries: readonly Entry[] = [{ key: 'pr', title: 'Reviews finalisation QA fixture' }];
const keyOf = (entry: Entry) => entry.key;
const anatomy: CollectionAnatomy<Entry> = {
  glyph: () => <View style={{ width: 16, height: 16 }} />,
  title: (entry) => entry.title,
  accessibilityLabel: (entry) => entry.title,
  columnTitles: { title: 'Title' },
};
const header = () => ({
  title: 'Reviews finalisation QA fixture',
  actions: <View testID="item-actions" style={{ width: 28, height: 28 }} />,
});

function Story() {
  const lead = useDetailPageLead();
  return <View testID="story">{lead}<Text>Status · Ready</Text></View>;
}

function PullRequests() {
  const model = useHappierCollection({ items: entries, keyOf, openKey: 'pr', onOpenChange: () => {} });
  // Side by side the list and detail minima never fit, so the detail is the page at every width.
  return (
    <CoreCollectionScope>
      <Collection model={model} anatomy={anatomy} title="PRs & Issues" accessibilityLabel="PRs & Issues" presentation="table"
        detail="auto" minListWidth={800} minDetailWidth={800} preferredListRatio={0.4}
        detailTestID="detail" detailHeader={header} renderDetail={() => <Story />} />
    </CoreCollectionScope>
  );
}

it.each([390, 1440])('keeps a pushed detail\'s way back one row high above its story at %i', async (width) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<View style={{ width, height: 900 }}><PullRequests /></View>));
  try {
    const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, texts: [entries[0]!.title], settle: (replay) => act(replay) });
    const detail = layout.rect('detail');
    const back = layout.rect('detail:back');
    const actions = layout.rect('item-actions');
    const story = layout.rect('story');
    expect.soft(back.top - detail.top, 'the way back stands at the top of the detail')
      .toBeLessThanOrEqual(HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx + back.height);
    expect.soft(host.querySelectorAll('[data-testid="item-actions"]').length, 'the controls are drawn once').toBe(1);
    // Under the way back, without a band of free space between (the detail body's own top air aside).
    expect.soft(story.top, 'the story starts under the way back').toBeGreaterThanOrEqual(back.bottom - 1);
    expect.soft(story.top - back.bottom, 'no band between the way back and the story').toBeLessThanOrEqual(HAPPIER_PAGE_METRICS.sectionGapPx);
    const title = layout.textRects(entries[0]!.title)[0]!;
    expect.soft(Math.abs(actions.top + actions.height / 2 - (title.top + title.height / 2)), 'the controls share the title\'s line').toBeLessThanOrEqual(title.height / 2);
    expect.soft(actions.left, 'the controls stand after the title').toBeGreaterThanOrEqual(title.right);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
