import { act, Profiler } from 'react';
import { expect, it } from 'vitest';
import { UsageMeterSurface } from '../../../fixtures/external-authoring/src/usageMeterSurface.js';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '../../environment/index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContextFixture } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';

it('lets a public author render percent, unknown, zero and uncapped units with reset/accessibility facts', () => {
  const mount = mountThroughReactNativeWeb(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}><UsageMeterSurface /></HappierUiEnvironmentProvider>);
  const row = (name: string) => mount.container.querySelector(`[data-testid="meter-${name}"]`)!;
  try {
    expect(row('Weekly').textContent).toContain('~42% left');
    expect(row('Weekly').textContent).toContain('in 2h');
    expect(row('Weekly').getAttribute('aria-label')).toContain('approximately 42% left');
    expect(row('Unknown').textContent).toContain('Unavailable');
    expect(row('Unknown').getAttribute('aria-label')).toContain('resets in 1h');
    expect(row('Unknown cost').textContent).toContain('Unavailable');
    expect(row('Unknown cost').querySelector('[data-testid="meter-Unknown cost:bar"]')).toBeNull();
    expect(row('Unknown cost').getAttribute('aria-label')).toContain('unavailable');
    expect(row('Exhausted').textContent).toContain('0% left');
    expect(row('Exhausted').querySelector('[data-testid="meter-Exhausted:bar"]')).not.toBeNull();
    for (const [name, amount] of [['Cost', '$1.25'], ['Requests', '320 requests'], ['Zero cost', '$0.00']]) {
      expect(row(name).textContent).toContain(amount);
      expect(row(name).querySelector(`[data-testid="meter-${name}:bar"]`)).toBeNull();
      expect(row(name).getAttribute('aria-label')).toContain(amount);
    }
  } finally { mount.unmount(); }
});

it('widens its text columns with the text size, so a larger reset time is not cut', async () => {
  const { UsageMeterRow, USAGE_METER_METRICS } = await import('./UsageMeterRow.js');
  const theme = createSurfaceContextFixture().theme;
  const resetWidth = (textScale: number) => {
    const mount = mountThroughReactNativeWeb(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture({ textScale }))}>
      <UsageMeterRow theme={theme} label="Weekly" remainingPct={42} value="42% left" valueKnown resetText="in 4d 6h" accessibilityLabel="Weekly" />
    </HappierUiEnvironmentProvider>);
    try {
      const reset = [...mount.container.querySelectorAll<HTMLElement>('*')].find(element => element.childElementCount === 0 && element.textContent === 'in 4d 6h')!;
      return getComputedStyle(reset).width;
    } finally { mount.unmount(); }
  };
  expect(resetWidth(1)).toBe(`${USAGE_METER_METRICS.resetWidthPx}px`);
  expect(resetWidth(1.5)).toBe(`${USAGE_METER_METRICS.resetWidthPx * 1.5}px`);
});

it('attaches a width layout observer only for the responsive wide meter', async () => {
  const { UsageMeterRow } = await import('./UsageMeterRow.js');
  const theme = createSurfaceContextFixture().theme;
  const row = (testID: string, size: 'default' | 'card' | 'wide') => <UsageMeterRow theme={theme} testID={testID}
    label="Weekly" remainingPct={42} value="42% left" valueKnown resetText="in 2h"
    accessibilityLabel="Weekly, 42% left, resets in 2h" size={size} />;
  const mount = mountThroughReactNativeWeb(<>{row('default-meter', 'default')}{row('card-meter', 'card')}{row('wide-meter', 'wide')}</>);
  try {
    const layout = (testID: string) => (mount.container.querySelector(`[data-testid="${testID}"]`) as unknown as {
      __reactLayoutHandler?: unknown;
    }).__reactLayoutHandler;
    expect(layout('default-meter')).toBeUndefined();
    expect(layout('card-meter')).toBeUndefined();
    expect(layout('wide-meter')).toBeTypeOf('function');
  } finally { mount.unmount(); }
});

it('commits meter layout only when its responsive arrangement changes', async () => {
  const { UsageMeterRow, UsageMeterGrid, USAGE_METER_GRID_ONE_COLUMN_BELOW_PX } = await import('./UsageMeterRow.js');
  const { HAPPIER_PAGE_METRICS } = await import('../layout/pageMetrics.js');
  const theme = createSurfaceContextFixture().theme;
  const commits = { row: 0, grid: 0 };
  const mount = mountThroughReactNativeWeb(<>
    <Profiler id="row" onRender={() => { commits.row++; }}>
      <UsageMeterRow theme={theme} testID="responsive-meter" size="wide" label="Weekly"
        remainingPct={42} value="42% left" valueKnown resetText="in 2h" wideResetText="Today in 2h"
        accessibilityLabel="Weekly, 42% left" />
    </Profiler>
    <Profiler id="grid" onRender={() => { commits.grid++; }}>
      <UsageMeterGrid theme={theme} testID="responsive-meter-grid">
        <span>Weekly</span><span>Daily</span>
      </UsageMeterGrid>
    </Profiler>
  </>);
  const target = (id: string) => mount.container.querySelector(`[data-testid="${id}"]`) as HTMLElement & {
    __reactLayoutHandler: (event: HappierLayoutChangeEvent) => void;
  };
  const publish = (view: ReturnType<typeof target>, width: number) => act(() =>
    view.__reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } }));
  try {
    const row = target('responsive-meter'), grid = target('responsive-meter-grid');
    // A rule between rows is its own element; count the meter rows only.
    const gridRows = () => Array.from(grid.children).filter((child) => child.getAttribute('role') !== 'separator');
    const rowBoundary = HAPPIER_PAGE_METRICS.rowStackBelowWidthPx;
    const gridBoundary = USAGE_METER_GRID_ONE_COLUMN_BELOW_PX;
    const initial = { ...commits };
    for (const offset of [2, 1, 0]) {
      publish(row, rowBoundary + offset);
      publish(grid, gridBoundary + offset);
    }
    expect.soft(commits).toEqual(initial);
    const wide = { ...commits };
    expect(row.textContent).toContain('Today in 2h');
    expect(gridRows()).toHaveLength(1);
    publish(row, rowBoundary - 1);
    publish(grid, gridBoundary - 1);
    expect(commits).toEqual({ row: wide.row + 1, grid: wide.grid + 1 });
    expect(row.textContent).not.toContain('Today');
    expect(row.textContent).toContain('in 2h');
    expect(gridRows()).toHaveLength(2);
  } finally { mount.unmount(); }
});

it('draws a limit cell: the count over its plan limit, the sub line with its tinted mark, and the plan-limit tick', async () => {
  const { UsageMeterRow, UsageMeterGrid } = await import('./UsageMeterRow.js');
  const theme = createSurfaceContextFixture().theme;
  const cell = (testID: string, extra: object) => <UsageMeterRow theme={theme} layout="stacked" label="Inbound events" testID={testID}
    remainingPct={56} value="27,900" valueTail=" of 25,000" valueKnown accessibilityLabel="Inbound events, 27,900 of 25,000"
    sub="Webhooks, channels and email" {...extra} />;
  const mount = mountThroughReactNativeWeb(<UsageMeterGrid theme={theme}>
    {cell('boost', { sub: { before: 'Reset applied: ', mark: '+25,000', after: ' until 31 Dec' }, marker: 0.5 })}
    {cell('plain', { note: 'All in use' })}
    {cell('third', {})}
    {cell('fourth', {})}
  </UsageMeterGrid>);
  const q = (id: string) => mount.container.querySelector(`[data-testid="${id}"]`);
  try {
    expect(q('boost')!.textContent).toContain('27,900 of 25,000');
    expect(q('boost:sub')!.textContent).toBe('Reset applied: +25,000 until 31 Dec');
    expect(q('boost:mark')!.textContent).toBe('+25,000');
    expect((q('boost:bar:marker') as HTMLElement).style.left).toBe('50%');
    expect(q('plain:bar:marker')).toBeNull();
    expect(q('plain')!.textContent).toContain('All in use');
    // Four cells in three columns: a second row whose empty cells keep the hairlines running.
    const rows = Array.from(q('fourth')!.parentElement!.parentElement!.parentElement!.children).filter((row) => row.getAttribute('role') !== 'separator');
    expect(rows).toHaveLength(2);
    expect(rows[1]!.children).toHaveLength(3);
    // Its empty cells keep their columns (so grids stacked above one another stay aligned) but draw no rule into
    // nothing: a lone meter in a row reads as one meter, not as a meter beside empty boxes (Plans "This month").
    const ruleLeft = (cell: Element) => (cell as HTMLElement).style.borderLeftWidth;
    expect(ruleLeft(rows[1]!.children[1]!)).toBe('');
    expect(ruleLeft(rows[1]!.children[2]!)).toBe('');
    expect(ruleLeft(rows[0]!.children[1]!)).toBe('1px');
  } finally { mount.unmount(); }
});

it('draws its section\'s row line, stopping on the text edges when flat and running edge to edge on a card', async () => {
  const { UsageMeterRow, UsageMeterGrid } = await import('./UsageMeterRow.js');
  const { HappierPageSectionContext } = await import('../layout/PageSection.js');
  const theme = createSurfaceContextFixture().theme;
  const linesOf = (framed: boolean) => {
    const mount = mountThroughReactNativeWeb(
      <HappierPageSectionContext.Provider value={{ rowDividerColor: 'rgb(1, 2, 3)', rowInsetPx: 16, framed }}>
        <UsageMeterGrid theme={theme} testID="limits">
          {['a', 'b', 'c', 'd'].map((id) => <UsageMeterRow key={id} theme={theme} layout="stacked" label={id} remainingPct={50}
            value="1" valueKnown accessibilityLabel={id} />)}
        </UsageMeterGrid>
      </HappierPageSectionContext.Provider>);
    try {
      const lines = Array.from(mount.container.querySelectorAll('[data-testid="limits"] > [role="separator"]'));
      return lines.map((line) => {
        const style = getComputedStyle(line);
        return { insets: [style.marginLeft, style.marginRight].map((value) => parseFloat(value) || 0), color: style.backgroundColor };
      });
    } finally { mount.unmount(); }
  };
  expect(linesOf(false)).toEqual([{ insets: [16, 16], color: 'rgb(1, 2, 3)' }]);
  expect(linesOf(true)).toEqual([{ insets: [0, 0], color: 'rgb(1, 2, 3)' }]);
});

it('draws a dated change to a limit: its glyph before the line, and the tick where the new limit falls', async () => {
  const { UsageMeterRow } = await import('./UsageMeterRow.js');
  const theme = createSurfaceContextFixture().theme;
  const cell = (testID: string, extra: object) => <UsageMeterRow theme={theme} layout="stacked" label="Inbound events" testID={testID}
    remainingPct={56} value="14,200" valueTail=" of 25,000" valueKnown accessibilityLabel="Inbound events, 14,200 of 25,000"
    sub="Webhooks, channels and email" {...extra} />;
  const mount = mountThroughReactNativeWeb(<>
    {cell('lowered', { sub: { glyph: <span data-testid="clock" />, text: 'Lowers to 20,000 on Feb 1' }, marker: 0.8, note: 'At the limit' })}
    {cell('plain', {})}
  </>);
  const q = (id: string) => mount.container.querySelector(`[data-testid="${id}"]`);
  try {
    expect(q('lowered:sub')!.textContent).toBe('Lowers to 20,000 on Feb 1');
    // The glyph stands on the sub line, before its words, and nowhere on a plain row.
    const glyph = q('clock')!;
    expect(q('lowered')!.contains(glyph)).toBe(true);
    expect(glyph.compareDocumentPosition(q('lowered:sub')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(q('lowered:mark')).toBeNull();
    expect((q('lowered:bar:marker') as HTMLElement).style.left).toBe('80%');
    // The row's own state note keeps its place beside the change.
    expect(q('lowered')!.textContent).toContain('At the limit');
    expect(q('plain:sub')!.textContent).toBe('Webhooks, channels and email');
  } finally { mount.unmount(); }
});
