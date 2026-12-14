import { expect, it, vi } from 'vitest';

import { projectUsageAgentCalendar } from './usageAgentCalendar.js';
import type { UsageAnalyticsContribution } from './usageAnalyticsContracts.js';

it('does not recopy accumulated accounting facts when rolling up calendar hours', () => {
    const hourMs = 3_600_000;
    const hourCount = 1_200;
    const startMs = Date.UTC(2026, 0, 1);
    const tokens = { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 100 };
    const cost = { reportedUsd: 0, estimatedUsd: null, currency: 'USD' };
    const contributions: UsageAnalyticsContribution[] = Array.from({ length: hourCount }, (_, hour) => ({
        id: `event-${hour}`, observedAtMs: startMs + hour * hourMs, agentId: 'claude',
        eventCount: 1, sessionId: `session-${hour % 10}`, turnId: null, modelId: null,
        projectKey: null, workspaceId: null, machineId: 'machine', source: 'runtime', tokens, cost,
    }));

    let priorEntriesCopied = 0;
    const set = Map.prototype.set;
    const census = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
        this: Map<unknown, unknown>, key: unknown, value: unknown,
    ) {
        // Count prior entries when an Agent's accumulator array is replaced.
        if (key === 'claude' && Array.isArray(value)) {
            const previous = this.get(key);
            if (previous !== value && Array.isArray(previous)) priorEntriesCopied += previous.length;
        }
        return set.call(this, key, value);
    });
    let calendar;
    try {
        calendar = projectUsageAgentCalendar({
            period: { startMs, endMs: startMs + hourCount * hourMs },
            timeZoneOffsetMinutes: 0,
            accounting: { v: 1, totals: { eventCount: hourCount, tokens, cost }, contributions },
        });
    } finally {
        census.mockRestore();
    }

    expect(calendar.periodSummary.totals).toMatchObject({ tokens: 120_000, eventCount: hourCount, sessions: 10 });
    expect(calendar.hours).toHaveLength(hourCount);
    expect(calendar.days).toHaveLength(50);
    expect(priorEntriesCopied).toBe(0);
});
