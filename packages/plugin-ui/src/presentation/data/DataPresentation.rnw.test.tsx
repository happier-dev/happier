import { act, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Chart, DataTable, Metric } from '../../components/Data.js';
import { WidgetPresentationProvider } from '../../components/WidgetPresentation.js';
import { PluginUiProvider } from '../../components/PluginUiProvider.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierDataChart } from './Chart.js';
import { HappierDataRows, HappierDataTable } from './DataRows.js';
import { HappierDataMetric } from './Metric.js';
import { ChartInteractionProvider } from './ChartDatum.js';
import { RankedRows } from './RankedRows.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';
import { HappierBodyEdgeContext } from '../layout/columnEdge.js';
import { HappierPageSheet } from '../layout/PageSection.js';
import { HappierRetainedScrollContextInternal, PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '../../presentationHost/scrollActivity.js';

const query = (root: HTMLElement, testID: string) => root.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

function layout(element: Element | null, width: number) {
  const handler = (element as unknown as { __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void }).__reactLayoutHandler;
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 120 } } }));
}

// Owner 2026-11-19 (COMPETITOR-1118, BOARD 14:17Z): every table sits in a rounded sheet with its outer edge, and keeps
// exactly one perimeter: a widget body or a page section's sheet that already encloses it draws the only one.
describe('a data table in its sheet', () => {
  it('draws the viewport and keeps the remaining 10,000 rows reachable', async () => {
    const listeners = new Set<() => void>();
    let window = { top: 0, bottom: 400 };
    const tracker: PluginUiScrollActivityTracker = {
      onScroll() {}, onLayout() {}, onContentSizeChange() {},
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      getWindow: () => window,
      getLayoutRevision: () => 0,
      measureSpan: async () => ({ top: 0 }),
      invalidateLayout() {},
    };
    const scrollToOffset = vi.fn();
    const scroll = { tracker, readOffset: () => window.top, restoreOffset: () => () => {}, scrollToOffset };
    const theme = createSurfaceContext().theme;
    const columns = [{ label: 'Order' }, { label: 'Description' }];
    const rows = Array.from({ length: 10_000 }, (_, index) => [String(index + 1), 'x'.repeat(120)]);
    const element = (count: number) => <PluginUiScrollActivityProvider tracker={tracker}>
      <HappierRetainedScrollContextInternal.Provider value={scroll}>
        <HappierDataTable theme={theme} testID="wide-table" columns={columns} rows={rows.slice(0, count)}
          columnsOverflow="scroll" windowRows />
      </HappierRetainedScrollContextInternal.Provider>
    </PluginUiScrollActivityProvider>;
    const started = performance.now();
    const mount = mountThroughReactNativeWeb(element(rows.length));
    try {
      await act(async () => {});
      const drawn = () => mount.container.querySelectorAll('[data-testid^="wide-table-row-"]').length;
      const count = drawn();
      console.info(`10,000 wide rows: ${count} mounted in ${Math.round(performance.now() - started)} ms (RNW/jsdom)`);
      expect(query(mount.container, 'wide-table-row-0')).not.toBeNull();
      expect(query(mount.container, 'wide-table-row-9999')).toBeNull();
      await mount.render(element(100));
      expect(drawn()).toBe(count);
      const firstRow = query(mount.container, 'wide-table-row-0')!;
      const rowStyle = getComputedStyle(firstRow);
      const textStyle = getComputedStyle(firstRow.querySelector('[dir="auto"]')!);
      const rowHeight = parseFloat(rowStyle.paddingTop) + parseFloat(rowStyle.paddingBottom)
        + parseFloat(rowStyle.borderBottomWidth) + parseFloat(textStyle.lineHeight);
      const scrollTo = async (top: number) => {
        await act(async () => {
          window = { top, bottom: top + 400 };
          for (const listener of listeners) listener();
        });
      };
      await scrollTo(95 * rowHeight);
      const visibleRow = query(mount.container, 'wide-table-row-95');
      expect(visibleRow).not.toBeNull();
      scrollToOffset.mockClear();
      await mount.render(element(rows.length));
      expect(query(mount.container, 'wide-table-row-95')).toBe(visibleRow);
      expect(scrollToOffset).not.toHaveBeenCalled();

      await scrollTo((rows.length - 1) * rowHeight - 200);
      expect(query(mount.container, 'wide-table-row-9999')?.textContent).toContain('10000');
      expect(query(mount.container, 'wide-table-row-0')).toBeNull();
    } finally { mount.unmount(); }
  });
  const edged = (node: HTMLElement | null) => node !== null
    && getComputedStyle(node).borderTopLeftRadius === `${HAPPIER_PAGE_METRICS.sheetRadiusPx}px`
    && Number.parseFloat(getComputedStyle(node).borderTopWidth || '0') > 0;
  const table = (theme: ReturnType<typeof createSurfaceContext>['theme']) => (
    <HappierDataTable theme={theme} testID="table" label="Orders by channel"
      columns={[{ label: 'Channel' }, { label: 'Orders' }]} rows={[['Web', 12], ['Mobile', 4]]} />
  );
  const sheetColors = { sheet: '#ffffff', sheetBorder: '#dddddd', rowDivider: '#eeeeee', groupDivider: '#f4f4f4' };

  it.each([
    { where: 'on its own', wrap: (node: ReactElement) => node, sheet: true, edgesAround: 1 },
    { where: 'in a widget body', wrap: (node: ReactElement) => <HappierBodyEdgeContext.Provider value>{node}</HappierBodyEdgeContext.Provider>, sheet: false, edgesAround: 0 },
    { where: "on a page section's sheet", wrap: (node: ReactElement) => <HappierPageSheet colors={sheetColors}>{node}</HappierPageSheet>, sheet: false, edgesAround: 1 },
  ])('draws its own rounded sheet only $where with nothing around it', ({ wrap, sheet, edgesAround }) => {
    const mount = mountThroughReactNativeWeb(wrap(table(createSurfaceContext().theme)));
    try {
      const root = query(mount.container, 'table');
      expect(root).not.toBeNull();
      let edges = 0;
      for (let node: HTMLElement | null = root; node !== null && node !== mount.container; node = node.parentElement) {
        if (edged(node)) edges += 1;
      }
      // Never two perimeters around the rows: the table's own, or the one enclosing it (the widget frame is the host's,
      // not drawn here).
      expect(edges).toBe(edgesAround);
      expect(edged(root)).toBe(sheet);
    } finally { mount.unmount(); }
  });

  // A sheet's rows each stand in by its row inset; a widget body has already inset what it holds.
  it.each([
    { where: "a page section's sheet", wrap: (node: ReactElement) => <HappierPageSheet colors={sheetColors}>{node}</HappierPageSheet>, insetPx: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx },
    { where: 'a sheet that sets its own row inset', wrap: (node: ReactElement) => <HappierPageSheet colors={sheetColors} rowInsetPx={20}>{node}</HappierPageSheet>, insetPx: 20 },
    { where: 'a section laid flat, which reaches into the margin by its row inset', wrap: (node: ReactElement) => <HappierPageSheet colors={sheetColors} surface="flat">{node}</HappierPageSheet>, insetPx: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx },
    { where: 'a section without a sheet', wrap: (node: ReactElement) => <HappierPageSheet colors={sheetColors} surface="none">{node}</HappierPageSheet>, insetPx: 0 },
    { where: 'a widget body', wrap: (node: ReactElement) => <HappierBodyEdgeContext.Provider value>{node}</HappierBodyEdgeContext.Provider>, insetPx: 0 },
  ])('keeps its text off the edge of $where', ({ wrap, insetPx }) => {
    const mount = mountThroughReactNativeWeb(wrap(table(createSurfaceContext().theme)));
    try {
      const style = getComputedStyle(query(mount.container, 'table')!);
      expect([style.paddingLeft, style.paddingRight].map((value) => Number.parseFloat(value || '0'))).toEqual([insetPx, insetPx]);
    } finally { mount.unmount(); }
  });
});

describe('public data nodes through React Native Web', () => {
  it.each([
    { label: 'Cost', value: 30.05874, formatted: '$30.06', exact: '30.0587' },
    { label: 'Tokens', value: 4186010, formatted: '4.2M', exact: '4,186,010' },
  ])('keeps $label units and precision in row and metric exact-value names', ({ label, value, formatted, exact }) => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <button data-testid={testID} aria-label={datum.accessibilityLabel ?? `${datum.label}: ${datum.value}`}>{visual}</button>}>
      <RankedRows theme={theme} testID="units" label="Models" basis={label}
        rows={[{ id: 'sol', label: 'Sol', value }]} valueFormatter={() => formatted} />
      <HappierDataMetric theme={theme} testID="unit-metric" label={label} value={value}
        unit={label === 'Tokens' ? 'tokens' : undefined} valueFormatter={() => formatted} caption="This week" />
    </ChartInteractionProvider>);
    try {
      for (const testID of ['units-datum-0', 'unit-metric-datum']) {
        const target = query(mount.container, testID);
        expect(target?.tagName).toBe('BUTTON');
        expect(target?.getAttribute('aria-label')).toContain(exact);
        if (label === 'Cost') expect(target?.getAttribute('aria-label')).toContain('$30.06');
        else expect(target?.getAttribute('aria-label')).toMatch(/tokens/i);
      }
      expect(query(mount.container, 'units-row-0')?.getAttribute('aria-label')).toContain(formatted);
      const figure = query(mount.container, 'unit-metric');
      const target = query(mount.container, 'unit-metric-datum');
      expect(figure?.getAttribute('aria-hidden')).toBe('true');
      expect(figure?.textContent).toContain(formatted);
      expect(target?.getAttribute('aria-label')).toContain('This week');
    } finally { mount.unmount(); }
  });

  it('exposes the metric name once and hides the repeated visual label, value, unit and caption', () => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<HappierDataMetric theme={theme} testID="named-figure" size="stat"
      label="Plan cost" value={17} unit="USD" showLabel caption="As of this week"
      comparison={{ value: '+2%', label: 'vs last week', meaning: 'neutral' }} />);
    function reading(node: Node): string[] {
      if (node.nodeType === Node.TEXT_NODE) return [node.textContent ?? ''];
      if (!(node instanceof HTMLElement) || node.getAttribute('aria-hidden') === 'true') return [];
      return [node.getAttribute('aria-label') ?? '', ...Array.from(node.childNodes).flatMap(reading)].filter(Boolean);
    }
    try {
      const figure = query(mount.container, 'named-figure')!;
      expect(reading(figure)).toEqual(['Plan cost: 17 USD, +2% vs last week, As of this week']);
      expect(figure.textContent).toContain('17');
    } finally { mount.unmount(); }
  });

  it('uses admitted unit-bearing amounts in static row names', () => {
    const mount = mountThroughReactNativeWeb(<HappierDataRows theme={createSurfaceContext().theme} testID="admitted-units"
      columns={[{ label: 'Model' }, { label: 'Cost', proportion: true }]} rows={[[ 'Sol', '$30.06' ]]}
      rowDatums={[{ label: 'Sol', value: 'USD 30.05874' }]} showProportionShares={false} />);
    try {
      expect(query(mount.container, 'admitted-units-row-0')?.getAttribute('aria-label')).toContain('USD 30.05874');
    } finally { mount.unmount(); }
  });

  it('keeps a string amount datum beside its row action so inspecting its precision never navigates', () => {
    const navigate = vi.fn();
    const reveal = vi.fn();
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <button data-testid={testID} title={datum.value} onClick={reveal}>{visual}</button>}>
      <HappierDataRows theme={createSurfaceContext().theme} testID="work" showProportionShares={false}
        columns={[{ label: 'Session' }, { label: 'Cost', proportion: true }]} rows={[[ 'Review', '$1.23 reported' ]]}
        rowDatums={[{ label: 'Review', value: 'USD 1.23456', subtitle: 'Reported' }]}
        renderIdentity={(_row, visual) => <button data-testid="open-session" onClick={navigate}>{visual}</button>} />
    </ChartInteractionProvider>);
    try {
      const amount = query(mount.container, 'work-datum-0');
      expect(amount?.title).toBe('USD 1.23456');
      expect(mount.container.querySelector('button button')).toBeNull();
      act(() => amount!.click());
      expect(reveal).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
      act(() => query(mount.container, 'open-session')!.click());
      expect(navigate).toHaveBeenCalledOnce();
      expect(reveal).toHaveBeenCalledOnce();
    } finally { mount.unmount(); }
  });
  it.each(['en', 'fr'])('reveals missing share precision without targeting exact whole percentages in %s', locale => {
    const context = createSurfaceContext({ locale });
    const theme = context.theme;
    const mount = mountThroughReactNativeWeb(<PluginUiProvider hostApi={createHostApiStub(context)} context={context}><ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <span data-testid={testID} title={`${datum.label}: ${datum.value}`}>{visual}</span>}>
      <HappierDataRows theme={theme} testID="shares" columns={[{ label: 'Project' }, { label: 'Tokens', proportion: true }]}
        rows={[[ 'Glass', 100 ], [ 'Docs', 50 ]]} rowShares={[0.123456, 0.5]} showProportionShares={false} />
    </ChartInteractionProvider></PluginUiProvider>);
    try {
      expect(query(mount.container, 'shares-share-datum-0')?.title).toContain(locale === 'fr' ? '12,35%' : '12.35%');
      expect(query(mount.container, 'shares-share-datum-1')).toBeNull();
    } finally { mount.unmount(); }
  });
  it('offers exact metric precision only when the inline formatter hides it', () => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <span data-testid={testID} title={`${datum.label}: ${datum.value}; ${datum.subtitle ?? ''}`}>{visual}</span>}>
      <HappierDataMetric theme={theme} testID="compact" label="Tokens" value={4186010} unit="tokens" valueFormatter={() => '4.2M'} />
      <HappierDataMetric theme={theme} testID="complete" label="Sessions" value={48} />
      <HappierDataMetric theme={theme} testID="money" label="Cost" value={0} valueFormatter={() => '$0.00'} />
    </ChartInteractionProvider>);
    try {
      expect(query(mount.container, 'compact-datum')!.title).toContain('4,186,010');
      expect(query(mount.container, 'compact-datum')!.title).toContain('tokens');
      expect(query(mount.container, 'compact-value')!.textContent).toContain('4.2M');
      expect(query(mount.container, 'complete-datum')).toBeNull();
      expect(query(mount.container, 'money-datum')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('offers exact row precision without adding a redundant target for complete inline counts', () => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <span data-testid={testID} title={`${datum.label}: ${datum.value}; ${datum.subtitle ?? ''}`}>{visual}</span>}>
      <HappierDataRows theme={theme} testID="precise" showProportionShares={false} columns={[{ label: 'Project' }, { label: 'Tokens', proportion: true }]}
        valueFormatter={value => value > 1000 ? '4.2M' : String(value)} rows={[[ 'Glass', 4186010 ], ['Small', 48]]} />
    </ChartInteractionProvider>);
    try {
      expect(query(mount.container, 'precise-datum-0')!.title).toContain('Glass: 4.2M (4,186,010)');
      expect(query(mount.container, 'precise-datum-1')).toBeNull();
      expect(query(mount.container, 'precise-row-0')!.textContent).toContain('4.2M');
    } finally { mount.unmount(); }
  });
  it('recomposes the same chart for compact and tall measured widget viewports without dropping or hiding points', async () => {
    const context = createSurfaceContext();
    const points = [{ x: 'Mon', y: 214 }, { x: 'Tue', y: 236 }, { x: 'Wed', y: 183 }];
    const render = (height: number, rowSpan: number) => <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <WidgetPresentationProvider value={{ size: rowSpan === 1 ? 'small' : 'tall',
        footprint: { columns: 2, columnSpan: 1, rowSpan, height: rowSpan === 1 ? 'compact' : 'tall', width: 'half' },
        geometry: { width: 350, height } }}>
        <Chart testID="sized-chart" label="Signups" style="bar" points={points} />
      </WidgetPresentationProvider>
    </PluginUiProvider>;
    const mount = mountThroughReactNativeWeb(render(96, 1));
    try {
      const chart = query(mount.container, 'sized-chart')!;
      const bar = query(mount.container, 'sized-chart-bar-1-0')!;
      const compactHeight = Number.parseFloat(bar.style.height);
      await mount.render(render(384, 4));
      expect(Number.parseFloat(bar.style.height)).toBeGreaterThan(compactHeight);
      expect(query(mount.container, 'sized-chart')).toBe(chart);
      expect(mount.container.querySelectorAll('[data-testid^="sized-chart-bar-"]')).toHaveLength(3);
      expect(chart.getAttribute('aria-label')).toContain('Mon: Signups 214');
      act(() => query(mount.container, 'sized-chart-values-toggle')!.click());
      expect(query(mount.container, 'sized-chart-values-row-2')!.getAttribute('aria-label')).toContain('Signups: 183');
    } finally { mount.unmount(); }
  });
  it('draws a row\'s trailing identity marks after its title and before the amount, outside the spoken label', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="ledger" theme={context.theme}
      columns={[{ label: 'Branch' }, { label: 'Cost', proportion: true }]} rows={[['glass', 38], ['relay', 12]]}
      showProportionShares={false} rowTrails={[<span data-testid="marks">CX</span>, undefined]} />);
    try {
      const row = query(mount.container, 'ledger-row-0')!;
      expect(query(row, 'marks')).not.toBeNull();
      expect(row.textContent).toBe('glassCX38');
      expect(row.getAttribute('aria-label')).toBe('glass, Cost: 38');
      expect(query(mount.container, 'ledger-row-1')!.textContent).toBe('relay12');
    } finally { mount.unmount(); }
  });
  // Lab d2work-P: a branch reads "**relay-retry** Retry on 503", its facts, then its state; the reading says all of it.
  it('draws what a name is about quietly beside it and ends the quiet line on the row\u2019s state', () => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="branches" theme={theme}
      columns={[{ label: 'Branch' }, { label: 'Cost', proportion: true }, { label: 'Project' }]} rows={[['relay-retry', 38, 'happier'], ['local', 12, 'happier']]}
      showProportionShares={false} rowTitles={[{ strong: 'relay-retry', after: 'Retry on 503' }, undefined]}
      rowTags={[{ label: 'Open', badge: <span data-testid="pill">Open</span> }, undefined]} />);
    try {
      const row = query(mount.container, 'branches-row-0')!;
      const part = (text: string) => [...row.querySelectorAll<HTMLElement>('*')].filter(node => node.childElementCount === 0 && node.textContent?.trim() === text)[0]!;
      expect(getComputedStyle(part('Retry on 503')).color).not.toBe(getComputedStyle(part('relay-retry')).color);
      expect(row.textContent?.replace(/\s+/gu, ' ')).toBe('relay-retry Retry on 50338happierOpen');
      expect(row.getAttribute('aria-label')).toBe('relay-retry, Retry on 503, Cost: 38, Project: happier, Open');
      expect(query(mount.container, 'branches-row-1')!.getAttribute('aria-label')).toBe('local, Cost: 12, Project: happier');
    } finally { mount.unmount(); }
  });
  // Lab d2work "Cost per PR": the names lead and the amount stands at the row's end over a short bar of its own.
  it('stands the amount over its own short bar at the row\u2019s end, with who worked on it leading the facts', () => {
    const theme = createSurfaceContext().theme;
    const render = (amountAside: boolean) => <RankedRows theme={theme} testID="prs" amountAside={amountAside} valueFormatter={value => `$${value}`}
      titles={{ glass: { before: '#2471', strong: 'Refactor glass' } }} trails={{ glass: <span data-testid="marks">CX</span> }}
      rows={[{ id: 'glass', label: '#2471 Refactor glass', value: 40, color: '#2a78d6', annotation: '14 sessions' }, { id: 'relay', label: '#2493 Retry', value: 10, color: '#2a78d6' }]} />;
    const mount = mountThroughReactNativeWeb(render(true));
    try {
      const row = query(mount.container, 'prs-row-0')!;
      expect(row.textContent?.replace(/\s+/gu, ' ')).toBe('#2471 Refactor glassCX14 sessions$40');
      expect(query(mount.container, 'prs-bar-0')!.style.width).toBe('120px');
      expect(query(mount.container, 'prs-fill-0')!.style.width).toBe('100%');
      expect(query(mount.container, 'prs-fill-1')!.style.width).toBe('25%');
      expect(row.getAttribute('aria-label')).toContain('$40');
    } finally { mount.unmount(); }
    const wide = mountThroughReactNativeWeb(render(false));
    try { expect(query(wide.container, 'prs-bar-0')!.style.width).not.toBe('120px'); } finally { wide.unmount(); }
  });
  // Lab d2work-P Branches: the amount alone at the row's end; its bar would compare what the list doesn't rank.
  it('leaves the bar out of a barless list and still reads the amount', () => {
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="phone" theme={createSurfaceContext().theme} barless showProportionShares={false}
      columns={[{ label: 'Branch' }, { label: 'Cost', proportion: true }]} rows={[['glass', 38], ['relay', 12]]} />);
    try {
      expect(query(mount.container, 'phone-bar-0')).toBeNull();
      expect(query(mount.container, 'phone-row-0')!.getAttribute('aria-label')).toBe('glass, Cost: 38');
      expect(query(mount.container, 'phone-row-0')!.style.borderBottomWidth).toBe('1px');
    } finally { mount.unmount(); }
  });
  // Lab d2work ledger: the bar stands against its figure and grows away from it; counts are quieter than the money.
  it('draws a table bar from its own figure and a column as loud as it says', () => {
    const theme = createSurfaceContext().theme;
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="ledger" theme={theme} label="Projects" proportionAppearance={{ fromFigure: true }}
      columns={[{ label: 'Project' }, { label: 'Sessions', quiet: true }, { label: 'Each', quiet: false }, { label: 'Cost', proportion: true }]}
      rows={[['happier', 14, '$60', 40], ['website', 3, '$52', 10]]} />);
    try {
      expect(query(mount.container, 'ledger-bar-0')!.parentElement!.style.transform).toBe('scaleX(-1)');
      const [, sessions, each, cost] = [...query(mount.container, 'ledger-row-0')!.querySelectorAll<HTMLElement>(':scope > [role="cell"]')]
        .map(cell => getComputedStyle([...cell.querySelectorAll<HTMLElement>('*')].filter(node => node.childElementCount === 0 && node.textContent).at(-1)!).color);
      expect(each).toBe(cost);
      expect(sessions).not.toBe(cost);
    } finally { mount.unmount(); }
  });
  it('ends a row on its compared value and keeps the other facts in the quiet line, still read in full', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="routes" theme={context.theme}
      columns={[{ label: 'Route' }, { label: 'Mean time', trailing: true }, { label: 'Errors' }]}
      rows={[['POST /checkout', '1.42 s', '3.1% errors']]} />);
    try {
      const row = query(mount.container, 'routes-row-0')!;
      // Title and the compared value share the first line; the rest is the line under it.
      const firstLine = row.firstElementChild!;
      expect(firstLine.textContent).toBe('POST /checkout1.42 s');
      expect(row.textContent).toBe('POST /checkout1.42 s3.1% errors');
      expect(row.getAttribute('aria-label')).toBe('POST /checkout, Mean time: 1.42 s, Errors: 3.1% errors');
    } finally { mount.unmount(); }
  });
  it('draws the mark by what it means, so a true value that is bad never reads as a tick', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="tests" theme={context.theme}
      columns={[{ label: 'Test' }]} rows={[[ 'pager' ], [ 'widget' ]]}
      marks={[{ passed: true, label: 'Flaky', meaning: 'bad' }, { passed: false, label: 'Stable', meaning: 'good' }]} />);
    try {
      expect(query(mount.container, 'tests-mark-0')!.textContent).toContain('✗');
      expect(query(mount.container, 'tests-mark-1')!.textContent).toContain('✓');
    } finally { mount.unmount(); }
  });
  it('shows the status mark and announces its label for every CI row', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="checks" theme={context.theme}
      columns={[{ label: 'Check' }]} rows={[[ 'Unit' ], [ 'Build' ]]}
      marks={[{ passed: true, label: 'Passed', meaning: 'good' }, { passed: false, label: 'Failed', meaning: 'bad' }]} />);
    try {
      expect(query(mount.container, 'checks-mark-0')!.textContent).toContain('✓');
      expect(query(mount.container, 'checks-mark-1')!.textContent).toContain('✗');
      expect(query(mount.container, 'checks-row-0')!.getAttribute('aria-label')).toContain('Passed');
      expect(query(mount.container, 'checks-row-1')!.getAttribute('aria-label')).toContain('Failed');
    } finally { mount.unmount(); }
  });
  it('keeps every table row, drops the secondary column on a phone width and still reads it in each row', () => {
    const context = createSurfaceContext();
    // This table actually overflows a phone with the current shared text scale.
    const rows = Array.from({ length: 30 }, (_, index) => [`Person ${index}`, 'Professional', 'Paired 2 machines', '10:38']);
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <DataTable testID="people" label="Newest people" incomplete="More in the full view"
          columns={[{ label: 'Person' }, { label: 'Plan', priority: 'secondary' }, { label: 'Got to' }, { label: 'Joined' }]} rows={rows} />
      </PluginUiProvider>,
    );
    try {
      const table = query(mount.container, 'people')!;
      expect(table.getAttribute('role')).toBe('table');
      expect(query(mount.container, 'people-header-1')).not.toBeNull();
      layout(table, 300);
      expect(query(mount.container, 'people-header-1')).toBeNull();
      expect(query(mount.container, 'people-header-0')).not.toBeNull();
      expect(mount.container.querySelectorAll('[role="row"]')).toHaveLength(31);
      expect(query(mount.container, 'people-row-29')!.getAttribute('aria-label')).toBe('Person: Person 29, Plan: Professional, Got to: Paired 2 machines, Joined: 10:38');
      expect(query(mount.container, 'people-incomplete')!.textContent).toBe('More in the full view');
      layout(table, 900);
      expect(query(mount.container, 'people-header-1')).not.toBeNull();
    } finally {
      mount.unmount();
    }
  });

  // D309-5: in Exact values the Claude column read left-aligned ("$1.05" and "—" ragged) while the last column was right.
  it('sets every figure column on its trailing edge with its header, whatever its place', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="exact" theme={context.theme} label="Daily usage"
      columns={[{ label: 'Day' }, { label: 'Claude' }, { label: 'Note' }, { label: 'Billed', trailing: true }, { label: 'Codex' }]}
      rows={[['Nov 9', '$1.05', 'imported', 'at least $16.00', '$3.53'], ['Nov 10', '—', 'live', '$8.10', '$0.00']]} />);
    try {
      const cells = (row: number) => [...query(mount.container, `exact-row-${row}`)!.querySelectorAll('[role="cell"] div[dir="auto"], [role="cell"] span')];
      // The last match: the header row is preceded by its undrawn measuring copy.
      const alignOf = (text: string) => [...mount.container.querySelectorAll<HTMLElement>('div[dir="auto"]')]
        .filter((node) => node.textContent === text).at(-1)?.style.textAlign;
      expect(alignOf('$1.05')).toBe('right');
      expect(alignOf('—')).toBe('right');
      expect(alignOf('Claude')).toBe('right');
      // A declared figure column keeps the edge when one of its figures is said with words.
      expect(alignOf('$8.10')).toBe('right');
      expect(alignOf('at least $16.00')).toBe('right');
      // A word column keeps its leading edge.
      expect(alignOf('imported')).not.toBe('right');
      expect(cells(0).length).toBeGreaterThan(0);
    } finally { mount.unmount(); }
  });

  it('starts a list row\u2019s facts under the name, not under its picture', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataRows testID="people" theme={context.theme} label="Members"
      columns={[{ label: 'Member' }, { label: '' }, { label: 'Cost', trailing: true }]} rows={[['Nora', 'Totals', '$47.50'], ['Theo', 'Not shared', '\u2014']]}
      rowLeads={[<span key="picture" data-testid="picture">N</span>, undefined]} />);
    try {
      const picture = query(mount.container, 'picture')!;
      expect(mount.container.querySelectorAll('[data-testid="picture"]')).toHaveLength(1);
      const column = [...query(mount.container, 'people-row-0')!.querySelectorAll<HTMLElement>('div')]
        .find(node => node.textContent === 'Nora$47.50Totals' && !node.contains(picture));
      // Name, amount and facts share the column beside the picture.
      expect(column).toBeDefined();
      expect(query(mount.container, 'people-row-1')!.textContent).toBe('Theo\u2014Not shared');
    } finally { mount.unmount(); }
  });

  // Lab d2work (USAGE-LAB-FIDELITY-1202 D16): a wide ledger is a table whose rows keep what a list row has — its
  // identity marks around the name, the compared figure with its bar, the name as a disclosure, and detail beneath.
  it('draws a table row with the identity marks, proportion bar, compact figure and detail a list row has', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="ledger" theme={context.theme} label="Projects"
      columns={[{ label: 'Project' }, { label: 'Sessions' }, { label: 'Tokens', proportion: true }]}
      rows={[['happier', 14, 2_400_000], ['website', 3, 600_000]]}
      rowIds={['happier', 'website']}
      valueFormatter={(value) => value >= 1_000_000 ? `${value / 1_000_000}M` : value >= 1_000 ? `${value / 1_000}K` : String(value)}
      rowLeads={[<span key="lead" data-testid="lead-0">v</span>, undefined]}
      rowTrails={[<span key="marks" data-testid="marks-0">CX</span>, undefined]}
      renderIdentity={(_row, visual, index, rowLabel) => <button data-testid={`toggle-${index}`} aria-label={rowLabel}>{visual}</button>}
      renderRow={(_row, visual, index) => <>{visual}{index === 0 ? <span data-testid="detail-0">2 linked PRs</span> : null}</>} />);
    try {
      const table = query(mount.container, 'ledger')!;
      expect(table.getAttribute('role')).toBe('table');
      const row = query(mount.container, 'ledger-row-0')!;
      // The marks sit around the name in its cell, the figure keeps its compact ink, and the exact value is still read.
      expect(query(row, 'lead-0')).not.toBeNull();
      expect(query(row, 'marks-0')).not.toBeNull();
      expect(query(row, 'toggle-0')?.textContent).toBe('happier');
      expect(row.textContent).toContain('2.4M');
      expect(query(row, 'toggle-0')?.getAttribute('aria-label')).toBe('Project: happier, Sessions: 14, Tokens: 2,400,000');
      // The bar is the share of the largest row, as in the list.
      expect(query(mount.container, 'ledger-fill-0')!.style.width).toBe('100%');
      expect(query(mount.container, 'ledger-fill-1')!.style.width).toBe('25%');
      // The caller's detail opens beneath its own row, inside the table.
      expect(query(table, 'detail-0')).not.toBeNull();
      expect(query(mount.container, 'ledger-row-1')!.textContent).toContain('600K');
    } finally { mount.unmount(); }
  });
  it('keeps a row\u2019s own parts in its columns without a bar or a place on the bars\u2019 scale', () => {
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="ledger" theme={createSurfaceContext().theme} label="Projects"
      columns={[{ label: 'Project' }, { label: 'Sessions' }, { label: 'Cost', proportion: true }]}
      rows={[['website', 3, 25], ['happier', 14, 100], ['glass', 9, 400]]} subRows={[false, false, true]} />);
    try {
      expect(query(mount.container, 'ledger-fill-0')!.style.width).toBe('25%');
      expect(query(mount.container, 'ledger-fill-1')!.style.width).toBe('100%');
      expect(query(mount.container, 'ledger-fill-2')).toBeNull();
      expect(query(mount.container, 'ledger-row-2')!.getAttribute('aria-label')).toBe('Project: glass, Sessions: 9, Cost: 400');
    } finally { mount.unmount(); }
  });
  // Lab d2work Branches: a PR cell ends in its state, which the row's spoken reading says after the number.
  it('ends a tag column\u2019s cells in the row\u2019s state and reads it with the cell', () => {
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="branches" theme={createSurfaceContext().theme} label="Branches"
      columns={[{ label: 'Branch' }, { label: 'PR', tag: true }]} rows={[['relay-retry', '#2471'], ['local', '—']]} rowIds={['a', 'b']}
      rowTags={[{ label: 'Merged', badge: <span data-testid="pill">Merged</span> }, undefined]}
      renderIdentity={(_row, visual, index, rowLabel) => <button data-testid={`toggle-${index}`} aria-label={rowLabel}>{visual}</button>} />);
    try {
      const cell = query(mount.container, 'pill')!.closest('[role="cell"]')!;
      expect(cell.textContent).toBe('#2471Merged');
      expect(query(mount.container, 'toggle-0')?.getAttribute('aria-label')).toBe('Branch: relay-retry, PR: #2471 Merged');
      expect(query(mount.container, 'toggle-1')?.getAttribute('aria-label')).toBe('Branch: local, PR: —');
    } finally { mount.unmount(); }
  });
  // 77B V8 (lab d2work Projects): who worked on each row gets its own "Agents used" column so the marks line up, and the
  // whole sits inside the table as its last row, its figures in the rows' columns.
  it('draws the marks in their own column and the total as the last row in the same columns', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataTable testID="ledger" theme={context.theme} label="Projects"
      columns={[{ label: 'Project' }, { label: 'Agents used', marks: true }, { label: 'Sessions' }, { label: 'Tokens', proportion: true }]}
      rows={[['happier', 'Claude · Codex', 14, 2_400_000], ['website', 'Claude', 3, 600_000]]}
      rowTrails={[<span key="marks" data-testid="marks-0">CX</span>, <span key="marks" data-testid="marks-1">C</span>]}
      totalRow={['All projects', '', 17, 3_000_000]} />);
    try {
      const row = query(mount.container, 'ledger-row-0')!;
      const cells = [...row.querySelectorAll(':scope > [role="cell"]')];
      // The name cell holds only the name; the marks fill the second cell.
      expect(query(cells[0] as HTMLElement, 'marks-0')).toBeNull();
      expect(query(cells[1] as HTMLElement, 'marks-0')).not.toBeNull();
      expect(row.getAttribute('aria-label')).toContain('Agents used: Claude · Codex');
      const total = query(mount.container, 'ledger-total')!;
      const totals = [...total.querySelectorAll(':scope > [role="cell"]')].map(cell => cell.textContent);
      expect(totals).toEqual(['All projects', '', '17', '3,000,000']);
      expect(total.getAttribute('aria-label')).toBe('All projects, Sessions: 17, Tokens: 3,000,000');
    } finally { mount.unmount(); }
  });
  it('inks a column header in the secondary text role, not the muted one that falls under 3:1 on a light card', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <DataTable testID="ink" label="Orders by channel" columns={[{ label: 'Channel' }, { label: 'Orders' }]} rows={[['Web', 12]]} />
      </PluginUiProvider>,
    );
    try {
      const header = query(mount.container, 'ink-header-0')!;
      const rgb = (hex: string) => {
        const n = Number.parseInt(hex.slice(1), 16);
        return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
      };
      expect(context.theme.colors.secondaryText).not.toBe(context.theme.colors.mutedText);
      expect(header.style.color).toBe(rgb(context.theme.colors.secondaryText));
    } finally {
      mount.unmount();
    }
  });
  it('sets a column header at the cell size so it never outweighs the cells, and reads the figures in primary ink', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <DataTable testID="hier" label="Orders by channel" columns={[{ label: 'Channel' }, { label: 'Orders' }]} rows={[['Web', 12]]} />
      </PluginUiProvider>,
    );
    try {
      const header = query(mount.container, 'hier-header-1')!;
      const figure = Array.from(query(mount.container, 'hier-row-0')!.querySelectorAll<HTMLElement>('div')).find((node) => node.textContent === '12' && node.children.length === 0)!;
      const rgb = (hex: string) => {
        const n = Number.parseInt(hex.slice(1), 16);
        return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
      };
      expect(header.style.fontSize).toBe(figure.style.fontSize);
      expect(Number(header.style.fontWeight)).toBeGreaterThan(Number(figure.style.fontWeight));
      expect(figure.style.color).toBe(rgb(context.theme.colors.text));
    } finally {
      mount.unmount();
    }
  });
  it('draws a funnel step as a share of the largest step', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <HappierDataRows testID="funnel" theme={context.theme} columns={[{ label: 'Step' }, { label: 'People', proportion: true }]}
        rows={[['Signed up', 1284], ['Paired a machine', 642]]} />,
    );
    try {
      expect(query(mount.container, 'funnel-fill-0')!.style.width).toBe('100%');
      expect(query(mount.container, 'funnel-fill-1')!.style.width).toBe('50%');
      expect(query(mount.container, 'funnel-row-1')!.getAttribute('aria-label')).toContain('People: 642');
    } finally {
      mount.unmount();
    }
  });

  it('keeps exact values and the selected category when an earlier point is filtered', async () => {
    const context = createSurfaceContext();
    const points = [{ x: 'Mon', y: 214 }, { x: 'Tue', y: 236 }, { x: 'Wed', y: 183 }];
    const render = (visible: typeof points) => (
      <HappierDataChart testID="signups" theme={context.theme} label="Signups per day" style="bar" points={visible} />
    );
    const mount = mountThroughReactNativeWeb(render(points));
    try {
      const chart = query(mount.container, 'signups')!;
      expect(chart.getAttribute('aria-label')).toContain('Tue: Signups per day 236');
      const tuesday = [...chart.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(node => node.getAttribute('aria-label')?.includes('Tue: Signups per day 236'));
      expect(tuesday).toBeDefined();
      act(() => tuesday!.click());
      expect(query(mount.container, 'signups-readout')!.textContent).toContain('236');
      await mount.render(render(points.slice(1)));
      expect(query(mount.container, 'signups-readout')!.textContent).toContain('236');
      act(() => query(mount.container, 'signups-values-toggle')!.click());
      const exactLabels = [...mount.container.querySelectorAll('[data-testid^="signups-values-row-"]')]
        .map(row => row.getAttribute('aria-label'));
      expect(exactLabels).toEqual([
        expect.stringContaining('Signups per day: 236'),
        expect.stringContaining('Signups per day: 183'),
      ]);
    } finally {
      mount.unmount();
    }
  });

  it.each([
    ['days', ['2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z'], 'Orders, Dec 23 – Dec 24; As of Dec 24: Orders 23'],
    ['days across a year', ['2025-12-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
      'Orders, Dec 31, 2025 – Jan 1, 2026; As of Jan 1, 2026: Orders 23'],
    ['names that are not times', ['Berlin', '2026'], 'Orders, Berlin – 2026; As of 2026: Orders 23'],
  ])('reads the period starts on its time axis as a person says them (%s)', (_case, [first, second], expected) => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(<HappierDataChart testID="orders" theme={context.theme} label="Orders" style="line"
      period points={[{ x: first!, y: 17 }, { x: second!, y: 23 }]} />);
    try {
      expect(query(mount.container, 'orders')!.getAttribute('aria-label')).toBe(expected);
      expect(mount.container.textContent).not.toContain('T00:00');
    } finally { mount.unmount(); }
  });

  it('draws one series in one ink: the public chart has no "latest" bucket to single out', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <HappierDataChart testID="orders" theme={context.theme} label="Orders" style="bar" points={[{ x: 'Mon', y: 17 }, { x: 'Mon', y: 23 }]} />,
    );
    try {
      const bars = [...mount.container.querySelectorAll<HTMLElement>('[data-testid^="orders-bar-"]')];
      expect(bars).toHaveLength(2);
      expect(new Set(bars.map(bar => `${bar.style.backgroundColor}|${bar.style.opacity}`)).size).toBe(1);
      expect(query(mount.container, 'orders')!.getAttribute('aria-label')).toContain('Mon: Orders 17; Mon: Orders 23');
    } finally {
      mount.unmount();
    }
  });

  it('keeps the metric node identity when its value changes', async () => {
    const context = createSurfaceContext();
    const element = (value: number) => (
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Metric testID="metric" label="Signups this week" value={value} comparison={{ value: '+18%', label: 'vs the week before', meaning: 'good' }} />
      </PluginUiProvider>
    );
    const mount = mountThroughReactNativeWeb(element(1284));
    try {
      const node = query(mount.container, 'metric-value')!;
      expect(query(mount.container, 'metric')!.getAttribute('aria-label')).toBe('Signups this week: 1,284, +18% vs the week before');
      await mount.render(element(1290));
      expect(query(mount.container, 'metric-value')).toBe(node);
      expect(node.textContent).toBe('1,290');
    } finally {
      mount.unmount();
    }
  });

  it('never clamps a metric value to one line, so a long figure wraps instead of ending in an ellipsis', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Metric testID="metric" label="Agent time" size="stat" value={6840000} valueFormatter={() => '1 h 54 min'} />
      </PluginUiProvider>,
    );
    try {
      const style = getComputedStyle(query(mount.container, 'metric-value')!);
      expect(style.textOverflow).not.toBe('ellipsis');
      expect(style.whiteSpace).not.toBe('nowrap');
    } finally {
      mount.unmount();
    }
  });

  it('keeps a value with no space to wrap at inside its cell, never past the pane edge', () => {
    // Sentry's "First seen in example-app@2026.5.1" ran past a 308 px pane (QA-ARM-PHONE-1114 PHONE-VISUAL-08).
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Metric testID="metric" label="First seen in" size="stat" value="example-app@2026.5.1" caption="First seen in" />
      </PluginUiProvider>,
    );
    try {
      expect(getComputedStyle(query(mount.container, 'metric')!).maxWidth).toBe('100%');
    } finally {
      mount.unmount();
    }
  });

  it('binds each number to its unit so a narrow cell wraps between "1 h" and "54 min", never before "min"', () => {
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <Metric testID="metric" label="Agent time" size="stat" value={6840000} valueFormatter={() => '1 h 54 min'} />
      </PluginUiProvider>,
    );
    try {
      expect(query(mount.container, 'metric-value')!.textContent).toBe('1\u00a0h 54\u00a0min');
    } finally {
      mount.unmount();
    }
  });

  it('holds a pending comparison\'s room invisibly, and drops the hold once the comparison arrives', async () => {
    const theme = createSurfaceContext().theme;
    const element = (comparison?: { value: string; label: string; meaning: 'good' }) => (
      <HappierDataMetric testID="metric" theme={theme} size="stat" label="Per million tokens" value={0.43}
        comparisonRoom={{ value: '▼ 100%', label: 'vs before' }} {...(comparison ? { comparison } : {})} />
    );
    const mount = mountThroughReactNativeWeb(element());
    try {
      const room = query(mount.container, 'metric-comparison-room')!;
      expect(room.textContent).toBe('▼ 100%vs before');
      expect(getComputedStyle(room).opacity).toBe('0');
      expect(room.closest('[aria-hidden="true"]')).toBe(room);
      expect(query(mount.container, 'metric')!.getAttribute('aria-label')).toBe('Per million tokens: 0.43');
      await mount.render(element({ value: '▼ 57%', label: 'vs before', meaning: 'good' }));
      expect(query(mount.container, 'metric-comparison-room')).toBeNull();
    } finally {
      mount.unmount();
    }
  });
});
