import { act } from 'react';
import { expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../../rnwMount.testSupport.js';
import { ChartInteractionProvider } from '../../data/ChartDatum.js';
import { UsageDayHorizon, UsageLaterHorizon, type UsageDayHorizonRow } from './UsageDayHorizon.js';

const clock = (hour: number) => `${Math.floor(hour)}:${String(Math.round((hour % 1) * 60)).padStart(2, '0')}`;
const row = (id: string, from: number, to: number, extra: Partial<UsageDayHorizonRow> = {}): UsageDayHorizonRow => ({
  id, name: `Session ${id}`, color: '#123456', reading: `${clock(from)} to ${clock(to)}`, live: false, spans: [{ from, to }], waits: [], ...extra });
const mountDay = (rows: readonly UsageDayHorizonRow[], options: Readonly<{ width?: number; height?: number; now?: number | null }> = {}) =>
  mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual) => <span data-datum={`${datum.label}: ${datum.value}`}>{visual}</span>}>
    <UsageDayHorizon theme={theme} paint={{ accent: '#007aff', paper: '#fff', dark: false }} waitColor="#c80" label="Today" rows={rows} domain={{ from: 8, to: 14.7 }} now={options.now === undefined ? 14.33 : options.now}
      width={options.width ?? 700} height={options.height ?? 180} clock={clock} moreLabel={count => `${count} more`}
      renderPlanet={spec => <i data-planet={spec.size} />} testID="day" />
  </ChartInteractionProvider>);
const bars = (container: HTMLElement) => [...container.querySelectorAll('rect[fill="#123456"]')]
  .map(bar => ({ x: Number(bar.getAttribute('x')), y: Number(bar.getAttribute('y')), width: Number(bar.getAttribute('width')) }));

it('draws the earliest Session at the foot, waits inside their own row, and the planet only on the day that is still running', () => {
  const day = mountDay([row('a', 8, 9), row('b', 10, 12, { waits: [{ from: 10.5, to: 11 }] }), row('c', 13, 14.33, { live: true })]);
  try {
    const drawn = bars(day.container);
    expect(drawn).toHaveLength(3);
    expect(drawn[0]!.y).toBeGreaterThan(drawn[1]!.y);
    expect(drawn[1]!.y).toBeGreaterThan(drawn[2]!.y);
    expect(day.container.querySelectorAll('path[stroke="#c80"]')).toHaveLength(1);
    expect(day.container.querySelectorAll('[data-planet]')).toHaveLength(1);
    expect(day.container.textContent).toContain('Session a');
    expect(day.container.textContent).toContain('14:20');
  } finally { day.unmount(); }
  const past = mountDay([row('a', 8, 9)], { now: null });
  try { expect(past.container.querySelectorAll('[data-planet]')).toHaveLength(0); } finally { past.unmount(); }
});

it('keeps a short card to the latest Sessions, counts the rest, and leaves names to the reading', () => {
  const day = mountDay(Array.from({ length: 30 }, (_, index) => row(String(index), 8 + index * 0.2, 8.1 + index * 0.2)), { width: 220, height: 96 });
  try {
    const drawn = bars(day.container);
    expect(drawn.length).toBeGreaterThan(3);
    expect(drawn.length).toBeLessThan(30);
    expect(Math.min(...drawn.map(bar => bar.y))).toBeGreaterThanOrEqual(0);
    expect(day.container.textContent).toContain(`${30 - drawn.length} more`);
    expect(day.container.textContent).not.toContain('Session');
  } finally { day.unmount(); }
});

it('reads every drawn Session from the keyboard, the latest first', () => {
  const day = mountDay([row('a', 8, 9), row('b', 10, 12)]);
  try {
    const plot = day.container.querySelector<HTMLElement>('[data-testid="day.plot"] [role="button"]')!;
    expect(plot.getAttribute('aria-label')).toBe('Session b: 10:00 to 12:00');
    act(() => { plot.focus(); plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(plot.getAttribute('aria-label')).toBe('Session a: 8:00 to 9:00');
  } finally { day.unmount(); }
});

it('lists what is still ahead in a short card with the soonest at the foot, and counts what does not fit', () => {
  const later = mountThroughReactNativeWeb(<UsageLaterHorizon theme={theme} label="Later today" now={14} width={180} height={100} clock={clock}
    runs={[17, 18.5, 21, 22, 23].map((at, index) => ({ id: String(index), name: `Run ${index}`, at }))} laterLabel={count => `${count} later`} testID="later" />);
  try {
    const text = (match: string) => [...later.container.querySelectorAll('text')].find(node => node.textContent?.includes(match));
    expect(Number(text('Run 0')!.getAttribute('y'))).toBeGreaterThan(Number(text('Run 1')!.getAttribute('y')));
    expect(text('2 later')).toBeTruthy();
    expect(text('Run 3')).toBeUndefined();
  } finally { later.unmount(); }
});
