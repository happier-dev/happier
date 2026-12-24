import { type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierUiTypographyProvider } from '../../environment/context.js';
import type { HappierTypeRole, HappierUiTypography } from '../../environment/types.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HAPPIER_TYPE_SCALE } from '../text/typeScale.js';
import { AlignedStatementList, AlignedStatementRow } from './AlignedStatement.js';
import { DotGrid } from './DotGrid.js';
import { ListeningMasts } from './ListeningMasts.js';
import { StackedSeriesChart } from './StackedSeriesChart.js';
import { TwoLineTimelineList, TwoLineTimelineRow } from './TwoLineTimeline.js';
import { UsageChartKey, UsageChartValues } from '../usage/charts/chartKit.js';
import { UsageAgentMoons } from '../usage/charts/UsagePlanetFamily.js';

const LARGEST = 1.7;
const roles = Object.fromEntries((Object.keys(HAPPIER_TYPE_SCALE) as HappierTypeRole[])
  .map((role) => [role, { ...HAPPIER_TYPE_SCALE[role] }])) as HappierUiTypography;

/** Happier's own pages: no plugin environment, a stylesheet that draws the words at the person's size, and the root's one text size. */
function mountOnAnAppPage(textScale: number, child: ReactNode) {
  return mountThroughReactNativeWeb(<HappierUiTypographyProvider typography={{ ...roles, stylesScaledByHost: true, textScale }}>
    {child}
  </HappierUiTypographyProvider>);
}

/** What `read` measures at the usual size, and at the largest. */
function compare<Value>(child: ReactNode, read: (root: HTMLElement) => Value): readonly [Value, Value] {
  return [1, LARGEST].map((scale) => {
    const mount = mountOnAnAppPage(scale, child);
    try { return read(mount.container); } finally { mount.unmount(); }
  }) as unknown as readonly [Value, Value];
}

const withText = (root: HTMLElement, text: string) => [...root.querySelectorAll<HTMLElement>('*')]
  .find((node) => node.children.length === 0 && node.textContent === text)!;
const px = (value: string) => parseFloat(value);

describe('shared charts on an app page at the largest text size', () => {
  it('gives a chart’s scale the room its larger words need, and takes it from the plot', () => {
    const [usual, largest] = compare(
      <StackedSeriesChart theme={theme} label="Cost" width={320} viewportHeight={120} variant="line" size="full" reducedMotion
        scaleGutter={44} testID="cost" axisTicks={['Mon', 'Tue']} showGrid
        series={[{ id: 'a', label: 'A', points: [{ id: 'mon', x: 'Mon', y: 2 }, { id: 'tue', x: 'Tue', y: 4 }] }]} />,
      (root) => px(root.querySelector('svg')!.getAttribute('width')!));
    expect(320 - usual).toBeCloseTo(44);
    expect(320 - largest).toBeCloseTo(44 * LARGEST);
  });

  it('widens the fixed columns of a statement and of a dated ledger with their figures', () => {
    const statement = compare(<AlignedStatementList theme={theme} aux="Of revenue">
      <AlignedStatementRow theme={theme} label="Fees" amount="$921.40" aux="9.9%" />
    </AlignedStatementList>, (root) => px(getComputedStyle(withText(root, '9.9%')).width));
    expect(statement[1]).toBeCloseTo(statement[0] * LARGEST);
    const ledger = compare(<TwoLineTimelineList>
      <TwoLineTimelineRow theme={theme} date="17 Nov" title="Order paid" />
    </TwoLineTimelineList>, (root) => px(getComputedStyle(withText(root, '17 Nov')).width));
    expect(ledger[1]).toBeCloseTo(ledger[0] * LARGEST);
  });

  it('gives a grid’s row labels and its axis row the room of their larger line', () => {
    const [usual, largest] = compare(<DotGrid theme={theme} label="By hour" testID="punch"
      rows={[{ id: 'mon', label: 'Mon' }]} columns={[{ id: '0', label: '12A' }, { id: '1', label: '' }]}
      cells={[{ id: 'a', row: 'mon', column: '0', label: 'Mon 12A', value: 1 }]} />,
    (root) => ({ label: px(getComputedStyle(withText(root, 'Mon')).width),
      axis: px(getComputedStyle(root.querySelector<HTMLElement>('[data-testid="punch-axis-0"]')!).height) }));
    expect(largest.label).toBeCloseTo(usual.label * LARGEST);
    expect(largest.axis).toBeCloseTo(usual.axis * LARGEST);
  });

  it('asks more room for a key beside its toggle, and never breaks the key’s figure', () => {
    const [usual, largest] = compare(<UsageChartValues theme={theme} label="Day" labels={{ show: 'Exact values', hide: 'Hide' }}
      table={{ columns: [{ label: 'Agent' }], rows: [['Codex']] }}
      lead={<UsageChartKey theme={theme} testID="key" items={[{ id: 'a', swatch: { kind: 'dot', color: '#000000' }, label: 'Codex', value: '1 h 24 min' }]} />} />,
    (root) => ({ room: px(getComputedStyle(root.querySelector<HTMLElement>('[data-testid="key"]')!.parentElement!).flexBasis),
      shrink: getComputedStyle(withText(root, '1 h 24 min')).flexShrink }));
    expect(largest.room).toBeCloseTo(usual.room * LARGEST);
    expect(largest.shrink).toBe('0');
  });

  it('stands fewer named columns side by side when each name is wider', () => {
    const [usual, largest] = compare(<ListeningMasts theme={theme} width={400} height={140} testID="masts" moreLabel={(count) => `${count} more`}
      masts={Array.from({ length: 9 }, (_, index) => ({ key: `s${index}`, name: `Service ${index}`, detail: `:517${index}`,
        accessibilityLabel: `Service ${index}`, testID: `mast.s${index}` }))} />,
    (root) => root.querySelectorAll('[data-testid^="mast.s"]').length);
    expect(largest).toBeGreaterThan(0);
    expect(largest).toBeLessThan(usual);

    const moons = compare(<UsageAgentMoons theme={theme} paint={{ accent: '#007aff', paper: '#ffffff', dark: false }} width={520} label="Agents" testID="moons" agents={[]}
      model={{ agents: ['a', 'b', 'c', 'd'].map((agentId) => ({ agentId, share: 0.25, activeDays: 86 })), periodDays: 90 }}
      labels={{ percent: () => '25%', days: (days, of) => `${days} of ${of} days`, unknownAgent: 'Unknown', caption: () => 'Moons',
        values: { showLabel: 'Exact values', hideLabel: 'Hide', unknownLabel: '—', agentColumn: 'Agent', shareColumn: 'Share', daysColumn: 'Days' } }} />,
    (root) => px(getComputedStyle(withText(root, 'a').parentElement!).width));
    expect(moons).toEqual([130, 260]);
  });
});
