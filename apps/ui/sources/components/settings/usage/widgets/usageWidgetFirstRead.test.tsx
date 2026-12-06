import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui/components';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { UsageWidgetFirstRead } from './usageWidgetFirstRead';
import { UsageBodyReadingRoom } from './usageBodyReadingRoom';

afterEach(() => standardCleanup());

// 82F loading reflow: on a fresh profile every card held one ~220 px list room while its code loaded and then jumped
// to its own height. The page's code-loading room (UsageWidgetBodyHost.web) and the body's first read both draw this
// one owner, so each card holds its own structure from the first frame.
it.each([
  ['usage_efficiency', 'mix'],
  ['usage_capacity', 'capacity'],
  ['usage_period_summary', 'summary'],
  ['usage_daily', 'chart'],
  ['usage_flow', 'chart'],
] as const)(
  'holds %s in its own first-read shape before its code and facts arrive',
  async (id, kind) => {
    const screen = await renderScreen(
      <WidgetPresentationProvider
        value={{
          size: 'medium',
          footprint: {
            columns: 2,
            columnSpan: 1,
            rowSpan: 1,
            width: 'half',
            height: 'regular',
          },
          geometry: { width: 640, height: 320 },
        }}
      >
        <UsageWidgetFirstRead id={id} input={{}} testID={`card.${id}.loading`} />
      </WidgetPresentationProvider>,
    );
    const rooms = screen.findAllByType(UsageBodyReadingRoom);
    expect(rooms.map((room) => room.props.shape?.kind)).toEqual([kind]);
    expect(rooms[0]!.props.testID).toBe(`card.${id}.loading`);
  },
);

// Rhythm's first read held a generic 174 px list room and the Overview row then grew by 193 px when the calendar and
// the weekday × hour grid landed (USAGE-UI-HELD round 3): its room now stands each grid at the height the shared grid
// geometry draws it at this width, for the calendar its query's period decides.
function presentAt(width: number, node: React.ReactNode) {
  return <WidgetPresentationProvider value={{ size: 'medium', footprint: { columns: 2, columnSpan: 1, rowSpan: 1, width: 'half', height: 'regular' },
    geometry: { width, height: 320 } }}>{node}</WidgetPresentationProvider>;
}
const DAY = 86_400_000;
const periodOf = (days: number) => ({ period: { startMs: Date.UTC(2026, 10, 1), endMs: Date.UTC(2026, 10, 1) + days * DAY }, timeZoneOffsetMinutes: 0 }) as never;

it('holds Rhythm in its calendar and weekday × hour rooms at the heights the grids draw', async () => {
  const { HappierSkeletonBlock } = await import('@happier-dev/plugin-ui/presentation');
  const quarter = await renderScreen(presentAt(483, <UsageWidgetFirstRead id="usage_rhythm" input={{}} query={periodOf(90)} testID="card.rhythm.loading" />));
  expect(quarter.findAllByType(UsageBodyReadingRoom).map((room) => room.props.shape?.kind)).toEqual(['rhythm']);
  // Month row 14 + 8, seven 11 px rows with 3 px gaps; seven dot rows as tall as (483 − 28 − 8 − 69) / 24 with 4 px gaps, then the hour axis.
  expect(quarter.findAllByType(HappierSkeletonBlock).map((block) => block.props.height)).toEqual([117, 7 * 15.75 + 6 * 4 + 4 + 14]);
});

it('holds a month of days as one strip of day cells over its axis', async () => {
  const { HappierSkeletonBlock } = await import('@happier-dev/plugin-ui/presentation');
  const month = await renderScreen(presentAt(483, <UsageWidgetFirstRead id="usage_rhythm" input={{}} query={periodOf(30)} testID="card.rhythm.loading" />));
  expect(month.findAllByType(HappierSkeletonBlock)[0]!.props.height).toBe(16 + 4 + 14);
});

it('holds the by-hour bars, pending, on a body too narrow for the weekday × hour grid', async () => {
  const { StackedSeriesChart } = await import('@happier-dev/plugin-ui/presentation');
  const phone = await renderScreen(presentAt(324, <UsageWidgetFirstRead id="usage_rhythm" input={{}} query={periodOf(90)} testID="card.rhythm.loading" />));
  expect(phone.findAllByType(StackedSeriesChart).map((chart) => chart.props.pending)).toEqual([true]);
});

it('leaves a Rhythm Style that draws its own body to that body', async () => {
  const screen = await renderScreen(presentAt(483, <UsageWidgetFirstRead id="usage_rhythm" input={{ style: 'sky' }} query={periodOf(90)} testID="card.rhythm.loading" />));
  expect(screen.findAllByType(UsageBodyReadingRoom)).toEqual([]);
});
