// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-video', () => ({ VideoView: () => null, useVideoPlayer: () => null }));

const { ReviewTryItReport } = await import('./ReviewTryItReport');
const { ReviewTryItFeatures } = await import('./ReviewTryItFeatures');
const { ReviewWalkFrame } = await import('../oneByOne/ReviewWalkFrame');

const noop = () => {};
const report = <ReviewTryItReport title="Add saved filters" findings={[]} focus={null} isActive lifetime={null} code={null} onDecide={noop} onOpenFinding={noop} onClose={noop}
  testers={[{ rowId: 'qa', name: 'QA', agentId: null, model: null, finishedAt: 1, report: buildReviewTryItReportFixture() }]} />;
const features = <ReviewTryItFeatures size="big" features={['filter', 'find', 'export'].map(id => ({ id, title: `Feature ${id}`, reason: 'This change is about it', came: 'reached' as const }))} />;
const walk = <ReviewWalkFrame title="Add saved filters" line="1 of 3" onBack={noop} undo={null} bars={[]} cardKey="one" wentBy={null} more={false} swipe={null}
  answers={['Leave it', 'Later', 'Fix it'].map(label => ({ id: label, label, onPress: noop }))}><View testID="walk-card" style={{ height: 100 }} /></ReviewWalkFrame>;

installWebLayoutBridge();
afterEach(() => vi.restoreAllMocks());

/** What the list leaves the recording while both stand side by side in a phone's width. */
const SQUEEZED_WIDTH = 38;

/**
 * The frame the browser paints first, before its observer has told any component a width, and the one it ends with.
 * An element answers for its own width from the start, as in a browser: the one it ends with.
 */
async function firstAndLast(element: React.ReactElement, paneWidth: number, windowWidth: number) {
  const viewport = { width: windowWidth, height: 900 };
  const read = Dimensions.get.bind(Dimensions);
  vi.spyOn(Dimensions, 'get').mockImplementation(dimension => ({ ...read(dimension), ...viewport }));
  const mount = async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<View style={{ width: paneWidth, height: 900 }}>{element}</View>));
    return { host, close: async () => { await act(async () => root.unmount()); host.remove(); } };
  };
  const last = await mount();
  const settled = await measureWebLayout(last.host, { viewport, settle: replay => act(replay) });
  await last.close();

  const stacksAtTheEnd = isStacked(settled);
  const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.testid;
    if (!id) return 0;
    const row = this.closest('[data-testid="review-try-it"]') !== null && id !== 'review-try-it' && hasRowOf(this);
    return Math.round(row && stacksAtTheEnd ? SQUEEZED_WIDTH : settled.rects.get(id)?.[0]?.width ?? 0);
  });
  const first = await mount();
  offsetWidth.mockRestore();
  const initial = await measureWebLayout(first.host, { viewport });
  await first.close();
  return { initial, settled };
}

type Layout = Awaited<ReturnType<typeof measureWebLayout>>;
const isStacked = (layout: Layout) => layout.rects.has('review-try-it:stage')
  && layout.rect('review-try-it:outline').top >= layout.rect('review-try-it:stage').bottom;
/** The recording and the list are columns of one row here. */
function hasRowOf(element: HTMLElement): boolean {
  const outline = document.querySelector('[data-testid="review-try-it:outline"]');
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.contains(outline)) return getComputedStyle(parent).flexDirection === 'row';
  }
  return false;
}
const boxes = (layout: Layout, ids: readonly string[]) => Object.fromEntries(ids.map(id => {
  const { left, top, width, height } = layout.rect(id);
  return [id, { left, top, width, height }];
}));

const REPORT_PARTS = ['review-try-it:stage', 'review-try-it:track', 'review-try-it:step-panel', 'review-try-it:outline'];

it.each([
  { place: 'a phone', pane: 390, window: 390, stacked: true },
  { place: 'a narrow pane of a wide window', pane: 560, window: 1440, stacked: true },
  { place: 'a wide page', pane: 1100, window: 1440, stacked: false },
])('draws the report of $place in its final arrangement from the first frame', async ({ pane, window, stacked }) => {
  const { initial, settled } = await firstAndLast(report, pane, window);
  expect(isStacked(settled)).toBe(stacked);
  expect(settled.rect('review-try-it:stage').height).toBeGreaterThan(100);
  expect(boxes(initial, REPORT_PARTS)).toEqual(boxes(settled, REPORT_PARTS));
  // The step's words keep a line to stand on.
  if (stacked) expect(initial.rect('review-try-it:step-panel').width).toBe(pane);
});

it.each([
  { name: 'the tried features', element: features, parts: ['review-try-it:feature:filter', 'review-try-it:feature:export'] },
  { name: 'the findings one by one', element: walk, parts: ['review-one:header', 'walk-card', 'review-one:answers'] },
])('draws $name in a narrow pane in their final arrangement from the first frame', async ({ element, parts }) => {
  const { initial, settled } = await firstAndLast(element, 420, 1440);
  expect(boxes(initial, parts)).toEqual(boxes(settled, parts));
});
