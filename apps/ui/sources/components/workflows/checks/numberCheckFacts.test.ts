import { expect, it } from 'vitest';

import type { MetricCheckReading } from './monitoringMetricChecks';
import { readNumberCheckDays, readNumberCheckFacts } from './numberCheckFacts';

const DAY = 86_400_000;
const LIMIT = { value: 50, direction: 'below' } as const;
const look = (day: number, value: number | null, state: MetricCheckReading['state'] = value === null ? 'source_not_reachable' : value < 50 ? 'crossed' : 'fine'): MetricCheckReading =>
    ({ runId: `check-test-run-${day}`, at: (day + 1) * DAY, period: { from: day * DAY, to: (day + 1) * DAY }, value: value === null ? { kind: 'unavailable' } : { kind: 'available', value }, state });

it('counts the Inbox notices actually written, even when the crossed state does not change', () => {
    const skipped = { ...look(1, 40), told: false };
    const corrected = { ...look(1, 35), at: 2 * DAY + 1, told: false };
    const quiet = [look(0, 60), skipped, corrected];
    expect(readNumberCheckFacts(quiet, LIMIT)).toMatchObject({
        told: 0, toldFrom: [], lastTold: null,
        curve: { points: [{ value: 60 }, { value: 35 }] },
    });
    const delivered = { ...look(2, 44), told: true };
    const newerSkipped = { ...look(3, 32), told: false };
    const correctedDelivered = { ...look(2, 38), at: 3 * DAY + 1, told: false };
    expect(readNumberCheckFacts([...quiet, delivered, correctedDelivered, newerSkipped], LIMIT)).toMatchObject({
        told: 1, toldFrom: [2 * DAY], lastTold: delivered,
        unit: 'day', curve: { limit: { side: 'below', value: 50 }, pointIndex: 3 },
    });
});

it('marks the period named by the sent notice when it differs from the look’s period', () => {
    const earlier = { ...look(1, 40), told: false };
    const delivered = { ...look(2, 45), told: { title: 'Daily orders', curve: {
        points: [{ value: 40, periodStart: DAY, periodEnd: 2 * DAY }], pointIndex: 0,
    } } };
    expect(readNumberCheckFacts([earlier, delivered], LIMIT)).toMatchObject({
        told: 1, toldFrom: [DAY], lastTold: delivered,
    });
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
    const unnumbered = (day: number, state: MetricCheckReading['state'], told = false) => ({ ...look(day, null, state), told });
    const skipped = [unnumbered(0, 'fine'), unnumbered(1, 'crossed'), unnumbered(1, 'crossed')];
    expect(readNumberCheckFacts(skipped, null).told).toBe(0);
    const delivered = unnumbered(2, 'crossed', true);
    expect(readNumberCheckFacts([...skipped, delivered], null)).toMatchObject({
        sealed: true, looks: 3, told: 1, lastTold: delivered, curve: null, unit: 'day', counted: { count: 0, average: null },
    });
    // A check that never reached its numbers isn't an encrypted one.
    expect(readNumberCheckFacts([look(0, null)], LIMIT).sealed).toBe(false);
});
