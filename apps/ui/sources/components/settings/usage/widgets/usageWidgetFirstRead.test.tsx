import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui/components';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WidgetFrameBodyIdentityContext, type WidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { t } from '@/text';
import { UsageWidgetFirstRead } from './usageWidgetFirstRead';
import { UsageBodyReadingRoom } from './usageBodyReadingRoom';

afterEach(() => standardCleanup());

// 82F loading reflow: on a fresh profile every card held one ~220 px list room while its code loaded and then jumped
// to its own height. The page's code-loading room (UsageWidgetBodyHost.web) and the body's first read both draw this
// one owner, so each card holds its own structure from the first frame.
it.each([
  ['usage_efficiency', 'mix'],
  ['usage_period_summary', 'summary'],
  ['usage_daily', 'chart'],
  ['usage_flow', 'chart'],
  ['usage_capacity', 'stateLine'],
  ['usage_projections', 'stateLine'],
  // L15: these bodies held the generic ~174 px list room and then shrank to one line or grew into their portrait.
  ['usage_coach', 'stateLine'],
  ['usage_human_loop', 'stateLine'],
  ['usage_plan_fit', 'disclosure'],
  ['usage_night_shift', 'nightShift'],
  ['usage_planet', 'planet'],
  ['usage_breakdowns', 'ranked'],
  ['usage_session_value', 'ranked'],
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

// How you work's own cards held the generic three-row list room on a first visit and then moved by −42 to +126 px at 390
// (served 329, USAGE-FIDELITY item 6): each now holds the room its settled body was measured at.
it.each([
  ['usage_rhythm', { style: 'sky' }],
  ['usage_rhythm', { style: 'weekTide' }],
  ['usage_rhythm', { style: 'daylight' }],
  ['usage_parallel', { style: 'lanes' }],
  ['usage_run_length', {}],
  ['usage_recap', { style: 'personalRecords' }],
] as const)('holds %s %o in its own measured room, not the generic list', async (id, input) => {
  const { ItemLoadStateRows } = await import('@/components/ui/lists/ItemLoadStateRows');
  const screen = await renderScreen(presentAt(483, <UsageWidgetFirstRead id={id} input={input} query={periodOf(30)} testID="card.how.loading" />));
  const rooms = screen.findAllByType(UsageBodyReadingRoom);
  expect(rooms.map((room) => room.props.shape?.kind)).toEqual(['measured']);
  expect(screen.findAllByType(ItemLoadStateRows)).toEqual([]);
});

it('names a Rhythm Style that draws its own body while it holds that body\'s room', async () => {
  let identity: WidgetFrameBodyIdentity | null = null;
  await renderScreen(presentAt(483,
    <WidgetFrameBodyIdentityContext.Provider value={value => { identity = value; }}>
      <UsageWidgetFirstRead id="usage_rhythm" input={{ style: 'sky' }} query={periodOf(90)} testID="card.rhythm.loading" />
    </WidgetFrameBodyIdentityContext.Provider>,
  ));
  expect(identity).toEqual({ title: t('usage.board.charts.inputSky') });
});

// VISUAL-344 D4: How you work's records card was titled "Recap" until its body read, then "Personal records".
it('names the Personal records card while it holds its room, and leaves the Recap report its own title', async () => {
  const named = async (input: Readonly<Record<string, string>>) => {
    let identity: WidgetFrameBodyIdentity | null = null;
    const screen = await renderScreen(presentAt(483,
      <WidgetFrameBodyIdentityContext.Provider value={value => { identity = value; }}>
        <UsageWidgetFirstRead id="usage_recap" input={input} query={periodOf(30)} testID="card.records.loading" />
      </WidgetFrameBodyIdentityContext.Provider>,
    ));
    const shown = identity;
    await screen.unmount();
    return shown;
  };
  expect(await named({ style: 'personalRecords' })).toEqual({ title: t('usage.board.charts.inputPersonalRecords') });
  expect(await named({})).toBeNull();
});

// Night shift without chosen hours settles to its one hours line; Your planet settles to its portrait (L15).
it('holds Night shift as its one hours line while no night hours are chosen', async () => {
  const { HappierSkeletonBlock, DotGrid } = await import('@happier-dev/plugin-ui/presentation');
  const screen = await renderScreen(presentAt(640, <UsageWidgetFirstRead id="usage_night_shift" input={{}} query={periodOf(30)} testID="card.night.loading" />));
  expect(screen.findAllByType(HappierSkeletonBlock)).toHaveLength(1);
  expect(screen.findAllByType(DotGrid)).toEqual([]);
});

it('holds Your planet in its own portrait, pending, at the body width', async () => {
  const { UsagePlanetPortrait } = await import('@happier-dev/plugin-ui/presentation');
  const screen = await renderScreen(presentAt(483, <UsageWidgetFirstRead id="usage_planet" input={{}} query={periodOf(30)} testID="card.planet.loading" />));
  expect(screen.findAllByType(UsagePlanetPortrait).map((portrait) => portrait.props.pending)).toEqual([true]);
});

it('holds Night shift with chosen hours as its hero, its night-hour dots at the grid geometry height, and its hours line', async () => {
  const { HappierDataMetric, HappierSkeletonBlock } = await import('@happier-dev/plugin-ui/presentation');
  const { storage } = await import('@/sync/domains/state/storage');
  const original = storage.getState().settings.usageNightHoursV1;
  storage.setState(state => ({ settings: { ...state.settings, usageNightHoursV1: { startHour: 23, endHour: 7 } } }));
  try {
    const screen = await renderScreen(presentAt(640, <UsageWidgetFirstRead id="usage_night_shift" input={{}} query={periodOf(30)} testID="card.night.loading" />));
    expect(screen.findAllByType(HappierDataMetric).map((metric) => [metric.props.size, metric.props.pending])).toEqual([['hero', true]]);
    // Seven rows of eight night hours (23–06) across 640 px: the Mon label gutter and 8 px, eight cells 3 px apart as tall as they are wide, 4 px rows, the hour axis.
    const heights = screen.findAllByType(HappierSkeletonBlock).map((block) => block.props.height);
    expect(heights).toContain(7 * ((640 - 28 - 8 - 7 * 3) / 8) + 6 * 4 + 4 + 14);
  } finally {
    await act(async () => { storage.setState(state => ({ settings: { ...state.settings, usageNightHoursV1: original } })); });
  }
});
