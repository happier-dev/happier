import { describe, expect, it, vi } from 'vitest';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { projectScheduledWorkflowRows } from '@/components/workflows/triggers/scheduledWorkflowRows';
import {
  groupUsageTodayLanes,
  listUsageNightHours,
  readUsageAnsweringShares,
  readUsageWorkSessionId,
  sumUsageWaitingOnYouMs,
  usageNightGridPresentation,
  formatUsageUtcOffset,
  formatUsageDurationCompact,
  formatUsageDurationExact,
  formatUsageLookbackPeriod,
  formatUsageElapsedLong,
  formatUsageOpenTime,
  formatUsageClockMinutes,
  presentUsageSchedulePoint,
  selectUsageLaterToday,
} from './usageHowYouWorkPresentation';

const MIN = 60_000;
const today = { startMs: 1_000 * MIN, endMs: 1_000 * MIN + 1_440 * MIN };
const labels = {
  session: (workId: string) => readUsageWorkSessionId(workId) ?? 'untitled',
  machine: (machineId: string | null) => machineId ?? 'unknown',
  agent: (agentId: string) => agentId,
  agentColor: (agentId: string) => `agent-${agentId}`,
  waitColor: 'amber',
};

describe('How you work presentation', () => {
  it('draws time points in reverse order before midnight on the Usage clock', () => {
    const now = Date.UTC(2026, 11, 12, 21, 0);
    const midnight = now + 2 * 60 * MIN;
    const set = (name: string, nextRunAt: number, enabled = true) => WorkflowTriggerSetV1Schema.parse({
      automationId: name, name, revision: 1, enabled, health: 'available',
      triggers: [{ id: `${name}-schedule`, revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
        triggerDefinitionEnvelope: null, kind: 'schedule', nextRunAt,
        schedule: { kind: 'interval', scheduleExpr: null, everyMs: MIN, timezone: null } }],
    });
    const rows = projectScheduledWorkflowRows([
      set('Tomorrow', midnight), set('Check billing', now + MIN), set('Past', now),
      set('Paused', now + MIN, false), set('Ship report', midnight - MIN),
    ]);
    const points = selectUsageLaterToday(rows, now, 60).map(point => presentUsageSchedulePoint(point, () => null));
    expect(points).toEqual([
      expect.objectContaining({ label: 'Ship report', kind: 'point', start: 1439, end: null, datum: { label: 'Ship report', value: formatUsageClockMinutes(1439) } }),
      expect.objectContaining({ label: 'Check billing', kind: 'point', start: 1321, end: null, datum: { label: 'Check billing', value: formatUsageClockMinutes(1321) } }),
    ]);
  });
  it('reuses formatters across a set of rolling-window labels', () => {
    const numberFormat = vi.spyOn(Intl, 'NumberFormat');
    try {
      for (let index = 0; index < 120; index++) {
        expect(formatUsageLookbackPeriod(7 * 24 * 60 * MIN)).toBe('7 days');
        expect(formatUsageLookbackPeriod(15 * 60 * MIN)).toBe('15 hours');
      }
      expect(numberFormat).toHaveBeenCalledTimes(2);
    } finally { numberFormat.mockRestore(); }
  });

  it('draws only witnessed busy spans and waits inside today, by machine, without filling run gaps', () => {
    const groups = groupUsageTodayLanes(
      [
        {
          workId: JSON.stringify(['s1', 't1']),
          agentId: 'codex',
          machineId: 'devbox',
          parentWorkId: null,
          // Starts before today: only its inside part is drawn. Two spans with a gap stay two rows.
          busy: [
            {
              startMs: today.startMs - 30 * MIN,
              endMs: today.startMs + 60 * MIN,
            },
            {
              startMs: today.startMs + 120 * MIN,
              endMs: today.startMs + 150 * MIN,
            },
          ],
          waits: [
            {
              startMs: today.startMs + 60 * MIN,
              endMs: today.startMs + 90 * MIN,
              kind: 'permission_wait',
              evidenceId: 'r1',
            },
            {
              startMs: today.startMs + 90 * MIN,
              endMs: today.startMs + 100 * MIN,
              kind: 'child_wait',
              evidenceId: 'c1',
            },
          ],
        },
        {
          workId: JSON.stringify(['s2', 't2']),
          agentId: 'claude',
          machineId: 'laptop',
          parentWorkId: null,
          busy: [
            {
              startMs: today.startMs - 120 * MIN,
              endMs: today.startMs - 60 * MIN,
            },
          ],
          waits: [],
        },
      ],
      today,
      labels,
    );
    // The laptop's only span ended before today, so it has no group at all.
    expect(groups.map((group) => group.id)).toEqual(['devbox']);
    const rows = groups[0]!.intervals;
    expect(rows.map((row) => [row.start, row.end])).toEqual([
      [0, 60],
      [60, 90],
      [90, 100],
      [120, 150],
    ]);
    expect(rows.filter((row) => row.pattern === 'hatched')).toHaveLength(2);
    expect(rows[0]!.label).toBe('s1');
    // One run (its busy spans and waits) is one packed track inside its machine's lane.
    expect(new Set(rows.map((row) => row.track))).toEqual(new Set([JSON.stringify(['s1', 't1'])]));
    expect(rows.every((row) => row.lane === 'devbox')).toBe(true);
    // Approvals count as waiting on you; a sub-agent wait is the agent's own.
    expect(sumUsageWaitingOnYouMs(groups)).toBe(30 * MIN);
    expect(
      rows.every((row) => !String(row.annotation ?? '').includes('_wait')),
    ).toBe(true);
  });

  it('splits answering devices over witnessed categories only and keeps unknown as its own count', () => {
    const shares = readUsageAnsweringShares({
      requestCount: 6,
      pairedDecisionCount: 6,
      decisionLatencyMs: 1,
      unknownRequestTimeCount: 0,
      unknownDecisionTimeCount: 0,
      byAnsweringClient: { ios: 2, android: 0, web: 0, desktop: 3, unknown: 1 },
      byTool: [],
    });
    expect(shares).toEqual({
      witnessed: 5,
      unknown: 1,
      shares: [
        { client: 'desktop', count: 3 },
        { client: 'ios', count: 2 },
      ],
    });
  });

  it('lists a night window across midnight and positions only night-hour activity', () => {
    const night = { startHour: 23, endHour: 7 };
    expect(listUsageNightHours(night)).toEqual([23, 0, 1, 2, 3, 4, 5, 6]);
    const grid = usageNightGridPresentation({
      night,
      accentColor: '#3366ff',
      emptyColor: 'empty',
      weekdayLabel: (day) => `d${day}`,
      eventsLabel: (count) => `${count} events`,
      buckets: [
        { weekday: 2, hour: 23, eventCount: 4 },
        { weekday: 2, hour: 12, eventCount: 99 },
        { weekday: 3, hour: 3, eventCount: 2 },
      ],
    });
    expect(grid.columns.map((column) => column.id)).toEqual([
      '23',
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
    // The caller names every hour; the grid drops those that would touch.
    expect(grid.columns.every((column) => column.label !== '')).toBe(true);
    expect(grid.cells).toHaveLength(7 * 8);
    expect(grid.cells.find((cell) => cell.id === '2:23')?.value).toBe(4);
    expect(grid.cells.find((cell) => cell.id === '3:3')?.value).toBe(2);
    expect(grid.cells.some((cell) => cell.value === 99)).toBe(false);
    expect(grid.cells.find((cell) => cell.id === '0:1')).toMatchObject({
      value: 0,
      color: 'empty',
    });
  });

  it('reads every time of day on the clock Rhythm uses (USAGE 346 D5)', async () => {
    const { formatUsageClockHour } = await import('./usageHowYouWorkPresentation');
    const { usageChartClock } = await import('./usageChartHost');
    const { formatUsageHourLabel } = await import('@/sync/api/account/formatUsageRhythmLabel');
    expect(formatUsageClockHour(18)).toBe(formatUsageHourLabel(18));
    expect(usageChartClock(18)).toBe(formatUsageHourLabel(18));
    expect(formatUsageClockMinutes(18 * 60)).toBe(formatUsageHourLabel(18));
    expect(formatUsageClockMinutes(9 * 60 + 19)).toBe('9:19 AM');
    expect(usageChartClock(7.5)).toBe('7:30 AM');
    expect(usageChartClock(24)).toBe(formatUsageHourLabel(0));
  });

  it('states the query calendar offset rather than assuming local time', () => {
    expect(formatUsageUtcOffset(120)).toBe('UTC+02:00');
    expect(formatUsageUtcOffset(-330)).toBe('UTC−05:30');
  });
});

describe('Exact usage durations (sweep 1110 N7)', () => {
  it('reads the exact value in hours, minutes and seconds, keeping the milliseconds the compact figure rounds away', () => {
    // A six-hour wait never reads as "22,049.004 s" to a screen reader or in Details.
    const exact = formatUsageDurationExact(6 * 60 * MIN + 7 * MIN + 29_004);
    expect(exact).not.toContain('22');
    expect(exact).toContain('29.004');
    expect(exact).toMatch(/^6\D/);
    expect(formatUsageDurationExact(4_250)).toContain('4.25');
  });
});

describe('Compact usage durations', () => {
  it('reads a measured duration in narrow units that never wrap inside a statistic cell, and a measured nothing as zero', () => {
    const HOUR = 60 * MIN;
    expect(formatUsageDurationCompact(7 * HOUR + 56 * MIN)).toBe('7h 56m');
    expect(formatUsageDurationCompact(3 * HOUR)).toBe('3h');
    expect(formatUsageDurationCompact(18 * MIN)).toBe('18m');
    expect(formatUsageDurationCompact(40_000)).toBe('40s');
    expect(formatUsageDurationCompact(0)).toBe('0s');
  });
});

describe('Pull request open time', () => {
  it('reads in its largest whole unit, as a list column has room for', () => {
    const HOUR = 60 * MIN;
    expect(formatUsageOpenTime(144 * HOUR)).toBe('6 d');
    expect(formatUsageOpenTime(24 * HOUR)).toBe('1 d');
    expect(formatUsageOpenTime(36 * HOUR)).toBe('2 d');
    expect(formatUsageOpenTime(9 * HOUR + 36 * MIN)).toBe('10 h');
  });

  it('keeps a tenth of a day for a middle value, and writes the unit out in a sentence', () => {
    const HOUR = 60 * MIN;
    expect(formatUsageOpenTime(38.4 * HOUR, 1)).toBe('1.6 d');
    expect(formatUsageOpenTime(38 * MIN, 1)).toBe('38 min');
    expect(formatUsageElapsedLong(144 * HOUR)).toBe('6 days');
    expect(formatUsageElapsedLong(24 * HOUR)).toBe('1 day');
    expect(formatUsageElapsedLong(38 * MIN)).toBe('38 minutes');
  });
});

describe('Lookback period wording', () => {
  it('names a rolling window in whole days or hours, never as the measured span it resolves to partway through a day', () => {
    const HOUR = 60 * MIN;
    expect(formatUsageLookbackPeriod(153 * HOUR + 59 * MIN)).toBe('7 days');
    expect(formatUsageLookbackPeriod(7 * 24 * HOUR)).toBe('7 days');
    expect(formatUsageLookbackPeriod(14 * HOUR + 20 * MIN)).toBe('15 hours');
    expect(formatUsageLookbackPeriod(5 * MIN)).toBe('1 hour');
  });
});
