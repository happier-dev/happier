// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { createListMultiSelectionStore, HappierReviewFinding } from '@happier-dev/plugin-ui/components';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';

import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { ReviewFindingsList, ReviewFindingsLoading, type ReviewFindingsListRow } from './ReviewFindingsList';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.unstubAllGlobals();
});

it('shares range, keyboard focus and select-all across severity sheets while retaining filtered choices', async () => {
  const store = createListMultiSelectionStore({ scopeKey: 'review:round-1', visibleOrderedKeys: [] });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ReviewFindingsList rows={ROWS} selection={{ store }}
    renderRow={(rowId, divided, selection) => <HappierReviewFinding rowId={rowId}
      finding={{ title: rowId, severity: rowId === 'a' ? 'blocker' : 'medium' }} severityLabel={rowId}
      decision={{ value: 'undecided', label: 'Pending' }} expanded={false} divided={divided}
      onToggleExpanded={() => {}} selection={selection ? { ...selection, glyph: null, testID: `review-finding-toggle:${rowId}` } : undefined}>
      {null}
    </HappierReviewFinding>} />));
  expect(host.querySelector('[data-testid="review-findings:select-mode"]')).toBeNull();
  expect(host.querySelectorAll('[data-testid="happier-list-selection-mode"]')).toHaveLength(1);
  const press = async (id: string, event: MouseEvent | KeyboardEvent) => {
    await act(async () => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.dispatchEvent(event));
  };
  await press('review-finding-toggle:a', new MouseEvent('click', { bubbles: true, shiftKey: true }));
  expect([...store.getSnapshot().selectedKeys]).toEqual(['a']);
  const first = host.querySelector<HTMLElement>('[data-testid="review-finding-toggle:a"]')!;
  await act(async () => { first.focus(); first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true })); });
  expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
  expect(document.activeElement).toBe(host.querySelector('[data-testid="review-finding-toggle:b"]'));
  await press('review-findings:filter:accept', new MouseEvent('click', { bubbles: true }));
  expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
  await press('review-finding-toggle:b', new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
  expect([...store.getSnapshot().selectedKeys]).toEqual(['b']);
  expect(host.querySelector('[data-testid="review-findings:filter:checker-ignore"]')?.textContent).toMatch(/1$/);
  await press('review-findings:filter:checker-ignore', new MouseEvent('click', { bubbles: true }));
  expect(host.querySelector('[data-testid="review-finding-toggle:b"]')).toBeNull();
  await press('review-finding-toggle:a', new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
  expect([...store.getSnapshot().selectedKeys]).toEqual(['a']);
  await press('review-findings:filter:all', new MouseEvent('click', { bubbles: true }));
  await press('review-finding-toggle:b', new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
  expect([...store.getSnapshot().selectedKeys]).toEqual(['a', 'b']);
});

it('drops the checker filter when all findings with an ignore verdict are decided', async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const render = (rows: readonly ReviewFindingsListRow[]) =>
    <ReviewFindingsList rows={rows} renderRow={(rowId) => <span>{rowId}</span>} />;
  await act(async () => root!.render(render(ROWS)));
  expect(host.querySelector('[data-testid="review-findings:filter:checker-ignore"]')).not.toBeNull();
  await act(async () => root!.render(render(ROWS.map(row => ({ ...row, decision: row.rowId === 'a' ? 'reject' : 'accept' })))));
  expect(host.querySelector('[data-testid="review-findings:filter:checker-ignore"]')).toBeNull();
});

it('keeps unrelated finding renderers idle while keyboard focus moves', async () => {
  const store = createListMultiSelectionStore({ scopeKey: 'focus-locality', visibleOrderedKeys: [] });
  const renders = new Map<string, number>();
  const rows = [...ROWS, { rowId: 'c', severity: 'nit' as const, decision: 'undecided' as const }];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<ReviewFindingsList rows={rows} selection={{ store }} renderRow={rowId => {
    renders.set(rowId, (renders.get(rowId) ?? 0) + 1);
    return <View />;
  }} />));
  await act(async () => store.setFocusedKey('a'));
  renders.clear();
  await act(async () => store.setFocusedKey('b'));
  expect(renders.get('c') ?? 0).toBe(0);
});

const ROWS: readonly ReviewFindingsListRow[] = [
  // A blocker and a medium finding stand in two groups (Blockers, Should fix), so selection crosses group sheets.
  { rowId: 'a', title: 'Token refresh races the retry', severity: 'blocker', decision: 'undecided', checkerVerdict: 'ignore' },
  { rowId: 'b', title: 'Cache key ignores the locale', severity: 'medium', decision: 'accept', checkerVerdict: 'ignore' },
];

it.each([
  { arrival: 'on the first page', late: false, scrolledFirst: false },
  { arrival: 'after the first page', late: true, scrolledFirst: false },
  { arrival: 'after the reader scrolled', late: true, scrolledFirst: true },
])('reveals an offscreen linked finding once when it arrives $arrival', async ({ late, scrolledFirst }) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  const rows = Array.from({ length: 200 }, (_, index): ReviewFindingsListRow => ({
    rowId: `finding-${index}`, severity: 'high', decision: 'undecided',
  }));
  const linked: ReviewFindingsListRow = { rowId: 'linked', severity: 'nit', decision: 'undecided' };
  const viewport = createNearViewportTracker({ initialViewportHeight: 320, quantum: 40 });
  viewport.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 320 } } } as never);
  const scroll = (offset: number) => {
    viewport.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } } as never);
  };
  const scrollToOffset = vi.fn((offset: number) => {
    // The expanded row contributes to the physical scroll range before the arrival jump.
    expect(host!.querySelector('[data-testid="finding:linked"]')).not.toBeNull();
    scroll(offset);
  });
  const tracker: PluginUiScrollActivityTracker = {
    ...viewport,
    measureSpan: async () => ({ top: 40 }), scrollToOffset,
  };
  const request = { key: linked.rowId, onlyAtStart: true };
  const render = (items: readonly ReviewFindingsListRow[]) => act(async () => root!.render(
    <PluginUiScrollActivityProvider tracker={tracker}>
      <ReviewFindingsList rows={items} embedded revealRequest={request}
        renderRow={rowId => <View testID={`finding:${rowId}`} />} />
    </PluginUiScrollActivityProvider>,
  ));

  await render(late ? rows : [...rows, linked]);
  expect(host.querySelectorAll('[data-testid^="finding:"]').length).toBeLessThan(rows.length);
  if (scrolledFirst) {
    await act(async () => { scroll(240); scroll(0); });
  }
  if (late) await render([...rows, linked]);
  if (!scrolledFirst) expect(host.querySelector('[data-testid="finding:linked"]')).not.toBeNull();
  expect(scrollToOffset).toHaveBeenCalledTimes(scrolledFirst ? 0 : 1);

  await act(async () => scroll(0));
  await render([...rows, { ...linked, decision: 'accept' }]);
  expect(host.querySelector('[data-testid="finding:linked"]')).toBeNull();
  expect(scrollToOffset).toHaveBeenCalledTimes(scrolledFirst ? 0 : 1);
});

async function measure(element: React.ReactElement, width: number) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<View style={{ width }}><View testID="above" style={{ height: 40 }} />{element}</View>));
  return measureWebLayout(host, { viewport: { width, height: 900 }, settle: replay => act(replay) });
}

const list = (followsSection: boolean) => <ReviewFindingsList rows={ROWS} followsSection={followsSection}
  selection={{ store: createListMultiSelectionStore({ scopeKey: 'layout', visibleOrderedKeys: [] }) }}
  renderRow={rowId => <View testID={`row:${rowId}`} style={{ height: 48 }} />} />;

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

it.each([390, 1440])('opens the filter line at the column gap under the tabs and one section gap after the questions (%s px)', async width => {
  for (const [followsSection, gap] of [[false, 0], [true, HAPPIER_PAGE_METRICS.sectionGapPx]] as const) {
    const loaded = await measure(list(followsSection), width);
    const loadedTop = loaded.rect('review-findings:filter-line').top - loaded.rect('above').bottom;
    expect(Math.round(loadedTop)).toBe(gap);
    await unmount();
    // The placeholder opens where the settled line will, so nothing moves when the findings arrive.
    const loading = await measure(<ReviewFindingsLoading followsSection={followsSection} />, width);
    expect(loading.rect('review-findings:filter-line').top - loading.rect('above').bottom).toBe(loadedTop);
    await unmount();
  }
});

it.each([390, 1440])('centres Select on the filter pills (%s px)', async width => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: fine)' || query === '(hover: hover)',
    addEventListener() {}, removeEventListener() {},
  }));
  const layout = await measure(list(false), width);
  expect(host!.querySelector('[data-testid="happier-list-selection-mode"]')).toBeNull();
  const pill = layout.rect('review-findings:filter:all');
  const select = layout.rect('review-findings:select-mode');
  expect(Math.abs((select.top + select.bottom) / 2 - (pill.top + pill.bottom) / 2)).toBeLessThanOrEqual(0.5);
});
