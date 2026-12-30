import { expect, it } from 'vitest';

import type { MetricCheckReading } from './monitoringMetricChecks';
import { readNumberCheckDays, readNumberCheckFacts } from './numberCheckFacts';

const DAY = 86_400_000;
const LIMIT = { value: 50, direction: 'below' } as const;
const look = (day: number, value: number | null, state: MetricCheckReading['state'] = value === null ? 'source_not_reachable' : value < 50 ? 'crossed' : 'fine'): MetricCheckReading =>
    ({ runId: `check-test-run-${day}`, at: (day + 1) * DAY, period: { from: day * DAY, to: (day + 1) * DAY }, value: value === null ? { kind: 'unavailable' } : { kind: 'available', value }, state });

it('counts one telling for each time the number passes its limit, not for each day it stays there', () => {
    const facts = readNumberCheckFacts([look(0, 60), look(1, 40), look(2, 30), look(3, null), look(4, 35), look(5, 60), look(6, 44)], LIMIT);
    // The day it couldn't be read is neither good again nor a further telling.
    expect(facts.told).toBe(2);
    expect(facts.toldFrom).toEqual([DAY, 6 * DAY]);
    expect(facts.counted).toEqual({ count: 6, average: 45 });
    expect(facts.lastPast).toEqual({ at: 7 * DAY, from: 6 * DAY, value: 44 });
    expect(facts.unit).toBe('day');
    expect(facts.curve).toMatchObject({ limit: { side: 'below', value: 50 }, pointIndex: 5 });
});

it('gives the average no more decimals than the numbers have', () => {
    expect(readNumberCheckFacts([look(0, 60), look(1, 61), look(2, 61)], LIMIT).counted.average).toBe(61);
    expect(readNumberCheckFacts([look(0, 1.5), look(1, 1.25), look(2, 1.25)], null).counted.average).toBe(1.33);
});

it('draws two looks at one day as that day’s newest number, and nothing from a single day', () => {
    const facts = readNumberCheckFacts([look(0, 60), { ...look(0, 62), at: DAY + 1 }], LIMIT);
    expect(facts.curve).toBeNull();
    expect(readNumberCheckFacts([look(0, 60), { ...look(0, 62), at: DAY + 1 }, look(1, 61)], LIMIT).curve?.points.map(({ value }) => value)).toEqual([62, 61]);
});

it('gives each of the last days its worst look, and none to a day it did not look', () => {
    const now = new Date(2026, 3, 15, 9).getTime();
    const today = { observedAt: new Date(2026, 3, 15, 8).getTime(), rank: 1 };
    const worse = { observedAt: new Date(2026, 3, 15, 7).getTime(), rank: 2 };
    const days = readNumberCheckDays([worse, today], bar => bar.rank, 3, now);
    expect(days.map(({ bar }) => bar)).toEqual([null, null, worse]);
});

it('counts the looks of an encrypted Account’s check without numbers, and what they told', () => {
    const unnumbered = (day: number, state: MetricCheckReading['state']) => ({ ...look(day, null, state) });
    const facts = readNumberCheckFacts([unnumbered(0, 'fine'), unnumbered(1, 'crossed'), unnumbered(2, 'crossed')], null);
    expect(facts).toMatchObject({ sealed: true, looks: 3, told: 1, curve: null, unit: 'day', counted: { count: 0, average: null } });
    // A check that never reached its numbers isn't an encrypted one.
    expect(readNumberCheckFacts([look(0, null)], LIMIT).sealed).toBe(false);
});
