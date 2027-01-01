import { describe, expect, it, vi } from 'vitest';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, type UsageAnalyticsContribution } from './usageAnalyticsContracts.js';
import { createEmptyUsageTokens } from './usageAggregation.js';
import { projectUsageAnalyticsSummary } from './usageSummary.js';
import { projectUsageWorkIntervals } from './usageWorkIntervals.js';
import { projectUsageAgentAccountingCalendar, projectUsageAgentAccountingCalendarSteps,
    projectUsageAgentCalendar, UsageAgentCalendarSchema } from './usageAgentCalendar.js';

describe('measured calendar accounting', () => {
    it('reads each contribution measurement once across hours, days, weeks, and local-hour groups', () => {
        const hour = 3_600_000;
        const tokens = createEmptyUsageTokens();
        const cost = { reportedUsd: 0.1, estimatedUsd: null, currency: 'USD' };
        const rows: UsageAnalyticsContribution[] = [
            { at: hour, agent: 'codex', session: 'same', tokens: { ...tokens, total: 3 } },
            { at: 25 * hour, agent: 'codex', session: 'same', tokens: { ...tokens, input: 5 } },
            { at: 49 * hour, agent: null, session: null, tokens: { ...tokens, total: 0 } },
        ].map((row, index) => ({ id: `event-${index}`, observedAtMs: row.at, agentId: row.agent, sessionId: row.session,
            tokens: row.tokens, eventCount: index === 2 ? 0 : 1, turnId: null, modelId: null, machineId: null,
            projectKey: null, workspaceId: null, source: 'runtime', cost }));
        const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions: rows,
            totals: { eventCount: 2, tokens, cost } });
        const input = { accounting, period: { startMs: 0, endMs: 72 * hour }, timeZoneOffsetMinutes: 0 };
        const expected = projectUsageAgentAccountingCalendar(input).projection;
        let measurements = 0;
        const contributions = accounting.contributions!.map(row => ({ ...row,
            get tokens() {
                measurements++;
                return row.tokens;
            },
        }));
        const result = projectUsageAgentAccountingCalendar({ ...input, accounting: { ...accounting, contributions } }).projection;
        expect(result).toEqual(expected);
        expect(result.periodSummary.totals).toMatchObject({ tokens: 8, tokensFromParts: true, sessions: 1, eventCount: 2 });
        expect(result.hourOfDayBuckets[0]?.totals).toMatchObject({ tokens: 8, sessions: 1 });
        expect(measurements).toBe(contributions.length);
    });

    it('yields while admitting rows to the calendar before it constructs buckets', () => {
        const tokens = { ...createEmptyUsageTokens(), total: 3 };
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        let observed = 0;
        const contributions: UsageAnalyticsContribution[] = Array.from({ length: 16 }, (_, index) => ({
            id: 'row-' + index, observedAtMs: 100 + index, agentId: 'codex', sessionId: 'session', turnId: null,
            modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', cost, eventCount: 1,
            get tokens() { observed++; return tokens; },
        }));
        const accounting = { v: 1 as const, contributions, totals: { tokens, cost, eventCount: 16 } };
        const input = { accounting, period: { startMs: 0, endMs: 3_600_000 }, timeZoneOffsetMinutes: 0 };
        const steps = projectUsageAgentAccountingCalendarSteps(input, () => observed > 0 && observed % 4 === 0);
        const first = steps.next();
        expect(first.done).toBe(false);
        expect(observed).toBe(4);
        let next = first;
        while (!next.done) next = steps.next();
        expect(next.value).toEqual(projectUsageAgentAccountingCalendar(input));
        expect(next.value.projection.periodSummary.totals.tokens).toBe(48);
    });

    it('yields while selecting calendar cost bases', () => {
        const tokens = { ...createEmptyUsageTokens(), total: 3 };
        const observed = new Set<number>();
        const contributions: UsageAnalyticsContribution[] = Array.from({ length: 16 }, (_, index) => ({
            id: 'row-' + index, observedAtMs: 100 + index, agentId: 'codex', sessionId: 'session', turnId: null,
            modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', tokens, eventCount: 1,
            cost: { get reportedUsd() { observed.add(index); return 0.125; }, estimatedUsd: null, currency: 'USD' },
        }));
        const cost = { reportedUsd: 2, estimatedUsd: null, currency: 'USD' };
        const accounting = { v: 1 as const, contributions, totals: { tokens, cost, eventCount: 16 } };
        const input = { accounting, period: { startMs: 0, endMs: 3_600_000 }, timeZoneOffsetMinutes: 0, costMode: 'reported' as const };
        let last = 0;
        const steps = projectUsageAgentAccountingCalendarSteps(input, () => {
            if (observed.size - last < 4) return false;
            last = observed.size;
            return true;
        });
        let next = steps.next();
        expect(next.done).toBe(false);
        expect(observed.size).toBe(4);
        while (!next.done) next = steps.next();
        expect(next.value).toEqual(projectUsageAgentAccountingCalendar(input));
    });

    it('counts account usage on the calendar when only Session-turn evidence is delivered', () => {
        const period = { startMs: 0, endMs: 86_400_000 };
        const tokens = createEmptyUsageTokens();
        const cost = { reportedUsd: 1, estimatedUsd: null, currency: 'USD' };
        const base = { observedAtMs: 500, agentId: 'codex', modelId: null, machineId: null, projectKey: null,
            workspaceId: null, source: 'runtime', eventCount: 1, cost } as const;
        const turn = { ...base, id: 'turn', sessionId: 'session', turnId: 'turn', tokens: { ...tokens, total: 15 } };
        const outside = { ...base, id: 'outside', sessionId: null, turnId: null, tokens: { ...tokens, total: 60 } };
        const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions: [turn, outside],
            totals: { eventCount: 2, tokens: { ...tokens, total: 75 }, cost } });
        const summary = projectUsageAnalyticsSummary(accounting, UsageAnalyticsQueryRequestSchema.parse({ dateRange: period, includeActivity: true }));
        expect(summary.summary?.accountingCalendar?.value.periodSummary.totals.tokens).toBe(75);
        const input = { accounting: { ...summary, contributions: [turn] }, period, timeZoneOffsetMinutes: 0 };
        expect(projectUsageAgentAccountingCalendar(input).projection.periodSummary.totals.tokens).toBe(75);
        expect(projectUsageAgentCalendar(input).days[0]?.totals.tokens).toBe(75);
    });

    it('preserves ordered addition for fractional measurements in retained contributions', () => {
        const hour = 3_600_000;
        const tokens = createEmptyUsageTokens();
        const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
        const contributions: UsageAnalyticsContribution[] = [
            { observedAtMs: 0, total: 2 ** 52 },
            { observedAtMs: hour, total: 0.5 },
            { observedAtMs: hour + 1, total: 0.5 },
        ].map((row, index) => ({ id: `retained-${index}`, observedAtMs: row.observedAtMs, agentId: 'codex',
            tokens: { ...tokens, total: row.total }, eventCount: 1, sessionId: 'one', turnId: null,
            modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'legacy_usage_report', cost }));
        const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions,
            totals: { eventCount: 3, tokens, cost } });
        const { projection } = projectUsageAgentAccountingCalendar({ accounting,
            period: { startMs: 0, endMs: 24 * hour }, timeZoneOffsetMinutes: 0 });
        const calendar = UsageAgentCalendarSchema.parse(projection);
        expect(calendar.hours.map(cell => cell.totals.tokens)).toEqual([2 ** 52, 1]);
        expect(calendar.periodSummary.totals.tokens).toBe(2 ** 52);
    });

    it('conserves reported totals plus parts-only floors across retained cells and calendar partitions', () => {
        const tokens = createEmptyUsageTokens();
        const rows: UsageAnalyticsContribution[] = [
            { ...tokens, total: 1000, input: 20 }, { ...tokens, input: 100, output: 50 },
            tokens, { ...tokens, total: 0, input: 500 },
        ].map((tokens, index) => ({ id: `measurement-${index}`, tokens, observedAtMs: 1000 + index,
            eventCount: 1, sessionId: 'session', turnId: null, agentId: index === 1 ? 'claude' : 'codex',
            modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime',
            cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD' } }));
        const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions: rows,
            totals: { eventCount: 4, tokens, cost: rows[0]!.cost } });
        const input = { accounting, period: { startMs: 0, endMs: 86_400_000 }, timeZoneOffsetMinutes: 0 };
        const carried = projectUsageAgentAccountingCalendar(input);
        for (const calendar of [carried.projection, projectUsageAgentCalendar({ ...input, accountingCalendar: carried,
            steering: { inputsObserved: true, coverage: 'partial', hourly: [] } })]) {
            const parsed = UsageAgentCalendarSchema.parse(calendar);
            for (const cell of [parsed.periodSummary, ...parsed.days, ...parsed.weeks, ...parsed.hours,
                ...parsed.weekdayHourBuckets, ...parsed.hourOfDayBuckets]) {
                expect(cell.totals).toMatchObject({ tokens: 1150, tokensFromParts: true });
                expect(cell.agents.find(agent => agent.agentId === 'claude')?.metrics)
                    .toMatchObject({ tokens: 150, tokensFromParts: true });
            }
        }
    });
});

it('combines dated hour membership without re-admitting each row into every wider calendar', () => {
    const hour = 3_600_000;
    const tokens = createEmptyUsageTokens();
    const cost = { reportedUsd: 0.1, estimatedUsd: null, currency: 'USD' };
    const contributions: UsageAnalyticsContribution[] = Array.from({ length: 240 }, (_, index) => ({
        id: 'event-' + index, observedAtMs: (index % 2) * hour + index,
        agentId: 'codex', sessionId: 'repeated-session', turnId: null, modelId: null,
        machineId: 'machine', projectKey: null, workspaceId: null, source: 'runtime',
        eventCount: 1, tokens: { ...tokens, total: 3 }, cost,
    }));
    let sessionInsertions = 0;
    const add = Set.prototype.add;
    const countSession = vi.spyOn(Set.prototype, 'add').mockImplementation(function (this: Set<unknown>, value: unknown) {
        if (value === 'repeated-session') sessionInsertions++;
        return add.call(this, value);
    });
    let calendar;
    try {
        const accounting = { v: 1 as const, contributions, totals: { eventCount: 240, tokens, cost } };
        calendar = projectUsageAgentAccountingCalendar({ accounting, period: { startMs: 0, endMs: 24 * hour },
            timeZoneOffsetMinutes: 0 }).projection;
    } finally {
        countSession.mockRestore();
    }
    expect(sessionInsertions).toBeLessThan(3 * contributions.length);
    expect(calendar.hours.map(cell => [cell.totals.tokens, cell.totals.sessions])).toEqual([[360, 1], [360, 1]]);
    expect(calendar.periodSummary.totals.tokens).toBe(720);
    expect(calendar.periodSummary.totals.sessions).toBe(1);
});

it('counts an active day only where usage was recorded, and keeps a busy-only day as busy time', () => {
    const day = 86_400_000;
    const period = { startMs: 0, endMs: 3 * day };
    const tokens = { ...createEmptyUsageTokens(), total: 10 };
    const cost = { reportedUsd: null, estimatedUsd: null, currency: 'USD' };
    const contributions: UsageAnalyticsContribution[] = [{ id: 'turn', observedAtMs: 1000, agentId: 'codex', sessionId: 'one', turnId: null,
        modelId: null, machineId: null, projectKey: null, workspaceId: null, source: 'runtime', eventCount: 1, tokens, cost }];
    const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1, contributions, totals: { eventCount: 1, tokens, cost } });
    const intervals = projectUsageWorkIntervals({ period, timeZoneOffsetMinutes: 0, facts: [
        { workId: 'a', evidenceId: 'a', agentId: 'codex', machineId: null, kind: 'busy', startMs: 1000, endMs: 2000 },
        { workId: 'b', evidenceId: 'b', agentId: 'codex', machineId: null, kind: 'busy', startMs: day, endMs: day + 1000 },
        { workId: 'c', evidenceId: 'c', agentId: 'pi', machineId: null, kind: 'busy', startMs: day, endMs: day + 1000 },
    ] });
    const calendar = projectUsageAgentCalendar({ accounting, period, timeZoneOffsetMinutes: 0, intervals, detailStatus: 'available' });
    expect(calendar.agentActiveDays.map(({ agentId, days }) => ({ agentId, days }))).toEqual([{ agentId: 'codex', days: 1 }]);
    expect(calendar.days[1]!.totals.busyMs).toBe(2000);
});
