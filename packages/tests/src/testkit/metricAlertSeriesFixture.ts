export const hour = 3_600_000;
export const day = 24 * hour;
const week = 7 * day;
const defaultTo = Date.UTC(2026, 11, 14, 12);

export const anomalyPolicy = { robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10 } as const;

const dailyOtherPolicyChecks = [
    { policy: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 15 }, kind: 'anomaly' },
    { policy: { kind: 'percent_change', seasonality: 'none', direction: 'increase', percentThreshold: 50,
        minAbsoluteChange: 0, minPercentChange: 0 }, kind: 'normal' },
] as const;

export const metricAlertScenarios = [
    { name: 'daily', granularity: 'day', duration: day, seasonality: 'none', samples: 35, kind: 'anomaly', count: 36 },
    { name: 'hourly', granularity: 'hour', duration: hour, seasonality: 'none', samples: 35, kind: 'anomaly', count: 80 },
    { name: 'sparse hourly', granularity: 'hour', duration: hour, seasonality: 'none', samples: 35, kind: 'anomaly', count: 80 },
    { name: 'few daily observations', granularity: 'day', duration: day, seasonality: 'none', samples: 4, kind: 'insufficient_history', count: 5 },
    { name: 'unfinished day', granularity: 'day', duration: day, seasonality: 'none', samples: 35, kind: 'anomaly', count: 36, partial: true },
    { name: 'weekly', granularity: 'week', duration: week, seasonality: 'none', samples: 9, kind: 'anomaly', count: 10 },
    { name: 'sparse daily percent change', granularity: 'day', duration: day, seasonality: 'none', samples: 1, kind: 'insufficient_history', count: 9 },
    { name: 'weekday', granularity: 'day', duration: day, seasonality: 'weekday', samples: 10, kind: 'anomaly', count: 72 },
] as const;

export function metricAlertSeriesFixture(scenario: typeof metricAlertScenarios[number], to?: number) {
    const { name, duration, count, seasonality, samples, kind } = scenario;
    const completeTo = to ?? (duration === week ? Date.UTC(2026, 11, 14) : Math.floor(defaultTo / duration) * duration);
    const points = Array.from({ length: count }, (_, index) => {
        const previous = count - 1 - index;
        const from = completeTo - (previous + 1) * duration;
        const value = previous === 0 ? 20
            : seasonality === 'weekday' ? previous % 7 === 0 ? 10 : 100
            : duration === week ? 10
            : duration === hour ? previous <= 55 ? 10 : 20 : previous <= 6 ? 20 : 10;
        return { period: { from, to: from + duration }, value };
    }).filter((_, index) => {
        if (name === 'sparse hourly') return (count - 1 - index) % 3 !== 2;
        if (name === 'sparse daily percent change') return index === 0 || index === count - 1;
        return true;
    });
    const scheduledFor = 'partial' in scenario ? completeTo + duration / 2 : completeTo;
    const rows = scheduledFor > completeTo
        ? [...points, { period: { from: completeTo, to: completeTo + duration }, value: 10_000 }] : points;
    const otherPolicyChecks = name === 'daily' ? dailyOtherPolicyChecks
        : name === 'sparse daily percent change' ? [{ policy: dailyOtherPolicyChecks[1].policy, kind: 'anomaly' } as const]
        : [];
    return {
        rows, points, otherPolicyChecks, scheduledFor, completeTo, policy: { ...anomalyPolicy, seasonality },
        expected: kind === 'anomaly' ? { kind, score: 'infinite', comparableSamples: samples } as const
            : { kind, comparableSamples: samples } as const,
    };
}
