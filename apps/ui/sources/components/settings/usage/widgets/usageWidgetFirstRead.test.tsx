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
