import { act, type ReactNode } from 'react';
import { expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageAtmosphere } from './UsagePlanetFamily.js';

const paint = { accent: '#007aff', paper: '#ffffff', dark: false };
const values = { show: 'Exact values', hide: 'Hide values', weekColumn: 'Week', peakColumn: 'At once', notRecorded: 'Not recorded' };

it('uses one plot target and at most one active datum for a full year of atmosphere marks', () => {
  const interactions: string[] = [];
  const chart = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual: ReactNode, _testID, trigger) => <span data-datum={datum.value}>
    {trigger?.({ onHoverChange: hovered => { if (hovered) interactions.push(`hover:${datum.value}`); }, onFocusChange: () => {}, onPress: () => { interactions.push(`press:${datum.value}`); } }) ?? visual}
  </span>}>
    <UsageAtmosphere
      theme={theme}
      paint={paint}
      width={480}
      label="Atmosphere"
      testID="atmosphere"
      model={{ weeks: Array.from({ length: 52 }, (_, index) => ({
        startMs: index + 1,
        endMs: index + 2,
        peak: index % 8 + 1,
        coverage: index === 1 ? { status: 'unknown' as const, method: 'unknown' as const } : { status: 'complete_for_supplied_facts' as const, method: 'runtime' as const },
      })) }}
      labels={{ week: startMs => `Week ${startMs}`, peak: count => `${count} at once`, firstWeek: 'First week', caption: () => 'Atmosphere', values }}
    />
  </ChartInteractionProvider>);
  try {
    expect(chart.container.querySelectorAll('svg')).toHaveLength(1);
    expect(chart.container.querySelectorAll('[data-testid="atmosphere.plot"]')).toHaveLength(1);
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(0);

    const dot = chart.container.querySelector<SVGCircleElement>('svg circle[fill="#007aff"]')!;
    const plot = chart.container.querySelector<HTMLElement>('[data-testid="atmosphere.plot"]')!;
    const move = (clientX: number, clientY: number) => act(() => plot.dispatchEvent(new MouseEvent('pointermove', {
      bubbles: true,
      clientX,
      clientY,
    })));
    move(Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy')));

    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(1);
    expect(chart.container.querySelector('[data-datum]')?.getAttribute('data-datum')).toBe('1');
    expect(interactions).toContain('hover:1');

    const unknownAngle = -Math.PI / 2 + 1.5 * (2 * Math.PI / 52);
    const unknownX = 240 + 71 * Math.cos(unknownAngle);
    const unknownY = 140 + 71 * Math.sin(unknownAngle);
    move(unknownX, unknownY);
    expect(chart.container.querySelectorAll('[data-datum]')).toHaveLength(1);
    expect(chart.container.querySelector('[data-datum]')?.getAttribute('data-datum')).toBe('Not recorded');
    expect(interactions).toContain('hover:Not recorded');

    act(() => plot.firstElementChild!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: unknownX, clientY: unknownY })));
    expect(interactions).toContain('press:Not recorded');
  } finally {
    chart.unmount();
  }
});
