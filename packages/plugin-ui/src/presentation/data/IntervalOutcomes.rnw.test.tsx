import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierUiPlatformProvider } from '../../environment/context.js';
import { IntervalTimeline, selectIntervalTrackRun, stepIntervalTrackRun } from './IntervalTimeline.js';
import { OutcomeScatter } from './OutcomeScatter.js';
import { readHitAreaReach } from '../interaction/hitArea.testSupport.js';
import { ChartInteractionProvider } from './ChartDatum.js';
import { HappierPageSectionContext } from '../layout/PageSection.js';
import { HAPPIER_PAGE_METRICS } from '../layout/pageMetrics.js';

const query = (root: HTMLElement, id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const scatterPlotX = (point: HTMLElement) => Number(point.getAttribute('cx'))
  + Number.parseFloat(getComputedStyle(point.closest('svg')!.parentElement!).left);

describe('neutral intervals and outcomes', () => {
  it('uses one SVG and one plot-level datum target while keeping scatter separation linear', () => {
    const points = Array.from({ length: 240 }, (_, index) => ({
      id: `cost-count-${index}`, label: `Sample ${index}`, x: index % 20, y: Math.floor(index / 20),
    }));
    const allPoints = [...points, { id: 'isolated', label: 'Isolated', x: 25, y: 0 }];
    const abs = vi.spyOn(Math, 'abs');
    let comparisons = 0;
    let mount: ReturnType<typeof mountThroughReactNativeWeb> | undefined;
    try {
      mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID, renderTrigger) =>
        <span data-testid={testID} data-tooltip={datum.label}>{renderTrigger ? renderTrigger({ onHoverChange() {}, onFocusChange() {}, onPress() {} }) : visual}</span>}>
        <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE}
          testID="cost-count" label="Samples" xLabel="Cost" yLabel="Merged" geometry={{ width: 1200, height: 800 }} points={allPoints} />
      </ChartInteractionProvider>);
      comparisons = abs.mock.calls.length;
      expect(mount.container.querySelectorAll('svg')).toHaveLength(1);
      expect(mount.container.querySelectorAll('[data-testid^="cost-count-datum-"]')).toHaveLength(0);
      expect(query(mount.container, 'cost-count-select')).toBeTruthy();
      expect(comparisons).toBeLessThanOrEqual(allPoints.length * 18);
      act(() => query(mount!.container, 'cost-count-select')!.focus());
      expect(abs.mock.calls).toHaveLength(comparisons);
      expect(mount.container.querySelectorAll('[data-tooltip="Sample 0"]')).toHaveLength(1);
    } finally { abs.mockRestore(); mount?.unmount(); }
  });
  it('keeps the named Session clear of other marks when the chart row is crowded', () => {
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE}
      testID="value-neighbors" label="Session value" xLabel="Cost" yLabel="Merged" geometry={{ width: 520, height: 320 }}
      xDomain={[0, 100]} yDomain={[0, 4]} points={[
        { id: 'named', label: 'Costliest Session', x: 90, y: 1, labelled: true },
        { id: 'left', label: 'Another Session', x: 82, y: 1 },
        { id: 'higher', label: 'Higher Session', x: 82, y: 3 },
      ]} />);
    try {
      const label = query(mount.container, 'value-neighbors-label-named')!;
      expect(label.textContent).toBe('Costliest Session');
      const placement = getComputedStyle(label.parentElement!);
      const dot = query(mount.container, 'value-neighbors-point-left')!;
      const svg = dot.closest('svg')!;
      const radius = Number(dot.getAttribute('r'));
      const plotHeight = Number(svg.getAttribute('height')) - 2 * radius;
      const translation = Number(/translateY\((-?[\d.]+)px\)/.exec(placement.transform)?.[1] ?? 0);
      const top = Number.parseFloat(placement.top) / 100 * plotHeight + translation;
      const bottom = top + Number.parseFloat(getComputedStyle(label).lineHeight);
      const otherY = Number(dot.getAttribute('cy')) - radius;
      expect(bottom <= otherY - radius || top >= otherY + radius).toBe(true);
    } finally { mount.unmount(); }
  });

  it('keeps scatter ink visible before its width has been measured', () => {
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="unmeasured"
      label="Samples" xLabel="Cost" yLabel="Merged" points={[{ id: 'first', label: 'First', x: 0, y: 0 }, { id: 'last', label: 'Last', x: 1, y: 1 }]} />);
    try {
      expect(mount.container.querySelectorAll('svg')).toHaveLength(1);
      expect(query(mount.container, 'unmeasured-point-first')?.getAttribute('cx')).toBe('0%');
      expect(query(mount.container, 'unmeasured-point-last')?.getAttribute('cx')).toBe('100%');
      expect(query(mount.container, 'unmeasured-plot-target')).toBeNull();
    } finally { mount.unmount(); }
  });
  it('keeps the entire scatter dot inside the ink viewport at opposite axes', () => {
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="edge-ink"
      label="Samples" xLabel="Cost" yLabel="Merged" geometry={{ width: 500, height: 320 }}
      points={[{ id: 'first', label: 'First', x: 0, y: 0 }, { id: 'last', label: 'Last', x: 1, y: 1 }]} />);
    try {
      const ink = mount.container.querySelector('svg')!;
      const first = query(mount.container, 'edge-ink-point-first')!;
      const last = query(mount.container, 'edge-ink-point-last')!;
      const radius = Number(first.getAttribute('r'));
      expect(Number(first.getAttribute('cx'))).toBe(radius);
      expect(Number(first.getAttribute('cy')) + radius).toBe(Number(ink.getAttribute('height')));
      expect(Number(last.getAttribute('cx')) + radius).toBe(Number(ink.getAttribute('width')));
      expect(Number(last.getAttribute('cy'))).toBe(radius);
      expect(scatterPlotX(first)).toBe(0);
      expect(Number.parseFloat(getComputedStyle(ink.parentElement!).top) + Number(last.getAttribute('cy'))).toBe(0);
    } finally { mount.unmount(); }
  });
  it.each(['full', 'tile'] as const)('uses admitted domain precision without changing visible date wording at %s', size => {
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID, renderTrigger) =>
      <span data-testid={testID} title={datum.value}>{renderTrigger ? renderTrigger({ onHoverChange() {}, onFocusChange() {}, onPress() {} }) : visual}</span>}>
      <IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="dated" label="Resets" size={size} domain={{ start: 0, end: 24 }}
        geometry={{ width: 500, height: 160 }} formatValue={() => 'Tomorrow, 12:00'}
        intervals={[{ id: 'reset', kind: 'point', label: 'Weekly', start: 12, end: 12,
          datum: { label: 'Weekly', value: '2026-11-01T12:00:30.125Z · 69.875%' } }]} />
    </ChartInteractionProvider>);
    try {
      expect(query(mount.container, size === 'full' ? 'dated-datum-reset' : 'dated-values-datum-reset')?.title).toBe('2026-11-01T12:00:30.125Z · 69.875%');
      if (size === 'full') {
        act(() => query(mount.container, 'dated-select-reset')!.click());
        expect(query(mount.container, 'dated-readout')?.textContent).toContain('Tomorrow, 12:00');
      }
      expect(mount.container.textContent).not.toContain('2026-11-01T12:00:30.125Z');
    } finally { mount.unmount(); }
  });
  it('keeps dense scatter marks behind one pointer target while exact values own keyboard access', () => {
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <span data-testid={testID} data-placement={datum.placement} title={`${datum.label}: ${datum.value}`}>{visual}</span>}>
      <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="dense-scatter" label="Samples" xLabel="Cost" yLabel="Merged"
        xDomain={[0, 1]} yDomain={[0, 1]} geometry={{ width: 390, height: 180 }}
        points={[{ id: 'a', label: 'Audit', x: 0, y: 0 }, { id: 'b', label: 'Docs', x: 0, y: 0 }]} />
    </ChartInteractionProvider>);
    try {
      expect(query(mount.container, 'dense-scatter-plot-target')).toBeTruthy();
      expect(query(mount.container, 'dense-scatter-select')).toBeNull();
      expect(mount.container.querySelectorAll('[data-testid^="dense-scatter-datum-"]')).toHaveLength(0);
      const target = query(mount.container, 'dense-scatter-plot-target')!;
      act(() => target.dispatchEvent(new MouseEvent('pointermove', {
        bubbles: true, clientX: 1, clientY: Number.parseFloat(target.style.height) - 1,
      })));
      expect(query(mount.container, 'dense-scatter-datum-b')?.getAttribute('data-placement')).toBe('top');
    } finally { mount.unmount(); }
  });
  it('binds scatter marks and timeline controls to the host datum without replacing their selection', () => {
    const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID, renderTrigger) =>
      <span data-testid={testID} data-tooltip={datum.label} title={`${datum.label}: ${datum.value}`}>{renderTrigger ? renderTrigger({
        onHoverChange() {}, onFocusChange() {}, onPress() {},
      }) : visual}</span>}>
      <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="hover-scatter" label="Runs" xLabel="Tokens" yLabel="Merged"
        formatX={value => value > 1000 ? '4.2M' : String(value)}
        geometry={{ width: 500, height: 320 }} points={[{ id: 'a', label: 'Audit', x: 4186010, y: 2 }, { id: 'b', label: 'Docs', x: 1, y: 0 }]} />
      <IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="hover-time" label="Resets" domain={{ start: 0, end: 24 }}
        geometry={{ width: 500, height: 160 }} intervals={[{ id: 'reset', kind: 'point', label: 'Weekly', start: 12, end: 12 }]} />
    </ChartInteractionProvider>);
    try {
      expect(query(mount.container, 'hover-time-datum-reset')?.title).toContain('12');
      act(() => query(mount.container, 'hover-scatter-select')!.focus());
      expect(mount.container.querySelector('[data-tooltip="Audit"]')?.getAttribute('title')).toContain('4,186,010');
      act(() => query(mount.container, 'hover-time-select-reset')!.click());
      expect(query(mount.container, 'hover-scatter-readout')?.textContent).toContain('4.2M');
      expect(query(mount.container, 'hover-time-readout')?.textContent).toContain('Weekly');
    } finally { mount.unmount(); }
  });
  it('keeps a plotted scatter\'s values behind its Exact values toggle, every column named (acceptance r227 #71)', () => {
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="value" label="Session value"
      xLabel="Cost" yLabel="Merged PRs" annotationLabel="Pull request" valuesLabel="Exact values" valuesCollapseLabel="Hide values"
      geometry={{ width: 500, height: 320 }} points={[{ id: 'a', label: 'Audit', x: 4, y: 0, annotation: '#2 · open' },
        { id: 'b', label: 'Docs', x: 9, y: 1, annotation: '#6 · merged' }]} />);
    try {
      // At rest the plot is the body: no value rows repeat its points.
      expect(query(mount.container, 'value-plot')).not.toBeNull();
      expect(query(mount.container, 'value-values')).toBeNull();
      const toggle = query(mount.container, 'value-values-toggle')!;
      expect(toggle.textContent).toBe('Exact values');
      expect(toggle.tabIndex).toBe(0);
      act(() => toggle.click());
      expect(query(mount.container, 'value-values-toggle')!.textContent).toBe('Hide values');
      // Every value is read with its column's name, the annotation's too.
      const spoken = query(mount.container, 'value-values-row-0')!.getAttribute('aria-label');
      expect(spoken).toContain('Cost: 4');
      expect(spoken).toContain('Merged PRs: 0');
      expect(spoken).toContain('Pull request: #2 · open');
    } finally { mount.unmount(); }
  });
  it('speaks the caption\'s basis once with each bare amount, opened and without a plot (review J-B51)', async () => {
    const basis = 'API-equivalent, not your bill · USD';
    const render = (width: number) => <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="money" label="Session value"
      xLabel="Session cost" yLabel="Merged PRs" basis={basis} formatX={value => `$${value.toFixed(2)}`}
      geometry={{ width, height: 320 }} points={[{ id: 'a', label: 'Audit', x: 4, y: 0 }, { id: 'b', label: 'Docs', x: 9, y: 2 }]} />;
    const mount = mountThroughReactNativeWeb(render(500));
    try {
      act(() => query(mount.container, 'money-values-toggle')!.click());
      const opened = query(mount.container, 'money-values-row-0')!;
      expect(opened.getAttribute('aria-label')).toContain('$4.00');
      expect(opened.getAttribute('aria-label')!.split(basis)).toHaveLength(2);
      await mount.render(render(40));
      expect(query(mount.container, 'money-plot')).toBeNull();
      const fallback = query(mount.container, 'money-values-row-1')!;
      expect(fallback.getAttribute('aria-label')).toContain('$9.00');
      expect(fallback.getAttribute('aria-label')!.split(basis)).toHaveLength(2);
    } finally { mount.unmount(); }
  });
  it('names a rounded amount\'s focusable datum with the basis once, plotted and without a plot (review J-B51)', async () => {
    const basis = 'API-equivalent, not your bill · USD';
    // The host's trigger is named from the datum, as the app's ChartTooltip names it.
    const render = (width: number) => <ChartInteractionProvider renderDatum={(datum, visual, testID) =>
      <span data-testid={testID} tabIndex={0} aria-label={datum.accessibilityLabel ?? `${datum.label}: ${datum.value}`}>{visual}</span>}>
      <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="rounded" label="Session value" xLabel="Session cost" yLabel="Merged PRs"
        basis={basis} formatX={value => `$${value.toFixed(2)}`} geometry={{ width, height: 320 }}
        points={[{ id: 'a', label: 'Audit', x: 4.123456, y: 0 }, { id: 'b', label: 'Docs', x: 9.5, y: 2 }]} />
    </ChartInteractionProvider>;
    const mount = mountThroughReactNativeWeb(render(40));
    try {
      expect(query(mount.container, 'rounded-plot')).toBeNull();
      const bare = query(mount.container, 'rounded-row-datum-a')!;
      expect(bare.tabIndex).toBe(0);
      expect(bare.getAttribute('aria-label')).toContain('4.123456');
      expect(bare.getAttribute('aria-label')!.split(basis)).toHaveLength(2);
      expect(bare.textContent).not.toContain(basis);
      await mount.render(render(500));
      act(() => query(mount.container, 'rounded-values-toggle')!.click());
      const plotted = query(mount.container, 'rounded-row-datum-a')!;
      expect(plotted.getAttribute('aria-label')!.split(basis)).toHaveLength(2);
    } finally { mount.unmount(); }
  });
  it('keeps every fact visible as text when Exact values opens, at every width, by Enter and by Space (review J-B52)', async () => {
    const render = (width: number, annotation: string, annotationLabel: string) => <OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE}
      testID="narrow" label="Session value" xLabel="Cost" yLabel="PRs" annotationLabel={annotationLabel} valuesLabel="Exact values"
      valuesCollapseLabel="Hide values" geometry={{ width, height: 320 }}
      points={[{ id: 'a', label: 'A', x: 1, y: 0 }, { id: 'b', label: 'B', x: 9, y: 2 }, { id: 'c', label: 'C', x: 5, y: null, annotation }]} />;
    const press = (key: string) => act(() => {
      const toggle = query(mount.container, 'narrow-values-toggle')!;
      toggle.focus();
      const code = key === ' ' ? 'Space' : key;
      toggle.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
      toggle.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true, cancelable: true }));
      // A browser turns a native button's Enter and Space into this click; jsdom does not synthesize it.
      expect(toggle.tagName).toBe('BUTTON');
      toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    const shown = (text: string) => [...mount.container.querySelectorAll<HTMLElement>('[data-testid="narrow-values"] *')]
      .filter(node => node.children.length === 0 && node.textContent?.includes(text)).length;
    const long = 'No merged pull request is linked to this session yet';
    const heading = 'Linked pull requests, their review state and the branch they merged into';
    const mount = mountThroughReactNativeWeb(render(180, long, heading));
    try {
      expect(query(mount.container, 'narrow-plot')).not.toBeNull();
      expect(query(mount.container, 'narrow-values')).toBeNull();
      press('Enter');
      expect(shown(long)).toBeGreaterThan(0);
      press(' ');
      expect(query(mount.container, 'narrow-values')).toBeNull();
      press(' ');
      expect(query(mount.container, 'narrow-values')).not.toBeNull();
      // Short values beside a long heading, at widths around where a measured table would start to drop it.
      for (const width of [180, 240, 300, 360, 420, 520, 700]) {
        await mount.render(render(width, 'PR #5 · open', heading));
        expect.soft(shown('PR #5 · open'), String(width)).toBeGreaterThan(0);
      }
    } finally { mount.unmount(); }
  });
  it('names a caller-chosen scatter point beside its mark and draws a supplied reference value at its exact position', () => {
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="scatter" label="Runs"
      xLabel="Cost" yLabel="Merged" geometry={{ width: 500, height: 320 }}
      xGuides={[{ id: 'median', value: 25, label: 'Median run' }, { id: 'outside', value: 400, label: 'Beyond the plot' }]}
      legend={[{ id: 'own', label: 'Own agent', color: 'black' }, { id: 'other', label: 'Other agents', color: 'gray' }]}
      points={[{ id: 'a', label: 'Cheap run', x: 0, y: 0 }, { id: 'b', label: 'Costly run', x: 100, y: 2, labelled: true }]} />);
    try {
      expect(query(mount.container, 'scatter-label-b')!.textContent).toBe('Costly run');
      expect(query(mount.container, 'scatter-label-a')).toBeNull();
      expect(query(mount.container, 'scatter-guide-median')!.style.left).toBe('25%');
      // A value outside the plotted domain has no position; it is still stated in words.
      expect(query(mount.container, 'scatter-guide-outside')).toBeNull();
      expect(query(mount.container, 'scatter-legend')!.textContent).toBe('Own agentOther agents');
      expect(query(mount.container, 'scatter-guides')!.textContent).toContain('Median run: 25');
      expect(query(mount.container, 'scatter-guides')!.textContent).toContain('Beyond the plot: 400');
    } finally { mount.unmount(); }
  });
  it('exposes point events as one exact moment and retains focus selection at compact sizes', async () => {
    const render = (size: 'full' | 'tile') => <IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="events"
      label="Delivery" startLabel="When" domain={{ start: 0, end: 24 }} geometry={{ width: 500, height: 160 }} size={size}
      intervals={[{ id: 'arrives', label: 'Shipment', kind: 'point', start: 12, end: 12, annotation: 'Dock 2' }]} />;
    const mount = mountThroughReactNativeWeb(render('full'));
    try {
      act(() => query(mount.container, 'events-values-toggle')!.click());
      expect(query(mount.container, 'events-values-row-0')!.getAttribute('aria-label')).not.toContain('End');
      expect(query(mount.container, 'events-end-arrives')).toBeNull();
      act(() => query(mount.container, 'events-select-arrives')!.click());
      expect(query(mount.container, 'events-readout')!.textContent).toContain('When: 12');
      await mount.render(render('tile'));
      expect(query(mount.container, 'events-values-row-0')!.textContent).toContain('Dock 2');
      expect(query(mount.container, 'events-readout')!.textContent).toContain('Shipment');
    } finally { mount.unmount(); }
  });
  // DESIGN-1118-B S2: a waterfall's SQL rows read as code, led by their kind's mark (lab p7AddNow-trace).
  it('leads a row with its mark and sets an identifier label in the code face', () => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="spans"
      label="Request timeline" domain={{ start: 0, end: 412 }} geometry={{ width: 900, height: 200 }} size="full"
      intervals={[{ id: 'root', label: 'POST /checkout', start: 0, end: 412 },
        { id: 'q', label: 'SELECT * FROM carts WHERE id = $1', start: 12, end: 18, depth: 1, identifier: true,
          glyph: <span data-testid="spans-glyph-q" /> }]} />);
    try {
      const glyph = query(mount.container, 'spans-glyph-q');
      expect(glyph).not.toBeNull();
      // The drawn row's label (the exact rows behind Details keep the interface face).
      const label = [...mount.container.querySelectorAll<HTMLElement>('div, span')]
        .find((node) => node.childElementCount === 0 && node.textContent === 'SELECT * FROM carts WHERE id = $1'
          && node.style.fontFamily.includes('IBMPlexMono-Regular'));
      expect(label).toBeDefined();
      // The mark comes before the label it qualifies.
      expect(glyph!.compareDocumentPosition(label!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const root = [...mount.container.querySelectorAll<HTMLElement>('div, span')]
        .find((node) => node.childElementCount === 0 && node.textContent === 'POST /checkout')!;
      expect(root.style.fontFamily).not.toContain('IBMPlexMono-Regular');
    } finally { mount.unmount(); }
  });

  it('retains exact endpoint facts when a consumer supplies abbreviated visible labels', () => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="labels"
      label="Laboratory observation" domain={{ start: 0, end: 24 }} geometry={{ width: 390, height: 160 }}
      intervals={[{ id: 'known', label: 'Observation', start: 12.3456789, end: 13.000000001, startLabel: 'Morning', endLabel: 'Noon' },
        { id: 'unknown', label: 'Incomplete', start: 1, end: null, endLabel: 'Not observed' }]} />);
    try {
      act(() => query(mount.container, 'labels-values-toggle')!.click());
      const known = query(mount.container, 'labels-values-row-0')!;
      expect(known.textContent).toContain('Morning');
      expect(known.textContent).toContain('12.3456789');
      expect(known.textContent).toContain('13.000000001');
      expect(known.getAttribute('aria-label')).toContain('12.3456789');
      expect(known.getAttribute('aria-label')).toContain('13.000000001');
      expect(query(mount.container, 'labels-values-row-1')!.getAttribute('aria-label')).toContain('Unknown');
      act(() => query(mount.container, 'labels-select-known')!.click());
      expect(query(mount.container, 'labels-readout')!.textContent).toContain('12.3456789');
      expect(query(mount.container, 'labels-readout')!.textContent).toContain('13.000000001');
    } finally { mount.unmount(); }
  });

  it('states a time domain exactly through the consumer formatter, on the axis, rows and readout', () => {
    const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="clock"
      label="Runs today" domain={{ start: 0, end: 1440 }} geometry={{ width: 500, height: 200 }} formatValue={clock}
      intervals={[{ id: 'run', label: 'Nightly audit', start: 120, end: 160 }]} />);
    try {
      // The plot already lists every run; its exact rows wait behind Details instead of repeating it.
      expect(query(mount.container, 'clock-values-row-0')).toBeNull();
      act(() => query(mount.container, 'clock-values-toggle')!.click());
      const row = query(mount.container, 'clock-values-row-0')!;
      expect(row.getAttribute('aria-label')).toContain('Start – End: 02:00 – 02:40');
      expect(row.textContent).not.toContain('120');
      expect(query(mount.container, 'clock-plot')!.textContent).toContain('24:00');
      act(() => query(mount.container, 'clock-select-run')!.click());
      expect(query(mount.container, 'clock-readout')!.textContent).toContain('02:40');
    } finally { mount.unmount(); }
  });

  it('packs a lanes timeline into the fewest tracks per lane, keeping one track per run and one shared axis', () => {
    const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:00`;
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="lanes"
      label="Runs today" layout="lanes" laneLabel="Machine" domain={{ start: 0, end: 600 }} geometry={{ width: 800, height: 400 }}
      formatValue={clock} ticks={[180, 360]}
      intervals={[
        { id: 'a1', label: 'Audit', lane: 'devbox', track: 'audit', start: 0, end: 100 },
        { id: 'a2', label: 'Audit · waiting', lane: 'devbox', track: 'audit', start: 100, end: 140, pattern: 'hatched' },
        { id: 'b', label: 'Refactor', lane: 'devbox', track: 'refactor', start: 200, end: 300 },
        { id: 'c', label: 'Docs', lane: 'devbox', track: 'docs', start: 250, end: 400 },
        { id: 'd', label: 'Probe', lane: 'laptop', track: 'probe', start: 50, end: 60 },
      ]} />);
    try {
      // Two machines, each named once; ten rows of one-run-per-line would be the failure.
      expect(query(mount.container, 'lanes-lane-0')!.textContent).toContain('devbox');
      expect(query(mount.container, 'lanes-lane-1')!.textContent).toContain('laptop');
      expect(query(mount.container, 'lanes-lane-2')).toBeNull();
      // Audit (and its wait) and Refactor do not overlap and share one track; Docs overlaps Refactor.
      expect(mount.container.querySelectorAll('[data-testid^="lanes-lane-0-track-"]')).toHaveLength(2);
      expect(query(mount.container, 'lanes-lane-0-track-0')!.querySelector('[data-testid="lanes-interval-a2"]')).not.toBeNull();
      expect(query(mount.container, 'lanes-lane-0-track-0')!.querySelector('[data-testid="lanes-interval-b"]')).not.toBeNull();
      expect(query(mount.container, 'lanes-lane-0-track-1')!.querySelector('[data-testid="lanes-interval-c"]')).not.toBeNull();
      expect(mount.container.querySelectorAll('[data-testid^="lanes-lane-1-track-"]')).toHaveLength(1);
      expect(query(mount.container, 'lanes-axis')!.textContent).toBe('00:0003:0006:0010:00');
      // A run's target covers its whole track and meets the next track halfway across the gap between them.
      const reach = readHitAreaReach(query(mount.container, 'lanes-select-c')!);
      expect(reach).not.toBeNull();
      expect(reach!.top).toBeGreaterThan(0);
      expect(reach!.bottom).toBe(reach!.top);
      expect(reach!.left).toBe(0);
      act(() => query(mount.container, 'lanes-select-c')!.click());
      expect(query(mount.container, 'lanes-readout')!.textContent).toContain('Docs');
      act(() => query(mount.container, 'lanes-values-toggle')!.click());
      expect(query(mount.container, 'lanes-values-row-4')!.textContent).toContain('laptop');
    } finally { mount.unmount(); }
  });

  it.each(['ios', 'android', 'web'] as const)('%s lanes keep the dense drawing: one track per line on touch, a target per run on web', platform => {
    const intervals = [
      { id: 'a', label: 'Run A', lane: 'devbox', start: 1, end: 7 },
      { id: 'b', label: 'Run B', lane: 'devbox', start: 2, end: 8 },
      { id: 'c', label: 'Run C', lane: 'devbox', start: 7.4, end: 9 },
    ];
    const mount = mountThroughReactNativeWeb(<HappierUiPlatformProvider platform={{ platform, colorScheme: 'light' }}>
      <IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="touch" label="Parallel work" layout="lanes"
        domain={{ start: 0, end: 10 }} geometry={{ width: 390, height: 400 }} intervals={intervals} />
    </HappierUiPlatformProvider>);
    try {
      // Packing stays by drawn marks on every platform: A and C share a track, B overlaps A.
      const tracks = [...mount.container.querySelectorAll<HTMLElement>('[data-testid^="touch-lane-0-track-"]')];
      expect(tracks).toHaveLength(2);
      const trackHeight = Number.parseFloat(getComputedStyle(tracks[0]!).height);
      const parent = getComputedStyle(tracks[0]!.parentElement!);
      const gap = Number.parseFloat(parent.rowGap || parent.gap) || 0;
      const bar = query(mount.container, 'touch-interval-a')!;
      const barHeight = Number.parseFloat(getComputedStyle(bar).height);
      const barTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
      if (platform === 'web') {
        // A precise pointer keeps the dense track and a target per run: no touch floor is invented on web.
        const target = query(mount.container, 'touch-select-a')!;
        expect(Number.parseFloat(getComputedStyle(target).minHeight) || 0).toBe(0);
        expect(trackHeight + gap).toBeLessThan(24);
        expect(tracks[0]!.contains(target)).toBe(true);
      } else {
        // The whole track is the one press target (press and drag along it); runs never overlap targets.
        expect(query(mount.container, 'touch-select-a')).toBeNull();
        // A touch target is a hit area: the track keeps the dense bar's height and gap, never the finger's.
        expect(trackHeight).toBe(10);
        expect(trackHeight + gap).toBeLessThan(24);
        expect(tracks[0]!.getAttribute('role')).toBe('slider');
        expect(tracks[0]!.getAttribute('aria-label')).toContain('devbox');
        expect(barHeight).toBe(10);
      }
      expect(barTop + barHeight).toBeLessThanOrEqual(trackHeight);
      expect(Number.parseFloat(bar.style.left)).toBeCloseTo(10);
      expect(Number.parseFloat(bar.style.width)).toBeCloseTo(60);
    } finally { mount.unmount(); }
  });

  it('draws a lanes point with the domain marker ink at its moment, and a span without it', () => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="resets"
      label="Resets" layout="lanes" domain={{ start: 0, end: 100 }} geometry={{ width: 800, height: 400 }}
      renderMarker={interval => <span data-testid={`marker-${interval.id}`} />}
      intervals={[
        { id: 'r', label: 'Weekly resets', kind: 'point', lane: 'Claude Max', start: 25, end: 25 },
        { id: 's', label: 'Session', lane: 'Claude Max', start: 50, end: 70 },
      ]} />);
    try {
      const point = query(mount.container, 'resets-interval-r')!;
      expect(point.querySelector('[data-testid="marker-r"]')).not.toBeNull();
      expect(Number.parseFloat(point.style.left)).toBeCloseTo(25);
      expect(query(mount.container, 'resets-interval-s')!.querySelector('[data-testid="marker-s"]')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('labels lanes points beside their marks, keeps two close labelled points apart, and draws now across the lanes', () => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="resets"
      label="Resets" layout="lanes" domain={{ start: 0, end: 100 }} geometry={{ width: 800, height: 400 }}
      now={{ at: 10, label: 'now' }} ticks={[50]} formatTick={value => value === 0 ? 'Today' : value === 50 ? 'Wed' : null}
      renderMarker={interval => <span data-testid={`marker-${interval.id}`} />}
      intervals={[
        { id: 'weekly', label: 'Weekly resets', kind: 'point', lane: 'we-are', start: 20, end: 20, markLabel: 'Weekly' },
        { id: 'rolling', label: 'Rolling window resets', kind: 'point', lane: 'we-are', start: 21, end: 21, markLabel: 'Rolling window' },
        { id: 'late', label: 'Weekly resets', kind: 'point', lane: 'Leeroy', start: 99, end: 99, markLabel: 'Weekly' },
      ]} />);
    try {
      // Two close marks with words take two tracks of their lane rather than drawing over each other.
      expect(query(mount.container, 'resets-lane-0-track-1')).not.toBeNull();
      expect(query(mount.container, 'resets-mark-label-weekly')?.textContent).toBe('Weekly');
      // A word that would pass the plot's end is drawn before its mark.
      const late = query(mount.container, 'resets-mark-label-late')!;
      expect(late.style.right).not.toBe('');
      expect(late.style.left).toBe('');
      const now = query(mount.container, 'resets-now')!;
      expect(now.textContent).toBe('now');
      expect(Number.parseFloat((now.firstElementChild as HTMLElement).style.left)).toBeCloseTo(10);
      // The axis takes its own wording; an end the consumer leaves unnamed stays blank.
      const axis = query(mount.container, 'resets-axis')!.textContent;
      expect(axis).toContain('Today');
      expect(axis).toContain('Wed');
      expect(axis).not.toContain('100');
    } finally { mount.unmount(); }
  });

  it('picks the run nearest the finger along a track and steps through runs for assistive technology', () => {
    const track = [
      { id: 'a', label: 'A', start: 1, end: 3 },
      { id: 'wait', label: 'Wait', start: 3, end: 4, pattern: 'hatched' as const },
      { id: 'c', label: 'C', start: 6, end: 9 },
    ];
    const domain = { start: 0, end: 10 };
    // Inside a run selects it; between runs the nearer edge wins; a wait is part of the line, not a stop.
    expect(selectIntervalTrackRun(track, domain, 0.2)).toBe('a');
    expect(selectIntervalTrackRun(track, domain, 0.52)).toBe('c');
    expect(selectIntervalTrackRun(track, domain, 0.44)).toBe('a');
    expect(stepIntervalTrackRun(track, null, 1)).toBe('a');
    expect(stepIntervalTrackRun(track, 'a', 1)).toBe('c');
    expect(stepIntervalTrackRun(track, 'c', 1)).toBe('c');
    expect(stepIntervalTrackRun(track, 'c', -1)).toBe('a');
  });

  it.each(['rows', 'lanes'] as const)('%s draw the witnessed part of a span crossing either or both domain boundaries', layout => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={SURFACE_CONTEXT_THEME_FIXTURE} testID="clip" label="Work"
      layout={layout} domain={{ start: 0, end: 10 }} geometry={{ width: 800, height: 600 }}
      intervals={[
        { id: 'overnight', label: 'Night run', lane: 'devbox', start: -2, end: 5 },
        { id: 'late', label: 'Late run', lane: 'devbox', start: 6, end: 14 },
        { id: 'all-day', label: 'All-day run', lane: 'laptop', start: -1, end: 11 },
        { id: 'outside', label: 'Yesterday', lane: 'laptop', start: -5, end: -2 },
        { id: 'open-before', label: 'Open since yesterday', lane: 'laptop', start: -3, end: null },
        { id: 'reverse', label: 'Invalid observation', lane: 'laptop', start: 7, end: 3 },
      ]} />);
    try {
      const span = (id: string) => {
        const bar = query(mount.container, `clip-interval-${id}`);
        return bar ? [Number.parseFloat(bar.style.left || '0'), Number.parseFloat(bar.style.width)] : null;
      };
      expect(span('overnight')).toEqual([0, 50]);
      expect(span('late')![0]).toBeCloseTo(60);
      expect(span('late')![1]).toBeCloseTo(40);
      expect(span('all-day')).toEqual([0, 100]);
      // Nothing witnessed inside the domain: no mark, while the exact rows keep every value.
      expect(query(mount.container, 'clip-interval-outside')).toBeNull();
      expect(query(mount.container, 'clip-interval-open-before')).toBeNull();
      act(() => query(mount.container, 'clip-values-toggle')!.click());
      expect(query(mount.container, 'clip-values-row-0')!.getAttribute('aria-label')).toContain('-2');
      expect(query(mount.container, 'clip-values-row-4')!.getAttribute('aria-label')).toContain('Unknown');
      expect(query(mount.container, 'clip-values-row-5')!.getAttribute('aria-label')).toContain('Start – End: 7 – 3');
    } finally { mount.unmount(); }
  });

  it('draws a wide rows timeline as label | bar | value with its failure tag, and stacks the label over the bar when narrow', async () => {
    const intervals = [
      { id: 'root', label: 'POST /checkout', start: 0, end: 412, value: '412 ms' },
      { id: 'receipt', label: 'buildReceipt', depth: 1, start: 350, end: 408, value: '58 ms', flag: 'threw' },
    ];
    const render = (width: number) => <IntervalTimeline testID="wf" theme={SURFACE_CONTEXT_THEME_FIXTURE} label="Request timeline"
      intervals={intervals} domain={{ start: 0, end: 412 }} size="full" geometry={{ width, height: 400 }} />;
    const mount = mountThroughReactNativeWeb(render(900));
    try {
      const row = query(mount.container, 'wf-select-receipt')!;
      // One line: label (with its tag), the bar, then the value at the end.
      expect(row.textContent).toBe('buildReceiptthrew58 ms');
      expect(query(mount.container, 'wf-flag-receipt')!.textContent).toBe('threw');
      expect(row.getAttribute('aria-label')).toContain('buildReceipt, threw');
      expect(row.getAttribute('aria-label')).toContain('58 ms');
      const line = query(mount.container, 'wf-interval-receipt')!.parentElement!.parentElement!;
      expect(line.style.flexDirection).toBe('row');
      await mount.render(render(320));
      const narrowLine = query(mount.container, 'wf-interval-receipt')!.parentElement!.parentElement!;
      expect(narrowLine.style.flexDirection).not.toBe('row');
      expect(query(mount.container, 'wf-select-receipt')!.textContent).toBe('buildReceiptthrew58 ms');
    } finally { mount.unmount(); }
  });

  it('keeps the rows inset off a section sheet edge, and draws edge to edge elsewhere', () => {
    const timeline = <IntervalTimeline testID="wf" theme={SURFACE_CONTEXT_THEME_FIXTURE} label="Request timeline" size="full"
      intervals={[{ id: 'root', label: 'POST /checkout', start: 0, end: 412, value: '412 ms' }]} domain={{ start: 0, end: 412 }} />;
    const onSheet = mountThroughReactNativeWeb(<HappierPageSectionContext.Provider value={{ rowDividerColor: 'rgb(0, 0, 0)', rowInsetPx: 16, framed: true }}>
      {timeline}</HappierPageSectionContext.Provider>);
    const bare = mountThroughReactNativeWeb(timeline);
    try {
      const sheetBox = query(onSheet.container, 'wf')!.parentElement!;
      expect(sheetBox.style.paddingLeft).toBe('16px');
      expect(sheetBox.style.paddingTop).toBe(`${HAPPIER_PAGE_METRICS.rowPaddingVerticalPx}px`);
      expect(query(bare.container, 'wf')!.parentElement!.style.paddingLeft).toBe('');
    } finally { onSheet.unmount(); bare.unmount(); }
  });

  it('preserves every interval boundary, draws only witnessed spans and retains selection on resize', async () => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const intervals = [
      { id: 'chill', label: 'Chilling', start: -10, end: 0 },
      { id: 'open', label: 'Fermenting', start: 0, end: null, annotation: 'End not observed' },
      { id: 'reverse', label: 'Invalid observation', start: 15, end: 5 },
      { id: 'unknown', label: 'No temperature record', start: null, end: null },
    ];
    const render = (width: number, size: 'full' | 'tile' = 'full') => <IntervalTimeline testID="batches" theme={theme}
      label="Brewing batches" intervals={intervals} domain={{ start: -10, end: 20 }} basis="Hours from inoculation"
      size={size} geometry={{ width, height: 200 }} />;
    const mount = mountThroughReactNativeWeb(render(500));
    try {
      act(() => query(mount.container, 'batches-values-toggle')!.click());
      expect(query(mount.container, 'batches-values-row-0')).not.toBeNull();
      expect(query(mount.container, 'batches-values-row-0')!.getAttribute('aria-label')).toContain('Start – End: -10 – 0');
      expect(query(mount.container, 'batches-values-row-1')!.getAttribute('aria-label')).toContain('Start – End: 0 – Unknown');
      expect(query(mount.container, 'batches-values-row-2')!.getAttribute('aria-label')).toContain('Start – End: 15 – 5');
      expect(query(mount.container, 'batches-interval-chill')).not.toBeNull();
      expect(Number.parseFloat(query(mount.container, 'batches-interval-chill')!.style.width)).toBeCloseTo(100 / 3);
      expect(query(mount.container, 'batches-interval-open')).toBeNull();
      expect(query(mount.container, 'batches-start-open')).not.toBeNull();
      expect(query(mount.container, 'batches-interval-reverse')).toBeNull();
      act(() => query(mount.container, 'batches-select-open')!.click());
      expect(query(mount.container, 'batches-readout')!.textContent).toContain('Fermenting');
      await mount.render(render(320));
      expect(query(mount.container, 'batches-readout')!.textContent).toContain('End: Unknown');
      await mount.render(render(150, 'tile'));
      expect(query(mount.container, 'batches-plot')).toBeNull();
      expect(mount.container.querySelectorAll('[data-testid^="batches-values-row-"]')).toHaveLength(4);
      await mount.render(render(Infinity));
      expect(query(mount.container, 'batches-plot')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('plots signed, zero and extreme finite coordinates and exposes missing coordinates without inventing a point', async () => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const points = [
      { id: 'min', label: 'Low', x: -Number.MAX_VALUE, y: -Number.MAX_VALUE },
      { id: 'zero', label: 'Origin', x: 0, y: 0 },
      { id: 'max', label: 'High', x: Number.MAX_VALUE, y: Number.MAX_VALUE },
      { id: 'missing', label: 'Unmeasured', x: null, y: 0 },
    ];
    const render = (width: number, size: 'full' | 'inline' = 'full') => <OutcomeScatter testID="laboratory" theme={theme}
      label="Material samples" points={points} xLabel="Charge" yLabel="Deflection" basis="Observed measurements"
      size={size} geometry={{ width, height: 180 }} />;
    const mount = mountThroughReactNativeWeb(render(500));
    try {
      act(() => query(mount.container, 'laboratory-values-toggle')!.click());
      expect(query(mount.container, 'laboratory-values-row-3')).not.toBeNull();
      expect(query(mount.container, 'laboratory-values-row-3')!.getAttribute('aria-label')).toContain('Charge, Observed measurements: Unknown, Deflection: 0');
      expect(query(mount.container, 'laboratory-point-missing')).toBeNull();
      for (const id of ['min', 'zero', 'max']) {
        const point = query(mount.container, `laboratory-point-${id}`)!;
        expect(point).not.toBeNull();
        expect(point.getAttribute('cx')).not.toMatch(/NaN|Infinity/u);
        expect(point.getAttribute('cy')).not.toMatch(/NaN|Infinity/u);
      }
      expect(scatterPlotX(query(mount.container, 'laboratory-point-min')!)).toBe(0);
      // The axis centers span the inner plot after the horizontal ring margins.
      expect(scatterPlotX(query(mount.container, 'laboratory-point-zero')!)).toBeCloseTo(242);
      expect(scatterPlotX(query(mount.container, 'laboratory-point-max')!)).toBeCloseTo(484);
      const origin = query(mount.container, 'laboratory-select')!;
      expect(origin.getAttribute('aria-label')).toContain('Low, Charge:');
      act(() => origin.focus());
      expect(origin.getAttribute('aria-pressed')).toBe('true');
      act(() => origin.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
      expect(document.activeElement).toBe(origin);
      expect(query(mount.container, 'laboratory-readout')!.textContent).toContain('Charge: 0');
      expect(query(mount.container, 'laboratory-selected-zero')).not.toBeNull();
      await mount.render(render(390));
      expect(query(mount.container, 'laboratory-readout')!.textContent).toContain('Origin');
      await mount.render(render(150, 'inline'));
      expect(query(mount.container, 'laboratory-plot')).toBeNull();
      expect(mount.container.querySelectorAll('[data-testid^="laboratory-values-row-"]')).toHaveLength(4);
      await mount.render(render(Infinity));
      expect(query(mount.container, 'laboratory-plot')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('keeps outside-domain and nonfinite observations in the exact list and never gives them a plotted coordinate', () => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const mount = mountThroughReactNativeWeb(<OutcomeScatter theme={theme} testID="readings" label="Pressure readings"
      xLabel="Time" yLabel="Pressure" xDomain={[0, 1]} yDomain={[0, 1]}
      points={[{ id: 'outside', label: 'Outside', x: -1, y: 0 }, { id: 'invalid', label: 'Unavailable', x: 0, y: Number.NaN }]}
      geometry={{ width: 500, height: 180 }} />);
    try {
      // The plot is the body; the exact list, unplotted observations included, is one press away.
      act(() => query(mount.container, 'readings-values-toggle')!.click());
      expect(query(mount.container, 'readings-values-row-0')).not.toBeNull();
      expect(query(mount.container, 'readings-values-row-0')!.getAttribute('aria-label')).toContain('Time: -1');
      expect(query(mount.container, 'readings-values-row-1')!.getAttribute('aria-label')).toContain('Pressure: Unknown');
      expect(query(mount.container, 'readings-point-outside')).toBeNull();
      expect(query(mount.container, 'readings-point-invalid')).toBeNull();
    } finally { mount.unmount(); }
  });

  it('keeps coincident observations exact without overlapping touch controls, and retires a removed selection', async () => {
    const theme = SURFACE_CONTEXT_THEME_FIXTURE;
    const points = [{ id: 'first', label: 'First sample', x: 0, y: 0 }, { id: 'second', label: 'Second sample', x: 0, y: 0 },
      { id: 'isolated', label: 'Third sample', x: 1, y: 1 }];
    const render = (samples: typeof points) => <OutcomeScatter theme={theme} label="Samples" testID="coincident"
      xLabel="Voltage" yLabel="Current" points={samples} geometry={{ width: 390, height: 180 }} />;
    const mount = mountThroughReactNativeWeb(render(points));
    try {
      expect(query(mount.container, 'coincident-point-first')).not.toBeNull();
      expect(query(mount.container, 'coincident-point-second')).not.toBeNull();
      expect(query(mount.container, 'coincident-select')).not.toBeNull();
      expect(mount.container.querySelectorAll('[data-testid^="coincident-values-row-"]')).toHaveLength(0);
      act(() => query(mount.container, 'coincident-values-toggle')!.click());
      expect(mount.container.querySelectorAll('[data-testid^="coincident-values-row-"]')).toHaveLength(3);
      act(() => query(mount.container, 'coincident-select')!.click());
      expect(query(mount.container, 'coincident-readout')!.textContent).toContain('Third sample');
      await mount.render(render(points.slice(0, 2)));
      expect(query(mount.container, 'coincident-readout')).toBeNull();
      const first = query(mount.container, 'coincident-point-first')!;
      const second = query(mount.container, 'coincident-point-second')!;
      expect(scatterPlotX(first)).toBeCloseTo(187);
      expect(first.getAttribute('cx')).toBe(second.getAttribute('cx'));
      expect(first.getAttribute('cy')).toBe(second.getAttribute('cy'));
      await mount.render(render([]));
      expect(query(mount.container, 'coincident-plot')).toBeNull();
      expect(mount.container.querySelectorAll('[role="listitem"]')).toHaveLength(0);
    } finally { mount.unmount(); }
  });
});
